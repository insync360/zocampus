import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useOutletContext, useSearchParams } from 'react-router-dom'
import { ChartColumn, Lock, RefreshCw } from 'lucide-react'
import {
  BILLING_STATUS_LABEL,
  formatBp,
  formatBytes,
  formatPaise,
  isUsageMonth,
  MARGIN_BAND_LABEL,
  REVENUE_SOURCE_LABEL,
  type MarginBand,
  type UsageReport,
  type UsageSchoolRow,
} from '@shared/usage'
import { formatMonthYear, formatNumber } from '@/lib/format'
import type { StatusKey } from '@/lib/design'
import { ApiError } from '@/lib/api'
import { platformApi } from '@/lib/platformApi'
import { DataTable, Dialog, EmptyState, PageHeader, Skeleton, StatTileLight, StatusPill, toast, type Column } from '@/components/app'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Field } from '@/pages/admin/settings/shared'
import { formatDay, formatInstant } from './platformUi'
import type { PlatformOutletContext } from './PlatformShell'
import { UsageCostsCard } from './UsageCostsCard'
import { UsageSchoolPanel } from './UsageSchoolPanel'

/** The margin's standing, always with its words: the colour only repeats what the label says. */
const BAND_VARIANT: Record<MarginBand, StatusKey> = {
  on_target: 'good',
  below_target: 'warn',
  loss: 'bad',
  not_billed: 'neutral',
}

export function MarginPill({ band, size }: { band: MarginBand; size?: 'sm' | 'md' }) {
  return (
    <StatusPill variant={BAND_VARIANT[band]} size={size}>
      {MARGIN_BAND_LABEL[band]}
    </StatusPill>
  )
}

const money = (paise: number) => <span className="tabular-nums whitespace-nowrap">{formatPaise(paise)}</span>
const count = (n: number | null) =>
  n === null ? <span className="text-ink3">Not recorded</span> : <span className="tabular-nums">{formatNumber(n)}</span>

/**
 * /platform/usage (Prompt 31; BILL-1, BILL-2): what each school used, cost and earned in a month, and the platform's
 * totals (the sums of the rows). `?month=YYYY-MM` picks the month; the API defaults to the current IST month.
 */
