// The simulated payment gateway's pay page (Prompt 19): /sim-gateway/pay?order=&a=&t=&return=. It stands in for the
// bank's hosted payment page in development, the demo and tests, so the whole flow (order → gateway → signed webhook →
// receipt) can be walked without a real gateway. It is "the gateway's site", not the school's app: no app shell, no
// sign-in, plain fetch to the simulated gateway's own API (server/src/routes/sim-gateway.ts, which exists only where the
// simulated gateway is wired, never in production), and the only permission is the order's checkout token in the link.
// A development tool, so English only. No real money moves, ever.
import { useEffect, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { CircleCheck, CreditCard, FlaskConical, Landmark, LinkIcon, LoaderCircle, Smartphone, type LucideIcon } from 'lucide-react'
import { cn } from '@/lib/utils'
import { formatINR } from '@/lib/format'
import { safeReturnPath, withParams } from '@/data/fees/sim-return'
import { EmptyState, StatusPill } from '@/components/app'
import { Button } from '@/components/ui/button'

type Method = 'upi' | 'card' | 'netbanking'

interface SimOrder {
  orderId: string
  providerOrderId: string
  amountPaise: number
  schoolName: string
  captured: boolean
}

interface SimPayResult {
  orderId: string
  providerPaymentId: string
  status: 'captured' | 'failed'
  signature: string | null
}

const METHODS: { method: Method; label: string; hint: string; icon: LucideIcon }[] = [
  { method: 'upi', label: 'UPI', hint: 'Any UPI app', icon: Smartphone }, // i18n-ignore
  { method: 'card', label: 'Card', hint: 'Debit or credit card', icon: CreditCard }, // i18n-ignore
  { method: 'netbanking', label: 'Net banking', hint: 'Any bank', icon: Landmark }, // i18n-ignore
]

type Load = { state: 'loading' } | { state: 'ready'; order: SimOrder } | { state: 'invalid' } | { state: 'paid' } | { state: 'error' }

export default function SimGatewayPay() {
  const [params] = useSearchParams()
  const query = new URLSearchParams({ order: params.get('order') ?? '', a: params.get('a') ?? '', t: params.get('t') ?? '' }).toString()
  // Only ever the parent's fee screen in this app, whatever the link says.
  const returnPath = safeReturnPath(params.get('return'))
  const [load, setLoad] = useState<Load>({ state: 'loading' })
  const [method, setMethod] = useState<Method>('upi')
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState('')

  useEffect(() => {
    document.title = 'Simulated payment gateway' // i18n-ignore
    let stopped = false
    setLoad({ state: 'loading' })
    fetch(`/api/sim-gateway/order?${query}`, { headers: { accept: 'application/json' }, credentials: 'omit' })
      .then(async (response) => {
        if (stopped) return
        if (response.status === 409) return setLoad({ state: 'paid' })
        // A link that doesn't check out (or a server without the simulated gateway) is an invalid link.
        if (response.status === 404 || response.status === 400 || response.status === 422) return setLoad({ state: 'invalid' })
        if (!response.ok) return setLoad({ state: 'error' })
        const order = (await response.json()) as SimOrder
        if (!stopped) setLoad(order.captured ? { state: 'paid' } : { state: 'ready', order })
      })
      .catch(() => {
        if (!stopped) setLoad({ state: 'error' })
      })
    return () => {
      stopped = true
    }
  }, [query])

  async function pay(outcome: 'success' | 'failure', webhook: 'send' | 'drop') {
    if (busy) return
    setBusy(true)
    setFailure('')
    try {
      const response = await fetch(`/api/sim-gateway/pay?${query}`, {
        method: 'POST',
        // The gateway's site knows nothing of the school's session: no cookies go with it (so no CSRF token either).
        credentials: 'omit',
        headers: { accept: 'application/json', 'content-type': 'application/json' },
        body: JSON.stringify({ outcome, method, webhook }),
      })
      if (response.status === 409) return setLoad({ state: 'paid' })
      if (response.status === 404) return setLoad({ state: 'invalid' })
      if (!response.ok) throw new Error(`The simulated gateway answered ${response.status}.`)
      const result = (await response.json()) as SimPayResult
      // Back to the school's app. A captured payment carries what a real checkout hands the browser (which the app
      // passes to its server and never trusts); a failed one carries nothing.
      window.location.assign(
        result.status === 'captured' && result.signature
          ? withParams(returnPath, { pid: result.providerPaymentId, sig: result.signature })
          : returnPath,
      )
    } catch (error) {
      setFailure(error instanceof Error && error.message ? error.message : 'The simulated gateway could not be reached.')
      setBusy(false)
    }
  }

  const backToFees = { label: 'Back to fees', onClick: () => window.location.assign(returnPath) } // i18n-ignore

  return (
    <div className="min-h-dvh bg-paper2 px-4 py-6 sm:py-12">
      <main className="mx-auto flex w-full max-w-md flex-col gap-4">
        <header className="rounded-card border-2 border-dashed border-ink3 bg-paper p-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h1 className="flex items-center gap-2 text-lg font-extrabold text-ink">
              <FlaskConical className="size-5 shrink-0" aria-hidden />
              Simulated payment gateway
            </h1>
            <StatusPill variant="warn">Test mode</StatusPill>
          </div>
          <p className="mt-2 text-sm text-ink2">
            No real money moves. This page stands in for the bank&apos;s payment page in the demo and in tests.
          </p>
        </header>

        {load.state === 'loading' && (
          <div role="status" className="flex items-center justify-center gap-2 rounded-card border border-line bg-paper py-14 text-sm text-ink2">
            <LoaderCircle className="size-5 animate-spin" aria-hidden />
            Loading the order…
          </div>
        )}

        {load.state === 'invalid' && (
          <EmptyState
            icon={LinkIcon}
            title="This payment link is not valid"
            description="It has expired or was not opened from the school's app. Go back to fees and start the payment again."
            action={backToFees}
          />
        )}

        {load.state === 'paid' && (
          <EmptyState
            icon={CircleCheck}
            title="This order is already paid"
            description="Nothing more to do here. The receipt is on the fees screen."
            action={backToFees}
          />
        )}

        {load.state === 'error' && (
          <EmptyState
            title="The simulated gateway could not be reached"
            description="Check that the API server is running, then go back to fees and try again."
            action={backToFees}
          />
        )}

        {load.state === 'ready' && (
          <section aria-label="Pay this order" className="flex flex-col gap-5 rounded-card border border-line bg-paper p-5">
            <dl className="flex flex-col gap-1">
              <dt className="text-xs font-semibold text-ink3">Paying</dt>
              <dd className="text-base font-bold text-ink">{load.order.schoolName}</dd>
              <dt className="mt-2 text-xs font-semibold text-ink3">Amount</dt>
              <dd className="text-3xl font-extrabold text-ink tabular-nums">{formatINR(load.order.amountPaise / 100)}</dd>
              <dt className="sr-only">Order</dt>
              <dd className="text-xs break-all text-ink3 tabular-nums">{load.order.providerOrderId}</dd>
            </dl>

            <fieldset disabled={busy}>
              <legend className="mb-2 text-sm font-medium text-ink2">Pay with</legend>
              <div role="radiogroup" aria-label="Pay with" className="grid gap-2">
                {METHODS.map((m) => {
                  const on = method === m.method
                  return (
                    <button
                      key={m.method}
                      type="button"
                      role="radio"
                      aria-checked={on}
                      onClick={() => setMethod(m.method)}
                      className={cn(
                        'flex min-h-12 cursor-pointer items-center gap-3 rounded-control border p-3 text-left transition-colors disabled:cursor-not-allowed disabled:opacity-60',
                        on ? 'border-ink bg-paper2' : 'border-line hover:bg-paper2',
                      )}
                    >
                      <span aria-hidden className={cn('flex size-4 shrink-0 items-center justify-center rounded-full border-2', on ? 'border-ink' : 'border-ink3/40')}>
                        {on && <span className="size-2 rounded-full bg-ink" />}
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

            {failure && (
              <p role="alert" className="rounded-control border border-line px-3 py-2 text-sm font-medium text-bad">
                {failure}
              </p>
            )}

            <div className="flex flex-col gap-2">
              <Button size="lg" className="w-full bg-ink text-white hover:bg-ink/90" disabled={busy} onClick={() => void pay('success', 'send')}>
                {busy && <LoaderCircle className="animate-spin" aria-hidden />}
                Pay {formatINR(load.order.amountPaise / 100)}
              </Button>
              <Button size="lg" variant="outline" className="w-full" disabled={busy} onClick={() => void pay('failure', 'send')}>
                Fail this payment
              </Button>
            </div>

            <div className="border-t border-line pt-4">
              <button
                type="button"
                disabled={busy}
                onClick={() => void pay('success', 'drop')}
                className="cursor-pointer rounded-xs text-left text-sm font-semibold text-ink underline underline-offset-2 hover:text-ink2 disabled:cursor-not-allowed disabled:opacity-60"
              >
                Pay, but lose the bank&apos;s confirmation
              </button>
              <p className="mt-1 text-xs text-ink3">
                The payment is captured but our server is not told; reconciliation finds it.
              </p>
            </div>
          </section>
        )}
      </main>
    </div>
  )
}
