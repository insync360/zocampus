import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import {
  BILLING_STATUS_LABEL,
  formatBp,
  formatBytes,
  formatPaise,
  MARGIN_BAND_LABEL,
  REVENUE_SOURCE_LABEL,
  USAGE_CHANNEL_LABEL,
  USAGE_CHANNELS,
  type UsageSchoolDetail,
  type UsageSchoolRow,
} from '@shared/usage'
import { formatMonthYear, formatNumber } from '@/lib/format'
import { ApiError } from '@/lib/api'
import { platformApi } from '@/lib/platformApi'
import { SidePanel, Skeleton } from '@/components/app'
import { formatDay } from './platformUi'

const th = 'px-3 py-2 text-left text-xs font-semibold text-ink3'
const thRight = `${th} text-right`
const td = 'px-3 py-2 text-sm text-ink'
const tdRight = `${td} text-right tabular-nums whitespace-nowrap`

/**
 * One school's month (Prompt 31): how the row's figures are made up, by channel and day by day, next to the sums of
 * the school's own message log, so every figure can be traced to its source.
 */
export function UsageSchoolPanel({ row, month, onClose }: { row: UsageSchoolRow; month: string; onClose: () => void }) {
  const [detail, setDetail] = useState<UsageSchoolDetail | null>(null)
  const [error, setError] = useState<string>()
  useEffect(() => {
    let live = true
    setDetail(null)
    setError(undefined)
    platformApi
      .usageSchool(row.schoolId, month)
      .then((d) => live && setDetail(d))
      .catch((e: unknown) => live && setError(e instanceof ApiError ? e.message : 'Could not load the school’s usage.'))
    return () => {
      live = false
    }
  }, [row.schoolId, month])
  const monthLabel = formatMonthYear(month, 'en')

  return (
    <SidePanel open onOpenChange={(o) => !o && onClose()} size="wide" title={row.name} description={`Usage and cost · ${monthLabel}`}>
      <div className="space-y-6">
        <dl className="grid grid-cols-2 gap-x-6 gap-y-3 text-sm">
          {(
            [
              ['Billing', BILLING_STATUS_LABEL[row.billing]],
              ['Revenue', formatPaise(row.revenuePaise)],
              ['Revenue is', `${REVENUE_SOURCE_LABEL[row.revenueSource]}${row.invoiceNos.length ? ` (${row.invoiceNos.join(', ')})` : ''}${row.revenueSource !== 'estimate' && row.revenueSource !== 'none' ? `; the estimate was ${formatPaise(row.estimatedRevenuePaise)}` : ''}`],
              ['Subscription', formatPaise(row.subscriptionPaise)],
              ['Billed messaging', `${formatPaise(row.messagingBilledPaise)}${row.billing !== 'billed' && row.messagingBilledPaise > 0 ? ' (not invoiced)' : ''}`],
              ['Messaging cost', formatPaise(row.messagingCostPaise)],
              ['Infrastructure share', formatPaise(row.infraSharePaise)],
              ['Cost', formatPaise(row.costPaise)],
              ['Margin', `${formatPaise(row.marginPaise)} · ${formatBp(row.marginBp)} · ${MARGIN_BAND_LABEL[row.band]}`],
              ['Active users this month', row.activeUsers === null ? 'Not recorded' : formatNumber(row.activeUsers)],
              ['Students', row.facts ? formatNumber(row.facts.students) : 'Not recorded'],
              ['Files stored', row.facts ? `${formatBytes(row.facts.storageBytes)} in ${formatNumber(row.facts.storageFiles)} files` : 'Not recorded'],
            ] as const
          ).map(([label, value]) => (
            <div key={label}>
              <dt className="text-xs text-ink3">{label}</dt>
              <dd className="font-semibold text-ink tabular-nums">{value}</dd>
            </div>
          ))}
        </dl>
        <p className="text-xs text-ink3">
          {row.facts
            ? `Students, files and the monthly price are as recorded on ${formatDay(row.facts.day)}, the latest day of the month with them. Files are the recorded sizes of uploaded documents, attachments, import sheets and claim bills (not read from S3). Active users are people with a session seen in the month.`
            : 'No school facts (students, files, price) were recorded in this month, so it has no subscription revenue here and no share of the infrastructure cost by students.'}
        </p>

        {error && <p className="rounded-card bg-paper2 p-3 text-sm text-bad">{error}</p>}
        {!detail && !error && <Skeleton className="h-64 w-full" />}
        {detail && (
          <>
            <section>
              <h3 className="mb-2 text-sm font-bold text-ink">Messages by channel</h3>
              <div className="overflow-x-auto rounded-card ring-1 ring-line">
                <table className="w-full">
                  <thead className="bg-paper2">
                    <tr>
                      <th scope="col" className={th}>Channel</th>
                      <th scope="col" className={thRight}>Messages sent</th>
                      <th scope="col" className={thRight}>Provider cost</th>
                      <th scope="col" className={thRight}>Billed to school</th>
                    </tr>
                  </thead>
                  <tbody>
                    {USAGE_CHANNELS.map((c) => (
                      <tr key={c} className="border-t border-line">
                        <th scope="row" className={`${td} text-left font-medium`}>{USAGE_CHANNEL_LABEL[c]}</th>
                        <td className={tdRight}>{formatNumber(detail.totals.channels[c].messages)}</td>
                        <td className={tdRight}>{formatPaise(detail.totals.channels[c].costPaise)}</td>
                        <td className={tdRight}>{formatPaise(detail.totals.channels[c].billedPaise)}</td>
                      </tr>
                    ))}
                    <tr className="border-t border-line bg-paper2 font-bold">
                      <th scope="row" className={`${td} text-left`}>Recorded total</th>
                      <td className={tdRight}>{formatNumber(USAGE_CHANNELS.reduce((n, c) => n + detail.totals.channels[c].messages, 0))}</td>
                      <td className={tdRight}>{formatPaise(detail.totals.messagingCostPaise)}</td>
                      <td className={tdRight}>{formatPaise(detail.totals.messagingBilledPaise)}</td>
                    </tr>
                    <tr className="border-t border-line">
                      <th scope="row" className={`${td} text-left font-medium`}>Message log now</th>
                      <td className={tdRight} />
                      <td className={tdRight}>{formatPaise(detail.messageLog.costPaise)}</td>
                      <td className={tdRight}>{formatPaise(detail.messageLog.billedPaise)}</td>
                    </tr>
                  </tbody>
                </table>
              </div>
              <p className="mt-2 text-sm text-ink2" data-testid="usage-school-reconciled">
                {detail.reconciled
                  ? 'The recorded totals equal the sums of this school’s message log for the month.'
                  : detail.status === 'closed'
                    ? 'The message log has changed since the month was closed; the closed figures stand.'
                    : 'The message log has messages newer than the last recording: press “Record usage now”.'}{' '}
                <Link to={`/platform/schools/${row.schoolId}?tab=golive`} className="font-semibold text-brand hover:underline">
                  Open the school’s message log
                </Link>
              </p>
            </section>

            <section>
              <h3 className="mb-2 text-sm font-bold text-ink">Day by day</h3>
              {detail.days.length === 0 ? (
                <p className="text-sm text-ink2">Nothing is recorded for this school in {monthLabel}.</p>
              ) : (
                <div className="overflow-x-auto rounded-card ring-1 ring-line">
                  <table className="w-full">
                    <thead className="bg-paper2">
                      <tr>
                        <th scope="col" className={th}>Day</th>
                        <th scope="col" className={thRight}>Messages</th>
                        <th scope="col" className={thRight}>Cost</th>
                        <th scope="col" className={thRight}>Billed</th>
                        <th scope="col" className={thRight}>Students</th>
                        <th scope="col" className={thRight}>Active that day</th>
                      </tr>
                    </thead>
                    <tbody>
                      {detail.days.map((d) => (
                        <tr key={d.day} className="border-t border-line">
                          <th scope="row" className={`${td} text-left font-medium whitespace-nowrap`}>{formatDay(d.day)}</th>
                          <td className={tdRight}>{formatNumber(USAGE_CHANNELS.reduce((n, c) => n + d.channels[c].messages, 0))}</td>
                          <td className={tdRight}>{formatPaise(d.messagingCostPaise)}</td>
                          <td className={tdRight}>{formatPaise(d.messagingBilledPaise)}</td>
                          <td className={tdRight}>{d.facts ? formatNumber(d.facts.students) : '—'}</td>
                          <td className={tdRight}>{d.activeUsersDay === null ? '—' : formatNumber(d.activeUsersDay)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          </>
        )}
      </div>
    </SidePanel>
  )
}
