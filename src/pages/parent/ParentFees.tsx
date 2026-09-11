import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { ChevronDown, CircleCheck, Clock, Download, Eye, IndianRupee } from 'lucide-react'
import { cn } from '@/lib/utils'
import type { StatusKey } from '@/lib/design'
import { formatDate, formatDayMonth, formatINR, formatTime, parseISODate } from '@/lib/format'
import { instalmentRemaining, PAYMENT_MODE_LABEL } from '@/lib/fees'
import {
  fullName,
  getChildrenOf,
  getFeeAccount,
  getPayments,
  school,
  sectionLabel,
  TODAY_ISO,
  type FeeInstalment,
  type Payment,
} from '@/mock'
import { useLiveData, useSession } from '@/store'
import { DataTable, EmptyState, MoneyText, PageHeader, SectionCard, StatusPill, toast, type Column } from '@/components/app'
import { Button } from '@/components/ui/button'
import { PayFeesDialog } from '@/components/parent/PayFeesDialog'

const PAYMENT_STATUS: Record<Payment['status'], { variant: StatusKey; label: string }> = {
  success: { variant: 'good', label: 'Paid' },
  pending: { variant: 'warn', label: 'Pending' },
  failed: { variant: 'bad', label: 'Failed' },
}

const daysUntil = (iso: string) => Math.round((parseISODate(iso).getTime() - parseISODate(TODAY_ISO).getTime()) / 86_400_000)
const dayMonth = (iso: string) => formatDayMonth(parseISODate(iso))

/** Warn within 7 days, bad when overdue, nothing further out. */
function duePill(inst: FeeInstalment): { variant: StatusKey; label: string } | undefined {
  if (inst.dueDate < TODAY_ISO) return { variant: 'bad', label: 'Overdue' }
  const d = daysUntil(inst.dueDate)
  if (d === 0) return { variant: 'warn', label: 'Due today' }
  if (d <= 7) return { variant: 'warn', label: `Due in ${d} ${d === 1 ? 'day' : 'days'}` }
  return undefined
}

