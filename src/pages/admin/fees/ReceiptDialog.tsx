import { useNavigate } from 'react-router-dom'
import { MessageCircle, Printer } from 'lucide-react'
import { amountInWords, formatDate, formatINR, formatTime, parseISODate } from '@/lib/format'
import { PAYMENT_MODE_LABEL } from '@/lib/fees'
import { fullName, getGuardiansOf, getStaff, getStudent, paymentChannel, school, sectionLabel, type Payment } from '@/mock'
import { Dialog, toast } from '@/components/app'
import { Button } from '@/components/ui/button'

const REFERENCE_LABEL: Partial<Record<Payment['mode'], string>> = { cheque: 'Cheque no.', dd: 'DD no.', upi: 'UPI ref.', card: 'Approval code' }

/** Who took the payment, for receipts and lists. */
export function cashierOf(p: Payment): string {
  if (p.collectedBy) return getStaff(p.collectedBy)?.name ?? p.collectedBy
  return paymentChannel(p) === 'online' ? 'Online · parent app' : 'Fees counter'
}

interface ReceiptDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  payment?: Payment
}

/** A fee receipt: school header, student, particulars, amount in words, mode and cashier. Print opens the print page. */
export function ReceiptDialog({ open, onOpenChange, payment }: ReceiptDialogProps) {
  const navigate = useNavigate()
  const student = payment ? getStudent(payment.studentId) : undefined
  const guardian = student ? getGuardiansOf(student.id)[0] : undefined

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={payment ? `Receipt ${payment.receiptNo}` : 'Receipt'}
      description={payment ? `${formatINR(payment.amount)} received · ${PAYMENT_MODE_LABEL[payment.mode]}` : undefined}
      footer={
        payment && (
          <>
            <Button
              variant="outline"
              onClick={() =>
                toast.success('Receipt sent on WhatsApp', { description: guardian ? `${guardian.name} · ${guardian.phone}` : payment.receiptNo })
              }
            >
              <MessageCircle />
              Send on WhatsApp
            </Button>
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
        )
      }
    >
      {payment && student && (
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
            <Field label="Student" value={fullName(student)} strong />
            <Field label="Class" value={`${sectionLabel(student.sectionId)} · Roll ${student.rollNo}`} />
            <Field label="Admission no." value={student.admissionNo} />
            <Field label="Parent" value={guardian?.name ?? '—'} />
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
              <tr className="border-t border-line">
                <td className="px-4 py-2 text-ink">School fees · {payment.head}</td>
                <td className="px-4 py-2 text-right text-ink tabular-nums">{formatINR(payment.amount)}</td>
              </tr>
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
              value={`${PAYMENT_MODE_LABEL[payment.mode]}${payment.reference ? ` · ${REFERENCE_LABEL[payment.mode] ?? 'Ref.'} ${payment.reference}` : ''}`}
            />
            <Field label="Cashier" value={cashierOf(payment)} />
            {payment.remarks && (
              <div className="col-span-2">
                <Field label="Remarks" value={payment.remarks} />
              </div>
            )}
          </dl>
        </article>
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
