// Paying fees online from the app (web: src/components/parent/PayFeesDialog.tsx and src/data/fees/online.ts).
//
// The one rule: a payment is paid when GET /v1/fees/online/orders/:id says `paid`, never because a checkout came back.
// - startPayment makes the order (one Idempotency-Key per attempt, reused by a retry), remembers it in prefs as
//   `openOrder`, then opens the school's gateway: Razorpay's native checkout, or the simulated gateway's page in an
//   in-app browser. What Razorpay hands back is passed to the server (with a few retries) and proves nothing.
// - What Razorpay hands back is saved in `openOrder` before it is first sent, and sent again on every poll until the
//   server takes it (or refuses it for good): the server calls an order `failed` when any attempt failed unless it has
//   a signed hand-back on record, so a lost hand-back must never turn into "Payment failed" after money left.
// - useOrderStatus asks the server about the order every 2 s (10 s after the first minute) until it ends. `failed`
//   and `expired` are believed only from the server, never while a hand-back is unsent, and not within
//   FAILED_GRACE_MS of one (the attempt that worked is on its way). Fees resumes all of this after a restart.
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useRef, useState } from 'react'
import { AppState } from 'react-native'
import { ApiError } from '@shared/api/client'
import type { ApiOnlineOrder, ApiOnlineOrderCreated, CreateOrderBody, ReturnBody } from '@shared/fee-online'
import { MIN_ONLINE_PAISE } from '@shared/fee-online'
import type { FeesApi } from '@shared/api/endpoints/fees'
import { config } from '../config'
import { openRazorpay, type RazorpayOutcome } from '../payments/razorpay'
import { openSimulated } from '../payments/simulated'
import { usePrefs, type OpenOrder, type PrefsStore } from '../store/prefs'
import { childKey } from './children'
import { feesApi } from './client'
import { feeAccountKey } from './fees'

/** As on the web (src/data/fees/online.ts, PayFeesDialog.tsx). */
export const RETURN_ATTEMPTS = 3
export const RETURN_RETRY_MS = 800
export const POLL_MS = 2000
export const SLOW_AFTER_MS = 60_000
export const FAILED_GRACE_MS = 45_000
/** After SLOW_AFTER_MS the app keeps asking, less often. */
export const SLOW_POLL_MS = 10_000

/** The timings in use; tests shorten them. */
export const payTiming = {
  pollMs: POLL_MS,
  slowPollMs: SLOW_POLL_MS,
  retryMs: RETURN_RETRY_MS,
  slowAfterMs: SLOW_AFTER_MS,
  failedGraceMs: FAILED_GRACE_MS,
}

export const orderKey = (childId: string, orderId: string) => childKey(childId, 'fees', 'order', orderId)

// ── The amount ────────────────────────────────────────────────────────────────────────────────────────────────────

/** "20000" → 2000000, "1.5" → 150; null for anything that isn't rupees with at most two decimals. */
export function parseAmountPaise(text: string): number | null {
  const match = /^(\d{1,9})(?:\.(\d{1,2}))?$/.exec(text.trim())
  if (!match) return null
  return Number(match[1]) * 100 + Number((match[2] ?? '').padEnd(2, '0'))
}

/** enter: nothing typed; min: below the gateways' ₹1; max: more than is due. */
export function amountError(paise: number | null, duePaise: number): 'enter' | 'min' | 'max' | null {
  if (paise === null) return 'enter'
  if (paise < MIN_ONLINE_PAISE) return 'min'
  if (paise > duePaise) return 'max'
  return null
}

// ── Starting a payment ────────────────────────────────────────────────────────────────────────────────────────────

type ReturnApi = Pick<FeesApi, 'orderReturn'>

const isFinalRefusal = (error: unknown) =>
  error instanceof ApiError && error.status >= 400 && error.status < 500 && error.status !== 429

/**
 * Tells the server what the checkout handed back. Telling it twice is harmless, so a call that got no answer
 * (offline, 5xx, 429) is tried again, RETURN_ATTEMPTS in all; a 4xx other than 429 is final.
 */
