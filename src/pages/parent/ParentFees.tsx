import { useEffect, useRef, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { ChevronDown, CircleCheck, Clock, Download, Eye, IndianRupee } from 'lucide-react'
import { cn } from '@/lib/utils'
import type { StatusKey } from '@/lib/design'
import { formatDate, formatDayMonth, formatINR, formatTime, parseISODate } from '@/lib/format'
import { instalmentRemaining } from '@/lib/fees'
import { rememberedSchool } from '@/lib/api'
import {
  fullName,
  getChildrenOf,
  getFeeAccount,
  getAccountActivity,
  getPayments,
  school,
  sectionLabel,
  TODAY_ISO,
  type FeeInstalment,
  type Payment,
} from '@/mock'
import { useLiveData, useSession } from '@/store'
import { useT } from '@/i18n'
import { LoadGate } from '@/data/LoadGate'
import { useChildFeeAccountLoader } from '@/data/fees/counter-loaders'
import { feesToday } from '@/data/fees/counter-read'
import { useDataSource } from '@/data/source'
import { useSelectedChildId } from '@/data/attendance/selected-child'
import { DataTable, EmptyState, MoneyText, PageHeader, SectionCard, StatusPill, toast, type Column } from '@/components/app'
import { Button } from '@/components/ui/button'
import { feeName, modeKey, PayFeesDialog } from '@/components/parent/PayFeesDialog'

const PAYMENT_STATUS: Record<Payment['status'], StatusKey> = {
  success: 'good',
  pending: 'warn',
  failed: 'bad',
}

const daysUntil = (iso: string) => Math.round((parseISODate(iso).getTime() - parseISODate(feesToday()).getTime()) / 86_400_000)
const dayMonth = (iso: string) => formatDayMonth(parseISODate(iso))

/**
 * /parent/fees: summary + instalments (55%), fee structure + payment history (45%). In an API session (Prompts 17
 * and 20) everything here is the child's own account as the school's ledger reads: instalments and late fees, what
 * was paid and by which receipt, concessions, credit held, refunds, on the server's day. A receipt opens as the
 * school issued it (View), or straight into the browser's print dialog to save or print (Download). Prompt 19:
 * "Pay" goes through the school's gateway, and a parent coming back from the gateway's page (`?order=<id>`, with
 * `&pid=&sig=` after a payment) lands on the Pay dialog's processing step. The child a link is for
 * (`?child=<the API's id>`, from a notification or the gateway's return) is selected by the shell.
 */
export default function ParentFeesPage() {
  const loader = useChildFeeAccountLoader(useSelectedChildId())
  // Kept above the gate: selecting the order's child loads another account, which remounts the screen below.
  const [resumeOrderId, resumeReturn, clearResume] = useOrderFromLink()
  return (
    <LoadGate loader={loader}>
      <ParentFees resumeOrderId={resumeOrderId} resumeReturn={resumeReturn} onResumeDone={clearResume} />
    </LoadGate>
  )
}

/**
 * The order a parent has just come back from the gateway's page for (API sessions). What the gateway handed the
 * browser (`pid`, `sig`) is passed to the server first; it never records a payment, and the dialog then waits for the
 * server's own word on the order. The parameters are taken off the URL at once, so a reload doesn't resume again.
 */
function useOrderFromLink(): [string | undefined, { pid: string; sig: string } | undefined, () => void] {
  const source = useDataSource()
  const [params, setParams] = useSearchParams()
  const [orderId, setOrderId] = useState<string>()
  const [returned, setReturned] = useState<{ pid: string; sig: string }>()
  const handled = useRef(false)
  const linked = params.get('order')
  useEffect(() => {
    if (!linked || handled.current) return
    handled.current = true
    const pid = params.get('pid')
    const sig = params.get('sig')
    const rest = new URLSearchParams(params)
    for (const name of ['order', 'pid', 'sig']) rest.delete(name)
    setParams(rest, { replace: true })
    // Only a real session has orders; a dev-switcher session just drops the parameters.
    if (source !== 'api') return
    // The dialog waits for the server's word at once, and passes the hand-back on with each check until the server has it.
    setReturned(pid && sig ? { pid, sig } : undefined)
    setOrderId(linked)
  }, [linked]) // eslint-disable-line react-hooks/exhaustive-deps -- once per arrival
  return [orderId, returned, () => setOrderId(undefined)]
}

function ParentFees({
  resumeOrderId,
  resumeReturn,
  onResumeDone,
}: {
  resumeOrderId?: string
  resumeReturn?: { pid: string; sig: string }
  onResumeDone: () => void
}) {
  useLiveData()
  const t = useT('parentCore')
  const c = useT('common')
  const navigate = useNavigate()
  const user = useSession((s) => s.currentUser)
  const selectedId = useSession((s) => s.selectedChildId)
  const [pay, setPay] = useState({ open: Boolean(resumeOrderId), amount: 0 })
  const [structureOpen, setStructureOpen] = useState(true)
  const fromApi = useDataSource() === 'api'

  // Back from the gateway's page: the Pay dialog opens on that order.
  useEffect(() => {
    if (resumeOrderId) setPay({ open: true, amount: 0 })
  }, [resumeOrderId])

  const children = user ? getChildrenOf(user.id) : []
  const child = children.find((ch) => ch.id === selectedId) ?? children[0]
  if (!child) {
    return (
      <EmptyState
        title={t('noChild.title')}
        description={t('noChild.description')}
        action={{ label: t('noChild.switchRole'), onClick: () => navigate('/switch') }}
      />
    )
  }

  const account = getFeeAccount(child.id)
  if (!account) {
    return <EmptyState module="fin" title={t('fees.notAvailableTitle')} description={t('fees.notAvailableDesc')} />
  }

  /** Warn within 7 days, bad when overdue, nothing further out. */
  const duePill = (inst: FeeInstalment): { variant: StatusKey; label: string } | undefined => {
    if (inst.dueDate < feesToday()) return { variant: 'bad', label: c('fee.overdue') }
    const d = daysUntil(inst.dueDate)
    if (d === 0) return { variant: 'warn', label: t('fees.dueToday') }
    if (d <= 7) return { variant: 'warn', label: t('fees.dueIn', { count: d }) }
    return undefined
  }
  const paymentStatusLabel = (status: Payment['status']) =>
    status === 'success' ? t('fees.status.paid') : status === 'pending' ? c('status.pending') : t('fees.status.failed')

  // A cancelled receipt (Prompt 17) isn't a payment the family made.
  const payments = getPayments(child.id).filter((p) => !p.cancelled)
  // Money the school handed back (Prompt 18): the amount, the day and the receipt only, never the office's notes.
  const refunds = getAccountActivity(child.id).flatMap((a) => (a.kind === 'refund' ? [a] : []))
  const paidPct = account.annualFee ? Math.round((account.paid / account.annualFee) * 100) : 0
  const next = account.instalments.find((i) => instalmentRemaining(i) > 0)
  const nextPill = next ? duePill(next) : undefined
  // Plan instalments only (an API account also lists late fees as dues of their own, Prompt 18).
  const planInstalments = account.instalments.filter((i) => (i.kind ?? 'instalment') === 'instalment')
  const paidCount = planInstalments.filter((i) => instalmentRemaining(i) === 0).length
  const grossFees = account.heads.reduce((s, h) => s + h.amount, 0)
  const openPay = (amount: number) => setPay({ open: true, amount })
  /** Everything outstanding up to and including this instalment (payments settle the oldest first). */
  const amountUpTo = (inst: FeeInstalment) =>
    account.instalments.filter((i) => i.dueDate <= inst.dueDate).reduce((s, i) => s + instalmentRemaining(i), 0)
  const paymentByReceipt = (receiptNo?: string) => payments.find((p) => p.receiptNo === receiptNo)
  // The mock only says so; a real receipt opens ready to print or save as a PDF (a new tab, so this page stays).
  const downloadReceipt = (receiptNo?: string) => {
    const id = paymentByReceipt(receiptNo)?.id
    // Locally the school rides on ?school= (a new tab starts without this tab's memory of it).
    const school = rememberedSchool()
    if (fromApi && id) window.open(`/print/receipt/${id}?print=1${school ? `&school=${school}` : ''}`, '_blank', 'noopener')
    else toast.success(t('receiptDownloaded'), { description: receiptNo })
  }
  const viewReceipt = (receiptNo?: string) => navigate(`/print/receipt/${paymentByReceipt(receiptNo)?.id ?? receiptNo}`)

  const historyColumns: Column<Payment>[] = [
    {
      id: 'date',
      header: c('date'),
      accessor: (p) => `${p.date}${p.time ?? ''}`,
      sortable: true,
      cell: (p) => (
        <span className="whitespace-nowrap">
          {dayMonth(p.date)}
          {p.time && <span className="text-ink3"> · {formatTime(p.time)}</span>}
        </span>
      ),
    },
    {
      id: 'receipt',
      header: t('fees.col.receiptNo'),
      accessor: (p) => p.receiptNo,
      cell: (p) => <span className="font-semibold whitespace-nowrap tabular-nums">{p.receiptNo}</span>,
    },
    { id: 'mode', header: t('fees.col.mode'), accessor: (p) => t(modeKey(p.mode)) },
    { id: 'amount', header: c('amount'), align: 'right', accessor: (p) => p.amount, sortable: true, cell: (p) => <MoneyText amount={p.amount} /> },
    {
      id: 'status',
      header: t('fees.col.status'),
      cell: (p) => (
        <StatusPill variant={PAYMENT_STATUS[p.status]} size="sm">
          {paymentStatusLabel(p.status)}
        </StatusPill>
      ),
    },
    {
      id: 'actions',
      header: t('fees.col.receipt'),
      hideable: false,
      align: 'right',
      // A payment made before ZoCampus (API sessions) has no receipt to download or view.
      cell: (p) =>
        p.receiptNo ? (
          <span className="inline-flex gap-1">
            <Button variant="ghost" size="icon-sm" aria-label={t('fees.downloadReceiptNo', { no: p.receiptNo })} onClick={() => downloadReceipt(p.receiptNo)}>
              <Download />
            </Button>
            <Button variant="ghost" size="icon-sm" aria-label={t('fees.viewReceiptNo', { no: p.receiptNo })} onClick={() => navigate(`/print/receipt/${p.id}`)}>
              <Eye />
            </Button>
          </span>
        ) : null,
    },
  ]

  return (
    <>
      <PageHeader
        title={c('fees')}
        subtitle={`${fullName(child)} · ${t('classSection', { section: sectionLabel(child.sectionId) })} · ${school.academicYear}`}
      />

      <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,11fr)_minmax(0,9fr)]">
        {/* ── Left (55%): summary and instalments ── */}
        <div className="flex min-w-0 flex-col gap-4">
          <section aria-labelledby="fee-summary" className="rounded-card border border-line bg-paper p-5">
            <div className="flex items-center justify-between gap-3">
              <h2 id="fee-summary" className="text-base font-bold text-ink">
                {t('fees.forYear', { year: school.academicYear })}
              </h2>
              {account.due === 0 && <StatusPill variant="good">{t('fees.allPaid')}</StatusPill>}
            </div>
            <dl className="mt-4 grid grid-cols-3 gap-4">
              <div className="min-w-0">
                <dt className="text-xs font-semibold text-ink3">{t('fees.annualFee')}</dt>
                <dd>
                  <MoneyText amount={account.annualFee} className="text-2xl font-extrabold" />
                </dd>
              </div>
              <div className="min-w-0">
                <dt className="text-xs font-semibold text-ink3">{t('fees.paid')}</dt>
                <dd>
                  <MoneyText amount={account.paid} tone="fin" className="text-2xl font-extrabold" />
                </dd>
              </div>
              <div className="min-w-0">
                <dt className="text-xs font-semibold text-ink3">{c('fee.due')}</dt>
                <dd>
                  <MoneyText amount={account.due} tone={account.due ? 'default' : 'muted'} className="text-2xl font-extrabold" />
                </dd>
              </div>
            </dl>
            <div
              role="progressbar"
              aria-label={t('fees.progressLabel')}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={paidPct}
              className="mt-4 h-2.5 overflow-hidden rounded-full bg-fin-tint ring-1 ring-fin/15 ring-inset"
            >
              <div className="h-full rounded-full bg-fin transition-[width]" style={{ width: `${paidPct}%` }} />
            </div>
            <p className="mt-1.5 text-xs text-ink3">{t('fees.pctPaid', { pct: paidPct })}</p>

            {next ? (
              <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-control bg-paper2 px-4 py-3">
                <p className="text-sm text-ink2">
                  {t.rich('fees.nextDue', {
                    amount: <span className="font-bold text-ink">{formatINR(instalmentRemaining(next))}</span>,
                    date: dayMonth(next.dueDate),
                  })}
                </p>
                {nextPill && <StatusPill variant={nextPill.variant}>{nextPill.label}</StatusPill>}
              </div>
            ) : (
              <p className="mt-4 rounded-control bg-paper2 px-4 py-3 text-sm text-ink2">{t('fees.nothingMore')}</p>
            )}

            {(account.lateFees ?? 0) > 0 && <p className="mt-2 text-xs text-ink3">{t('fees.lateFeesIncluded', { amount: formatINR(account.lateFees ?? 0) })}</p>}
            {(account.credit ?? 0) > 0 && (
              <p className="mt-3 rounded-control bg-fin-tint px-4 py-3 text-sm text-ink2">{t('fees.creditHeld', { amount: formatINR(account.credit ?? 0) })}</p>
            )}

            {account.due > 0 ? (
              <Button size="lg" className="mt-4 w-full bg-fin text-white hover:bg-fin/90" onClick={() => openPay(account.due)}>
                <IndianRupee />
                {t('payAmount', { amount: formatINR(account.due) })}
              </Button>
            ) : (
              <Button size="lg" disabled className="mt-4 w-full bg-paper2 text-ink2 ring-1 ring-line ring-inset disabled:opacity-100">
                <CircleCheck className="text-good" />
                {t('allFeesPaid')}
              </Button>
            )}
          </section>

          <SectionCard title={t('fees.instalments')} aside={t('fees.paidCount', { paid: paidCount, total: planInstalments.length })}>
            <ul className="divide-y divide-line">
              {account.instalments.map((inst, index) => {
                const remaining = instalmentRemaining(inst)
                const paid = remaining === 0
                const partPaid = !paid && (inst.paidAmount ?? 0) > 0
                const pill = paid ? undefined : duePill(inst)
                return (
                  <li key={`${index}-${inst.name}`} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-5 py-4">
                    <span
                      className={cn(
                        'flex size-10 shrink-0 items-center justify-center rounded-full',
                        paid ? 'bg-fin-tint text-fin' : pill?.variant === 'bad' ? 'bg-paper2 text-bad' : 'bg-paper2 text-ink3',
                      )}
                    >
                      {paid ? <CircleCheck className="size-5" aria-hidden /> : <Clock className="size-5" aria-hidden />}
                    </span>
                    <div className="min-w-0 flex-1">
                      <p className="flex flex-wrap items-baseline gap-x-2 text-sm font-bold text-ink">
                        {feeName(inst.name, t)}
                        <MoneyText amount={inst.amount} className="font-bold" />
                      </p>
                      <p className="text-xs text-ink3">
                        {paid
                          ? inst.receiptNo
                            ? t('fees.paidOn', { date: inst.paidOn ? dayMonth(inst.paidOn) : '', receipt: inst.receiptNo })
                            : t('fees.paidOnNoReceipt', { date: inst.paidOn ? dayMonth(inst.paidOn) : '' })
                          : partPaid
                            ? t('fees.partPaid', { paid: formatINR(inst.paidAmount ?? 0), left: formatINR(remaining), date: dayMonth(inst.dueDate) })
                            : t('fees.dueOn', { date: dayMonth(inst.dueDate) })}
                      </p>
                    </div>
                    {paid && inst.receiptNo ? (
                      <div className="flex flex-wrap items-center gap-1">
                        <Button size="sm" variant="outline" onClick={() => downloadReceipt(inst.receiptNo)}>
                          <Download />
                          {t('downloadReceipt')}
                        </Button>
                        <Button size="sm" variant="ghost" onClick={() => viewReceipt(inst.receiptNo)}>
                          {c('view')}
                        </Button>
                      </div>
                    ) : paid ? null : (
                      <div className="flex flex-wrap items-center gap-2">
                        {pill && (
                          <StatusPill variant={pill.variant} size="sm">
                            {pill.label}
                          </StatusPill>
                        )}
                        <Button size="sm" className="bg-fin text-white hover:bg-fin/90" onClick={() => openPay(amountUpTo(inst))}>
                          {t('fees.payNow')}
                        </Button>
                      </div>
                    )}
                  </li>
                )
              })}
            </ul>
          </SectionCard>
        </div>

        {/* ── Right (45%): fee structure and history ── */}
        <div className="flex min-w-0 flex-col gap-4">
          <section className="overflow-hidden rounded-card border border-line bg-paper">
            <button
              type="button"
              aria-expanded={structureOpen}
              aria-controls="fee-structure"
              onClick={() => setStructureOpen((o) => !o)}
              className="flex w-full cursor-pointer items-center justify-between gap-3 px-5 py-3.5 text-left hover:bg-paper2"
            >
              <span className="text-base font-bold text-ink">{t('fees.structure')}</span>
              <span className="flex shrink-0 items-center gap-2 text-sm text-ink3">
                {t('classSection', { section: sectionLabel(child.sectionId).split('-')[0] })}
                <ChevronDown className={cn('size-4 transition-transform', structureOpen && 'rotate-180')} aria-hidden />
              </span>
            </button>
            {structureOpen && (
              <dl id="fee-structure" className="border-t border-line px-5 py-2 text-sm">
                {account.heads.map((h) => (
                  <div key={h.name} className="flex items-center justify-between gap-3 py-2">
                    <dt className="text-ink2">{feeName(h.name, t)}</dt>
                    <dd>
                      <MoneyText amount={h.amount} className="font-medium" />
                    </dd>
                  </div>
                ))}
                {account.concessions.length > 0 && (
                  <>
                    <div className="flex items-center justify-between gap-3 border-t border-line py-2">
                      <dt className="text-ink2">{t('fees.totalFees')}</dt>
                      <dd>
                        <MoneyText amount={grossFees} className="font-medium" />
                      </dd>
                    </div>
                    {account.concessions.map((con) => (
                      <div key={con.name} className="flex items-center justify-between gap-3 py-2">
                        <dt className="font-medium text-fin">{feeName(con.name, t)}</dt>
                        <dd className="font-semibold whitespace-nowrap text-fin tabular-nums">−{formatINR(con.amount)}</dd>
                      </div>
                    ))}
                  </>
                )}
                <div className="flex items-center justify-between gap-3 border-t border-line py-2.5">
                  <dt className="font-bold text-ink">{account.concessions.length ? t('fees.totalPayable') : c('total')}</dt>
                  <dd>
                    <MoneyText amount={account.annualFee} className="font-extrabold" />
                  </dd>
                </div>
                {!account.heads.some((h) => h.name === 'Transport') && (
                  <p className="pb-2 text-xs text-ink3">{t('fees.noTransport', { name: child.firstName })}</p>
                )}
              </dl>
            )}
          </section>

          <section aria-labelledby="payment-history">
            <div className="mb-2 flex flex-wrap items-baseline justify-between gap-x-3">
              <h2 id="payment-history" className="text-base font-bold text-ink">
                {t('fees.history')}
              </h2>
              <span className="text-sm text-ink3">{t('fees.paymentCount', { count: payments.length })}</span>
            </div>
            <DataTable
              label={t('fees.history')}
              data={payments}
              columns={historyColumns}
              getRowId={(p) => p.id}
              pagination={false}
              controls={false}
              defaultDensity="dense"
              emptyState={
                <EmptyState
                  compact
                  module="fin"
                  title={t('fees.noPaymentsTitle')}
                  description={t('fees.noPaymentsDesc')}
                  action={account.due > 0 ? { label: t('payAmount', { amount: formatINR(account.due) }), onClick: () => openPay(account.due) } : undefined}
                />
              }
            />
            {refunds.length > 0 && (
              <div className="mt-3">
                <h3 className="mb-1.5 text-sm font-bold text-ink">{t('fees.refunds')}</h3>
                <ul className="divide-y divide-line rounded-control border border-line bg-paper">
                  {refunds.map((f) => (
                    <li key={f.id} className="flex items-center justify-between gap-3 px-3 py-2 text-sm">
                      <span className="min-w-0 truncate text-ink2">
                        {f.receiptNo
                          ? t('fees.refundOf', { date: formatDate(parseISODate(f.date)), receipt: f.receiptNo })
                          : formatDate(parseISODate(f.date))}
                      </span>
                      <span className="shrink-0 font-semibold text-ink tabular-nums">
                        {t('fees.refundAmount', { amount: formatINR(f.amount) })}
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
            <p className="mt-2 text-xs text-ink3">
              {fromApi ? t('fees.updatedOn', { date: formatDate(parseISODate(feesToday())) }) : t('fees.lastUpdated', { date: formatDate(parseISODate(TODAY_ISO)) })}
            </p>
          </section>
        </div>
      </div>

      <PayFeesDialog
        open={pay.open}
        onOpenChange={(open) => {
          setPay((s) => ({ ...s, open }))
          if (!open) onResumeDone()
        }}
        student={child}
        defaultAmount={pay.amount}
        resumeOrderId={resumeOrderId}
        resumeReturn={resumeReturn}
      />
    </>
  )
}
