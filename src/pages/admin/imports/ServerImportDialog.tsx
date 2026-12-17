import { useEffect, useRef, useState, useSyncExternalStore, type DragEvent } from 'react'
import { FileSpreadsheet, Upload, X } from 'lucide-react'
import { IMPORT_BUSY_STATUSES, IMPORT_KIND_DEFS, IMPORT_LIMITS, importTemplateCsv, importTemplateName, type ApiImportBatch, type ImportKind } from '@shared/imports'
import { checkMapping } from '@shared/import-rules'
import { cn } from '@/lib/utils'
import { formatNumber } from '@/lib/format'
import { queryClient } from '@/data/queryClient'
import { peopleKeys } from '@/data/people/loaders'
import { feesKeys } from '@/data/fees/loaders'
import { examsKeys } from '@/data/exams/loaders'
import { hostelKeys } from '@/data/hostel/hooks'
import { actionErrorMessage } from '@/data/people/actions'
import { downloadText, importsApi } from '@/data/imports/api'
import { ImportFlow, SIGNED_OUT_MESSAGE } from '@/data/imports/flow'
import { rememberedSchool } from '@/lib/api'
import { ConfirmDialog, Dialog, StatusPill, toast } from '@/components/app'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'

const STEPS = ['Upload', 'Match columns', 'Preview']
const SKIP = '__skip'
const STEP_OF = { upload: 0, match: 1, results: 2 } as const

/** Fields that some requirement names: the rest show "(optional)". */
const requiredFields = (kind: ImportKind) => new Set(IMPORT_KIND_DEFS[kind].requirements.flatMap((r) => r.anyOf.flat()))

/** The preview's columns per kind, read from a row's cells (what the file said). */
const PREVIEW: Record<ImportKind, { headers: string[]; name: (c: Record<string, string>) => string; cells: (c: Record<string, string>) => string[] }> = {
  students: {
    headers: ['Row', 'Student', 'Class', 'Date of birth', 'Guardian', 'Mobile', 'Adm no'],
    name: (c) => c.fullName || [c.firstName, c.lastName].filter(Boolean).join(' '),
    cells: (c) => [
      c.classSection || [c.className, c.sectionName].filter(Boolean).join('-'),
      c.dob ?? '',
      c.guardianName || c.fatherName || c.motherName || '',
      c.guardianPhone || c.fatherPhone || c.motherPhone || '',
      c.admissionNo ?? '',
    ],
  },
  staff: {
    headers: ['Row', 'Name', 'Type', 'Joining date', 'Mobile', 'Email', 'Employee id'],
    name: (c) => c.name ?? '',
    cells: (c) => [c.staffType ?? '', c.joiningDate ?? '', c.phone ?? '', c.email ?? '', c.employeeId ?? ''],
  },
  opening_balances: {
    headers: ['Row', 'Student', 'Adm no', 'Opening balance', 'As of', 'Note'],
    name: (c) => c.studentName || c.admissionNo || '',
    cells: (c) => [c.admissionNo ?? '', c.amount ?? '', c.asOf ?? '', c.note ?? ''],
  },
  // Prompt 25: last year's marks.
  marks: {
    headers: ['Row', 'Student', 'Adm no', 'Year', 'Exam', 'Subject', 'Marks'],
    name: (c) => c.studentName || c.admissionNo || '',
    cells: (c) => [c.admissionNo ?? '', c.academicYear ?? '', c.exam ?? '', c.subject ?? '', [c.marks, c.maxMarks].filter(Boolean).join(' / ')],
  },
  // Hostel Task 8: day-one boarders, loaded without a fee.
  boarders: {
    headers: ['Row', 'Adm no', 'Building', 'Floor', 'Room', 'Bed'],
    name: (c) => c.admissionNo ?? '',
    cells: (c) => [c.building ?? '', c.floor ?? '', c.room ?? '', c.bed ?? ''],
  },
}

/** What a commit or an undo changes, so its screens load again. */
const LIST_KEYS: Record<ImportKind, readonly unknown[]> = {
  students: peopleKeys.students,
  staff: peopleKeys.staffList,
  opening_balances: feesKeys.all,
  marks: examsKeys.all,
  boarders: hostelKeys.layout,
}
const listKey = (kind: ImportKind) => LIST_KEYS[kind]