export async function sendReturn(api: ReturnApi, orderId: string, body: ReturnBody): Promise<ApiOnlineOrder> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await api.orderReturn(orderId, body)
    } catch (error) {
      if (isFinalRefusal(error) || attempt >= RETURN_ATTEMPTS) throw error
      await new Promise((resolve) => setTimeout(resolve, payTiming.retryMs * attempt))
    }
  }
}

/** Changes the saved open order, when it is still this one. */
function patchOpenOrder(prefs: PrefsStore, orderId: string, patch: Partial<OpenOrder>) {
  const open = prefs.getState().openOrder
  if (open?.orderId === orderId) prefs.getState().setOpenOrder({ ...open, ...patch })
}

export interface StartPaymentDeps {
  fees: Pick<FeesApi, 'createOrder' | 'orderReturn'>
  prefs: PrefsStore
  razorpay: (checkout: Extract<ApiOnlineOrderCreated['checkout'], { provider: 'razorpay' }>) => Promise<RazorpayOutcome>
  simulated: (
    checkout: Extract<ApiOnlineOrderCreated['checkout'], { provider: 'simulated' }>,
    subdomain: string,
  ) => Promise<void>
}

const defaultDeps = (): StartPaymentDeps => ({
  fees: feesApi,
  prefs: usePrefs,
  razorpay: openRazorpay,
  simulated: (checkout, subdomain) => openSimulated(checkout, subdomain, config.variant),
})

export interface StartedPayment {
  orderId: string
  studentId: string
  /** When the checkout reported a payment (Razorpay only): a `failed` soon after isn't believed yet. */
  returnedAt?: number
}

/**
 * Whether the open order holds back a new payment (for every child), as on the web: while its hand-back is unsent,
 * within FAILED_GRACE_MS of the checkout reporting a payment, or while the server last said `processing` (or `held`).
 * A `created` order nothing came back for (the checkout was closed) doesn't: a new payment may replace it in
 * `openOrder`; the server expires it, and its webhook still settles it if a late payment lands.
 */
export function blocksNewPayment(open: OpenOrder | null, now: number): boolean {
  if (!open) return false
  if (open.unsentReturn) return true
  if (open.returnedAt !== undefined && now - open.returnedAt < payTiming.failedGraceMs) return true
  return open.lastStatus === 'processing' || open.lastStatus === 'held'
}

/** blocksNewPayment for the saved open order, re-rendering when its grace period ends. */
export function useNewPaymentBlocked(prefs: PrefsStore = usePrefs): boolean {
  const open = prefs((s) => s.openOrder)
  const [, setTick] = useState(0)
  const blocked = blocksNewPayment(open, Date.now())
  const graceEnd = open?.returnedAt !== undefined ? open.returnedAt + payTiming.failedGraceMs : undefined
  useEffect(() => {
    if (graceEnd === undefined || graceEnd <= Date.now()) return undefined
    const timer = setTimeout(() => setTick((n) => n + 1), graceEnd - Date.now() + 1)
    return () => clearTimeout(timer)
  }, [graceEnd])
  return blocked
}

/**
 * Another payment may still be on its way (blocksNewPayment): a new one would drop its hand-back, so it waits. The
 * server has the same guard (409 `payment_pending`).
 */
export class OpenOrderPendingError extends Error {
  override name = 'OpenOrderPendingError'
}

/**
 * Makes the order and opens the gateway. Refuses while another payment is open (the Fees screen disables Pay then;
 * this is the second guard). Resolves once the checkout is over (or, for the simulated gateway, its page
 * is open); the caller then follows the order with useOrderStatus. If the checkout can't be shown at all the order is
 * forgotten here (nothing could have been paid) and the error is thrown.
 */
