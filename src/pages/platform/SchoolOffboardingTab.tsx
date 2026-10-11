import { useCallback, useEffect, useState } from 'react'
import { CircleAlert, CircleCheck, Download, FileArchive, ListChecks, Trash2 } from 'lucide-react'
import type { DeletionCertificate, OffboardingCounts, OffboardingView } from '@shared/privacy'
import { ApiError, newIdempotencyKey } from '@/lib/api'
import { formatNumber } from '@/lib/format'
import { offboardingApi } from '@/lib/privacyApi'
import { openFetchedLink } from '@/data/openLink'
import { Dialog, EmptyState, SectionCard, Skeleton, StatusPill, toast } from '@/components/app'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { formatDay, formatInstant } from './platformUi'

const message = (e: unknown, fallback: string) => (e instanceof ApiError ? e.message : fallback)
const megabytes = (bytes: number) => `${(Math.max(bytes, 1024) / (1024 * 1024)).toFixed(bytes < 104_858 ? 2 : 1)} MB`

/** A step's state in words and an icon (never colour alone). */
function StepState({ done, text }: { done: boolean; text: string }) {
  return (
    <span className="flex items-center gap-1.5 text-sm text-ink2">
      {done ? <CircleCheck className="size-4 text-good" aria-label="Done" /> : <CircleAlert className="size-4 text-warn" aria-label="Not yet" />}
      {text}
    </span>
  )
}

