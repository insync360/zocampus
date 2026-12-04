import { useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { BellRing, MessageCircle } from 'lucide-react'
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { formatDate, formatDayMonth, formatINR, formatINRPaise, formatINRShort, formatMonthYear, parseISODate, pct } from '@/lib/format'
import { newIdempotencyKey } from '@/lib/api'
import { useCan } from '@/lib/permissions'
import { useIsRealSchool } from '@/lib/schoolStatus'
import { LoadGate } from '@/data/LoadGate'
import { useDataSource } from '@/data/source'
import { actionErrorMessage } from '@/data/people/actions'
import { feeCollectionRateKnown, feeSummaryDay } from '@/data/fees/reports-read'
import { reportKeys, usePrincipalMoneyLoader, useReminderActions, useReminderChannels } from '@/data/fees/reports'
import { reminderKeys, reminderSentVia, whatsappBlock } from '@/data/fees/reminder-send'
import type { ReminderSendChannel } from '@shared/fee-reports'
import { canSeeSalaries, expensesThisMonth, fullName, getCalendarEvents, getFeeDefaulters, getFeeFiguresState, getOutstandingByClass, getSchoolFeeStats, REMINDER_COST, sectionLabel, TODAY_ISO, type FeeDefaulter } from '@/mock'
import { useDataStore, useLiveData, useSession } from '@/store'
import { usePayrollStatus } from '@/data/payroll/loaders'
import { cachedLatestLockedRun } from '@/data/payroll/read'
import { useT } from '@/i18n'
import { DataTable, Dialog, EmptyState, MoneyText, PageHeader, SectionCard, StatTileLight, toast, type Column } from '@/components/app'
import { Button } from '@/components/ui/button'
import PlaceholderPage from '@/pages/PlaceholderPage'
import { telHref } from '../students/helpers'

/** /staff/money: fee collection at a glance, what's overdue by class, this month's expenses and the top defaulters. */
export default function PrincipalMoney() {
  const role = useSession((s) => s.currentRole)
  return role === 'principal' ? <MoneyLoader /> : <PlaceholderPage />
}

/** Prompt 20: in an API session the tiles, the chart and the defaulters are the server's, read from the ledger. */
function MoneyLoader() {
  const loader = usePrincipalMoneyLoader()
  return (
    <LoadGate loader={loader}>
      <MoneyPage />
    </LoadGate>
  )
}

const classOf = (d: FeeDefaulter) => d.classLabel ?? sectionLabel(d.student.sectionId)

/** A card title that can truncate beside a long aside or button, with the full text on hover. */
const cardTitle = (text: string) => <span title={text}>{text}</span>

function MoneyPage() {
  useLiveData()
  const t = useT('principal')
  const tc = useT('common')
  const sendFeeReminders = useDataStore((s) => s.sendFeeReminders)
  // The channel being confirmed ("Send in app" / "Send on WhatsApp"); kept while the dialog closes, so it doesn't flicker.
  const [confirmOpen, setConfirmOpen] = useState(false)
  const [channel, setChannel] = useState<ReminderSendChannel>('app')
  const fromApi = useDataSource() === 'api'
  const realSchool = useIsRealSchool()
  const canRemind = useCan('finance.remind')
  const { estimateReminders, sendReminders } = useReminderActions()
  const [sending, setSending] = useState(false)
  // One Idempotency-Key per send (channel and students), kept for retries of that send: never reused across channels.
  const [keys] = useState(() => reminderKeys(newIdempotencyKey))
  const fees = getSchoolFeeStats()
  // A figure this role may not see reads "—" (never ₹0 or 100%).
  const feeState = getFeeFiguresState()
  const collected = feeState === 'ready' || feeState === 'no-dues'
  const duesShown = feeState === 'ready'
  const hidden = t('fees.notShown')
  // The server's day in an API session (money is never dated by the browser's clock).
  const today = fromApi ? (feeSummaryDay() ?? TODAY_ISO) : TODAY_ISO
  const monthToDate = `${formatDayMonth(parseISODate(`${today.slice(0, 7)}-01`))} – ${formatDayMonth(parseISODate(today))}`
  // The school's own calendar (the API's in a signed-in session), never the demo's fixture.
  const feeDue = getCalendarEvents().find((e) => e.type === 'fee_due' && e.date >= today)

  const defaulters = getFeeDefaulters()
  // "Outstanding" on the school tiles means fees past their due date (127 students, ₹6.2L), so the chart shows
  // the overdue part per class. Term 3 (not due until 15 Sep) is listed separately in the table.
  const byClass = getOutstandingByClass()
    .map((r) => ({
      name: r.label ?? sectionLabel(r.sectionId),
      overdue: r.overdue,
      upcoming: r.due - r.overdue,
      students: defaulters.filter((d) => (r.label ? classOf(d) === r.label : d.student.sectionId === r.sectionId)).length,
    }))
    .sort((a, b) => b.overdue - a.overdue)
  const overdueHere = byClass.reduce((s, r) => s + r.overdue, 0)
  // Prompt 29: the latest locked payroll, for a principal who may see pay (nothing otherwise: never a zero).
  const seesPay = useCan('payroll.view') && canSeeSalaries('principal')
  usePayrollStatus(fromApi && seesPay)
  const payroll = fromApi && seesPay ? cachedLatestLockedRun() : undefined
  const payrollLine = payroll && (
    <p className="border-t border-line px-5 py-2.5 text-xs text-ink3" data-testid="money-payroll">
      {t('money.payroll.locked', {
        month: formatMonthYear(payroll.month),
        amount: formatINR(payroll.net),
        count: payroll.headcount,
        date: payroll.paidOn ? formatDate(parseISODate(payroll.paidOn)) : '—',
      })}
    </p>
  )
  const expenses = expensesThisMonth
  const expenseTotal = expenses.reduce((s, e) => s + e.amount, 0)
  const reminderCost = Math.round(fees.outstandingStudents * REMINDER_COST.whatsapp)
  // API sessions: who would be reminded and what it would bill, asked when the dialog opens (the gateway's own plan).
  // The API's ids, as the server's list gave them (the principal's people list may not hold these students).
  const idsKey = defaulters.flatMap((d) => d.apiStudentId ?? []).join(',')
  const defaulterIds = useMemo(() => (idsKey ? idsKey.split(',') : []), [idsKey])
  const estimate = useQuery({
    queryKey: [...reportKeys.all, 'reminder-estimate', defaulterIds, channel],
    queryFn: () => estimateReminders(defaulterIds, channel),
    enabled: fromApi && confirmOpen && defaulterIds.length > 0,
    staleTime: 0,
  })
  // Whether WhatsApp can carry a reminder (no provider is connected yet). The demo pretends it can.
  const channels = useReminderChannels(fromApi && canRemind)
  const whatsappState = fromApi ? channels.data?.whatsapp : 'available'
  const whatsappReady = whatsappState === 'available'
  const whatsappNote = !fromApi || whatsappReady || channels.isPending ? null : whatsappState === 'off_for_school' ? t('money.whatsappOff') : t('money.whatsappNotConnected')
  const showSend = !fromApi || (canRemind && defaulters.length > 0)

  function openConfirm(next: ReminderSendChannel) {
    setChannel(next)
    setConfirmOpen(true)
  }

  async function sendApiReminders() {
    setSending(true)
    try {
      const run = await sendReminders(defaulterIds, channel, keys.keyFor(channel, defaulterIds))
      keys.sent(channel, defaulterIds)
      setConfirmOpen(false)
      const missed = run.skipped.not_reachable
      // The toast says what the run reports: WhatsApp only when WhatsApp messages went out.
      const via = reminderSentVia(channel, run)
      if (run.accounts === 0) toast.info(t('money.remindNone'), { description: missed ? t('money.unreachable', { count: missed }) : t('money.remindNoneDesc') })
      else
        toast.success(via === 'whatsapp' ? t('money.sentWhatsApp') : t('money.sentInApp'), {
          description: [
            t('money.remindedDesc', { count: run.accounts }),
            ...(channel === 'whatsapp' && via === 'app' ? [t('money.noWhatsAppWent')] : []),
            ...(missed ? [t('money.unreachable', { count: missed })] : []),
          ].join(' · '),
        })
    } catch (error) {
      toast.error(t('money.remindFailed'), { description: actionErrorMessage(error) })
    } finally {
      setSending(false)
    }
  }

  function queueReminders() {
    if (channel === 'app') {
      sendFeeReminders(defaulters.map((d) => ({ studentId: d.student.id, sentOn: TODAY_ISO, channel: 'app' })))
      setConfirmOpen(false)
      toast.success(t('money.sentInApp'), { description: t('money.remindedDesc', { count: defaulters.length }) })
      return
    }
    sendFeeReminders(defaulters.map((d) => ({ studentId: d.student.id, sentOn: TODAY_ISO, channel: d.guardian?.hasWhatsApp === false ? 'sms' : 'whatsapp' })))
    setConfirmOpen(false)
    toast.success(t('money.queued'), { description: t('money.queuedDesc', { count: fees.outstandingStudents }) })
  }

  const apiBody = channel === 'whatsapp' ? t('money.dialog.bodyWhatsApp') : t('money.dialog.bodyApp')
  // No WhatsApp message would go (test mode, the monthly cap, or no guardian with WhatsApp): Send stays off, and says why.
  const block = fromApi && channel === 'whatsapp' && estimate.data ? whatsappBlock(estimate.data) : null

  const columns: Column<FeeDefaulter>[] = [
    {
      id: 'student',
      header: tc('student'),
      hideable: false,
      sortable: true,
      accessor: (d) => fullName(d.student),
      cell: (d) => (
        <span className="min-w-0">
          <span className="block font-semibold whitespace-nowrap text-ink">{fullName(d.student)}</span>
          <span className="block text-xs whitespace-nowrap text-ink3">{d.student.admissionNo}</span>
        </span>
      ),
    },
    { id: 'class', header: tc('class'), width: '80px', sortable: true, accessor: classOf },
    { id: 'due', header: t('money.overdue'), width: '110px', align: 'right', sortable: true, accessor: (d) => d.overdue, cell: (d) => <MoneyText amount={d.overdue} tone="bad" /> },
    {
      id: 'days',
      header: t('money.daysOverdue'),
      width: '120px',
      align: 'right',
      sortable: true,
      accessor: (d) => d.daysOverdue,
      cell: (d) => <span className="text-ink2 tabular-nums">{tc('days', { count: d.daysOverdue })}</span>,
    },
    {
      id: 'phone',
      header: t('money.guardian'),
      width: '170px',
      cell: (d) =>
        d.guardian && !d.guardian.phone ? (
          // The phone is left out for a role without the guardian-phones rule.
          <span className="text-ink2">{d.guardian.name}</span>
        ) : d.guardian ? (
          <a href={telHref(d.guardian.phone)} className="rounded-sm whitespace-nowrap text-role hover:underline" aria-label={t('money.call', { name: d.guardian.name })}>
            {d.guardian.phone}
          </a>
        ) : (
          <span className="text-ink3">—</span>
        ),
    },
  ]

  return (
    <>
      <PageHeader module="fin" title={t('money.title')} subtitle={t('money.subtitle')} />

      <section aria-label={t('money.glance')} className="mb-6 grid grid-cols-2 gap-4 lg:grid-cols-4">
        <StatTileLight module="fin" label={t('money.tile.collectedToday')} value={collected ? formatINR(fees.collectedToday) : '—'} sub={collected ? t('money.tile.collectedTodaySub') : hidden} />
        <StatTileLight module="fin" label={t('money.tile.thisMonth')} value={collected ? formatINR(fees.collectedThisMonth) : '—'} sub={collected ? monthToDate : hidden} />
        <StatTileLight module="fin" label={t('money.tile.outstanding')} value={duesShown ? formatINR(fees.outstanding) : '—'} sub={duesShown ? t('money.tile.outstandingSub', { count: fees.outstandingStudents }) : hidden} />
        <StatTileLight module="fin" label={t('money.tile.collection')} value={duesShown && (!fromApi || feeCollectionRateKnown()) ? pct(fees.collectionRate) : '—'} sub={duesShown ? t('money.tile.collectionSub') : hidden} />
      </section>

      <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,5fr)_minmax(0,6fr)]">
        <div className="flex min-w-0 flex-col gap-6">
          {/* The "past the due date" note sits under the title (not beside it) so it can wrap in the narrow column. */}
          <SectionCard title={cardTitle(t('money.byClass.title'))}>
            <div className="p-5">
              <p className="mb-3 text-sm text-ink3">{t('money.byClass.aside')}</p>
              {overdueHere > 0 ? (
                <>
                  <div style={{ height: Math.max(160, byClass.length * 48) }}>
                    <ResponsiveContainer width="100%" height="100%">
                      <BarChart data={byClass} layout="vertical" margin={{ top: 4, right: 16, bottom: 0, left: 0 }}>
                        <CartesianGrid horizontal={false} stroke="var(--color-line)" />
                        <XAxis type="number" tickFormatter={(v: number) => formatINRShort(v)} tickLine={false} axisLine={false} tick={{ fill: 'var(--color-ink3)', fontSize: 12 }} />
                        <YAxis type="category" dataKey="name" width={44} tickLine={false} axisLine={false} tick={{ fill: 'var(--color-ink2)', fontSize: 12, fontWeight: 600 }} />
                        <Tooltip cursor={{ fill: 'var(--color-paper2)' }} content={(p) => <OverdueTip {...p} />} />
                        <Bar dataKey="overdue" name={t('money.overdue')} fill="var(--color-fin)" radius={[0, 4, 4, 0]} maxBarSize={24} isAnimationActive={false} />
                      </BarChart>
                    </ResponsiveContainer>
                  </div>
                  <table className="mt-4 w-full text-xs">
                    <caption className="sr-only">{t('money.byClass.caption')}</caption>
                    <thead>
                      <tr className="text-left text-ink3">
                        <th scope="col" className="py-1.5 font-semibold">
                          {tc('class')}
                        </th>
                        <th scope="col" className="py-1.5 text-right font-semibold">
                          {t('money.studentsOverdue')}
                        </th>
                        <th scope="col" className="py-1.5 text-right font-semibold">
                          {t('money.overdue')}
                        </th>
                        <th scope="col" className="py-1.5 text-right font-semibold">
                          {feeDue ? t('money.dueOn', { date: formatDayMonth(parseISODate(feeDue.date)) }) : t('money.notYetDue')}
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {byClass.map((r) => (
                        <tr key={r.name} className="border-t border-line">
                          <td className="py-1.5 font-semibold text-ink2">{r.name}</td>
                          <td className="py-1.5 text-right text-ink2 tabular-nums">{r.students}</td>
                          <td className="py-1.5 text-right font-semibold text-ink tabular-nums">{formatINR(r.overdue)}</td>
                          <td className="py-1.5 text-right text-ink2 tabular-nums">{formatINR(r.upcoming)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  <p className="mt-2 text-[11px] text-ink3" data-testid="outstanding-note">
                    {t('money.byClass.note', { here: formatINRShort(overdueHere), total: formatINRShort(fees.outstanding) })}
                  </p>
                </>
              ) : (
                <EmptyState
                  compact
                  module="fin"
                  title={duesShown ? t('money.nothingOverdue') : hidden}
                  description={duesShown ? t('money.nothingOverdueDesc') : t('fees.notShownDesc')}
                />
              )}
            </div>
          </SectionCard>

          {realSchool ? (
            // Expenses aren't recorded on ZoCampus yet: a real school never sees the demo's.
            <SectionCard title={cardTitle(t('money.expenses.title'))}>
              <EmptyState compact module="fin" title={t('money.expenses.notYet')} description={t('money.expenses.notYetDesc')} />
              {payrollLine}
            </SectionCard>
          ) : (
          <SectionCard title={cardTitle(t('money.expenses.title'))} aside={<MoneyText amount={expenseTotal} tone="muted" />}>
            <ul className="divide-y divide-line">
              {expenses.map((e) => (
                <li key={e.category} className="px-5 py-3">
                  <div className="flex items-baseline justify-between gap-3">
                    <span className="min-w-0">
                      <span className="block text-sm font-semibold text-ink">{e.category}</span>
                      <span className="block text-xs text-ink3">{e.note}</span>
                    </span>
                    <MoneyText amount={e.amount} />
                  </div>
                  <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-paper2 ring-1 ring-line ring-inset" aria-hidden>
                    <div className="h-full rounded-full bg-fin" style={{ width: `${(e.amount / expenseTotal) * 100}%` }} />
                  </div>
                </li>
              ))}
            </ul>
            <p className="border-t border-line px-5 py-2.5 text-xs text-ink3">{t('money.expenses.note')}</p>
            {payrollLine}
          </SectionCard>
          )}
        </div>

        <SectionCard
          title={cardTitle(t('money.defaulters.title'))}
          aside={duesShown ? t('money.defaulters.aside', { count: defaulters.length }) : undefined}
          action={
            showSend && (
              <span className="flex flex-wrap justify-end gap-2" role="group" aria-label={t('money.sendReminders')}>
                <Button size="sm" onClick={() => openConfirm('app')}>
                  <BellRing />
                  {t('money.sendInApp')}
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={!whatsappReady}
                  aria-describedby={whatsappNote ? 'money-whatsapp-note' : undefined}
                  onClick={() => openConfirm('whatsapp')}
                >
                  <MessageCircle />
                  {t('money.sendWhatsApp')}
                </Button>
              </span>
            )
          }
        >
          {showSend && whatsappNote && (
            <p id="money-whatsapp-note" className="border-b border-line px-5 py-2.5 text-xs text-ink3" data-testid="money-whatsapp-note">
              {whatsappNote}
            </p>
          )}
          <div className="p-4">
            <DataTable
              label={t('money.defaulters.label')}
              data={defaulters}
              columns={columns}
              getRowId={(d) => d.student.id}
              controls={false}
              pageSize={10}
              emptyState={
                <EmptyState
                  compact
                  module="fin"
                  title={duesShown ? t('money.noOverdueTitle') : hidden}
                  description={duesShown ? t('money.noOverdueDesc') : t('fees.notShownDesc')}
                />
              }
            />
          </div>
        </SectionCard>
      </div>

      <Dialog
        open={confirmOpen}
        onOpenChange={setConfirmOpen}
        title={channel === 'whatsapp' ? t('money.dialog.titleWhatsApp') : t('money.dialog.titleApp')}
        description={
          fromApi
            ? estimate.data
              ? block
                ? t(block === 'held_back' ? 'money.dialog.whatsappHeldBack' : 'money.dialog.whatsappNoGuardian')
                : channel === 'whatsapp'
                ? t('money.dialog.descWhatsApp', {
                    count: estimate.data.whatsapp,
                    inApp: estimate.data.inApp,
                    cost: formatINRPaise(estimate.data.estimatedPaise / 100),
                  })
                : t('money.dialog.descApp', { count: estimate.data.inApp })
              : estimate.isError
                ? actionErrorMessage(estimate.error)
                : t('money.dialog.working')
            : channel === 'whatsapp'
              ? t('money.dialog.desc', { count: fees.outstandingStudents, cost: formatINR(reminderCost) })
              : t('money.dialog.descApp', { count: defaulters.length })
        }
        footer={
          <>
            <Button variant="outline" onClick={() => setConfirmOpen(false)}>
              {tc('cancel')}
            </Button>
            {fromApi ? (
              <Button disabled={!estimate.data || estimate.data.accounts === 0 || Boolean(block) || sending} onClick={() => void sendApiReminders()}>
                {channel === 'whatsapp' ? t('money.sendWhatsApp') : t('money.sendInApp')}
              </Button>
            ) : (
              <Button onClick={queueReminders}>{channel === 'whatsapp' ? t('money.queue') : t('money.sendInApp')}</Button>
            )}
          </>
        }
      >
        <p className="text-sm text-ink2">
          {/* The fee-due event title is calendar data and stays as written. */}
          {fromApi
            ? estimate.data && estimate.data.skipped.not_reachable > 0
              ? `${estimate.data.accounts > 0 ? `${apiBody} ` : ''}${t('money.unreachable', { count: estimate.data.skipped.not_reachable })}`
              : estimate.data && estimate.data.accounts === 0
                ? t('money.remindNoneDesc')
                : apiBody
            : channel === 'app'
              ? t('money.dialog.bodyApp')
              : feeDue
              ? t('money.dialog.body', { event: feeDue.title, date: formatDate(parseISODate(feeDue.date)) })
              : t('money.dialog.bodyNoEvent')}
        </p>
      </Dialog>
    </>
  )
}

function OverdueTip({ active, payload, label }: { active?: boolean; payload?: ReadonlyArray<{ value?: unknown }>; label?: unknown }) {
  const t = useT('principal')
  if (!active || !payload?.length) return null
  return (
    <div className="rounded-control border border-line bg-paper px-3 py-2 text-xs shadow-md">
      <p className="font-semibold text-ink">{String(label)}</p>
      <p className="text-ink2">
        {t('money.overdue')} <span className="font-semibold text-ink tabular-nums">{formatINR(Number(payload[0].value))}</span>
      </p>
    </div>
  )
}
