import { useEffect, useRef, useState, type DragEvent } from 'react'
import { FileSpreadsheet, Upload, X } from 'lucide-react'
import {
  IMPORT_BUSY_STATUSES,
  IMPORT_KIND_DEFS,
  IMPORT_LIMITS,
  importContentTypeOf,
  importTemplateCsv,
  importTemplateName,
  type ApiImportBatch,
  type ApiImportRow,
  type ImportKind,
  type ImportMapping,
} from '@shared/imports'
import { checkMapping } from '@shared/import-rules'
import { cn } from '@/lib/utils'
import { formatNumber } from '@/lib/format'
import { queryClient } from '@/data/queryClient'
import { peopleKeys } from '@/data/people/loaders'
import { actionErrorMessage } from '@/data/people/actions'
import { downloadText, importsApi, putSheet, settleBatch } from '@/data/imports/api'
import { ConfirmDialog, Dialog, StatusPill, toast } from '@/components/app'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'

const STEPS = ['Upload', 'Match columns', 'Preview']
const SKIP = '__skip'
const PREVIEW_LIMIT = 500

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
}

const listKey = (kind: ImportKind) => (kind === 'students' ? peopleKeys.students : peopleKeys.staffList)

/** What to say when a step's answer isn't the one hoped for: still running (polling gave up), or its problem. */
const stepProblem = (batch: ApiImportBatch, fallback: string) =>
  IMPORT_BUSY_STATUSES.includes(batch.status) ? 'This is taking longer than usual. Try again in a few minutes.' : (batch.problem ?? fallback)

/**
 * Import from Excel for a signed-in school (Prompt 10): the same three steps and look as the demo's dialog, on the API.
 * Upload sends the file to storage and the server reads it; Match columns starts from the server's guess; Preview shows
 * the dry run (problems per row, downloadable report), and Import commits the new rows in one go. Large files are
 * worked in the background while this polls. The last import can be undone from the Upload step.
 */
