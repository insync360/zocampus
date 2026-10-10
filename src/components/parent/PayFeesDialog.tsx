import { useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { CircleCheck, Clock, CreditCard, Download, Eye, Landmark, LoaderCircle, ShieldCheck, Smartphone, type LucideIcon } from 'lucide-react'
import type { ApiOnlineOrder } from '@shared/fee-online'
import { cn } from '@/lib/utils'
import { amountInWords, formatDate, formatINR, formatTime, parseISODate } from '@/lib/format'
import { instalmentRemaining } from '@/lib/fees'
import { ApiError, newIdempotencyKey } from '@/lib/api'
import { getFeeAccount, getPaymentById, type Payment, type PaymentMode, type Student } from '@/mock'
import { useDataStore } from '@/store'
import { useDataSource } from '@/data/source'
import { actionErrorMessage } from '@/data/people/actions'
import { toRupees } from '@/data/fees/normalize'
import { useOnlinePayActions, useOnlinePayConfig } from '@/data/fees/online'
import { translate, useT, type Key, type TFunction } from '@/i18n'
import { Dialog, toast } from '@/components/app'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { openRazorpayCheckout } from './razorpayCheckout'

const METHODS: { mode: PaymentMode; hint: Key<'parentCore'>; icon: LucideIcon }[] = [
  { mode: 'upi', hint: 'pay.hint.upi', icon: Smartphone },
  { mode: 'card', hint: 'pay.hint.card', icon: CreditCard },
  { mode: 'netbanking', hint: 'pay.hint.netbanking', icon: Landmark },
]

/** Translation key for a payment mode (PAYMENT_MODE_LABEL in src/lib/fees.ts has the English). */
export const modeKey = (mode: PaymentMode) => `mode.${mode}` as const

/** Fee heads, instalments ("Term 2") and concessions are data from the fee structure, so they print as stored, like subjects. */
export function feeName(name: string, _t: TFunction<'parentCore'>): string {
  return name
}

interface PayFeesDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  student: Student
  /** Pre-filled amount, e.g. the total due or what's due up to a chosen instalment. */
  defaultAmount: number
  /**
   * API sessions: an order the parent has just come back from the gateway's page for. The dialog opens on the
   * processing step and waits for the server's word on it.
   */
  resumeOrderId?: string
  /**
   * What the gateway's page handed the browser on the way back (a payment was attempted and, the gateway says, made).
   * The dialog passes it to the server and keeps passing it until the server has it; it proves nothing here.
   */
  resumeReturn?: { pid: string; sig: string }
}

/** How often the dialog asks the server about an order, and when it stops asking the parent to wait. */
const POLL_MS = 2000
const SLOW_AFTER_MS = 60_000
/**
 * After the gateway's checkout said a payment was made, an order that still reads `failed` is an earlier attempt's
 * failure (the confirmation of the one that worked is on its way): it isn't believed until this long has passed.
 */
const FAILED_GRACE_MS = 45_000

/** A refusal that won't change by asking again (the order isn't this parent's, or doesn't exist). */
const isFinalRefusal = (error: unknown) =>
  error instanceof ApiError && error.status >= 400 && error.status < 500 && ![401, 408, 429].includes(error.status)

/**
 * Online fee payment.
 *
 * Dev-switcher (mock) session: amount + method → processing (1.5 s) → receipt. The payment is recorded in the store
 * the moment it succeeds, so closing the dialog on the receipt step never loses it.
 *
 * API session (Prompt 19): the amount → an order made by the server → the school's gateway (Razorpay's checkout over
 * this page, or the simulated gateway's own page) → processing, where the dialog asks the server about the order every
 * two seconds → the receipt. Success is only ever the server's `paid` (the gateway's signed webhook, or reconciliation):
 * what the browser brings back from the checkout is passed on and proves nothing here.
 */
