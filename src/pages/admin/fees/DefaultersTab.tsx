import { useEffect, useMemo, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { Download, MessageCircle, Send } from 'lucide-react'
import { formatDate, formatDayMonth, formatINR, formatINRPaise, parseISODate } from '@/lib/format'
import { newIdempotencyKey } from '@/lib/api'
import { useCan } from '@/lib/permissions'
import { fullName, getFeeDefaulters, REMINDER_COST, school, sectionLabel, sections, TODAY_ISO, type FeeDefaulter } from '@/mock'
import { useDataStore, useLiveData } from '@/store'
import { LoadGate } from '@/data/LoadGate'
import { useDataSource } from '@/data/source'
import { actionErrorMessage } from '@/data/people/actions'
import { defaultersDay, defaultersRefused } from '@/data/fees/reports-read'
import { downloadFeeExport, reportKeys, useDefaultersLoader, useReminderActions } from '@/data/fees/reports'
import { Avatar, DataTable, Dialog, EmptyState, FilterBar, MoneyText, StatusPill, toast, type Column, type FilterDef, type FilterValues } from '@/components/app'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'

const channelOf = (d: FeeDefaulter): 'whatsapp' | 'sms' => (d.guardian?.hasWhatsApp === false ? 'sms' : 'whatsapp')
/** The class a row is in: the server's label in an API session, the mock's section otherwise. */
const classOf = (d: FeeDefaulter) => d.classLabel ?? sectionLabel(d.student.sectionId)
const CHANNEL_LABEL = { whatsapp: 'WhatsApp', sms: 'SMS', app: 'App' } as const

const OTHER_FILTERS: FilterDef[] = [
  {
    type: 'select',
    id: 'days',
    label: 'Overdue',
    allLabel: 'Any',
    options: [
      { value: '30', label: '30+ days' },
      { value: '60', label: '60+ days' },
      { value: '90', label: '90+ days' },
    ],
  },
  {
    type: 'select',
    id: 'amount',
    label: 'Due',
    allLabel: 'Any amount',
    options: [
      ...[5_000, 20_000, 30_000].map((n) => ({ value: String(n), label: `Above ${formatINR(n)}` })),
    ],
  },
]

/**
 * Defaulters: overdue accounts with filters, bulk reminders (with a cost estimate) and export. In an API session
 * (Prompt 20) the list is the server's, read from the ledger on its own day; reminders go through the message gateway
 * and the export is a real file.
 */
export function DefaultersTab() {
  const loader = useDefaultersLoader()
  return (
    <LoadGate loader={loader}>
      <Defaulters />
    </LoadGate>
  )
}

function Defaulters() {
  useLiveData()
  const fromApi = useDataSource() === 'api'
  const canRemind = useCan('finance.remind')
  const canExport = useCan('finance.export')
  const [, setParams] = useSearchParams()
  const [filters, setFilters] = useState<FilterValues>({})
  const [reminding, setReminding] = useState<FeeDefaulter[] | null>(null)
  const [exporting, setExporting] = useState(false)

  const refused = fromApi && defaultersRefused()
  const all = getFeeDefaulters()
  // The server's day in an API session (money is never dated by the browser).
  const today = fromApi ? (defaultersDay() ?? TODAY_ISO) : TODAY_ISO
  const classes = fromApi
    ? [...new Set(all.map(classOf))].sort((a, b) => a.localeCompare(b, 'en', { numeric: true }))
    : sections.map((sec) => sectionLabel(sec.id))
  const FILTERS: FilterDef[] = [{ type: 'select', id: 'section', label: 'Class', options: classes.map((c) => ({ value: c, label: c })) }, ...OTHER_FILTERS]
  const rows = all.filter(
    (d) =>
      (!filters.section || classOf(d) === filters.section) &&
      (!filters.days || d.daysOverdue >= Number(filters.days)) &&
      (!filters.amount || d.due > Number(filters.amount)),
  )
  const overdueTotal = rows.reduce((s, d) => s + d.overdue, 0)

  const columns: Column<FeeDefaulter>[] = [
    {
      id: 'student',
      header: 'Student',
      accessor: (d) => fullName(d.student),
      sortable: true,
      hideable: false,
      cell: (d) => (
        <span className="flex items-center gap-2.5">
          <Avatar name={fullName(d.student)} size="sm" />
          <span>
            <span className="block font-semibold text-ink">{fullName(d.student)}</span>
            <span className="block text-xs text-ink3">{d.student.admissionNo}</span>
          </span>
        </span>
      ),
    },
    { id: 'class', header: 'Class', accessor: classOf, sortable: true },
    {
      id: 'guardian',
      header: 'Guardian phone',
      accessor: (d) => d.guardian?.name,
      cell: (d) =>
        d.guardian ? (
          <span>
            {/* The phone is left out for a role without the guardian-phones rule. */}
            {d.guardian.phone && <span className="block whitespace-nowrap tabular-nums">{d.guardian.phone}</span>}
            <span className={d.guardian.phone ? 'block text-xs text-ink3' : 'block'}>{d.guardian.name}</span>
          </span>
        ) : (
          '—'
        ),
    },
    {
      id: 'due',
      header: 'Due',
      align: 'right',
      accessor: (d) => d.due,
      sortable: true,
      cell: (d) => (
        <span>
          <MoneyText amount={d.due} className="block" />
          <span className="block text-xs whitespace-nowrap text-ink3">{formatINR(d.overdue)} overdue</span>
        </span>
      ),
    },
    {
      id: 'days',
      header: 'Days overdue',
      align: 'right',
      accessor: (d) => d.daysOverdue,
      sortable: true,
      cell: (d) => (
        <span className="inline-flex flex-col items-end gap-0.5">
          <StatusPill variant={d.daysOverdue >= 30 ? 'bad' : 'warn'} size="sm">
            {d.daysOverdue} days
          </StatusPill>
          <span className="text-xs text-ink3">since {formatDayMonth(parseISODate(d.since))}</span>
        </span>
      ),
    },
    {
      id: 'reminder',
      header: 'Last reminder',
      accessor: (d) => d.lastReminder?.sentOn ?? '',
      sortable: true,
      cell: (d) =>
        d.lastReminder ? (
          <span className="whitespace-nowrap">
            {d.lastReminder.sentOn === today ? 'Today' : formatDate(parseISODate(d.lastReminder.sentOn))}
            <span className="text-ink3"> · {CHANNEL_LABEL[d.lastReminder.channel]}</span>
          </span>) : d.reachable === false ? (
          // Nobody in the family can be told yet: said in words, not shown as a reminder that was sent.
          <span className="whitespace-nowrap text-ink2" title="No guardian has the app, and WhatsApp and SMS are off for this family">
            Not reachable
          </span>
        ) : (
          <span className="text-ink3">Never</span>
        ),
    },
    {
      id: 'actions',
      header: '',
      align: 'right',
      hideable: false,
      cell: (d) => (
        <Button size="sm" variant="outline" onClick={() => setParams({ student: d.student.id })}>
          Collect
        </Button>
      ),
    },
  ]

  /** The list as a file: the server writes it (and records who took it), with the filters that are on. */
  async function exportList() {
    if (!fromApi) {
      toast.success('Defaulters exported', { description: `${rows.length} students · defaulters-${TODAY_ISO}.csv` })
      return
    }
    setExporting(true)
    try {
      const sectionId = filters.section ? all.find((d) => classOf(d) === filters.section)?.apiSectionId : undefined
      const name = await downloadFeeExport({
        kind: 'defaulters',
        ...(sectionId ? { sectionId } : {}),
        ...(filters.days ? { minDays: Number(filters.days) } : {}),
        ...(filters.amount ? { minDuePaise: Number(filters.amount) * 100 } : {}),
      })
      toast.success('Defaulters exported', { description: `${rows.length} students · ${name}` })
    } catch (error) {
      toast.error("Couldn't export the defaulters", { description: actionErrorMessage(error) })
    } finally {
      setExporting(false)
    }
  }

  // A role without the fee-dues rule: say so, never "every instalment has been paid".
  if (refused) {
    return <EmptyState module="fin" title="Not shown for your role" description="The school has switched fee dues off for your role (Settings → Roles & permissions)." />
  }

  return (
    <div className="flex flex-col gap-3">
      <p className="text-sm text-ink2">
        <span className="font-bold text-ink">{rows.length} students</span> with {formatINR(overdueTotal)} overdue.
        {!fromApi || canRemind ? ' Select rows to send reminders.' : ''}
      </p>
      <DataTable
        label="Fee defaulters"
        data={rows}
        columns={columns}
        getRowId={(d) => d.student.id}
        selectable={!fromApi || canRemind}
        bulkActions={!fromApi || canRemind ? [{ label: 'Send reminders', icon: Send, onClick: (selected) => setReminding(selected) }] : undefined}
        initialSort={{ id: 'days', dir: 'desc' }}
        toolbar={
          <FilterBar
            filters={FILTERS}
            values={filters}
            onChange={setFilters}
            actions={
              (!fromApi || canExport) && (
                <Button variant="outline" disabled={exporting} onClick={() => void exportList()}>
                  <Download />
                  Export
                </Button>
              )
            }
          />
        }
        emptyState={
          <EmptyState
            compact
            module="fin"
            title={all.length ? 'No defaulters match these filters' : 'No overdue fees'}
            description={all.length ? 'Clear the filters to see every overdue account.' : 'Every instalment past its due date has been paid.'}
            action={all.length ? { label: 'Clear filters', onClick: () => setFilters({}) } : undefined}
          />
        }
      />

      {fromApi ? (
        reminding && <ApiReminderDialog rows={reminding} onClose={() => setReminding(null)} />
      ) : (
        <ReminderDialog rows={reminding} onOpenChange={(o) => !o && setReminding(null)} />
      )}
    </div>
  )
}

const parents = (n: number) => `${n} ${n === 1 ? 'parent' : 'parents'}`
const students = (n: number) => `${n} ${n === 1 ? 'student' : 'students'}`

/**
 * API sessions (Prompt 20): the reminder goes through the message gateway. The dialog first asks the server who would
 * be reminded and what the paid messages would bill (the gateway's own plan: the school's channels, test mode and
 * monthly cap), and shows that before anything is sent. Sending twice in a day reminds nobody twice.
 */
function ApiReminderDialog({ rows, onClose }: { rows: FeeDefaulter[]; onClose: () => void }) {
  const { estimateReminders, sendReminders } = useReminderActions()
  const [paid, setPaid] = useState(true)
  const [sending, setSending] = useState(false)
  // One key for this opening of the dialog: a double click or a retry is the same send.
  // eslint-disable-next-line react-hooks/exhaustive-deps -- a new key when the paid box changes: it is a different send
  const idempotencyKey = useMemo(() => newIdempotencyKey(), [paid])
  // The API's ids, as the server's list gave them.
  const ids = useMemo(() => rows.flatMap((d) => d.apiStudentId ?? []), [rows])
  const estimate = useQuery({
    queryKey: [...reportKeys.all, 'reminder-estimate', ids, paid],
    queryFn: () => estimateReminders(ids, paid),
    staleTime: 0,
  })
  const e = estimate.data
  // The school's paid channels: a channel that is off has no price.
  const hasPaid = Boolean(e && (e.perMessagePaise.whatsapp !== null || e.perMessagePaise.sms !== null))
  const [knownPaid, setKnownPaid] = useState<boolean | null>(null)
  // Learnt from the first estimate (asked with the paid channels on), and kept while the box is unticked.
  useEffect(() => {
    if (e && paid && knownPaid === null) setKnownPaid(hasPaid)
  }, [e, paid, knownPaid, hasPaid])
  const sample = rows[0]
  const skipped = e ? e.skipped.already_today + e.skipped.nothing_due + e.skipped.not_overdue + e.skipped.no_account : 0
  const unreachable = e?.skipped.not_reachable ?? 0

  async function send() {
    setSending(true)
    try {
      const run = await sendReminders(ids, paid && Boolean(knownPaid), idempotencyKey)
      const missed = run.skipped.not_reachable
      if (run.accounts === 0) {
        toast.info('No reminders sent', {
          description: missed
            ? `${students(missed)} could not be reached: no guardian has the app, and WhatsApp and SMS are off.`
            : run.skipped.already_today
              ? 'These families were already reminded today.'
              : 'Nothing is overdue on these accounts any more.',
        })
      } else {
        const parts = [students(run.accounts), `${run.inApp} in the app`]
        if (missed) parts.push(`${missed} not reachable`)
        if (run.paidFamilies) parts.push(`${run.paidFamilies} by WhatsApp or SMS · about ${formatINRPaise(run.estimatedPaise / 100)}`)
        toast.success('Reminders sent', { description: parts.join(' · ') })
      }
      onClose()
    } catch (error) {
      toast.error("Couldn't send the reminders", { description: actionErrorMessage(error) })
    } finally {
      setSending(false)
    }
  }

  const channelRows: [string, number, string, string][] = e
    ? [
        ['In the app (with a push)', e.inApp, 'Free', formatINRPaise(0)],
        ...(knownPaid && paid
          ? ([
              ['WhatsApp', e.whatsapp, e.perMessagePaise.whatsapp === null ? 'Off' : formatINRPaise(e.perMessagePaise.whatsapp / 100), formatINRPaise(e.estimatedByChannel.whatsapp / 100)],
              ['SMS', e.sms, e.perMessagePaise.sms === null ? 'Off' : formatINRPaise(e.perMessagePaise.sms / 100), formatINRPaise(e.estimatedByChannel.sms / 100)],
            ] as [string, number, string, string][])
          : []),
      ]
    : []

  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={`Send fee reminders to ${parents(rows.length)}?`}
      description="Every family with the app gets it in the app, with a push. WhatsApp or SMS is one message per family."
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button disabled={!e || estimate.isFetching || e.accounts === 0 || sending} onClick={() => void send()}>
            <Send />
            Send reminders
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        {estimate.isError ? (
          <p role="alert" className="rounded-card bg-paper2 px-4 py-3 text-sm text-ink2">
            Couldn't work out the cost: {actionErrorMessage(estimate.error)}{' '}
            <button type="button" className="cursor-pointer font-semibold text-role underline" onClick={() => void estimate.refetch()}>
              Try again
            </button>
          </p>
        ) : !e ? (
          <p className="text-sm text-ink3" aria-live="polite">
            Working out who will be reminded and the cost…
          </p>
        ) : (
          <>
            <p className="text-sm text-ink2" aria-live="polite">
              <span className="font-bold text-ink">
                {e.accounts} of {students(e.accounts + unreachable)}
              </span>{' '}
              can be reached{e.accounts > 0 && <> and will be reminded about {formatINR(e.overduePaise / 100)} overdue</>}.
              {unreachable > 0 && (
                <>
                  {' '}
                  {unreachable} cannot be reached: no guardian has the app
                  {knownPaid && paid ? ', and no WhatsApp or SMS would go to them' : ', and WhatsApp and SMS are off'}. They are not marked as reminded.
                </>
              )}
              {skipped > 0 && (
                <>
                  {' '}
                  {skipped} left out
                  {e.skipped.already_today > 0 && `: ${e.skipped.already_today} already reminded today`}
                  {e.skipped.nothing_due + e.skipped.not_overdue > 0 && `${e.skipped.already_today ? ',' : ':'} ${e.skipped.nothing_due + e.skipped.not_overdue} with nothing overdue now`}
                  {e.skipped.no_account > 0 && `${e.skipped.already_today + e.skipped.nothing_due + e.skipped.not_overdue ? ',' : ':'} ${e.skipped.no_account} without a fee account`}.
                </>
              )}
            </p>
            {knownPaid ? (
              <label className="flex cursor-pointer items-center gap-2.5 text-sm text-ink">
                <Checkbox checked={paid} onCheckedChange={(v) => setPaid(v === true)} />
                Also send by WhatsApp or SMS (billed to the school)
              </label>
            ) : (
              <p className="text-sm text-ink3">WhatsApp and SMS are switched off for this school, so reminders go in the app only.</p>
            )}
            <table className="w-full text-sm">
              <caption className="sr-only">Cost estimate</caption>
              <thead>
                <tr className="text-xs text-ink3">
                  <th scope="col" className="py-1.5 text-left font-semibold">
                    Channel
                  </th>
                  <th scope="col" className="py-1.5 text-right font-semibold">
                    Messages
                  </th>
                  <th scope="col" className="py-1.5 text-right font-semibold">
                    Rate
                  </th>
                  <th scope="col" className="py-1.5 text-right font-semibold">
                    Cost
                  </th>
                </tr>
              </thead>
              <tbody>
                {channelRows.map(([label, count, rate, cost]) => (
                  <tr key={label} className="border-t border-line">
                    <th scope="row" className="py-2 text-left font-medium text-ink">
                      {label}
                    </th>
                    <td className="py-2 text-right tabular-nums">{count}</td>
                    <td className="py-2 text-right text-ink3 tabular-nums">{rate}</td>
                    <td className="py-2 text-right tabular-nums">{cost}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr className="border-t border-line">
                  <th scope="row" colSpan={3} className="py-2 text-left font-bold text-ink">
                    Estimated cost
                  </th>
                  <td className="py-2 text-right font-extrabold text-ink tabular-nums">{formatINRPaise(e.estimatedPaise / 100)}</td>
                </tr>
              </tfoot>
            </table>
            {e.notReached > 0 && (
              <p className="text-sm text-ink2">
                {e.notReached} paid {e.notReached === 1 ? 'message' : 'messages'} will not go by WhatsApp or SMS (the monthly messaging cap, the school's test
                mode, or a channel that isn't set up). A family with the app still gets it there; one without is not marked as reminded.
              </p>
            )}
            {sample && e.accounts > 0 && (
              <div>
                <p className="mb-1.5 flex items-center gap-1.5 text-xs font-semibold text-ink3">
                  <MessageCircle className="size-3.5" aria-hidden />
                  Message preview
                </p>
                <p className="rounded-card bg-paper2 px-4 py-3 text-sm text-ink2">
                  School fees of {formatINR(sample.overdue)} for {sample.student.firstName} are overdue. Please pay in the app or at the school office.
                  <span className="mt-1 block text-xs text-ink3">A family with more than one child on the list gets one message with the total.</span>
                </p>
              </div>
            )}
          </>
        )}
      </div>
    </Dialog>
  )
}

function ReminderDialog({ rows, onOpenChange }: { rows: FeeDefaulter[] | null; onOpenChange: (open: boolean) => void }) {
  const sendFeeReminders = useDataStore((s) => s.sendFeeReminders)
  const list = rows ?? []
  const whatsapp = list.filter((d) => channelOf(d) === 'whatsapp').length
  const sms = list.length - whatsapp
  const cost = whatsapp * REMINDER_COST.whatsapp + sms * REMINDER_COST.sms
  const sample = list[0]

  function send() {
    sendFeeReminders(list.map((d) => ({ studentId: d.student.id, sentOn: TODAY_ISO, channel: channelOf(d) })))
    toast.success('Reminders sent', { description: `${list.length} ${list.length === 1 ? 'parent' : 'parents'} · about ${formatINRPaise(cost)}` })
    onOpenChange(false)
  }

  return (
    <Dialog
      open={Boolean(rows)}
      onOpenChange={onOpenChange}
      title={`Send fee reminders to ${list.length} ${list.length === 1 ? 'parent' : 'parents'}?`}
      description="WhatsApp where the parent uses it, SMS otherwise."
      footer={
        <>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button onClick={send}>
            <Send />
            Send reminders
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <table className="w-full text-sm">
          <caption className="sr-only">Cost estimate</caption>
          <thead>
            <tr className="text-xs text-ink3">
              <th scope="col" className="py-1.5 text-left font-semibold">
                Channel
              </th>
              <th scope="col" className="py-1.5 text-right font-semibold">
                Messages
              </th>
              <th scope="col" className="py-1.5 text-right font-semibold">
                Rate
              </th>
              <th scope="col" className="py-1.5 text-right font-semibold">
                Cost
              </th>
            </tr>
          </thead>
          <tbody>
            {(
              [
                ['WhatsApp', whatsapp, REMINDER_COST.whatsapp],
                ['SMS', sms, REMINDER_COST.sms],
              ] as const
            ).map(([label, count, rate]) => (
              <tr key={label} className="border-t border-line">
                <th scope="row" className="py-2 text-left font-medium text-ink">
                  {label}
                </th>
                <td className="py-2 text-right tabular-nums">{count}</td>
                <td className="py-2 text-right text-ink3 tabular-nums">{formatINRPaise(rate)}</td>
                <td className="py-2 text-right tabular-nums">{formatINRPaise(count * rate)}</td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr className="border-t border-line">
              <th scope="row" colSpan={3} className="py-2 text-left font-bold text-ink">
                Estimated cost
              </th>
              <td className="py-2 text-right font-extrabold text-ink tabular-nums">{formatINRPaise(cost)}</td>
            </tr>
          </tfoot>
        </table>

        {sample && (
          <div>
            <p className="mb-1.5 flex items-center gap-1.5 text-xs font-semibold text-ink3">
              <MessageCircle className="size-3.5" aria-hidden />
              Message preview
            </p>
            <p className="rounded-card bg-paper2 px-4 py-3 text-sm text-ink2">
              Dear {sample.guardian?.name ?? 'parent'}, {formatINR(sample.overdue)} of {sample.student.firstName}'s school fees has been overdue since{' '}
              {formatDayMonth(parseISODate(sample.since))}. Please pay in the School OS app or at the school office. – {school.name}
            </p>
          </div>
        )}
      </div>
    </Dialog>
  )
}