export function ServerImportDialog({ kind, open, onOpenChange }: { kind: ImportKind; open: boolean; onOpenChange: (open: boolean) => void }) {
  const def = IMPORT_KIND_DEFS[kind]
  const [step, setStep] = useState(0)
  const [batch, setBatch] = useState<ApiImportBatch | null>(null)
  const [fileName, setFileName] = useState<string | null>(null)
  const [mapping, setMapping] = useState<ImportMapping>({})
  const [working, setWorking] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [tried, setTried] = useState(false)
  const [dragging, setDragging] = useState(false)
  const [errorsOnly, setErrorsOnly] = useState(false)
  const [rows, setRows] = useState<{ items: ApiImportRow[]; total: number }>({ items: [], total: 0 })
  const [last, setLast] = useState<ApiImportBatch | null>(null)
  const [confirmUndo, setConfirmUndo] = useState(false)
  const openRef = useRef(open)
  const inputRef = useRef<HTMLInputElement>(null)
  openRef.current = open

  useEffect(() => {
    if (!open) return
    setStep(0)
    setBatch(null)
    setFileName(null)
    setMapping({})
    setWorking(null)
    setError(null)
    setTried(false)
    setErrorsOnly(false)
    setRows({ items: [], total: 0 })
    setLast(null)
    importsApi.list(kind).then(
      (batches) => openRef.current && setLast(batches.find((b) => b.status === 'committed') ?? null),
      () => undefined,
    )
  }, [open, kind])

  const settle = (b: ApiImportBatch) => settleBatch(importsApi, b, setBatch, { isCancelled: () => !openRef.current })

  async function pickFile(file: File | undefined) {
    if (!file || working) return
    setError(null)
    const contentType = importContentTypeOf(file.name)
    if (!contentType) {
      setError(/\.xls$/i.test(file.name) ? 'Old Excel files (.xls) can’t be read. Save it as .xlsx or CSV.' : 'Choose a .xlsx or .csv file.')
      return
    }
    if (file.size === 0) return setError('The file is empty.')
    if (file.size > IMPORT_LIMITS.maxBytes) return setError('The file is larger than 5 MB. Split it into smaller files.')
    setFileName(file.name)
    setWorking('Uploading')
    try {
      const ticket = await importsApi.create(kind, { fileName: file.name, contentType, sizeBytes: file.size })
      setBatch(ticket.batch)
      await putSheet(ticket, file)
      const read = await settle(await importsApi.uploaded(kind, ticket.batch.id))
      setBatch(read)
      setMapping(read.mapping ?? {})
      if (read.status !== 'mapped') setError(stepProblem(read, 'The file couldn’t be read.'))
    } catch (e) {
      setError(actionErrorMessage(e))
      setFileName(null)
      setBatch(null)
    } finally {
      setWorking(null)
    }
  }

  function onDrop(e: DragEvent) {
    e.preventDefault()
    setDragging(false)
    void pickFile(e.dataTransfer.files[0])
  }

  async function loadRows(id: string, onlyErrors: boolean) {
    setRows(await importsApi.rows(kind, id, { filter: onlyErrors ? 'errors' : 'all', limit: PREVIEW_LIMIT }))
  }

  async function check() {
    if (!batch) return
    setError(null)
    setWorking('Checking rows')
    try {
      const full = Object.fromEntries(def.fields.map((f) => [f.key, mapping[f.key] ?? null]))
      const checked = await settle(await importsApi.validate(kind, batch.id, full))
      setBatch(checked)
      if (checked.status !== 'validated') {
        setError(stepProblem(checked, 'The rows couldn’t be checked. Try again.'))
        return
      }
      setErrorsOnly(false)
      await loadRows(checked.id, false)
      setStep(2)
    } catch (e) {
      setError(actionErrorMessage(e))
    } finally {
      setWorking(null)
    }
  }

  const mappingProblems = batch?.columns ? checkMapping(kind, mapping, batch.columns.length) : []

  function next() {
    if (step === 0) {
      if (batch?.status !== 'mapped' && batch?.status !== 'validated' && batch?.status !== 'undone') return setTried(true)
      setTried(false)
      return setStep(1)
    }
    if (mappingProblems.length) return setTried(true)
    setTried(false)
    void check()
  }

  async function undo(target: ApiImportBatch) {
    try {
      await importsApi.undo(kind, target.id)
      await queryClient.invalidateQueries({ queryKey: listKey(kind) })
      setLast(null)
      toast.success('Import undone', { description: `${target.fileName} is no longer on School OS.` })
    } catch (e) {
      toast.error('Import can’t be undone', { description: actionErrorMessage(e) })
    }
  }

  async function runImport() {
    if (!batch) return
    setError(null)
    setWorking('Importing')
    try {
      const done = await settle(await importsApi.commit(kind, batch.id))
      setBatch(done)
      if (done.status !== 'committed') {
        setError(stepProblem(done, 'The import didn’t finish. Try again.'))
        return
      }
      await queryClient.invalidateQueries({ queryKey: listKey(kind) })
      onOpenChange(false)
      const count = done.created?.[kind] ?? done.counts?.new ?? 0
      const skipped = done.counts?.errors ?? 0
      toast.success(`${formatNumber(count)} ${count === 1 ? def.noun.one : def.noun.many} imported`, {
        description: skipped ? `${formatNumber(skipped)} ${skipped === 1 ? 'row needs' : 'rows need'} fixing: correct them in the file and import it again.` : undefined,
        action: { label: 'Undo', onClick: () => void undo(done) },
      })
    } catch (e) {
      setError(actionErrorMessage(e))
    } finally {
      setWorking(null)
    }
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

  // Busy while this dialog is waiting on a step. A step still running on the server after polling gave up doesn't
  // lock the dialog: it can be closed, or the step tried again (the server restarts a step that is stuck).
  const busy = Boolean(working)
  const progress = batch?.progress && batch.progress.total ? ` · ${Math.round((batch.progress.done / batch.progress.total) * 100)}%` : ''
  const counts = batch?.counts
  const required = requiredFields(kind)
  const columns = batch?.columns ?? []
  const preview = PREVIEW[kind]
  const stale = step === 2 && batch?.status === 'mapped'

  return (
    <>
      <Dialog
        open={open}
        onOpenChange={(next) => !busy && onOpenChange(next)}
        size="lg"
        title={`Import ${def.noun.many} from Excel`}
        description={
          step === 0
            ? `Upload a spreadsheet with one ${def.noun.one} per row.`
            : step === 1
              ? 'Tell us which column holds each field.'
              : `${batch?.fileName ?? ''} · ${formatNumber(counts?.total ?? 0)} rows`
        }
        steps={STEPS}
        currentStep={step}
        footer={
          <>
            <Button variant="outline" disabled={busy} onClick={() => (step === 0 ? onOpenChange(false) : setStep(step - 1))}>
              {step === 0 ? 'Cancel' : 'Back'}
            </Button>
            {step < 2 ? (
              <Button onClick={next} disabled={busy}>
                {working ? `${working}…${progress}` : 'Next'}
              </Button>
            ) : stale ? (
              <Button onClick={() => void check()} disabled={busy}>
                {working ? `${working}…${progress}` : 'Check again'}
              </Button>
            ) : (
              <Button onClick={() => void runImport()} disabled={busy || !counts?.new}>
                {working ? `${working}…${progress}` : `Import ${formatNumber(counts?.new ?? 0)}`}
              </Button>
            )}
          </>
        }
      >
        {step === 0 && (
          <div className="flex flex-col gap-3">
            {fileName ? (
              <div className="flex items-center gap-3 rounded-card border border-line px-4 py-3">
                <span className="flex size-10 items-center justify-center rounded-control bg-fin-tint text-fin">
                  <FileSpreadsheet className="size-5" aria-hidden />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-semibold text-ink">{fileName}</span>
                  <span className="block text-xs text-ink3">
                    {working
                      ? `${working}…${progress}`
                      : batch?.status === 'failed'
                        ? 'Couldn’t read this file'
                        : `${formatNumber(counts?.total ?? 0)} rows · ${columns.length} columns`}
                  </span>
                </span>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label="Remove file"
                  disabled={busy}
                  onClick={() => {
                    setFileName(null)
                    setBatch(null)
                    setError(null)
                  }}
                >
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
                    void pickFile(e.target.files?.[0])
                    e.target.value = ''
                  }}
                />
              </label>
            )}
            {error && <p className="text-xs font-medium text-bad">{error}</p>}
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
            {last && (
              <p className="text-xs text-ink3">
                Last import: {last.fileName} · {formatNumber(last.created?.[kind] ?? 0)} {def.noun.many}.{' '}
                {!last.undo ? null : last.undo.allowed ? (
                  <button type="button" className="rounded-sm font-semibold text-role hover:underline" onClick={() => setConfirmUndo(true)}>
                    Undo it
                  </button>
                ) : (
                  <span>It can’t be undone: {last.undo.reasons.join(' ')}</span>
                )}
              </p>
            )}
          </div>
        )}

        {step === 1 && (
          <div className="flex flex-col gap-3">
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left text-xs text-ink3">
                  <th scope="col" className="py-2 font-semibold">School OS field</th>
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
                        <Select
                          value={typeof column === 'number' ? String(column) : SKIP}
                          onValueChange={(v) => setMapping((m) => ({ ...m, [f.key]: v === SKIP ? null : Number(v) }))}
                        >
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
            {error && <p className="text-xs font-medium text-bad">{error}</p>}
          </div>
        )}

        {step === 2 && (
          <div className="flex flex-col gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <StatusPill variant="good">{formatNumber(counts?.new ?? 0)} valid</StatusPill>
              {(counts?.existing ?? 0) > 0 && <StatusPill variant="neutral">{formatNumber(counts!.existing)} already on School OS</StatusPill>}
              {(counts?.errors ?? 0) > 0 && <StatusPill variant="bad">{formatNumber(counts!.errors)} need fixing</StatusPill>}
              {(counts?.errors ?? 0) > 0 && (
                <button type="button" className="rounded-sm text-sm font-semibold text-role hover:underline" onClick={() => void downloadReport()}>
                  Download report
                </button>
              )}
              <Label className="ml-auto flex cursor-pointer items-center gap-2 text-sm font-normal text-ink2">
                <Switch
                  checked={errorsOnly}
                  onCheckedChange={(on) => {
                    setErrorsOnly(on)
                    if (batch) void loadRows(batch.id, on).catch((e: unknown) => setError(actionErrorMessage(e)))
                  }}
                />
                Show only rows that need fixing
              </Label>
            </div>
            {error && <p className="text-xs font-medium text-bad">{error}</p>}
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
                        {r.status === 'existing' && <span className="mt-0.5 block text-xs text-ink3">Already on School OS: left as it is.</span>}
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
        open={confirmUndo}
        onOpenChange={setConfirmUndo}
        title="Undo the last import?"
        description={last ? `This removes the ${formatNumber(last.created?.[kind] ?? 0)} ${def.noun.many} added from ${last.fileName}.` : undefined}
        confirmLabel="Undo import"
        tone="destructive"
        onConfirm={() => last && void undo(last)}
      />
    </>
  )
}
