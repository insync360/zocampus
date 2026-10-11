import { useEffect, useState } from 'react'
import { PlayCircle } from 'lucide-react'
import {
  RETENTION_MONTHS_RANGE,
  type RetentionRule,
  type RetentionRunResult,
  type RetentionSchedule,
} from '@shared/privacy'
import { formatNumber } from '@/lib/format'
import { privacyApi } from '@/lib/privacyApi'
import { newIdempotencyKey } from '@/lib/api'
import { ConfirmDialog, EmptyState, Skeleton, StatusPill, toast } from '@/components/app'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Panel } from '../shared'
import { dateOnly, day, message, useLoad } from './privacyUi'

const CATEGORY_LABEL: Record<string, string> = {
  former_students: 'Students who have left',
  notifications: 'In-app notifications',
  import_files: 'Import spreadsheets',
}

function RunTable({ run }: { run: RetentionRunResult }) {
  return run.categories.length === 0 && run.expiredExports === 0 ? (
    <p className="text-sm text-ink2">Nothing: no period is set, so everything is kept.</p>
  ) : (
    <table className="w-full text-left text-sm">
      <thead className="text-xs text-ink3">
        <tr className="border-b border-line">
          <th className="py-1.5 pr-3 font-semibold">Category</th>
          <th className="py-1.5 pr-3 font-semibold">Older than</th>
          <th className="py-1.5 pr-3 text-right font-semibold">Items</th>
          <th className="py-1.5 text-right font-semibold">Records</th>
        </tr>
      </thead>
      <tbody>
        {run.categories.map((c) => (
          <tr key={c.category} className="border-b border-line">
            <td className="py-1.5 pr-3 text-ink">
              {CATEGORY_LABEL[c.category] ?? c.category}
              {c.awaitingSecond && <span className="block text-xs text-ink3">Not until a second approver confirms the period</span>}
              {c.failed ? <span className="block text-xs text-ink3">{c.failed} could not be finished; tried again the next night</span> : null}
            </td>
            <td className="py-1.5 pr-3 text-ink2">
              {dateOnly(c.cutoff)} ({c.months} months)
            </td>
            <td className="py-1.5 pr-3 text-right tabular-nums">{formatNumber(c.items)}</td>
            <td className="py-1.5 text-right tabular-nums">{formatNumber(c.records)}</td>
          </tr>
        ))}
        <tr>
          <td className="py-1.5 pr-3 text-ink">Export files past their 7 days</td>
          <td className="py-1.5 pr-3 text-ink2">—</td>
          <td className="py-1.5 pr-3 text-right tabular-nums">{formatNumber(run.expiredExports)}</td>
          <td className="py-1.5 text-right tabular-nums">—</td>
        </tr>
      </tbody>
    </table>
  )
}

/**
 * The retention schedule: every category of record, where it lives, how long it is kept and why. A period can be set
 * only where School OS can delete (three categories); everything else is kept and says so. "Dry run" counts what
 * tonight's job would delete without deleting anything.
 */