/** /parent/fees: summary + instalments (55%), fee structure + payment history (45%). */
export default function ParentFees() {
  useLiveData()
  const navigate = useNavigate()
  const user = useSession((s) => s.currentUser)
  const selectedId = useSession((s) => s.selectedChildId)
  const [pay, setPay] = useState({ open: false, amount: 0 })
  const [structureOpen, setStructureOpen] = useState(true)

  const children = user ? getChildrenOf(user.id) : []
  const child = children.find((c) => c.id === selectedId) ?? children[0]
  if (!child) {
    return (
      <EmptyState
        title="No children linked yet"
        description="Ask the school office to link your child to this account."
        action={{ label: 'Switch role', onClick: () => navigate('/switch') }}
      />
    )
  }

  const account = getFeeAccount(child.id)
  if (!account) {
    return <EmptyState module="fin" title="Fee details not available" description="Contact the accounts office to set up the fee account." />
  }

  const payments = getPayments(child.id)
  const paidPct = account.annualFee ? Math.round((account.paid / account.annualFee) * 100) : 0
  const next = account.instalments.find((i) => instalmentRemaining(i) > 0)
  const nextPill = next ? duePill(next) : undefined
  const paidCount = account.instalments.filter((i) => instalmentRemaining(i) === 0).length
  const grossFees = account.heads.reduce((s, h) => s + h.amount, 0)
  const openPay = (amount: number) => setPay({ open: true, amount })
  /** Everything outstanding up to and including this instalment (payments settle the oldest first). */
  const amountUpTo = (inst: FeeInstalment) =>
    account.instalments.filter((i) => i.dueDate <= inst.dueDate).reduce((s, i) => s + instalmentRemaining(i), 0)
  const paymentByReceipt = (receiptNo?: string) => payments.find((p) => p.receiptNo === receiptNo)
  const downloadReceipt = (receiptNo?: string) => toast.success('Receipt downloaded', { description: receiptNo })
  const viewReceipt = (receiptNo?: string) => navigate(`/print/receipt/${paymentByReceipt(receiptNo)?.id ?? receiptNo}`)

  const historyColumns: Column<Payment>[] = [
    {
      id: 'date',
      header: 'Date',
      accessor: (p) => `${p.date}${p.time ?? ''}`,
      sortable: true,
      cell: (p) => (
        <span className="whitespace-nowrap">
          {dayMonth(p.date)}
          {p.time && <span className="text-ink3"> · {formatTime(p.time)}</span>}
        </span>
      ),
    },
    { id: 'receipt', header: 'Receipt no.', accessor: (p) => p.receiptNo, cell: (p) => <span className="font-semibold whitespace-nowrap tabular-nums">{p.receiptNo}</span> },
    { id: 'mode', header: 'Mode', accessor: (p) => PAYMENT_MODE_LABEL[p.mode] },
    { id: 'amount', header: 'Amount', align: 'right', accessor: (p) => p.amount, sortable: true, cell: (p) => <MoneyText amount={p.amount} /> },
    {
      id: 'status',
      header: 'Status',
      cell: (p) => (
        <StatusPill variant={PAYMENT_STATUS[p.status].variant} size="sm">
          {PAYMENT_STATUS[p.status].label}
        </StatusPill>
      ),
    },
    {
      id: 'actions',
      header: 'Receipt',
      hideable: false,
      align: 'right',
      cell: (p) => (
        <span className="inline-flex gap-1">
          <Button variant="ghost" size="icon-sm" aria-label={`Download receipt ${p.receiptNo}`} onClick={() => downloadReceipt(p.receiptNo)}>
            <Download />
          </Button>
          <Button variant="ghost" size="icon-sm" aria-label={`View receipt ${p.receiptNo}`} onClick={() => navigate(`/print/receipt/${p.id}`)}>
            <Eye />
          </Button>
        </span>
      ),
    },
  ]

  return (
    <>
      <PageHeader title="Fees" subtitle={`${fullName(child)} · Class ${sectionLabel(child.sectionId)} · ${school.academicYear}`} />

      <div className="grid grid-cols-[minmax(0,11fr)_minmax(0,9fr)] items-start gap-6">
        {/* ── Left (55%): summary and instalments ── */}
        <div className="flex min-w-0 flex-col gap-4">
          <section aria-labelledby="fee-summary" className="rounded-card border border-line bg-paper p-5">
            <div className="flex items-center justify-between gap-3">
              <h2 id="fee-summary" className="text-base font-bold text-ink">
                Fees for {school.academicYear}
              </h2>
              {account.due === 0 && <StatusPill variant="good">All paid</StatusPill>}
            </div>
            <dl className="mt-4 grid grid-cols-3 gap-4">
              <div>
                <dt className="text-xs font-semibold text-ink3">Annual fee</dt>
                <dd>
                  <MoneyText amount={account.annualFee} className="text-2xl font-extrabold" />
                </dd>
              </div>
              <div>
                <dt className="text-xs font-semibold text-ink3">Paid</dt>
                <dd>
                  <MoneyText amount={account.paid} tone="fin" className="text-2xl font-extrabold" />
                </dd>
              </div>
              <div>
                <dt className="text-xs font-semibold text-ink3">Due</dt>
                <dd>
                  <MoneyText amount={account.due} tone={account.due ? 'default' : 'muted'} className="text-2xl font-extrabold" />
                </dd>
              </div>
            </dl>
            <div
              role="progressbar"
              aria-label="Share of the annual fee paid"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={paidPct}
              className="mt-4 h-2.5 overflow-hidden rounded-full bg-fin-tint ring-1 ring-fin/15 ring-inset"
            >
              <div className="h-full rounded-full bg-fin transition-[width]" style={{ width: `${paidPct}%` }} />
            </div>
            <p className="mt-1.5 text-xs text-ink3">{paidPct}% paid</p>

            {next ? (
              <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-control bg-paper2 px-4 py-3">
                <p className="text-sm text-ink2">
                  Next due: <span className="font-bold text-ink">{formatINR(instalmentRemaining(next))}</span> on {dayMonth(next.dueDate)}
                </p>
                {nextPill && <StatusPill variant={nextPill.variant}>{nextPill.label}</StatusPill>}
              </div>
            ) : (
              <p className="mt-4 rounded-control bg-paper2 px-4 py-3 text-sm text-ink2">Nothing more is due this year.</p>
            )}

            {account.due > 0 ? (
              <Button size="lg" className="mt-4 w-full bg-fin text-white hover:bg-fin/90" onClick={() => openPay(account.due)}>
                <IndianRupee />
                Pay {formatINR(account.due)}
              </Button>
            ) : (
              <Button size="lg" disabled className="mt-4 w-full bg-paper2 text-ink2 ring-1 ring-line ring-inset disabled:opacity-100">
                <CircleCheck className="text-good" />
                All fees paid
              </Button>
            )}
          </section>

          <SectionCard title="Instalments" aside={`${paidCount} of ${account.instalments.length} paid`}>
            <ul className="divide-y divide-line">
              {account.instalments.map((inst) => {
                const remaining = instalmentRemaining(inst)
                const paid = remaining === 0
                const partPaid = !paid && (inst.paidAmount ?? 0) > 0
                const pill = paid ? undefined : duePill(inst)
                return (
                  <li key={inst.name} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-5 py-4">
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
                        {inst.name}
                        <MoneyText amount={inst.amount} className="font-bold" />
                      </p>
                      <p className="text-xs text-ink3">
                        {paid
                          ? `Paid ${inst.paidOn ? dayMonth(inst.paidOn) : ''} · ${inst.receiptNo ?? ''}`
                          : partPaid
                            ? `${formatINR(inst.paidAmount ?? 0)} paid · ${formatINR(remaining)} left · due ${dayMonth(inst.dueDate)}`
                            : `Due ${dayMonth(inst.dueDate)}`}
                      </p>
                    </div>
                    {paid ? (
                      <div className="flex items-center gap-1">
                        <Button size="sm" variant="outline" onClick={() => downloadReceipt(inst.receiptNo)}>
                          <Download />
                          Download receipt
                        </Button>
                        <Button size="sm" variant="ghost" onClick={() => viewReceipt(inst.receiptNo)}>
                          View
                        </Button>
                      </div>
                    ) : (
                      <div className="flex items-center gap-2">
                        {pill && (
                          <StatusPill variant={pill.variant} size="sm">
                            {pill.label}
                          </StatusPill>
                        )}
                        <Button size="sm" className="bg-fin text-white hover:bg-fin/90" onClick={() => openPay(amountUpTo(inst))}>
                          Pay now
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
              <span className="text-base font-bold text-ink">Fee structure</span>
              <span className="flex items-center gap-2 text-sm text-ink3">
                Class {sectionLabel(child.sectionId).split('-')[0]}
                <ChevronDown className={cn('size-4 transition-transform', structureOpen && 'rotate-180')} aria-hidden />
              </span>
            </button>
            {structureOpen && (
              <dl id="fee-structure" className="border-t border-line px-5 py-2 text-sm">
                {account.heads.map((h) => (
                  <div key={h.name} className="flex items-center justify-between py-2">
                    <dt className="text-ink2">{h.name}</dt>
                    <dd>
                      <MoneyText amount={h.amount} className="font-medium" />
                    </dd>
                  </div>
                ))}
                {account.concessions.length > 0 && (
                  <>
                    <div className="flex items-center justify-between border-t border-line py-2">
                      <dt className="text-ink2">Total fees</dt>
                      <dd>
                        <MoneyText amount={grossFees} className="font-medium" />
                      </dd>
                    </div>
                    {account.concessions.map((c) => (
                      <div key={c.name} className="flex items-center justify-between py-2">
                        <dt className="font-medium text-fin">{c.name}</dt>
                        <dd className="font-semibold text-fin tabular-nums">−{formatINR(c.amount)}</dd>
                      </div>
                    ))}
                  </>
                )}
                <div className="flex items-center justify-between border-t border-line py-2.5">
                  <dt className="font-bold text-ink">{account.concessions.length ? 'Total payable' : 'Total'}</dt>
                  <dd>
                    <MoneyText amount={account.annualFee} className="font-extrabold" />
                  </dd>
                </div>
                {!account.heads.some((h) => h.name === 'Transport') && (
                  <p className="pb-2 text-xs text-ink3">Transport is not included: {child.firstName} doesn't use the school bus.</p>
                )}
              </dl>
            )}
          </section>

          <section aria-labelledby="payment-history">
            <div className="mb-2 flex items-baseline justify-between gap-3">
              <h2 id="payment-history" className="text-base font-bold text-ink">
                Payment history
              </h2>
              <span className="text-sm text-ink3">
                {payments.length} {payments.length === 1 ? 'payment' : 'payments'}
              </span>
            </div>
            <DataTable
              label="Payment history"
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
                  title="No payments yet"
                  description="Payments you make appear here with their receipts."
                  action={account.due > 0 ? { label: `Pay ${formatINR(account.due)}`, onClick: () => openPay(account.due) } : undefined}
                />
              }
            />
            <p className="mt-2 text-xs text-ink3">
              Last updated {formatDate(parseISODate(TODAY_ISO))}. Receipts are also sent to the parent's registered email.
            </p>
          </section>
        </div>
      </div>

      <PayFeesDialog open={pay.open} onOpenChange={(open) => setPay((s) => ({ ...s, open }))} student={child} defaultAmount={pay.amount} />
    </>
  )
}
