import { useEffect, useState } from 'react'
import { CircleCheck, CreditCard, Download, Landmark, LoaderCircle, Smartphone, type LucideIcon } from 'lucide-react'
import { cn } from '@/lib/utils'
import { amountInWords, formatDate, formatINR, formatTime, parseISODate } from '@/lib/format'
import { instalmentRemaining, PAYMENT_MODE_LABEL } from '@/lib/fees'
import { getFeeAccount, type Payment, type PaymentMode, type Student } from '@/mock'
import { useDataStore } from '@/store'
import { Dialog, toast } from '@/components/app'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'

const STEPS = ['Amount', 'Processing', 'Receipt']
const TITLES = ['Pay fees', 'Processing payment', 'Payment successful']
const METHODS: { mode: PaymentMode; label: string; hint: string; icon: LucideIcon }[] = [
  { mode: 'upi', label: 'UPI', hint: 'GPay, PhonePe, Paytm or any UPI app', icon: Smartphone },
  { mode: 'card', label: 'Card', hint: 'Debit or credit card', icon: CreditCard },
  { mode: 'netbanking', label: 'Net banking', hint: 'All major Indian banks', icon: Landmark },
]

interface PayFeesDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  student: Student
  /** Pre-filled amount, e.g. the total due or what's due up to a chosen instalment. */
  defaultAmount: number
}

/**
 * Online fee payment: amount + method → processing (1.5 s) → receipt. The payment is recorded in the
 * store the moment it succeeds, so closing the dialog on the receipt step never loses it.
 */