function CountsTable({ counts }: { counts: OffboardingCounts }) {
  const rows = Object.entries(counts.tables).sort(([a], [b]) => a.localeCompare(b))
  return (
    <div className="space-y-3 text-sm">
      <p className="text-ink">
        <span className="font-bold tabular-nums">{formatNumber(counts.rows)}</span> rows in{' '}
        <span className="font-bold tabular-nums">{formatNumber(rows.length)}</span> tables,{' '}
        <span className="font-bold tabular-nums">{formatNumber(counts.files)}</span> files and{' '}
        <span className="font-bold tabular-nums">{formatNumber(counts.accounts)}</span> sign-in accounts that belong to no other school.
      </p>
      <div className="max-h-72 overflow-y-auto rounded-control border border-line">
        <table className="w-full text-left text-sm">
          <thead className="sticky top-0 bg-paper text-xs text-ink3">
            <tr className="border-b border-line">
              <th className="px-3 py-1.5 font-semibold">Table</th>
              <th className="px-3 py-1.5 text-right font-semibold">Rows</th>
            </tr>
          </thead>
          <tbody>
            {rows.map(([table, n]) => (
              <tr key={table} className="border-b border-line last:border-b-0">
                <td className="px-3 py-1 font-mono text-xs text-ink">{table}</td>
                <td className="px-3 py-1 text-right tabular-nums">{formatNumber(n)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}

function Certificate({ certificate }: { certificate: DeletionCertificate }) {
  return (
    <div className="space-y-4 text-sm">
      <dl className="grid grid-cols-2 gap-x-4 gap-y-2 lg:grid-cols-4">
        <div>
          <dt className="text-xs text-ink3">Certificate</dt>
          <dd className="font-mono font-bold text-ink">{certificate.number}</dd>
        </div>
        <div>
          <dt className="text-xs text-ink3">School</dt>
          <dd className="text-ink">
            {certificate.school.name} ({certificate.school.subdomain})
          </dd>
        </div>
        <div>
          <dt className="text-xs text-ink3">Agreed date</dt>
          <dd className="text-ink">{formatDay(certificate.agreedDeleteOn)}</dd>
        </div>
        <div>
          <dt className="text-xs text-ink3">Deleted</dt>
          <dd className="text-ink">
            {formatInstant(certificate.deletedAt)} by {certificate.deletedBy}
          </dd>
        </div>
      </dl>
      <div>
        <h4 className="font-bold text-ink">Deleted</h4>
        <CountsTable counts={certificate.counts} />
      </div>
      <div>
        <h4 className="font-bold text-ink">Kept, and why</h4>
        <ul className="mt-1 space-y-1.5">
          {certificate.kept.map((k) => (
            <li key={k.table} className="text-ink2">
              <span className="font-semibold text-ink">{k.label}</span> ({formatNumber(k.rows)}): {k.why}
            </li>
          ))}
        </ul>
      </div>
      <p className="text-ink2">{certificate.backups}</p>
      <p className="text-xs break-all text-ink3">
        SHA-256 of the certificate as recorded: <span className="font-mono">{certificate.digest}</span>
      </p>
      <Button variant="outline" size="sm" onClick={() => window.print()}>
        Print this certificate
      </Button>
    </div>
  )
}

/**
 * /platform/schools/:id → Offboarding (Prompt 35; PRD CMP-3). The owner's four steps once a school is Offboarded:
 * export its data and hand it over, record the deletion date agreed with the school, dry-run the deletion, and
 * delete (typed confirmation), which writes the certificate. Support reads; only an owner acts.
 */
export function SchoolOffboardingTab({ schoolId, canEdit }: { schoolId: string; canEdit: boolean }) {
  const [view, setView] = useState<OffboardingView | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [deleteOn, setDeleteOn] = useState('')
  const [note, setNote] = useState('')
  const [tried, setTried] = useState(false)
  const [dry, setDry] = useState<(OffboardingCounts & { at: string }) | null>(null)
  const [confirming, setConfirming] = useState(false)
  const [typed, setTyped] = useState('')
  const [deleteKey, setDeleteKey] = useState(() => newIdempotencyKey())

  const load = useCallback(() => {
    offboardingApi
      .view(schoolId)
      .then((v) => {
        setView(v)
        setError(null)
        setDeleteOn((current) => current || v.deleteOn || '')
        setNote((current) => current || v.agreedNote || '')
      })
      .catch((e: unknown) => setError(message(e, 'The offboarding steps could not be loaded.')))
  }, [schoolId])
  useEffect(load, [load])

  // While the export is being prepared or the deletion runs, look again every few seconds.
  const running = view?.export.status === 'running' || view?.deletion.status === 'running'
  useEffect(() => {
    if (!running) return
    const timer = window.setInterval(load, 4_000)
    return () => window.clearInterval(timer)
  }, [running, load])

  if (error && !view) return <EmptyState title="The offboarding steps could not be loaded" description={error} action={{ label: 'Try again', onClick: load }} />
  if (!view) return <Skeleton className="h-96 w-full" />

  const act = async (work: () => Promise<unknown>, done: string) => {
    setBusy(true)
    try {
      await work()
      toast.success(done)
      load()
    } catch (e) {
      toast.error(message(e, 'That could not be done. Try again.'))
    } finally {
      setBusy(false)
    }
  }

  const shownDry = dry ?? view.dryRun
  const blocked = view.blockers.length > 0
  const deleted = view.certificate !== null
  const scheduleProblems = {
    date: !deleteOn ? 'Choose the date agreed with the school.' : deleteOn < view.today ? 'The date can’t be in the past.' : '',
    note: note.trim() ? '' : 'Record how the school agreed to this date (who, when, how).',
  }

  return (
    <div className="space-y-6">
      {view.school.isDemo ? (
        <EmptyState icon={ListChecks} title="The demo school is never offboarded" description="It is a permanent tenant. Reset it from its Demo tab instead." />
      ) : (
        <>
          {blocked && !deleted && (
            <div className="rounded-card border border-line bg-paper p-4">
              <p className="text-sm font-bold text-ink">These steps start once the school is Offboarded</p>
              <ul className="mt-1 list-disc space-y-1 pl-5 text-sm text-ink2">
                {view.blockers.map((b) => (
                  <li key={b}>{b}</li>
                ))}
              </ul>
              <p className="mt-2 text-sm text-ink2">
                You can still run the dry run below to see what a deletion would remove.
              </p>
            </div>
          )}

          <SectionCard title="1. Export the school’s data" aside={view.export.readyAt ? `Ready ${formatInstant(view.export.readyAt)}` : undefined}>
            <div className="space-y-3 p-4">
              <p className="text-sm text-ink2">
                Every record and file the school has, as zip files of CSV and documents, for the school to keep. A download link
                lasts five minutes and each one is recorded in the platform audit. Never send the file by email.
              </p>
              <StepState
                done={view.export.status === 'ready'}
                text={
                  view.export.status === 'ready'
                    ? 'The export is ready.'
                    : view.export.status === 'running'
                      ? 'The export is being prepared…'
                      : view.export.status === 'failed'
                        ? (view.export.problem ?? 'The export failed.')
                        : 'Not exported yet.'
                }
              />
              {view.export.status === 'ready' && view.status !== 'deleting' && (
                <div className="flex flex-col items-start gap-2">
                  {view.export.parts.map((part, index) => (
                    <Button
                      key={part.name}
                      variant="outline"
                      size="sm"
                      disabled={!canEdit}
                      onClick={() =>
                        openFetchedLink(
                          async () => (await offboardingApi.exportLink(schoolId, index)).url,
                          (e) => toast.error(message(e, 'The download could not start. Try again.')),
                        )
                      }
                    >
                      <Download />
                      Download {part.name} ({megabytes(part.sizeBytes)})
                    </Button>
                  ))}
                </div>
              )}
              {canEdit && !deleted && view.status !== 'deleting' && (
                <Button disabled={busy || blocked || view.export.status === 'running'} onClick={() => void act(() => offboardingApi.startExport(schoolId), 'Export started')}>
                  <FileArchive />
                  {view.export.status === 'ready' ? 'Prepare the export again' : 'Prepare the export'}
                </Button>
              )}
            </div>
          </SectionCard>

          <SectionCard title="2. The deletion date agreed with the school" aside={view.deleteOn ? formatDay(view.deleteOn) : undefined}>
            <div className="space-y-3 p-4">
              <p className="text-sm text-ink2">
                Deletion can run on this day or later, never before. Record how the school agreed (who, when, how): it is kept
                with the certificate.
              </p>
              <StepState done={Boolean(view.deleteOn)} text={view.deleteOn ? `Agreed: ${formatDay(view.deleteOn)}. ${view.agreedNote ?? ''}` : 'No date recorded yet.'} />
              {canEdit && !deleted && view.status !== 'deleting' && (
                <div className="grid gap-3 lg:grid-cols-[200px_1fr]">
                  <div className="space-y-1.5">
                    <Label htmlFor="offboard-date">Delete on</Label>
                    <Input id="offboard-date" type="date" min={view.today} value={deleteOn} onChange={(e) => setDeleteOn(e.target.value)} aria-invalid={tried && Boolean(scheduleProblems.date)} />
                    {tried && scheduleProblems.date && <p className="text-xs text-bad">{scheduleProblems.date}</p>}
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="offboard-note">How it was agreed</Label>
                    <Textarea id="offboard-note" rows={2} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} aria-invalid={tried && Boolean(scheduleProblems.note)} />
                    {tried && scheduleProblems.note && <p className="text-xs text-bad">{scheduleProblems.note}</p>}
                  </div>
                  <div>
                    <Button
                      variant="outline"
                      disabled={busy || blocked || view.export.status !== 'ready'}
                      onClick={() => {
                        setTried(true)
                        if (scheduleProblems.date || scheduleProblems.note) return
                        void act(() => offboardingApi.schedule(schoolId, { deleteOn, note: note.trim() }), 'Deletion date recorded')
                      }}
                    >
                      Record the agreed date
                    </Button>
                    {view.export.status !== 'ready' && <p className="mt-1 text-xs text-ink3">Prepare the export first.</p>}
                  </div>
                </div>
              )}
            </div>
          </SectionCard>

          <SectionCard title="3. Dry run: what a deletion would remove" aside={shownDry ? `Counted ${formatInstant(shownDry.at)}` : undefined}>
            <div className="space-y-3 p-4">
              <p className="text-sm text-ink2">Counts only. Nothing is changed.</p>
              {shownDry ? <CountsTable counts={shownDry} /> : <StepState done={false} text="No dry run yet." />}
              {!deleted && (
                <Button
                  variant="outline"
                  disabled={busy}
                  onClick={async () => {
                    setBusy(true)
                    try {
                      setDry(await offboardingApi.dryRun(schoolId))
                      toast.success('Dry run done')
                    } catch (e) {
                      toast.error(message(e, 'The dry run could not be done. Try again.'))
                    } finally {
                      setBusy(false)
                    }
                  }}
                >
                  <ListChecks />
                  Run the dry run
                </Button>
              )}
              <div>
                <h4 className="text-sm font-bold text-ink">Always kept by the platform, and why</h4>
                <ul className="mt-1 space-y-1 text-sm text-ink2">
                  {view.kept.map((k) => (
                    <li key={k.table}>
                      <span className="font-semibold text-ink">{k.label}</span>
                      {shownDry?.kept[k.table] !== undefined ? ` (${formatNumber(shownDry.kept[k.table]!)})` : ''}: {k.why}
                    </li>
                  ))}
                </ul>
              </div>
            </div>
          </SectionCard>

          <SectionCard title="4. Delete the school’s data" aside={deleted ? <StatusPill variant="neutral">Deleted</StatusPill> : undefined}>
            <div className="space-y-3 p-4">
              {deleted ? (
                <Certificate certificate={view.certificate!} />
              ) : (
                <>
                  <p className="text-sm text-ink2">
                    Removes the school’s files, then every row it has, and writes a certificate of deletion. It can’t be undone, and
                    it can’t run before the agreed date.
                  </p>
                  {view.deletion.status === 'running' && (
                    <StepState done={false} text="The deletion is running. This can take several minutes; you can leave this page." />
                  )}
                  {view.deletion.status === 'failed' && (
                    <div className="rounded-control border border-line bg-paper2 p-3 text-sm text-ink">
                      <p className="flex items-center gap-1.5 font-bold">
                        <CircleAlert className="size-4 text-bad" aria-hidden />
                        The deletion stopped
                      </p>
                      <p className="mt-1 text-ink2">{view.deletion.problem}</p>
                      <p className="mt-1 text-ink2">
                        {view.status === 'deleting'
                          ? 'Files already removed stay removed; records are removed all together or not at all. Run it again to carry on.'
                          : 'Nothing was removed. The export is still there to download.'}
                      </p>
                    </div>
                  )}
                  {view.whyNotDelete.length > 0 && view.deletion.status !== 'running' && (
                    <ul className="list-disc space-y-1 pl-5 text-sm text-ink2">
                      {view.whyNotDelete.map((why) => (
                        <li key={why}>{why}</li>
                      ))}
                    </ul>
                  )}
                  {canEdit && (
                    <Button variant="destructive" disabled={busy || !view.canDelete} onClick={() => setConfirming(true)}>
                      <Trash2 />
                      Delete this school’s data
                    </Button>
                  )}
                  {!canEdit && <p className="text-sm text-ink3">Only a platform owner can export, schedule or delete.</p>}
                </>
              )}
            </div>
          </SectionCard>
        </>
      )}

      <Dialog
        open={confirming}
        onOpenChange={(open) => !open && setConfirming(false)}
        title={`Delete ${view.school.name}’s data?`}
        description="Its files and every record it has are removed for good. The export is the only copy the school keeps. Tax invoices, usage counts and the audit logs stay with the platform."
        footer={
          <>
            <Button variant="outline" onClick={() => setConfirming(false)}>
              Cancel
            </Button>
            <Button
              variant="destructive"
              disabled={busy || typed.trim().toLowerCase() !== view.school.subdomain}
              onClick={async () => {
                setBusy(true)
                try {
                  setView(await offboardingApi.deleteData(schoolId, typed.trim(), deleteKey))
                  toast.success('Deletion started', { description: 'This page shows the certificate when it is done.' })
                  setConfirming(false)
                  setTyped('')
                  setDeleteKey(newIdempotencyKey())
                } catch (e) {
                  toast.error(message(e, 'The deletion could not be started. Nothing was deleted.'))
                } finally {
                  setBusy(false)
                }
              }}
            >
              Delete this school’s data
            </Button>
          </>
        }
      >
        <div className="space-y-1.5">
          <Label htmlFor="offboard-confirm">
            Type <span className="font-mono font-bold">{view.school.subdomain}</span> to confirm
          </Label>
          <Input id="offboard-confirm" autoComplete="off" value={typed} onChange={(e) => setTyped(e.target.value)} />
        </div>
      </Dialog>
    </div>
  )
}
