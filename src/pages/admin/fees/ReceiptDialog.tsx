import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Ban, MessageCircle, Printer } from 'lucide-react'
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
import { Dialog, StatusPill, toast } from '@/components/app'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'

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
 */
export function ReceiptDialog({ open, onOpenChange, payment: given }: ReceiptDialogProps) {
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
        if (!next) setCancelling(null)
        onOpenChange(next)
      }}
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
        (cancelling ? (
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
            {canCancel && !payment.cancelled && (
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
                <p className="font-bold text-ink">{school.name}</p>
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
                  <th scope="col" className="px-4 py-2 text-right font-semibold">
                    Amount
                  </th>
                </tr>
              </thead>
              <tbody>
                {(payment.lines ?? [{ label: payment.head, amount: payment.amount }]).map((line) => (
                  <tr key={line.label} className="border-t border-line">
                    <td className="px-4 py-2 text-ink">School fees · {line.label}</td>
                    <td className="px-4 py-2 text-right text-ink tabular-nums">{formatINR(line.amount)}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr className="border-t border-line bg-paper2">
                  <th scope="row" className="px-4 py-2 text-left font-bold text-ink">
                    Total received
                  </th>
                  <td className="px-4 py-2 text-right text-base font-extrabold text-ink tabular-nums">{formatINR(payment.amount)}</td>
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
      <dd className={strong ? 'font-bold text-ink' : 'font-medium text-ink'}>{value}</dd>
    </div>
  )
}