export function PayFeesDialog({ open, onOpenChange, student, defaultAmount }: PayFeesDialogProps) {
  const payFees = useDataStore((s) => s.payFees)
  const [step, setStep] = useState(0)
  const [amountText, setAmountText] = useState(String(defaultAmount))
  const [mode, setMode] = useState<PaymentMode>('upi')
  const [touched, setTouched] = useState(false)
  const [payment, setPayment] = useState<Payment>()

  const account = getFeeAccount(student.id)
  const due = account?.due ?? 0
  const nextInstalment = account?.instalments.find((i) => instalmentRemaining(i) > 0)
  const amount = Number(amountText || 0)
  const error = !amount ? 'Enter the amount to pay.' : amount > due ? `The most you can pay now is ${formatINR(due)}.` : ''

  // Fresh form every time the dialog opens.
  useEffect(() => {
    if (!open) return
    setStep(0)
    setAmountText(String(defaultAmount))
    setMode('upi')
    setTouched(false)
    setPayment(undefined)
  }, [open, defaultAmount])

  // Step 2: pretend to talk to the gateway for 1.5 s, then record the payment.
  useEffect(() => {
    if (step !== 1) return
    const timer = setTimeout(() => {
      const result = payFees({ studentId: student.id, amount, mode })
      if (result) {
        setPayment(result)
        setStep(2)
      } else {
        toast.error('Payment failed', { description: 'Nothing is due right now.' })
        setStep(0)
      }
    }, 1500)
    return () => clearTimeout(timer)
  }, [step, amount, mode, payFees, student.id])

  function submit() {
    setTouched(true)
    if (!error) setStep(1)
  }

  const chips: [string, number][] = [['Full due', due]]
  if (nextInstalment && instalmentRemaining(nextInstalment) !== due) chips.push([nextInstalment.name, instalmentRemaining(nextInstalment)])

  return (
    <Dialog
      open={open}
      // Can't be dismissed while the payment is processing.
      onOpenChange={(o) => step !== 1 && onOpenChange(o)}
      steps={STEPS}
      currentStep={step}
      title={TITLES[step]}
      description={step === 0 ? `${student.firstName} ${student.lastName} · ${formatINR(due)} due` : undefined}
      footer={
        step === 0 ? (
          <>
            <Button variant="outline" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button className="bg-fin text-white hover:bg-fin/90" onClick={submit}>
              Pay {amount ? formatINR(amount) : ''}
            </Button>
          </>
        ) : step === 2 && payment ? (
          <>
            <Button variant="outline" onClick={() => toast.success('Receipt downloaded', { description: payment.receiptNo })}>
              <Download />
              Download receipt
            </Button>
            <Button onClick={() => onOpenChange(false)}>Done</Button>
          </>
        ) : undefined
      }
    >
      {step === 0 && (
        <div className="flex flex-col gap-5">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="pay-amount" className="text-ink2">
              Amount
            </Label>
            <div className="relative">
              <span className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-lg font-bold text-ink3">₹</span>
              <Input
                id="pay-amount"
                inputMode="numeric"
                autoComplete="off"
                value={amountText}
                onChange={(e) => setAmountText(e.target.value.replace(/\D/g, '').slice(0, 7))}
                aria-invalid={Boolean(touched && error)}
                aria-describedby="pay-amount-hint"
                className="h-12 pl-8 text-lg font-bold tabular-nums"
              />
            </div>
            <p id="pay-amount-hint" className="min-h-4 text-xs text-ink3">
              {touched && error ? <span className="font-medium text-bad">{error}</span> : amount ? amountInWords(amount) : ''}
            </p>
            <div className="flex flex-wrap items-center gap-2">
              {chips.map(([label, value]) => (
                <button
                  key={label}
                  type="button"
                  onClick={() => setAmountText(String(value))}
                  className={cn(
                    'cursor-pointer rounded-full border px-3 py-1 text-xs font-semibold',
                    amount === value ? 'border-role bg-role-tint text-role' : 'border-line text-ink2 hover:bg-paper2',
                  )}
                >
                  {label} · {formatINR(value)}
                </button>
              ))}
              <span className="text-xs font-medium text-ink2">Partial payment allowed</span>
            </div>
          </div>

          <fieldset>
            <legend className="mb-2 text-sm font-medium text-ink2">Payment method</legend>
            <div role="radiogroup" aria-label="Payment method" className="grid gap-2">
              {METHODS.map((m) => {
                const on = mode === m.mode
                return (
                  <button
                    key={m.mode}
                    type="button"
                    role="radio"
                    aria-checked={on}
                    onClick={() => setMode(m.mode)}
                    className={cn(
                      'flex cursor-pointer items-center gap-3 rounded-control border p-3 text-left transition-colors',
                      on ? 'border-role bg-role-tint' : 'border-line hover:bg-paper2',
                    )}
                  >
                    <span aria-hidden className={cn('flex size-4 shrink-0 items-center justify-center rounded-full border-2', on ? 'border-role' : 'border-ink3/40')}>
                      {on && <span className="size-2 rounded-full bg-role" />}
                    </span>
                    <m.icon className="size-5 shrink-0 text-ink2" aria-hidden />
                    <span className="min-w-0 flex-1">
                      <span className="block text-sm font-semibold text-ink">{m.label}</span>
                      <span className="block text-xs text-ink3">{m.hint}</span>
                    </span>
                  </button>
                )
              })}
            </div>
          </fieldset>
        </div>
      )}

      {step === 1 && (
        <div role="status" aria-live="polite" className="flex flex-col items-center gap-3 py-10 text-center">
          <LoaderCircle className="size-10 animate-spin text-role" aria-hidden />
          <p className="text-sm font-semibold text-ink">
            Processing {formatINR(amount)} by {PAYMENT_MODE_LABEL[mode]}…
          </p>
          <p className="text-xs text-ink3">Please don't close this window.</p>
        </div>
      )}

      {step === 2 && payment && (
        <div className="flex flex-col items-center py-2 text-center">
          <span className="flex size-16 items-center justify-center rounded-full ring-4 ring-good/20">
            <CircleCheck className="size-14 text-good" strokeWidth={1.75} aria-hidden />
          </span>
          <p className="mt-3 text-2xl font-extrabold text-ink">Paid {formatINR(payment.amount)}</p>
          <p className="text-sm text-ink3">{amountInWords(payment.amount)}</p>
          <dl className="mt-5 grid w-full grid-cols-2 gap-x-4 gap-y-3 rounded-card bg-paper2 p-4 text-left text-sm">
            <Detail label="Receipt number" value={payment.receiptNo} />
            <Detail label="Date and time" value={`${formatDate(parseISODate(payment.date), { year: true })}, ${payment.time ? formatTime(payment.time) : ''}`} />
            <Detail label="Paid by" value={PAYMENT_MODE_LABEL[payment.mode]} />
            <Detail label="Towards" value={payment.head} />
            <Detail label="Balance due" value={formatINR(due)} />
          </dl>
        </div>
      )}
    </Dialog>
  )
}

function Detail({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="text-xs text-ink3">{label}</dt>
      <dd className="font-semibold text-ink">{value}</dd>
    </div>
  )
}