export function PayFeesDialog({ open, onOpenChange, student, defaultAmount, resumeOrderId, resumeReturn }: PayFeesDialogProps) {
  const t = useT('parentCore')
  const c = useT('common')
  const navigate = useNavigate()
  const payFees = useDataStore((s) => s.payFees)
  const api = useDataSource() === 'api'
  const config = useOnlinePayConfig()
  const online = useOnlinePayActions()
  const [step, setStep] = useState(0)
  const [amountText, setAmountText] = useState(String(defaultAmount))
  const [mode, setMode] = useState<PaymentMode>('upi')
  const [touched, setTouched] = useState(false)
  const [payment, setPayment] = useState<Payment>()
  // API sessions.
  /** One Idempotency-Key per attempt: a retried submit never makes two orders. */
  const key = useRef(newIdempotencyKey())
  const [starting, setStarting] = useState(false)
  /** The gateway's own checkout is over the page: this dialog steps aside for it. */
  const [gatewayOpen, setGatewayOpen] = useState(false)
  const [orderId, setOrderId] = useState<string>()
  const [wait, setWait] = useState<'polling' | 'slow' | 'held'>('polling')
  const [paidOrder, setPaidOrder] = useState<ApiOnlineOrder>()
  /** When the gateway's checkout handed the browser a payment for this order (never proof; see FAILED_GRACE_MS). */
  const returnedAt = useRef<number | undefined>(undefined)
  /** The checkout's hand-back the server hasn't acknowledged yet: sent with every check until it has. */
  const unsentReturn = useRef<{ pid: string; sig: string } | undefined>(undefined)
  /** Counts attempts, so an answer that belongs to an earlier one (a slow check after a dismissal) is ignored. */
  const attempt = useRef(0)

  const account = getFeeAccount(student.id)
  const due = account?.due ?? 0
  const nextInstalment = account?.instalments.find((i) => instalmentRemaining(i) > 0)
  const amount = Number(amountText || 0)
  const error = !amount ? t('pay.errEnter') : amount > due ? t('pay.errMax', { amount: formatINR(due) }) : ''
  const steps = [c('amount'), t('pay.step.processing'), t('pay.step.receipt')]
  const titles = [t('pay.title.pay'), api && wait === 'held' ? t('pay.title.held') : t('pay.title.processing'), t('pay.title.success')]
  const dueNow = useRef(due)
  dueNow.current = due

  // Fresh form every time the dialog opens (an API session coming back from the gateway opens on its order).
  useEffect(() => {
    if (!open) return
    const resuming = api && Boolean(resumeOrderId)
    setStep(resuming ? 1 : 0)
    setAmountText(api && defaultAmount <= 0 ? '' : String(defaultAmount))
    setMode('upi')
    setTouched(false)
    setPayment(undefined)
    key.current = newIdempotencyKey()
    setStarting(false)
    setGatewayOpen(false)
    setOrderId(resuming ? resumeOrderId : undefined)
    setWait('polling')
    setPaidOrder(undefined)
    unsentReturn.current = resuming ? resumeReturn : undefined
    returnedAt.current = resuming && resumeReturn ? Date.now() : undefined
  }, [open, defaultAmount, api, resumeOrderId, resumeReturn?.pid, resumeReturn?.sig]) // eslint-disable-line react-hooks/exhaustive-deps -- the hand-back by value

  /** Back to the amount after an order that didn't end in a payment: the next attempt is a new order. */
  function backToAmount() {
    attempt.current++
    key.current = newIdempotencyKey()
    setGatewayOpen(false)
    setStarting(false)
    setOrderId(undefined)
    returnedAt.current = undefined
    unsentReturn.current = undefined
    setWait('polling')
    setTouched(false)
    setAmountText((text) => (Number(text) > 0 ? text : dueNow.current > 0 ? String(dueNow.current) : ''))
    setStep(0)
  }
  const toAmount = useRef(backToAmount)
  toAmount.current = backToAmount

  // API sessions, the processing step: ask the server about the order until it says how it ended. A network error
  // keeps asking; closing the dialog (or leaving the page) stops.
  const held = wait === 'held'
  useEffect(() => {
    if (!api || !open || gatewayOpen || step !== 1 || !orderId || held) return
    let stopped = false
    let timer: number | undefined
    const started = Date.now()
    const poll = async () => {
      let order: ApiOnlineOrder | undefined
      try {
        // The return answers with the order too, so while the server hasn't got the hand-back it is the check.
        const back = unsentReturn.current
        if (back) {
          try {
            order = await online.returnFromCheckout(orderId, back.pid, back.sig)
            if (unsentReturn.current === back) unsentReturn.current = undefined
          } catch (error) {
            // The server won't take this hand-back (a damaged link, say): that says nothing about the payment. Stop
            // sending it and ask about the order itself; only that answer can end the wait.
            if (!isFinalRefusal(error)) throw error
            if (unsentReturn.current === back) unsentReturn.current = undefined
          }
        }
        order ??= await online.checkOrder(orderId)
      } catch (error) {
        if (stopped) return
        if (isFinalRefusal(error)) {
          toast.error(translate('parentCore', 'pay.failed'), { description: actionErrorMessage(error) })
          toAmount.current()
          return
        }
      }
      if (stopped) return
      if (order?.status === 'paid') {
        setPaidOrder(order)
        setStep(2)
        return
      }
      // A failure isn't believed while the server hasn't heard that the checkout reported a payment, nor straight after.
      const believed =
        unsentReturn.current === undefined &&
        (returnedAt.current === undefined || Date.now() - returnedAt.current >= FAILED_GRACE_MS)
      if (order?.status === 'failed' && believed) {
        toast.error(translate('parentCore', 'pay.failed'), { description: translate('parentCore', 'pay.failedNotCharged') })
        toAmount.current()
        return
      }
      if (order?.status === 'expired' && believed) {
        toast.info(translate('parentCore', 'pay.expired'))
        toAmount.current()
        return
      }
      if (order?.status === 'held') {
        setWait('held')
        return
      }
      // Still created or processing: after a minute stop asking the parent to wait, and keep asking the server.
      if (Date.now() - started >= SLOW_AFTER_MS) setWait('slow')
      timer = window.setTimeout(() => void poll(), POLL_MS)
    }
    void poll()
    return () => {
      stopped = true
      window.clearTimeout(timer)
    }
  }, [api, open, gatewayOpen, step, orderId, held, online])

  // Mock sessions, step 2: pretend to talk to the gateway for 1.5 s, then record the payment.
  useEffect(() => {
    if (api || step !== 1) return
    const timer = setTimeout(() => {
      const result = payFees({ studentId: student.id, amount, mode })
      if (result) {
        setPayment(result)
        setStep(2)
      } else {
        toast.error(translate('parentCore', 'pay.failed'), { description: translate('parentCore', 'pay.nothingDue') })
        setStep(0)
      }
    }, 1500)
    return () => clearTimeout(timer)
  }, [api, step, amount, mode, payFees, student.id])

  /** API sessions: make the order, then hand the parent to the school's gateway. */
  async function payOnline() {
    if (starting) return
    setStarting(true)
    try {
      const cfg = config ?? (await online.onlineConfig())
      // The school takes no online payment (yet): pay at the counter, and nothing is recorded here.
      if (!cfg.enabled) {
        toast.info(translate('parentCore', 'pay.atCounter'))
        setStarting(false)
        return
      }
      const { order, checkout } = await online.startOnlinePayment(student.id, amount, key.current)
      if (checkout.provider === 'simulated') {
        // Only ever the simulated gateway's own page in this app.
        if (!checkout.url.startsWith('/sim-gateway/pay?')) throw new Error('Unexpected checkout address.')
        // The simulated gateway has its own page, as a bank's does; it sends the browser back here with the order.
        const back = `/parent/fees?order=${order.id}&child=${order.studentId}`
        window.location.assign(`${checkout.url}&return=${encodeURIComponent(back)}`)
        return
      }
      setOrderId(order.id)
      const mine = ++attempt.current
      try {
        await openRazorpayCheckout(checkout, {
          // The dialog steps aside only once the gateway's checkout is on screen.
          onOpen: () => setGatewayOpen(true),
          onReturn: (providerPaymentId, signature) => {
            // The checkout says a payment was made: wait for the server's own word at once. Each check carries the
            // hand-back until the server has it (a failure to tell it changes nothing about the payment).
            attempt.current++
            returnedAt.current = Date.now()
            unsentReturn.current = { pid: providerPaymentId, sig: signature }
            setOrderId(order.id)
            setGatewayOpen(false)
            setStarting(false)
            setWait('polling')
            setStep(1)
          },
          onDismiss: () => {
            // Closed without the checkout reporting a payment. One may still have been made (a UPI request approved
            // on the phone after closing): ask the server once before offering to pay again.
            setGatewayOpen(false)
            // The form is usable again at once: the check must never hold the dialog on a hung connection.
            setStarting(false)
            void online
              .checkOrder(order.id)
              .then((latest) => {
                if (attempt.current !== mine) return
                if (latest.status === 'paid') {
                  setPaidOrder(latest)
                  setStarting(false)
                  setStep(2)
                } else if (latest.status === 'held' || latest.status === 'processing') {
                  setStarting(false)
                  setWait(latest.status === 'held' ? 'held' : 'polling')
                  setStep(1)
                } else toAmount.current()
              })
              .catch(() => {
                if (attempt.current === mine) toAmount.current()
              })
              .finally(() => void online.refreshAccount(student.id))
          },
        })
      } catch {
        toast.error(translate('parentCore', 'pay.failed'), { description: translate('parentCore', 'pay.gatewayLoadFailed') })
        toAmount.current()
      }
    } catch (failure) {
      // An earlier payment is still on its way: said in the parent's language, and the account read again.
      const pending = failure instanceof ApiError && failure.code === 'payment_pending'
      if (pending) void online.refreshAccount(student.id)
      toast.error(translate('parentCore', pending ? 'pay.title.processing' : 'pay.failed'), {
        description: pending ? translate('parentCore', 'pay.pending') : actionErrorMessage(failure),
      })
      setStarting(false)
    }
  }

  function submit() {
    setTouched(true)
    if (error) return
    if (api) void payOnline()
    else setStep(1)
  }

  /** Closing while the bank's confirmation is still on its way: read the account again, in case it has landed. */
  function close() {
    if (api && step === 1) void online.refreshAccount(student.id)
    onOpenChange(false)
  }

  // The processing step can't be dismissed while it is asking the parent to wait.
  // Nor while the order is being made: the gateway's page would open over a closed dialog.
  const canDismiss = !starting && (step !== 1 || (api && wait !== 'polling'))
  // API sessions: the receipt as the server issued it (in the cache once the order is paid).
  const receiptId = api ? (paidOrder?.receiptId ?? undefined) : undefined
  const receipt: Payment | undefined = api ? (receiptId ? getPaymentById(receiptId) : undefined) : payment
  const paidAmount = receipt?.amount ?? (paidOrder ? toRupees(paidOrder.amountPaise) : 0)
  const receiptNo = receipt?.receiptNo ?? paidOrder?.receiptNo ?? ''
  const showReceipt = step === 2 && Boolean(receipt || (api && paidOrder))
  // What is still owed after this payment, as the receipt recorded it (credit held is not a due).
  const balanceAfter = api && receipt?.balanceAfter !== undefined ? Math.max(0, receipt.balanceAfter) : due

  const chips: [string, number][] = [[t('pay.fullDue'), due]]
  if (nextInstalment && instalmentRemaining(nextInstalment) !== due) chips.push([feeName(nextInstalment.name, t), instalmentRemaining(nextInstalment)])

  return (
    <Dialog
      open={open && !gatewayOpen}
      // Can't be dismissed while the payment is processing.
      onOpenChange={(o) => {
        if (gatewayOpen || !canDismiss) return
        if (o) onOpenChange(o)
        else close()
      }}
      steps={steps}
      currentStep={step}
      title={titles[step]}
      description={step === 0 ? t('pay.desc', { name: `${student.firstName} ${student.lastName}`, amount: formatINR(due) }) : undefined}
      footer={
        step === 0 ? (
          <>
            <Button variant="outline" disabled={starting} onClick={() => onOpenChange(false)}>
              {c('cancel')}
            </Button>
            <Button className="bg-fin text-white hover:bg-fin/90" onClick={submit} disabled={starting}>
              {starting ? t('pay.starting') : amount ? t('payAmount', { amount: formatINR(amount) }) : t('pay.pay')}
            </Button>
          </>
        ) : showReceipt ? (
          <>
            <Button variant="outline" onClick={() => toast.success(t('receiptDownloaded'), { description: receiptNo })}>
              <Download />
              {t('downloadReceipt')}
            </Button>
            {receiptId && (
              <Button
                variant="outline"
                onClick={() => {
                  onOpenChange(false)
                  navigate(`/print/receipt/${receiptId}`)
                }}
              >
                <Eye />
                {t('pay.viewReceipt')}
              </Button>
            )}
            <Button onClick={() => onOpenChange(false)}>{c('done')}</Button>
          </>
        ) : step === 1 && api && wait === 'slow' ? (
          <Button variant="outline" onClick={close}>
            {c('close')}
          </Button>
        ) : step === 1 && api && wait === 'held' ? (
          <Button onClick={close}>{c('done')}</Button>
        ) : undefined
      }
    >
      {step === 0 && (
        <div className="flex flex-col gap-5">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="pay-amount" className="text-ink2">
              {c('amount')}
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
              <span className="text-xs font-medium text-ink2">{t('pay.partial')}</span>
            </div>
          </div>

          {api && (
            // The gateway's checkout offers the methods; this dialog only takes the amount.
            <div className="flex items-start gap-3 rounded-control border border-line bg-paper2 p-3">
              <ShieldCheck className="mt-0.5 size-5 shrink-0 text-fin" aria-hidden />
              <div className="min-w-0 text-sm text-ink2">
                <p>{t('pay.gatewayNote')}</p>
                {config?.enabled && config.mode === 'test' && <p className="mt-1 text-xs font-semibold text-ink">{t('pay.testMode')}</p>}
              </div>
            </div>
          )}
          <fieldset hidden={api}>
            <legend className="mb-2 text-sm font-medium text-ink2">{t('pay.method')}</legend>
            <div role="radiogroup" aria-label={t('pay.method')} className="grid gap-2">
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
                      <span className="block text-sm font-semibold text-ink">{t(modeKey(m.mode))}</span>
                      <span className="block text-xs text-ink3">{t(m.hint)}</span>
                    </span>
                  </button>
                )
              })}
            </div>
          </fieldset>
        </div>
      )}

      {step === 1 && !api && (
        <div role="status" aria-live="polite" className="flex flex-col items-center gap-3 py-10 text-center">
          <LoaderCircle className="size-10 animate-spin text-role" aria-hidden />
          <p className="text-sm font-semibold text-ink">{t('pay.processing', { amount: formatINR(amount), mode: t(modeKey(mode)) })}</p>
          <p className="text-xs text-ink3">{t('pay.dontClose')}</p>
        </div>
      )}

      {step === 1 && api && (
        <div role="status" aria-live="polite" className="flex flex-col items-center gap-3 py-10 text-center">
          {wait === 'polling' ? (
            <>
              <LoaderCircle className="size-10 animate-spin text-role" aria-hidden />
              <p className="text-sm font-semibold text-ink">{t('pay.confirming')}</p>
              <p className="text-xs text-ink3">{t('pay.dontClose')}</p>
            </>
          ) : (
            <>
              <span className="flex size-12 items-center justify-center rounded-full bg-paper2 text-ink2">
                <Clock className="size-6" aria-hidden />
              </span>
              <p className="max-w-sm text-sm text-ink2">{wait === 'held' ? t('pay.held') : t('pay.stillWaiting')}</p>
            </>
          )}
        </div>
      )}

      {showReceipt && (
        <div className="flex flex-col items-center py-2 text-center">
          <span className="flex size-16 items-center justify-center rounded-full ring-4 ring-good/20">
            <CircleCheck className="size-14 text-good" strokeWidth={1.75} aria-hidden />
          </span>
          <p className="mt-3 text-2xl font-extrabold text-ink">{t('pay.paid', { amount: formatINR(paidAmount) })}</p>
          <p className="text-sm text-ink3">{amountInWords(paidAmount)}</p>
          <dl className="mt-5 grid w-full grid-cols-2 gap-x-4 gap-y-3 rounded-card bg-paper2 p-4 text-left text-sm">
            <Detail label={t('pay.receiptNumber')} value={receiptNo} />
            {receipt && (
              <>
                <Detail label={t('pay.dateTime')} value={`${formatDate(parseISODate(receipt.date), { year: true })}, ${receipt.time ? formatTime(receipt.time) : ''}`} />
                <Detail label={t('pay.paidBy')} value={t(modeKey(receipt.mode))} />
                <Detail label={t('pay.towards')} value={feeName(receipt.head, t)} />
              </>
            )}
            <Detail label={t('pay.balanceDue')} value={formatINR(balanceAfter)} />
          </dl>
        </div>
      )}
    </Dialog>
  )
}

function Detail({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs text-ink3">{label}</dt>
      <dd className="font-semibold break-words text-ink">{value}</dd>
    </div>
  )
}