export async function startPayment(
  input: { studentId: string; amountPaise: number; idempotencyKey: string },
  deps: StartPaymentDeps = defaultDeps(),
): Promise<StartedPayment> {
  if (blocksNewPayment(deps.prefs.getState().openOrder, Date.now())) {
    throw new OpenOrderPendingError('Another payment is still being checked.')
  }
  const body: CreateOrderBody = { studentId: input.studentId, amountPaise: input.amountPaise }
  const { order, checkout } = await deps.fees.createOrder(body, input.idempotencyKey)
  const open: OpenOrder = { orderId: order.id, studentId: input.studentId }
  deps.prefs.getState().setOpenOrder(open)
  const forget = () => {
    if (deps.prefs.getState().openOrder?.orderId === order.id) deps.prefs.getState().setOpenOrder(null)
  }
  try {
    if (checkout.provider === 'simulated') {
      const school = deps.prefs.getState().school
      if (!school) throw new Error('No school chosen.')
      await deps.simulated(checkout, school.subdomain)
      return { orderId: order.id, studentId: input.studentId }
    }
    const outcome = await deps.razorpay(checkout)
    if (outcome.kind === 'closed') return { orderId: order.id, studentId: input.studentId }
    const returnedAt = Date.now()
    const back = { providerPaymentId: outcome.providerPaymentId, signature: outcome.signature }
    // Saved before it is sent: if the send is lost, or the app dies, the next poll sends it again.
    patchOpenOrder(deps.prefs, order.id, { unsentReturn: back, returnedAt })
    try {
      await sendReturn(deps.fees, order.id, back)
      patchOpenOrder(deps.prefs, order.id, { unsentReturn: undefined })
    } catch (error) {
      // Refused for good (a damaged hand-back): stop sending it; that says nothing about the payment, and the
      // gateway's webhook still decides. Not answered: it stays saved, and polling sends it again.
      if (isFinalRefusal(error)) patchOpenOrder(deps.prefs, order.id, { unsentReturn: undefined })
    }
    return { orderId: order.id, studentId: input.studentId, returnedAt }
  } catch (error) {
    forget()
    throw error
  }
}

// ── Following an order ────────────────────────────────────────────────────────────────────────────────────────────

/**
 * checking: no final word yet (created, processing, no answer, or a `failed` / `expired` not to be believed yet).
 * refused: the server won't show this order to this parent (it isn't theirs, or is gone).
 */
export type OrderPhase = 'checking' | 'paid' | 'failed' | 'expired' | 'held' | 'refused'

/**
 * The phase the parent sees. A `failed` or `expired` isn't believed while the checkout's hand-back hasn't reached the
 * server (`unsentReturn`), nor within FAILED_GRACE_MS of the checkout reporting a payment (as on the web).
 */
export function phaseOf(
  order: ApiOnlineOrder | undefined,
  returnedAt: number | undefined,
  now: number,
  unsentReturn = false,
): OrderPhase {
  const believed = !unsentReturn && (returnedAt === undefined || now - returnedAt >= payTiming.failedGraceMs)
  switch (order?.status) {
    case 'paid':
      return 'paid'
    case 'held':
      return 'held'
    case 'expired':
      return believed ? 'expired' : 'checking'
    case 'failed':
      return believed ? 'failed' : 'checking'
    default:
      return 'checking'
  }
}

/**
 * One poll: first the saved hand-back, if the server hasn't taken it yet (its answer is the order too), then the
 * order itself. A hand-back that got no answer stays saved for the next poll.
 */
export async function checkOrder(
  orderId: string,
  prefs: PrefsStore = usePrefs,
  fees: Pick<FeesApi, 'order' | 'orderReturn'> = feesApi,
): Promise<ApiOnlineOrder> {
  const open = prefs.getState().openOrder
  const back = open?.orderId === orderId ? open.unsentReturn : undefined
  if (back) {
    try {
      const answer = await fees.orderReturn(orderId, back)
      patchOpenOrder(prefs, orderId, { unsentReturn: undefined, lastStatus: answer.status })
      return answer
    } catch (error) {
      if (isFinalRefusal(error)) patchOpenOrder(prefs, orderId, { unsentReturn: undefined })
    }
  }
  const answer = await fees.order(orderId)
  patchOpenOrder(prefs, orderId, { lastStatus: answer.status })
  return answer
}

