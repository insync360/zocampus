import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Ban, Check, MessageCircle, Printer, Undo2, X } from 'lucide-react'
import { amountInWords, formatDate, formatDateTime, formatINR, formatTime, parseISODate } from '@/lib/format'
import { PAYMENT_MODE_LABEL } from '@/lib/fees'
import { newIdempotencyKey } from '@/lib/api'
import { useCan } from '@/lib/permissions'
import { fullName, getGuardiansOf, getPaymentById, getStaff, getStudent, paymentChannel, school, sectionLabel, type Payment } from '@/mock'
import { useLiveData } from '@/store'
import { useDataSource } from '@/data/source'
import { actionErrorMessage } from '@/data/people/actions'
import { useCounterActions } from '@/data/fees/counter-actions'
import { COUNTER_LIMITS } from '@shared/fee-counter'
import { CONCESSION_LIMITS, REFUND_MODES, type RefundMode } from '@shared/fee-concessions'
import { Dialog, StatusPill, toast } from '@/components/app'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Textarea } from '@/components/ui/textarea'
import { useYearWriteBlock } from '@/data/years/mode'

const REFERENCE_LABEL: Partial<Record<Payment['mode'], string>> = { cheque: 'Cheque no.', dd: 'DD no.', upi: 'UPI ref.', card: 'Approval code' }

/** Who took the payment, for receipts and lists. */
export function cashierOf(p: Payment): string {
  if (p.collectedByName) return p.collectedByName
  if (p.collectedBy) return getStaff(p.collectedBy)?.name ?? p.collectedBy
  return paymentChannel(p) === 'online' ? 'Online · parent app' : 'Fees counter'
}

/**
 * The student, class, admission number and parent a receipt names: as the API's receipt records them (Prompt 17), else
 * from the student's record.
 */
export function receiptParty(
  p: Payment,
): { name: string; section: string; rollNo: number | null; admissionNo: string; parent: string } | undefined {
  if (p.party) {
    return {
      name: p.party.name,
      section: p.party.classLabel ?? '—',
      rollNo: p.party.rollNo,
      admissionNo: p.party.admissionNo,
      parent: p.party.parent ?? '—',
    }
  }
  const student = getStudent(p.studentId)
  if (!student) return undefined
  return {
    name: fullName(student),
    section: sectionLabel(student.sectionId),
    rollNo: student.rollNo,
    admissionNo: student.admissionNo,
    parent: getGuardiansOf(student.id)[0]?.name ?? '—',
  }
}

interface ReceiptDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  payment?: Payment
}

/**
 * A fee receipt: school header, student, particulars, amount in words, mode and cashier. Print opens the print page.
 * In an API session someone with Finance approve can cancel it, with a reason (Prompt 17): it stays, marked cancelled.
 * Prompt 18: Finance edit can ask for money to be handed back from it (a refund, with a reason: the way after the day
 * closed), and Finance approve approves or rejects it; an approved refund is a ledger entry naming this receipt.
 */