/**
 * Import from Excel for a signed-in school (Prompt 10): the same three steps and look as the demo's dialog, on the API.
 * The state lives in an ImportFlow (src/data/imports/flow.ts), which follows the batch on the server: Upload → Match
 * columns → Preview (the dry run) → Import, which ends on a Done view (counts, report, Undo, Close); an undo ends on an
 * Undone view whose "Check again" runs the dry run again. Large files are worked in the background while it polls.
 */
export function ServerImportDialog({
  kind,
  open,
  onOpenChange,
  onChanged,
}: {
  kind: ImportKind
  open: boolean
  onOpenChange: (open: boolean) => void
  /** After a commit or an undo (the Setup wizard re-reads its counts). */
  onChanged?: () => void
}) {
  const changed = useRef(onChanged)
  changed.current = onChanged
  const def = IMPORT_KIND_DEFS[kind]
  const [flow] = useState(
    () =>
      new ImportFlow({
        api: importsApi,
        kind,
        onChanged: async () => {
          await queryClient.invalidateQueries({ queryKey: listKey(kind) })
          changed.current?.()
        },
        onCommitted: (done) => {
          const count = done.created?.[kind] ?? done.counts?.new ?? 0
          const skipped = done.counts?.errors ?? 0
          toast.success(`${formatNumber(count)} ${count === 1 ? def.noun.one : def.noun.many} imported`, {
            description: skipped ? `${formatNumber(skipped)} ${skipped === 1 ? 'row needs' : 'rows need'} fixing: correct them in the file and import it again.` : undefined,
            action: { label: 'Undo', onClick: () => void undo(done) },
          })
        },
      }),
  )
  const state = useSyncExternalStore(flow.subscribe, flow.get)
  const { screen, batch, fileName, mapping, working, error, rows, errorsOnly, signedOut } = state
  const school = rememberedSchool()
  const signInHref = `/sign-in${school ? `?school=${encodeURIComponent(school)}` : ''}`
  const [tried, setTried] = useState(false)
  const [dragging, setDragging] = useState(false)
  const [last, setLast] = useState<ApiImportBatch | null>(null)
  const [confirmUndo, setConfirmUndo] = useState<ApiImportBatch | null>(null)
  const openRef = useRef(open)
  const inputRef = useRef<HTMLInputElement>(null)
  openRef.current = open

  useEffect(() => {
    if (!open) return
    // A step still running (a commit closed mid-way): keep following it, so its toast and list refresh still happen.
    if (flow.get().working) return
    flow.reset()
    setTried(false)
    setLast(null)
    importsApi.list(kind).then(
      (batches) => openRef.current && setLast(batches.find((b) => b.status === 'committed') ?? null),
      () => undefined,
    )
  }, [open, kind, flow])

  async function undo(target: ApiImportBatch) {
    try {
      await flow.undo(target)
      setLast(null)
      toast.success('Import undone', { description: `${target.fileName} is no longer on ZoCampus.` })
    } catch (e) {
      toast.error('Import can’t be undone', { description: actionErrorMessage(e) })
    }
  }

  function onDrop(e: DragEvent) {
    e.preventDefault()
    setDragging(false)
    const file = e.dataTransfer.files[0]
    if (file) void flow.upload(file)
  }

  async function downloadReport() {
    if (!batch) return
    try {
      const report = await importsApi.report(kind, batch.id)
      downloadText(report.fileName, report.csv)
    } catch (e) {
      toast.error('Report not downloaded', { description: actionErrorMessage(e) })
    }
  }

  const mappingProblems = batch?.columns ? checkMapping(kind, mapping, batch.columns.length) : []
  const readable = batch?.status === 'mapped' || batch?.status === 'validated' || batch?.status === 'undone'

  function next() {
    if (flow.stalled) return void flow.refresh()
    if (screen === 'upload') {
      if (!readable) return setTried(true)
      setTried(false)
      return flow.goTo('match')
    }
    if (mappingProblems.length) return setTried(true)
    setTried(false)
    void flow.check()
  }

  const busy = Boolean(working)
  const progress = batch?.progress && batch.progress.total ? ` · ${Math.round((batch.progress.done / batch.progress.total) * 100)}%` : ''
  const label = (idle: string) => (working ? `${working}…${progress}` : idle)
  const counts = batch?.counts
  const required = requiredFields(kind)
  const columns = batch?.columns ?? []
  const preview = PREVIEW[kind]
  // What the results step shows, from the batch's status.
  const view = screen !== 'results' ? null : batch && IMPORT_BUSY_STATUSES.includes(batch.status) ? 'working' : batch?.status === 'committed' ? 'done' : batch?.status === 'undone' ? 'undone' : batch?.status === 'validated' ? 'preview' : 'recheck'
  const created = batch?.created?.[kind] ?? counts?.new ?? 0

  const footer = (() => {
    const back = (
      <Button variant="outline" disabled={busy} onClick={() => (screen === 'upload' ? onOpenChange(false) : flow.goTo(screen === 'match' ? 'upload' : 'match'))}>
        {screen === 'upload' ? 'Cancel' : 'Back'}
      </Button>
    )
    if (screen !== 'results') {
      return (
        <>
          {back}
          <Button onClick={next} disabled={busy}>
            {label('Next')}
          </Button>
        </>
      )
    }
    if (view === 'done') {
      return (
        <>
          {batch?.undo?.allowed && (
            <Button variant="outline" disabled={busy} onClick={() => batch && setConfirmUndo(batch)}>
              {label('Undo import')}
            </Button>
          )}
          <Button onClick={() => onOpenChange(false)}>Close</Button>
        </>
      )
    }
    if (view === 'working') {
      return (
        <>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Close
          </Button>
          <Button onClick={() => void flow.refresh()} disabled={busy}>
            {label('Refresh')}
          </Button>
        </>
      )
    }
    if (view === 'undone' || view === 'recheck') {
      return (
        <>
          <Button variant="outline" disabled={busy} onClick={() => (view === 'undone' ? onOpenChange(false) : flow.goTo('match'))}>
            {view === 'undone' ? 'Close' : 'Back'}
          </Button>
          <Button onClick={() => void flow.check()} disabled={busy}>
            {label('Check again')}
          </Button>
        </>
      )
    }
    return (
      <>
        {back}
        <Button onClick={() => void flow.commit()} disabled={busy || !counts?.new}>
          {label(`Import ${formatNumber(counts?.new ?? 0)}`)}
        </Button>
      </>
    )
  })()

  return (
    <>
      <Dialog
        open={open}
        onOpenChange={onOpenChange}
        size="lg"
        title={`Import ${def.noun.many} from Excel`}
        description={
          screen === 'upload'
            ? `Upload a spreadsheet with one ${def.noun.one} per row.`
            : screen === 'match'
              ? 'Tell us which column holds each field.'
              : `${batch?.fileName ?? ''} · ${formatNumber(counts?.total ?? 0)} rows`
        }
        steps={STEPS}
        currentStep={STEP_OF[screen]}
        footer={footer}
      >
        {signedOut && (
          <p role="alert" className="mb-3 rounded-control border border-bad/40 bg-paper px-3 py-2 text-sm font-medium text-bad">
            {SIGNED_OUT_MESSAGE}{' '}
            <a href={signInHref} target="_blank" rel="noopener" className="font-semibold text-role underline">
              Sign in again
            </a>
            , then try once more.
          </p>
        )}
        {screen === 'upload' && (
          <div className="flex flex-col gap-3">
            {fileName ? (
              <div className="flex items-center gap-3 rounded-card border border-line px-4 py-3">
                <span className="flex size-10 items-center justify-center rounded-control bg-fin-tint text-fin">
                  <FileSpreadsheet className="size-5" aria-hidden />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-semibold text-ink">{fileName}</span>
                  <span className="block text-xs text-ink3">
                    {working ? label('') : batch?.status === 'failed' ? 'Couldn’t read this file' : `${formatNumber(counts?.total ?? 0)} rows · ${columns.length} columns`}
                  </span>
                </span>
                <Button variant="ghost" size="icon-sm" aria-label="Remove file" disabled={busy} onClick={() => flow.reset()}>
                  <X />
                </Button>
              </div>
            ) : (
              <label
                onDragOver={(e) => {
                  e.preventDefault()
                  setDragging(true)
                }}
                onDragLeave={() => setDragging(false)}
                onDrop={onDrop}
                className={cn(
                  'flex cursor-pointer flex-col items-center justify-center gap-2 rounded-card border-2 border-dashed px-6 py-10 text-center transition-colors focus-within:ring-2 focus-within:ring-role',
                  dragging ? 'border-role bg-role-tint' : tried || error ? 'border-bad/50 bg-paper' : 'border-line bg-paper hover:bg-paper2',
                )}
              >
                <Upload className="size-7 text-ink3" aria-hidden />
                <span className="text-sm font-semibold text-ink">Drop an Excel or CSV file here, or choose a file</span>
                <span className="text-xs text-ink3">.xlsx or .csv, up to 5 MB and {formatNumber(IMPORT_LIMITS.maxRows)} rows.</span>
                <input
                  ref={inputRef}
                  type="file"
                  accept=".xlsx,.csv"
                  className="sr-only"
                  onChange={(e) => {
                    const file = e.target.files?.[0]
                    if (file) void flow.upload(file)
                    e.target.value = ''
                  }}
                />
              </label>
            )}
            {error && !signedOut && <p className="text-xs font-medium text-bad">{error}</p>}
            {tried && !error && !fileName && <p className="text-xs font-medium text-bad">Choose a file to continue.</p>}
            <button
              type="button"
              className="self-start rounded-sm text-sm font-semibold text-role hover:underline"
              onClick={() => {
                downloadText(importTemplateName(kind), importTemplateCsv(kind))
                toast.success('Template downloaded', { description: importTemplateName(kind) })
              }}
            >
              Download the template
            </button>
            {last && last.undo && (
              <p className="text-xs text-ink3">
                Last import: {last.fileName} · {formatNumber(last.created?.[kind] ?? 0)} {def.noun.many}.{' '}
                {last.undo.allowed ? (
                  <button type="button" className="rounded-sm font-semibold text-role hover:underline" onClick={() => setConfirmUndo(last)}>
                    Undo it
                  </button>
                ) : (
                  <span>It can’t be undone: {last.undo.reasons.join(' ')}</span>
                )}
              </p>
            )}
          </div>
        )}

        {screen === 'match' && (
          <div className="flex flex-col gap-3">
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left text-xs text-ink3">
                  <th scope="col" className="py-2 font-semibold">ZoCampus field</th>
                  <th scope="col" className="py-2 font-semibold">Your column</th>
                  <th scope="col" className="py-2 font-semibold">First row</th>
                </tr>
              </thead>
              <tbody>
                {def.fields.map((f) => {
                  const column = mapping[f.key]
                  return (
                    <tr key={f.key} className="border-t border-line">
                      <td className="py-2 pr-3 font-semibold text-ink">
                        {f.label}
                        {required.has(f.key) ? '' : <span className="font-normal text-ink3"> (optional)</span>}
                      </td>
                      <td className="py-2 pr-3">
                        <Select value={typeof column === 'number' ? String(column) : SKIP} onValueChange={(v) => flow.setMapping(f.key, v === SKIP ? null : Number(v))}>
                          <SelectTrigger aria-label={`Column for ${f.label}`} className="w-52">
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            {columns.map((c) => (
                              <SelectItem key={c.index} value={String(c.index)}>
                                {c.header}
                              </SelectItem>
                            ))}
                            <SelectItem value={SKIP}>Don’t import</SelectItem>
                          </SelectContent>
                        </Select>
                      </td>
                      <td className="py-2 text-ink3">{typeof column === 'number' ? columns[column]?.sample || '—' : '—'}</td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
            {tried && mappingProblems.length > 0 && <p className="text-xs font-medium text-bad">{mappingProblems.join(' ')}</p>}
            {error && !signedOut && <p className="text-xs font-medium text-bad">{error}</p>}
          </div>
        )}

        {view === 'done' && (
          <div className="flex flex-col gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <StatusPill variant="good">
                {formatNumber(created)} {created === 1 ? def.noun.one : def.noun.many} imported
              </StatusPill>
              {(counts?.existing ?? 0) > 0 && <StatusPill variant="neutral">{formatNumber(counts!.existing)} already on ZoCampus</StatusPill>}
              {(counts?.errors ?? 0) > 0 && <StatusPill variant="bad">{formatNumber(counts!.errors)} skipped: need fixing</StatusPill>}
              {(counts?.errors ?? 0) > 0 && (
                <button type="button" className="rounded-sm text-sm font-semibold text-role hover:underline" onClick={() => void downloadReport()}>
                  Download report
                </button>
              )}
            </div>
            {error && !signedOut && <p className="text-xs font-medium text-bad">{error}</p>}
            <p className="text-sm text-ink2">
              {batch?.undo?.allowed
                ? 'You can undo this import while nothing has been added to these records.'
                : batch?.undo
                  ? `This import can’t be undone any more: ${batch.undo.reasons.join(' ')}`
                  : ''}
              {(counts?.errors ?? 0) > 0 ? ' Fix the skipped rows in the file and import it again.' : ''}
            </p>
          </div>
        )}

        {view === 'working' && (
          <div className="flex flex-col gap-3">
            <p className="text-sm text-ink2">
              {batch?.status === 'committing' ? `Importing ${def.noun.many}` : 'Checking the rows'}
              {progress ? progress.replace(' · ', ': ') : ''}. You can close this window; the work goes on.
            </p>
            {error && !signedOut && <p className="text-xs font-medium text-bad">{error}</p>}
          </div>
        )}

        {view === 'undone' && (
          <div className="flex flex-col gap-3">
            <StatusPill variant="neutral" className="self-start">
              Import undone
            </StatusPill>
            {error && !signedOut && <p className="text-xs font-medium text-bad">{error}</p>}
            <p className="text-sm text-ink2">The {def.noun.many} from {batch?.fileName} are no longer on ZoCampus. Check the file again to import it again.</p>
          </div>
        )}

        {(view === 'preview' || view === 'recheck') && (
          <div className="flex flex-col gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <StatusPill variant="good">{formatNumber(counts?.new ?? 0)} valid</StatusPill>
              {(counts?.existing ?? 0) > 0 && <StatusPill variant="neutral">{formatNumber(counts!.existing)} already on ZoCampus</StatusPill>}
              {(counts?.errors ?? 0) > 0 && <StatusPill variant="bad">{formatNumber(counts!.errors)} need fixing</StatusPill>}
              {(counts?.errors ?? 0) > 0 && (
                <button type="button" className="rounded-sm text-sm font-semibold text-role hover:underline" onClick={() => void downloadReport()}>
                  Download report
                </button>
              )}
              <Label className="ml-auto flex cursor-pointer items-center gap-2 text-sm font-normal text-ink2">
                <Switch checked={errorsOnly} onCheckedChange={(on) => batch && void flow.loadRows(batch, on)} />
                Show only rows that need fixing
              </Label>
            </div>
            {error && !signedOut && <p className="text-xs font-medium text-bad">{error}</p>}
            <div className="max-h-80 overflow-auto rounded-card border border-line">
              <table className="w-full border-separate border-spacing-0 text-sm">
                <thead className="sticky top-0 bg-paper2 text-left text-xs text-ink2">
                  <tr>
                    {preview.headers.map((h) => (
                      <th key={h} scope="col" className="h-9 px-3 font-bold whitespace-nowrap shadow-[inset_0_-1px_0_var(--color-line)]">
                        {h}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {rows.items.map((r) => (
                    <tr key={r.rowNo} className={cn(r.status === 'error' && 'bg-bad/[0.08]')}>
                      <td className="border-b border-line px-3 py-2 align-top text-ink3 tabular-nums">{r.rowNo}</td>
                      <td className="border-b border-line px-3 py-2 align-top">
                        <span className="font-semibold whitespace-nowrap text-ink">{preview.name(r.cells) || '—'}</span>
                        {r.errors.map((e, i) => (
                          <span key={i} className="mt-0.5 block text-xs font-medium text-bad">
                            {e.message}
                          </span>
                        ))}
                        {r.status === 'existing' && <span className="mt-0.5 block text-xs text-ink3">Already on ZoCampus: left as it is.</span>}
                      </td>
                      {preview.cells(r.cells).map((value, i) => (
                        <td key={i} className="border-b border-line px-3 py-2 align-top whitespace-nowrap text-ink2 tabular-nums">
                          {value}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="text-xs text-ink3">
              {rows.total > rows.items.length ? `Showing the first ${formatNumber(rows.items.length)} of ${formatNumber(rows.total)} rows. ` : ''}
              Rows that need fixing are skipped. Fix them in the file and import it again.
            </p>
          </div>
        )}
      </Dialog>
      <ConfirmDialog
        open={Boolean(confirmUndo)}
        onOpenChange={(o) => !o && setConfirmUndo(null)}
        title={confirmUndo?.id === batch?.id ? 'Undo this import?' : 'Undo the last import?'}
        description={
          confirmUndo
            ? kind === 'opening_balances'
              ? `This reverses the ${formatNumber(confirmUndo.created?.[kind] ?? 0)} ${def.noun.many} added from ${confirmUndo.fileName}. The fee ledger keeps both entries.`
              : `This removes the ${formatNumber(confirmUndo.created?.[kind] ?? 0)} ${def.noun.many} added from ${confirmUndo.fileName}.`
            : undefined
        }
        confirmLabel="Undo import"
        tone="destructive"
        onConfirm={() => confirmUndo && void undo(confirmUndo)}
      />
    </>
  )
}