export default function UsageCost() {
  const { user } = useOutletContext<PlatformOutletContext>()
  const owner = user.role === 'owner'
  const [params, setParams] = useSearchParams()
  const asked = params.get('month')
  const month = asked && isUsageMonth(asked) ? asked : undefined
  const [data, setData] = useState<UsageReport | null>(null)
  const [error, setError] = useState<string>()
  const [attempt, setAttempt] = useState(0)
  const [recording, setRecording] = useState(false)
  const [closing, setClosing] = useState(false)
  const [open, setOpen] = useState<UsageSchoolRow | null>(null)

  useEffect(() => {
    let live = true
    setData(null)
    setError(undefined)
    platformApi
      .usage(month)
      .then((r) => live && setData(r))
      .catch((e: unknown) => live && setError(e instanceof ApiError ? e.message : 'Could not load usage and cost.'))
    return () => {
      live = false
    }
  }, [month, attempt])

  // A write's answer is for the month it was sent for: if another month has been picked meanwhile, it is dropped
  // rather than shown under the wrong month.
  const shown = useRef<string | undefined>(undefined)
  shown.current = data?.month
  const apply = useCallback((r: UsageReport) => {
    if (shown.current === r.month) setData(r)
  }, [])

  const pick = useCallback(
    (next: string) => {
      const p = new URLSearchParams(params)
      p.set('month', next)
      setParams(p)
    },
    [params, setParams],
  )

  async function record() {
    if (!data) return
    setRecording(true)
    try {
      apply(await platformApi.recordUsage(data.month))
      toast.success('Usage recorded', { description: formatMonthYear(data.month, 'en') })
    } catch (e) {
      toast.error('Usage not recorded', { description: e instanceof ApiError ? e.message : 'Try again.' })
    } finally {
      setRecording(false)
    }
  }

  const columns: Column<UsageSchoolRow>[] = useMemo(
    () => [
      {
        id: 'school',
        header: 'School',
        accessor: (s) => s.name,
        sortable: true,
        cell: (s) => (
          <div className="min-w-0">
            <p className="flex items-center gap-2 font-semibold text-ink">
              <span className="truncate">{s.name}</span>
              {s.isDemo && <span className="rounded-full bg-role-tint px-2 py-0.5 text-[11px] font-bold text-role">Demo</span>}
              {s.isTraining && (
                <span className="rounded-full bg-paper2 px-2 py-0.5 text-[11px] font-bold text-ink2 ring-1 ring-line">Training</span>
              )}
            </p>
            <p className="text-xs text-ink3">{BILLING_STATUS_LABEL[s.billing]}</p>
            {!s.reconciled && <p className="text-xs font-semibold text-warn">Differs from the message log</p>}
          </div>
        ),
      },
      { id: 'students', header: 'Students', align: 'right', accessor: (s) => s.facts?.students ?? -1, sortable: true, cell: (s) => count(s.facts?.students ?? null) },
      { id: 'active', header: 'Active users', align: 'right', accessor: (s) => s.activeUsers ?? -1, sortable: true, cell: (s) => count(s.activeUsers) },
      { id: 'messages', header: 'Messages', align: 'right', accessor: (s) => s.messages, sortable: true, cell: (s) => count(s.messages) },
      {
        id: 'storage',
        header: 'Storage',
        align: 'right',
        accessor: (s) => s.facts?.storageBytes ?? -1,
        sortable: true,
        defaultHidden: true,
        cell: (s) => (s.facts ? <span className="tabular-nums whitespace-nowrap">{formatBytes(s.facts.storageBytes)}</span> : count(null)),
      },
      {
        id: 'revenue',
        header: 'Revenue',
        // Kept on tablets, where the table opens with its key columns only.
        hideable: false,
        align: 'right',
        accessor: (s) => s.revenuePaise,
        sortable: true,
        cell: (s) => (
          <div>
            {money(s.revenuePaise)}
            {s.revenueSource !== 'none' && (
              <>
                <p className="text-xs whitespace-nowrap text-ink3">
                  {formatPaise(s.subscriptionPaise)} subscription + {formatPaise(s.messagingRevenuePaise)} messaging
                </p>
                {/* Prompt 32: whether this is what the invoices charged, or still the estimate. Always in words. */}
                <p className="text-xs font-semibold whitespace-nowrap text-ink2">
                  {REVENUE_SOURCE_LABEL[s.revenueSource]}
                  {s.invoiceNos.length ? `: ${s.invoiceNos.join(', ')}` : ''}
                </p>
              </>
            )}
          </div>
        ),
      },
      { id: 'msgcost', header: 'Messaging cost', align: 'right', accessor: (s) => s.messagingCostPaise, sortable: true, cell: (s) => money(s.messagingCostPaise) },
      {
        id: 'billed',
        header: 'Billed messaging',
        align: 'right',
        accessor: (s) => s.messagingBilledPaise,
        sortable: true,
        cell: (s) => (
          <div>
            {money(s.messagingBilledPaise)}
            {s.billing !== 'billed' && s.messagingBilledPaise > 0 && <p className="text-xs whitespace-nowrap text-ink3">Not invoiced</p>}
          </div>
        ),
      },
      { id: 'infra', header: 'Infrastructure share', align: 'right', accessor: (s) => s.infraSharePaise, sortable: true, cell: (s) => money(s.infraSharePaise) },
      { id: 'margin', header: 'Margin', hideable: false, align: 'right', accessor: (s) => s.marginPaise, sortable: true, cell: (s) => money(s.marginPaise) },
      {
        id: 'marginPct',
        header: 'Margin %',
        hideable: false,
        align: 'right',
        accessor: (s) => s.marginBp ?? -1_000_000,
        sortable: true,
        cell: (s) => (
          <span className="inline-flex items-center justify-end gap-2 whitespace-nowrap">
            <span className="tabular-nums">{formatBp(s.marginBp)}</span>
            <MarginPill band={s.band} size="sm" />
          </span>
        ),
      },
    ],
    [],
  )

  const monthLabel = data ? formatMonthYear(data.month, 'en') : ''
  const differing = data ? data.schools.filter((s) => !s.reconciled).length : 0

  return (
    <>
      <PageHeader
        title="Usage & cost"
        subtitle="What each school used, cost and earned, by month (India time)"
        actions={
          data && (
            <>
              <Select value={data.month} onValueChange={pick}>
                <SelectTrigger className="w-48" aria-label="Month">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {data.months.map((m) => (
                    <SelectItem key={m} value={m}>
                      {formatMonthYear(m, 'en')}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {data.status === 'open' && (
                <Button variant="outline" disabled={recording} onClick={() => void record()}>
                  <RefreshCw aria-hidden />
                  Record usage now
                </Button>
              )}
              {owner && data.status === 'open' && data.monthEnded && (
                <Button onClick={() => setClosing(true)}>
                  <Lock aria-hidden />
                  Close month
                </Button>
              )}
            </>
          )
        }
      />
      {error && (
        <div className="mb-4 flex flex-wrap items-center gap-3 rounded-card bg-paper p-4 text-sm text-bad ring-1 ring-line">
          <span>{error}</span>
          <Button variant="outline" size="sm" onClick={() => setAttempt((n) => n + 1)}>
            Try again
          </Button>
          {asked && (
            <Button variant="outline" size="sm" onClick={() => setParams(new URLSearchParams())}>
              Show this month
            </Button>
          )}
        </div>
      )}
      {!data && !error && <Skeleton className="h-96 w-full" />}
      {data && (
        <div className="space-y-6">
          <p className="rounded-card bg-paper p-4 text-sm text-ink2 ring-1 ring-line" data-testid="usage-status">
            {data.status === 'closed' ? (
              <>
                <strong className="font-semibold text-ink">{monthLabel} is closed.</strong> Closed on{' '}
                {data.closedAt ? formatInstant(data.closedAt) : '—'}
                {data.closedBy ? ` by ${data.closedBy}` : ''}. Its figures no longer change.
              </>
            ) : (
              <>
                <strong className="font-semibold text-ink">{monthLabel} is open.</strong>{' '}
                {data.recordedThrough && data.recordedAt
                  ? `Usage is recorded through ${formatDay(data.recordedThrough)} (last recorded ${formatInstant(data.recordedAt)}). ${
                      data.month === data.months[0]
                        ? 'It is recorded every night at 11:55 PM, and whenever you press “Record usage now”.'
                        : 'A past month is recorded again only when you press “Record usage now”, and one last time when it is closed.'
                    }`
                  : 'No usage has been recorded for it yet.'}
              </>
            )}
          </p>

          <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
            <StatTileLight
              label="Revenue"
              module="fin"
              icon={false}
              value={formatPaise(data.totals.revenuePaise)}
              sub={`Subscriptions ${formatPaise(data.totals.subscriptionPaise)} + billed messaging ${formatPaise(data.totals.messagingRevenuePaise)}`}
            />
            <StatTileLight
              label="Cost"
              module="hr"
              icon={false}
              value={formatPaise(data.totals.costPaise)}
              sub={`Messaging ${formatPaise(data.totals.messagingCostPaise)} + infrastructure ${formatPaise(data.totals.infraSharePaise)}`}
            />
            <StatTileLight
              label="Margin"
              module="rep"
              icon={false}
              value={formatPaise(data.totals.marginPaise)}
              sub="Revenue minus cost, all schools"
            />
            <StatTileLight
              label="Margin %"
              module="rep"
              icon={false}
              value={formatBp(data.totals.marginBp)}
              sub={`${MARGIN_BAND_LABEL[data.totals.band]} · target ${formatBp(data.marginTargetBp)} or more`}
            />
          </div>

          <UsageCostsCard report={data} canEdit={owner} onSaved={apply} />

          <DataTable
            label={`Usage and margin per school, ${monthLabel}`}
            data={data.schools}
            columns={columns}
            getRowId={(s) => s.schoolId}
            onRowClick={setOpen}
            pagination={false}
            mobileCard={(s) => (
              <div className="space-y-2">
                <div>
                  <p className="font-semibold text-ink">{s.name}</p>
                  <p className="text-xs text-ink3">{BILLING_STATUS_LABEL[s.billing]}</p>
                  {!s.reconciled && <p className="text-xs font-semibold text-warn">Differs from the message log</p>}
                </div>
                <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-sm">
                  <dt className="text-xs font-semibold text-ink3">Revenue</dt>
                  <dd className="text-right">{money(s.revenuePaise)}</dd>
                  <dt className="text-xs font-semibold text-ink3">Cost</dt>
                  <dd className="text-right">{money(s.costPaise)}</dd>
                  <dt className="text-xs font-semibold text-ink3">Margin</dt>
                  <dd className="text-right">
                    {money(s.marginPaise)} <span className="tabular-nums">· {formatBp(s.marginBp)}</span>
                  </dd>
                </dl>
                <div className="flex items-center justify-between gap-2">
                  <MarginPill band={s.band} size="sm" />
                  <span className="text-sm font-semibold text-brand">Open details</span>
                </div>
              </div>
            )}
            footerRow={
              data.schools.length
                ? {
                    school: `Platform total (${formatNumber(data.totals.schools)} schools)`,
                    students: <span className="tabular-nums">{formatNumber(data.totals.students)}</span>,
                    messages: <span className="tabular-nums">{formatNumber(data.totals.messages)}</span>,
                    storage: <span className="tabular-nums whitespace-nowrap">{formatBytes(data.totals.storageBytes)}</span>,
                    revenue: money(data.totals.revenuePaise),
                    msgcost: money(data.totals.messagingCostPaise),
                    billed: money(data.totals.messagingBilledPaise),
                    infra: money(data.totals.infraSharePaise),
                    margin: money(data.totals.marginPaise),
                    marginPct: (
                      <span className="inline-flex items-center justify-end gap-2 whitespace-nowrap">
                        <span className="tabular-nums">{formatBp(data.totals.marginBp)}</span>
                        <MarginPill band={data.totals.band} size="sm" />
                      </span>
                    ),
                  }
                : undefined
            }
            emptyState={
              <EmptyState
                icon={ChartColumn}
                title={`No usage recorded for ${monthLabel}`}
                description={
                  data.status === 'open'
                    ? 'Record it now from the message log and each school’s current figures.'
                    : 'This month was closed with no school on it.'
                }
                action={data.status === 'open' ? { label: 'Record usage now', onClick: () => void record() } : undefined}
              />
            }
          />

          <p className="text-sm text-ink2" data-testid="usage-reconciled">
            {data.reconciled ? (
              <>
                <strong className="font-semibold text-ink">Matches the message log.</strong> Every school’s messaging cost and
                billed amount equal the sums of its message log for {monthLabel}. Open a school to see it day by day.
              </>
            ) : data.status === 'closed' ? (
              <>
                {data.loggedAfterClose.schools > 0 && (
                  <>
                    <strong className="font-semibold text-ink">
                      {formatNumber(data.loggedAfterClose.messages)} {data.loggedAfterClose.messages === 1 ? 'message was' : 'messages were'} logged
                      for {formatNumber(data.loggedAfterClose.schools)} {data.loggedAfterClose.schools === 1 ? 'school' : 'schools'} outside the closed
                      figures
                    </strong>{' '}
                    (billed {formatPaise(data.loggedAfterClose.billedPaise)}): they are in no closed month.{' '}
                  </>
                )}
                <strong className="font-semibold text-ink">The message log has changed since this month was closed</strong> for{' '}
                {formatNumber(differing)} {differing === 1 ? 'school' : 'schools'}. The closed figures stand.
              </>
            ) : (
              <>
                <strong className="font-semibold text-ink">
                  {formatNumber(differing)} {differing === 1 ? 'school has' : 'schools have'} messages newer than the last recording.
                </strong>{' '}
                Press “Record usage now” to bring the figures in line with the message log.
              </>
            )}
          </p>
        </div>
      )}

      {data && open && <UsageSchoolPanel row={open} month={data.month} onClose={() => setOpen(null)} />}
      {data && closing && (
        <CloseMonthDialog
          report={data}
          onClose={() => setClosing(false)}
          onClosed={(r) => {
            apply(r)
            setClosing(false)
          }}
        />
      )}
    </>
  )
}

function CloseMonthDialog({ report, onClose, onClosed }: { report: UsageReport; onClose: () => void; onClosed: (r: UsageReport) => void }) {
  const [typed, setTyped] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const label = formatMonthYear(report.month, 'en')
  const [accepted, setAccepted] = useState(false)
  // The warnings the owner is looking at: the server refuses the close if they have changed, and sends the new ones.
  const [warnings, setWarnings] = useState(report.closeWarnings)
  const blocked = report.closeBlockers.length > 0

  async function close() {
    if (typed.trim() !== report.month) {
      setError(`Type ${report.month} to confirm.`)
      return
    }
    if (warnings.length && !accepted) {
      setError('Tick the box above to accept what closing will fix for good.')
      return
    }
    setBusy(true)
    try {
      onClosed(await platformApi.closeUsageMonth(report.month, typed.trim(), accepted ? warnings : []))
      toast.success('Month closed', { description: label })
    } catch (e) {
      const fresh = e instanceof ApiError ? (e.details as { warnings?: unknown } | null)?.warnings : undefined
      if (Array.isArray(fresh) && fresh.every((w) => typeof w === 'string')) {
        setWarnings(fresh as string[])
        setAccepted(false)
        setError('What closing will fix has changed since you opened this. Read it again and tick the box.')
        return
      }
      toast.error('Month not closed', { description: e instanceof ApiError ? e.message : 'Try again.' })
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={`Close ${label}`}
      description="Usage is recorded one last time from the message log, then the month’s usage and costs can never change again. This can’t be undone."
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button disabled={busy || blocked} onClick={() => void close()}>
            Close month
          </Button>
        </>
      }
    >
      <div className="space-y-4 text-sm text-ink2">
        {blocked ? (
          <ul className="list-disc space-y-1 pl-5 font-medium text-bad">
            {report.closeBlockers.map((b) => (
              <li key={b}>{b}</li>
            ))}
          </ul>
        ) : (
          <>
            {warnings.length > 0 && (
              <div className="space-y-3 rounded-card bg-paper2 p-3">
                <p className="font-semibold text-ink">Before you close: this will be fixed for good</p>
                <ul className="list-disc space-y-1 pl-5">
                  {warnings.map((w) => (
                    <li key={w}>{w}</li>
                  ))}
                </ul>
                <label className="flex cursor-pointer items-start gap-2 font-medium text-ink">
                  <Checkbox checked={accepted} onCheckedChange={(v) => (setAccepted(v === true), setError(undefined))} className="mt-0.5" />
                  I have read this and want to close {label} as it stands
                </label>
              </div>
            )}
            <Field id="close-month" label={`Type ${report.month} to confirm`} error={error}>
              <Input id="close-month" value={typed} maxLength={7} autoFocus onChange={(e) => (setTyped(e.target.value), setError(undefined))} aria-invalid={Boolean(error)} />
            </Field>
          </>
        )}
      </div>
    </Dialog>
  )
}