export function RetentionPanel() {
  const { data, error, reload, set } = useLoad<RetentionSchedule>(privacyApi.retention)
  const [months, setMonths] = useState<Record<string, string>>({})
  const [notes, setNotes] = useState<Record<string, string>>({})
  const [tried, setTried] = useState(false)
  const [busy, setBusy] = useState(false)
  const [preview, setPreview] = useState<RetentionRunResult | null>(null)
  const [previewing, setPreviewing] = useState(false)
  const [confirming, setConfirming] = useState<RetentionRule | null>(null)

  useEffect(() => {
    if (!data) return
    setMonths(Object.fromEntries(data.rules.filter((r) => r.auto).map((r) => [r.category, r.months === null ? '' : String(r.months)])))
    setNotes(Object.fromEntries(data.rules.filter((r) => r.auto).map((r) => [r.category, r.schoolNote ?? ''])))
  }, [data])

  if (error && !data) return <EmptyState title="The schedule could not be loaded" description={error} action={{ label: 'Try again', onClick: reload }} />
  if (!data) return <Skeleton className="h-96 w-full" />

  const problem = (rule: RetentionRule) => {
    const raw = (months[rule.category] ?? '').trim()
    if (!raw) return ''
    const n = Number(raw)
    return Number.isInteger(n) && n >= RETENTION_MONTHS_RANGE.min && n <= RETENTION_MONTHS_RANGE.max
      ? ''
      : `Enter whole months from ${RETENTION_MONTHS_RANGE.min} to ${RETENTION_MONTHS_RANGE.max}, or leave it empty to keep.`
  }
  const editable = data.rules.filter((r) => r.auto)

  const save = async () => {
    setTried(true)
    if (editable.some(problem)) return
    setBusy(true)
    try {
      const saved = await privacyApi.saveRetention(
        editable.map((r) => ({
          category: r.category,
          months: (months[r.category] ?? '').trim() ? Number(months[r.category]) : null,
          note: (notes[r.category] ?? '').trim() || null,
        })),
      )
      set(saved)
      setPreview(null)
      toast.success('Retention schedule saved')
    } catch (e) {
      toast.error(message(e, 'The schedule could not be saved. Try again.'))
    } finally {
      setBusy(false)
    }
  }

  const dryRun = async () => {
    setPreviewing(true)
    try {
      setPreview(await privacyApi.retentionPreview())
    } catch (e) {
      toast.error(message(e, 'The dry run could not be done. Try again.'))
    } finally {
      setPreviewing(false)
    }
  }

  return (
    <div className="space-y-5">
      <Panel
        title="Retention schedule"
        description="Everything is kept until you set a period. A period is a decision for the school and its lawyer: School OS does not know how long the law says a school must keep each record, so it suggests none."
      >
        <div className="overflow-x-auto">
          <table className="w-full min-w-[820px] text-left text-sm">
            <thead className="text-xs text-ink3">
              <tr className="border-b border-line">
                <th className="py-2 pr-3 font-semibold">Category</th>
                <th className="py-2 pr-3 font-semibold">Where it is</th>
                <th className="py-2 pr-3 font-semibold">Kept for</th>
                <th className="py-2 font-semibold">Why</th>
              </tr>
            </thead>
            <tbody>
              {data.rules.map((rule) => (
                <tr key={rule.category} className="border-b border-line align-top">
                  <td className="py-3 pr-3 font-semibold text-ink">{rule.label}</td>
                  <td className="max-w-64 py-3 pr-3 text-ink2">{rule.where}</td>
                  <td className="py-3 pr-3">
                    {rule.auto ? (
                      <div className="flex flex-col gap-1">
                        <span className="flex items-center gap-2">
                          <Input
                            aria-label={`Months to keep: ${rule.label}`}
                            inputMode="numeric"
                            placeholder="Kept"
                            className="w-24"
                            value={months[rule.category] ?? ''}
                            onChange={(e) => setMonths((m) => ({ ...m, [rule.category]: e.target.value }))}
                            aria-invalid={tried && Boolean(problem(rule))}
                          />
                          <span className="text-xs text-ink3">months {rule.counts}</span>
                        </span>
                        {tried && problem(rule) && <span className="text-xs font-medium text-bad">{problem(rule)}</span>}
                        {rule.awaitingSecond && (
                          <>
                            <StatusPill size="sm" variant="warn">
                              Waiting for a second approver
                            </StatusPill>
                            <span className="text-xs text-ink2">
                              Nothing is deleted until another admin or the principal confirms {rule.months} months. The person who
                              set the period can’t confirm it.
                            </span>
                            <Button size="sm" variant="outline" className="self-start" onClick={() => setConfirming(rule)}>
                              Confirm this period
                            </Button>
                          </>
                        )}
                        {rule.confirmedByName && rule.confirmedAt && (
                          <span className="text-xs text-ink3">
                            Confirmed by {rule.confirmedByName} on {day(rule.confirmedAt)}
                          </span>
                        )}
                        {(months[rule.category] ?? '').trim() === '' && (
                          <StatusPill size="sm" variant="neutral">
                            Kept: no period set
                          </StatusPill>
                        )}
                      </div>
                    ) : (
                      <StatusPill size="sm" variant="neutral">
                        {rule.category === 'exports' ? '7 days' : 'Kept'}
                      </StatusPill>
                    )}
                  </td>
                  <td className="py-3 text-ink2">
                    <p>{rule.basis}</p>
                    {rule.auto && (
                      <Input
                        aria-label={`The school’s reason for the period: ${rule.label}`}
                        placeholder="The school’s reason for this period (optional)"
                        className="mt-2"
                        maxLength={500}
                        value={notes[rule.category] ?? ''}
                        onChange={(e) => setNotes((n) => ({ ...n, [rule.category]: e.target.value }))}
                      />
                    )}
                    {rule.updatedByName && rule.updatedAt && (
                      <p className="mt-1 text-xs text-ink3">
                        Set by {rule.updatedByName} on {day(rule.updatedAt)}
                      </p>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="mt-4 flex flex-wrap gap-2">
          <Button onClick={save} disabled={busy}>
            Save retention schedule
          </Button>
          <Button variant="outline" onClick={dryRun} disabled={previewing}>
            <PlayCircle />
            Dry run
          </Button>
        </div>
      </Panel>

      {preview && (
        <Panel title="Dry run: what tonight’s job would delete" description="Nothing was deleted. The job runs every night at 2:30 AM and deletes only what a period above covers; fee, exam and payroll records and the audit log are never touched.">
          <RunTable run={preview} />
        </Panel>
      )}

      <ConfirmDialog
        open={confirming !== null}
        onOpenChange={(open) => !open && setConfirming(null)}
        title={`Confirm ${confirming?.months ?? ''} months for “${confirming?.label ?? ''}”?`}
        description="From tonight, the records of students who left longer ago than this are deleted for good: health record, documents, attendance, messages and the rest. Fee and exam records stay. Run the dry run first to see how many students this covers."
        confirmLabel="Confirm this period"
        tone="destructive"
        onConfirm={async () => {
          const rule = confirming
          setConfirming(null)
          if (!rule || rule.months === null) return
          try {
            set(await privacyApi.confirmRetention({ category: rule.category, months: rule.months }, newIdempotencyKey()))
            setPreview(null)
            toast.success('Period confirmed')
          } catch (e) {
            toast.error(message(e, 'The period could not be confirmed. Try again.'))
          }
        }}
      />

      <Panel title="Last nightly run" description={data.lastRun ? `Ran on ${day(data.lastRun.ranAt)}.` : 'The job has not run for this school yet.'}>
        {data.lastRun ? <RunTable run={data.lastRun} /> : <p className="text-sm text-ink2">It runs every night at 2:30 AM.</p>}
      </Panel>
    </div>
  )
}
