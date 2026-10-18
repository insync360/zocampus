import { useEffect, useState } from 'react'
import { Download, FileArchive, Search } from 'lucide-react'
import { EXPORT_KEEP_DAYS, EXPORT_LINK_MINUTES, type SchoolExport, type StudentConsentRow } from '@shared/privacy'
import { newIdempotencyKey } from '@/lib/api'
import { privacyApi } from '@/lib/privacyApi'
import { openFetchedLink } from '@/data/openLink'
import { ConfirmDialog, EmptyState, Skeleton, StatusPill, toast } from '@/components/app'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Panel } from '../shared'
import { day, megabytes, message, useLoad } from './privacyUi'

const STATUS: Record<SchoolExport['status'], { label: string; variant: 'good' | 'warn' | 'bad' | 'neutral' }> = {
  queued: { label: 'Waiting to start', variant: 'warn' },
  running: { label: 'Being prepared', variant: 'warn' },
  ready: { label: 'Ready', variant: 'good' },
  failed: { label: 'Failed', variant: 'bad' },
  expired: { label: 'Removed after 7 days', variant: 'neutral' },
}

/** Finds a student by name or admission number (the consents list is the school's student search here). */
function StudentPicker({ onPick }: { onPick: (row: StudentConsentRow) => void }) {
  const [q, setQ] = useState('')
  const [rows, setRows] = useState<StudentConsentRow[]>([])
  useEffect(() => {
    if (q.trim().length < 2) {
      setRows([])
      return
    }
    let current = true
    const timer = window.setTimeout(() => {
      privacyApi
        .consents({ q: q.trim(), pageSize: 6, includeLeft: 'true' })
        .then((r) => current && setRows(r.rows))
        .catch(() => current && setRows([]))
    }, 250)
    return () => {
      current = false
      window.clearTimeout(timer)
    }
  }, [q])
  return (
    <div>
      <div className="relative">
        <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-ink3" aria-hidden />
        <Input
          aria-label="Find a student by name or admission number"
          placeholder="Find a student by name or admission number"
          className="pl-9"
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
      </div>
      {rows.length > 0 && (
        <ul className="mt-2 divide-y divide-line rounded-control border border-line">
          {rows.map((row) => (
            <li key={row.studentId} className="flex items-center justify-between gap-3 px-3 py-2">
              <span className="min-w-0 text-sm">
                <span className="font-semibold text-ink">{row.name}</span>{' '}
                <span className="text-xs text-ink3">
                  {row.admissionNo}
                  {row.section ? ` · ${row.section}` : ''}
                </span>
              </span>
              <Button size="sm" variant="outline" onClick={() => onPick(row)}>
                Export this student’s data
              </Button>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

/**
 * Data exports for the school (CMP-3): one student's file, or everything the school has, as zip files of CSV and
 * documents. Prepared in the background, downloaded through a five-minute link (each link is in the audit log), and
 * removed after seven days.
 */
export function ExportsPanel() {
  const { data, error, reload } = useLoad<{ exports: SchoolExport[] }>(privacyApi.exports)
  const [confirming, setConfirming] = useState(false)
  const [busy, setBusy] = useState(false)

  const waiting = (data?.exports ?? []).some((e) => e.status === 'queued' || e.status === 'running')
  useEffect(() => {
    if (!waiting) return
    const timer = window.setInterval(reload, 5_000)
    return () => window.clearInterval(timer)
  }, [waiting, reload])

  const start = async (body: { scope: 'school' } | { scope: 'student'; studentId: string }) => {
    setBusy(true)
    try {
      await privacyApi.startExport(body, newIdempotencyKey())
      toast.success('Export started', { description: 'It appears below when it is ready.' })
      reload()
    } catch (e) {
      toast.error(message(e, 'The export could not be started. Try again.'))
    } finally {
      setBusy(false)
      setConfirming(false)
    }
  }

  return (
    <div className="space-y-5">
      <div className="grid gap-5 lg:grid-cols-2">
        <Panel title="One student" description="The student’s record as the family may be given it: no other student, no staff details, no office notes.">
          <StudentPicker onPick={(row) => void start({ scope: 'student', studentId: row.studentId })} />
        </Panel>
        <Panel
          title="The whole school"
          description="Every record and file the school has, one CSV per table. It includes pay and fee records, so only someone who may see both can take it."
        >
          <Button onClick={() => setConfirming(true)} disabled={busy}>
            <FileArchive />
            Export all school data
          </Button>
        </Panel>
      </div>

      <Panel
        title="Exports"
        description={`A download link lasts ${EXPORT_LINK_MINUTES} minutes and is recorded in the audit log. Files are removed ${EXPORT_KEEP_DAYS} days after they are prepared.`}
      >
        {error && !data ? (
          <EmptyState compact title="The exports could not be loaded" description={error} action={{ label: 'Try again', onClick: reload }} />
        ) : !data ? (
          <Skeleton className="h-24 w-full" />
        ) : data.exports.length === 0 ? (
          <EmptyState compact icon={FileArchive} title="No export yet" description="Start one above: a student’s file, or all school data." />
        ) : (
          <ul className="divide-y divide-line">
            {data.exports.map((e) => (
              <li key={e.id} className="flex flex-wrap items-start justify-between gap-3 py-3">
                <div className="min-w-0">
                  <p className="text-sm font-semibold text-ink">{e.scope === 'school' ? 'All school data' : `Student: ${e.student?.name ?? 'removed'}`}</p>
                  <p className="text-xs text-ink3">
                    Asked for by {e.requestedByName} on {day(e.requestedAt)}
                    {e.expiresAt && e.status === 'ready' ? ` · available until ${day(e.expiresAt)}` : ''}
                  </p>
                  {e.problem && <p className="mt-1 text-xs text-ink2">{e.problem}</p>}
                </div>
                <div className="flex flex-col items-end gap-2">
                  <StatusPill size="sm" variant={STATUS[e.status].variant}>
                    {STATUS[e.status].label}
                  </StatusPill>
                  {e.status === 'ready' &&
                    e.parts.map((part, index) => (
                      <Button
                        key={part.name}
                        size="sm"
                        variant="outline"
                        onClick={() =>
                          openFetchedLink(
                            async () => (await privacyApi.exportLink(e.id, index)).url,
                            (err) => toast.error(message(err, 'The download could not start. Try again.')),
                          )
                        }
                      >
                        <Download />
                        Download {part.name} ({megabytes(part.sizeBytes)})
                      </Button>
                    ))}
                </div>
              </li>
            ))}
          </ul>
        )}
      </Panel>

      <ConfirmDialog
        open={confirming}
        onOpenChange={setConfirming}
        title="Export all school data?"
        description="The file holds personal data of every student, parent and staff member, including pay and fee records. Keep it somewhere safe, and delete your copy when you no longer need it."
        confirmLabel="Export all school data"
        onConfirm={() => void start({ scope: 'school' })}
      />
    </div>
  )
}