export function ReceiptDialog({ open, onOpenChange, payment: given }: ReceiptDialogProps) {
  const yearLock = useYearWriteBlock()
  useLiveData()
  const navigate = useNavigate()
  const source = useDataSource()
  const canCancel = useCan('finance.approve') && source === 'api'
  const { cancelReceipt } = useCounterActions()
  // The receipt as it is now (a cancellation made in this dialog shows at once).
  const payment = given ? (getPaymentById(given.id) ?? given) : undefined
  const party = payment ? receiptParty(payment) : undefined
  const guardian = payment ? getGuardiansOf(payment.studentId)[0] : undefined
  const [cancelling, setCancelling] = useState<{ reason: string; key: string; touched: boolean; failed?: string } | null>(null)
  const [saving, setSaving] = useState(false)
  // The server's rule (COUNTER_LIMITS.minReason characters, trimmed), checked here first.
  const reasonError =
    cancelling && cancelling.reason.trim().length < COUNTER_LIMITS.minReason
      ? `Give a reason of at least ${COUNTER_LIMITS.minReason} characters.`
      : ''
  const shownError = cancelling?.touched ? reasonError || cancelling.failed || '' : ''
  // Prompt 19: a payment a parent made through the gateway is never cancelled (the money is with the bank): it is
  // refunded. The API refuses the cancellation too.
  const paidOnline = Boolean(payment) && source === 'api' && paymentChannel(payment!) === 'online'

  // Prompt 18: refunds.
  const { requestRefund, decideRefund } = useCounterActions()
  const canAskRefund = useCan('finance.edit') && source === 'api'
  const canDecideRefund = canCancel
  const standing = (payment?.refunds ?? []).filter((f) => f.status !== 'rejected')
  // In paise: rupee amounts with paise don't subtract exactly as floats.
  const paise = (rupees: number) => Math.round(rupees * 100)
  const refundable = payment ? (paise(payment.amount) - standing.reduce((t, f) => t + paise(f.amount), 0)) / 100 : 0
  const [refunding, setRefunding] = useState<{
    amount: string
    mode: RefundMode
    reference: string
    reason: string
    key: string
    touched: boolean
    failed?: string
  } | null>(null)
  const refundAmount = Math.round(Number(refunding?.amount || 0) * 100) / 100
  const refundError = !refunding
    ? ''
    : !refundAmount
      ? 'Enter the amount to hand back.'
      : paise(refundAmount) > paise(refundable)
        ? `Only ${formatINR(refundable)} of this receipt can still be refunded.`
        : refunding.reason.trim().length < CONCESSION_LIMITS.minReason
          ? `Give a reason of at least ${CONCESSION_LIMITS.minReason} characters.`
          : ''
  const shownRefundError = refunding?.touched ? refundError || refunding.failed || '' : ''

  async function confirmRefund() {
    if (!payment || !refunding || saving) return
    setRefunding({ ...refunding, touched: true, failed: undefined })
    if (refundError) return
    setSaving(true)
    try {
      await requestRefund(
        payment.id,
        { amount: refundAmount, mode: refunding.mode, reference: refunding.reference, reason: refunding.reason },
        refunding.key,
      )
      toast.success('Refund asked for', { description: `${formatINR(refundAmount)} from ${payment.receiptNo} · waiting for approval` })
      setRefunding(null)
    } catch (error) {
      setRefunding((r) => (r ? { ...r, touched: true, failed: actionErrorMessage(error) } : r))
      toast.error('Could not ask for the refund', { description: actionErrorMessage(error) })
    } finally {
      setSaving(false)
    }
  }

  async function decide(refundId: string, decision: 'approved' | 'rejected') {
    if (!payment || saving) return
    setSaving(true)
    try {
      await decideRefund(payment.id, refundId, decision)
      toast.success(decision === 'approved' ? 'Refund approved' : 'Refund rejected', {
        description: decision === 'approved' ? 'It is in the ledger, against this receipt.' : payment.receiptNo,
      })
    } catch (error) {
      toast.error(decision === 'approved' ? 'Could not approve the refund' : 'Could not reject the refund', {
        description: actionErrorMessage(error),
      })
    } finally {
      setSaving(false)
    }
  }

  async function confirmCancel() {
    if (!payment || !cancelling || saving) return
    setCancelling({ ...cancelling, touched: true, failed: undefined })
    if (reasonError) return
    setSaving(true)
    try {
      await cancelReceipt(payment.id, cancelling.reason, cancelling.key)
      toast.success('Receipt cancelled', { description: `${payment.receiptNo} · the amount is back on the account` })
      setCancelling(null)
    } catch (error) {
      // Shown beside the reason as well as in a toast, so a refusal is never silent.
      setCancelling((c) => (c ? { ...c, touched: true, failed: actionErrorMessage(error) } : c))
      toast.error('Could not cancel the receipt', { description: actionErrorMessage(error) })
    } finally {
      setSaving(false)
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) {
          setCancelling(null)
          setRefunding(null)
        }
        onOpenChange(next)
      }}
      // Wide enough that the receipt reads like the printed one and its four actions fit on one row on a laptop.
      size="lg"
      title={payment ? `Receipt ${payment.receiptNo}` : 'Receipt'}
      description={
        payment
          ? payment.cancelled
            ? `Cancelled · ${formatINR(payment.amount)} · ${PAYMENT_MODE_LABEL[payment.mode]}`
            : `${formatINR(payment.amount)} received · ${PAYMENT_MODE_LABEL[payment.mode]}`
          : undefined
      }
      footer={
        payment &&
        (refunding ? (
          <>
            <Button variant="outline" onClick={() => setRefunding(null)} disabled={saving}>
              Back
            </Button>
            <Button onClick={() => void confirmRefund()} disabled={saving}>
              <Undo2 />
              {saving ? 'Asking…' : 'Ask for refund'}
            </Button>
          </>
        ) : cancelling ? (
          <>
            <Button variant="outline" onClick={() => setCancelling(null)} disabled={saving}>
              Keep receipt
            </Button>
            <Button variant="destructive" onClick={() => void confirmCancel()} disabled={saving}>
              <Ban />
              {saving ? 'Cancelling…' : 'Cancel receipt'}
            </Button>
          </>
        ) : (
          <>
            {/* Not against a cheque or DD: it may still bounce (the API refuses it too). */}
            {canAskRefund && !yearLock.blocked && !payment.cancelled && refundable > 0 && payment.mode !== 'cheque' && payment.mode !== 'dd' && (
              <Button
                variant="outline"
                onClick={() =>
                  setRefunding({ amount: String(refundable), mode: 'cash', reference: '', reason: '', key: newIdempotencyKey(), touched: false })
                }
              >
                <Undo2 />
                Refund
              </Button>
            )}
            {canCancel && !yearLock.blocked && !paidOnline && !payment.cancelled && standing.length === 0 && (
              <Button variant="outline" onClick={() => setCancelling({ reason: '', key: newIdempotencyKey(), touched: false })}>
                <Ban />
                Cancel receipt
              </Button>
            )}
            {!payment.cancelled && (
              <Button
                variant="outline"
                onClick={() =>
                  toast.success('Receipt sent on WhatsApp', {
                    description: guardian ? `${guardian.name} · ${guardian.phone}` : (party?.parent ?? payment.receiptNo),
                  })
                }
              >
                <MessageCircle />
                Send on WhatsApp
              </Button>
            )}
            <Button
              onClick={() => {
                onOpenChange(false)
                navigate(`/print/receipt/${payment.id}`)
              }}
            >
              <Printer />
              Print
            </Button>
          </>
        ))
      }
    >
      {payment && party && (
        <div className="flex flex-col gap-3">
          {payment.cancelled && (
            <p className="flex flex-wrap items-center gap-2 rounded-control border border-line px-3 py-2 text-sm text-ink2">
              <StatusPill variant="bad" size="sm">
                Cancelled
              </StatusPill>
              {payment.cancelled.reason || 'This receipt was cancelled.'}
              {payment.cancelled.byName && (
                <span className="text-xs text-ink3">
                  {payment.cancelled.byName}
                  {payment.cancelled.at && ` · ${formatDateTime(payment.cancelled.at)}`}
                </span>
              )}
            </p>
          )}
          {paidOnline && canCancel && !payment.cancelled && (
            <p className="rounded-control border border-line px-3 py-2 text-xs text-ink2">
              An online payment can&apos;t be cancelled: refund it instead.
            </p>
          )}
          {payment.refunds && payment.refunds.length > 0 && (
            <section aria-label="Refunds" className="flex flex-col divide-y divide-line rounded-control border border-line">
              {payment.refunds.map((f) => (
                <div key={f.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 text-sm">
                  <StatusPill variant={f.status === 'approved' ? 'good' : f.status === 'pending' ? 'warn' : 'neutral'} size="sm">
                    {f.status === 'approved' ? 'Refunded' : f.status === 'pending' ? 'Refund waiting' : 'Refund rejected'}
                  </StatusPill>
                  <span className="font-semibold text-ink tabular-nums">{formatINR(f.amount)}</span>
                  <span className="text-ink2">
                    {PAYMENT_MODE_LABEL[f.mode]}
                    {f.reference ? ` · ${f.reference}` : ''} · {f.reason}
                  </span>
                  <span className="text-xs text-ink3">
                    Asked by {f.requestedByName}
                    {f.decidedByName ? ` · ${f.status === 'approved' ? 'approved' : 'rejected'} by ${f.decidedByName}` : ''}
                  </span>
                  {f.status === 'pending' && canDecideRefund && (
                    <span className="ml-auto flex flex-wrap gap-2">
                      <Button size="sm" variant="outline" disabled={saving || yearLock.blocked} onClick={() => void decide(f.id, 'rejected')}>
                        <X />
                        Reject
                      </Button>
                      <Button size="sm" disabled={saving || yearLock.blocked} onClick={() => void decide(f.id, 'approved')}>
                        <Check />
                        Approve refund
                      </Button>
                    </span>
                  )}
                </div>
              ))}
            </section>
          )}
          {refunding && (
            <div className="grid grid-cols-1 gap-3 rounded-control border border-line p-3 sm:grid-cols-2">
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="refund-amount" className="text-ink2">
                  Amount to hand back (₹)
                </Label>
                <Input
                  id="refund-amount"
                  inputMode="decimal"
                  autoComplete="off"
                  value={refunding.amount}
                  onChange={(e) => {
                    // Rupees, with up to two decimals (paise).
                    const v = e.target.value.replace(/[^\d.]/g, '')
                    if (/^\d{0,7}(\.\d{0,2})?$/.test(v)) setRefunding({ ...refunding, amount: v, failed: undefined })
                  }}
                />
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="refund-mode" className="text-ink2">
                  Handed back as
                </Label>
                <Select
                  value={refunding.mode}
                  // Cash carries no reference: one typed for another mode is dropped.
                  onValueChange={(v) => setRefunding({ ...refunding, mode: v as RefundMode, reference: v === 'cash' ? '' : refunding.reference })}
                >
                  <SelectTrigger id="refund-mode" className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {REFUND_MODES.map((m) => (
                      <SelectItem key={m} value={m}>
                        {PAYMENT_MODE_LABEL[m]}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              {refunding.mode !== 'cash' && (
                <div className="flex flex-col gap-1.5 sm:col-span-2">
                  <Label htmlFor="refund-ref" className="text-ink2">
                    Reference <span className="font-normal text-ink3">(optional)</span>
                  </Label>
                  <Input
                    id="refund-ref"
                    autoComplete="off"
                    value={refunding.reference}
                    onChange={(e) => setRefunding({ ...refunding, reference: e.target.value.slice(0, CONCESSION_LIMITS.reference) })}
                  />
                </div>
              )}
              <div className="flex flex-col gap-1.5 sm:col-span-2">
                <Label htmlFor="refund-reason" className="text-ink2">
                  Why is the money handed back?
                </Label>
                <Textarea
                  id="refund-reason"
                  rows={2}
                  value={refunding.reason}
                  onChange={(e) => setRefunding({ ...refunding, reason: e.target.value.slice(0, CONCESSION_LIMITS.reason), failed: undefined })}
                  placeholder="e.g. Paid twice; the day was already closed"
                  aria-invalid={Boolean(shownRefundError)}
                  aria-describedby="refund-hint"
                />
                {shownRefundError ? (
                  <p id="refund-hint" role="alert" className="text-xs font-medium text-bad">
                    {shownRefundError}
                  </p>
                ) : (
                  <p id="refund-hint" className="text-xs text-ink3">
                    It waits for approval. Approved, it goes in the ledger against this receipt; nothing is deleted. Cash handed
                    back isn&apos;t taken out of a day&apos;s counter totals.
                  </p>
                )}
              </div>
            </div>
          )}
          {cancelling && (
            <div className="flex flex-col gap-1.5 rounded-control border border-line p-3">
              <Label htmlFor="cancel-reason" className="text-ink2">
                Why is this receipt cancelled?
              </Label>
              <Textarea
                id="cancel-reason"
                rows={2}
                autoFocus
                value={cancelling.reason}
                onChange={(e) => setCancelling({ ...cancelling, reason: e.target.value.slice(0, COUNTER_LIMITS.reason), failed: undefined })}
                placeholder="e.g. Collected against the wrong student"
                aria-invalid={Boolean(shownError)}
                aria-describedby="cancel-reason-hint"
              />
              {shownError ? (
                <p id="cancel-reason-hint" role="alert" className="text-xs font-medium text-bad">
                  {shownError}
                </p>
              ) : (
                <p id="cancel-reason-hint" className="text-xs text-ink3">
                  The amount goes back on the account. The receipt stays, marked cancelled, and its number is never used again.
                </p>
              )}
            </div>
          )}
          <article aria-label={`Fee receipt ${payment.receiptNo}`} className="overflow-hidden rounded-card border border-line text-sm">
            <header className="flex items-center gap-3 border-b border-line bg-paper2 px-4 py-3">
              <img src={school.logoUrl} alt="" className="size-10 shrink-0" />
              <div className="min-w-0">
                <p className="font-bold break-words text-ink">{school.name}</p>
                <p className="truncate text-xs text-ink3">{school.address}</p>
                <p className="text-xs text-ink3">
                  {school.board} · Fee receipt · {school.academicYear}
                </p>
              </div>
            </header>

            <dl className="grid grid-cols-2 gap-x-4 gap-y-2.5 px-4 py-3">
              <Field label="Receipt no." value={payment.receiptNo} strong />
              <Field
                label="Date"
                value={`${formatDate(parseISODate(payment.date), { year: true })}${payment.time ? `, ${formatTime(payment.time)}` : ''}`}
              />
              <Field label="Student" value={party.name} strong />
              <Field label="Class" value={`${party.section}${party.rollNo ? ` · Roll ${party.rollNo}` : ''}`} />
              <Field label="Admission no." value={party.admissionNo} />
              <Field label="Parent" value={party.parent} />
            </dl>

            <table className="w-full border-t border-line">
              <caption className="sr-only">Particulars</caption>
              <thead>
                <tr className="text-xs text-ink3">
                  <th scope="col" className="px-4 py-2 text-left font-semibold">
                    Particulars
                  </th>
                  <th scope="col" className="px-4 py-2 text-right font-semibold whitespace-nowrap">
                    Amount
                  </th>
                </tr>
              </thead>
              <tbody>
                {(payment.lines ?? [{ label: payment.head, amount: payment.amount }]).map((line) => (
                  <tr key={line.label} className="border-t border-line">
                    <td className="px-4 py-2 text-ink">School fees · {line.label}</td>
                    <td className="px-4 py-2 text-right whitespace-nowrap text-ink tabular-nums">{formatINR(line.amount)}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr className="border-t border-line bg-paper2">
                  <th scope="row" className="px-4 py-2 text-left font-bold text-ink">
                    Total received
                  </th>
                  <td className="px-4 py-2 text-right text-base font-extrabold whitespace-nowrap text-ink tabular-nums">{formatINR(payment.amount)}</td>
                </tr>
              </tfoot>
            </table>
            <p className="border-t border-line px-4 py-2 text-xs font-medium text-ink2">{amountInWords(payment.amount)}</p>

            <dl className="grid grid-cols-2 gap-x-4 gap-y-2.5 border-t border-line px-4 py-3">
              <Field
                label="Mode"
                value={`${PAYMENT_MODE_LABEL[payment.mode]}${payment.reference ? ` · ${REFERENCE_LABEL[payment.mode] ?? 'Ref.'} ${payment.reference}` : ''}${payment.bank ? ` · ${payment.bank}` : ''}`}
              />
              <Field label="Cashier" value={cashierOf(payment)} />
              {payment.payerName && <Field label="Paid by" value={payment.payerName} />}
              {payment.remarks && (
                <div className="col-span-2">
                  <Field label="Remarks" value={payment.remarks} />
                </div>
              )}
            </dl>
          </article>
        </div>
      )}
    </Dialog>
  )
}

function Field({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs text-ink3">{label}</dt>
      <dd className={strong ? 'font-bold break-words text-ink' : 'font-medium break-words text-ink'}>{value}</dd>
    </div>
  )
}