export interface OrderStatus {
  phase: OrderPhase
  order: ApiOnlineOrder | undefined
  /** Still checking after SLOW_AFTER_MS: the parent may leave; the app keeps asking. */
  slow: boolean
}

/**
 * Polls the order every POLL_MS until the server gives a final word. On any final word the account is read again
 * and `openOrder` is forgotten (when it is this order); on `paid` the receipt number is in `order`.
 */
export function useOrderStatus(target: StartedPayment | null, prefs: PrefsStore = usePrefs): OrderStatus {
  const client = useQueryClient()
  const orderId = target?.orderId ?? ''
  const studentId = target?.studentId ?? ''
  // After a restart the hand-back and its time come from the saved open order.
  const savedReturnedAt = prefs((s) => (s.openOrder?.orderId === orderId ? s.openOrder.returnedAt : undefined))
  const unsent = prefs((s) => s.openOrder?.orderId === orderId && !!s.openOrder.unsentReturn)
  const returnedAt = target?.returnedAt ?? savedReturnedAt
  const [slow, setSlow] = useState(false)
  const settled = useRef<string | null>(null)
  const followedSince = useRef(Date.now())

  const query = useQuery({
    queryKey: orderKey(studentId, orderId),
    queryFn: () => checkOrder(orderId, prefs),
    enabled: !!target,
    retry: false,
    // Always ask the server: a saved answer is never the latest word on a payment.
    staleTime: 0,
    gcTime: 0,
    refetchInterval: (q) => {
      if (q.state.error && isFinalRefusal(q.state.error)) return false
      const open = prefs.getState().openOrder
      const pending = open?.orderId === orderId && !!open.unsentReturn
      if (phaseOf(q.state.data, returnedAt, Date.now(), pending) !== 'checking') return false
      return Date.now() - followedSince.current >= payTiming.slowAfterMs ? payTiming.slowPollMs : payTiming.pollMs
    },
  })

  const refused = !!query.error && isFinalRefusal(query.error) && !query.data
  const phase: OrderPhase = refused ? 'refused' : phaseOf(query.data, returnedAt, Date.now(), unsent)

  // A `failed` or `expired` held back only by the grace period is shown when the period ends, whether or not another
  // answer arrives then (polling may already have stopped on it).
  const [, setGraceOver] = useState(0)
  const heldByGrace =
    phase === 'checking' &&
    !unsent &&
    returnedAt !== undefined &&
    (query.data?.status === 'failed' || query.data?.status === 'expired')
  useEffect(() => {
    if (!heldByGrace || returnedAt === undefined) return undefined
    const timer = setTimeout(
      () => setGraceOver((n) => n + 1),
      Math.max(0, returnedAt + payTiming.failedGraceMs - Date.now()) + 1,
    )
    return () => clearTimeout(timer)
  }, [heldByGrace, returnedAt])

  // "Still waiting" after a minute without a final word.
  useEffect(() => {
    setSlow(false)
    followedSince.current = Date.now()
    if (!target) return undefined
    const timer = setTimeout(() => setSlow(true), payTiming.slowAfterMs)
    return () => clearTimeout(timer)
  }, [target])

  // Back in the app (from the browser, or the phone's UPI app): ask at once rather than at the next tick.
  const refetch = query.refetch
  useEffect(() => {
    if (!target) return undefined
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') void refetch()
    })
    return () => sub.remove()
  }, [target, refetch])

  // A final word: the account follows the server, and the order is no longer open.
  useEffect(() => {
    if (!target || phase === 'checking' || settled.current === target.orderId) return
    settled.current = target.orderId
    if (prefs.getState().openOrder?.orderId === target.orderId) prefs.getState().setOpenOrder(null)
    void client.invalidateQueries({ queryKey: feeAccountKey(target.studentId) })
  }, [target, phase, client, prefs])

  return { phase, order: query.data, slow: slow && phase === 'checking' }
}
