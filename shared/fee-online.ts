// Online fee payment through the school's own gateway (Prompt 19; PRD FEE-8): the contract between the parent's Pay
// dialog, Settings → Integrations, the Day-end tab's "Online payments" card and the API
// (server/src/routes/fees-online.ts, payment-webhooks.ts, settings-gateway.ts). Amounts are integer paise.
//
// The rules, in one place:
//   - The parent's browser asks the server for an order; the server makes it at the gateway and keeps its own record
//     (the amount, the fee account, who asked). The amount of a payment is that record's: never the browser's, and
//     never the webhook body's alone.
//   - A payment is recorded (a fee payment, its ledger entries and a receipt from the school's gapless series, one
//     transaction, the same code as the counter) only when the gateway itself says it was captured: a webhook whose
//     signature checks out, or the reconciliation job asking the gateway with the school's key. The browser coming
//     back saying "success" is noted and proves nothing.
//   - Once per gateway payment id, under the fee account's lock, whatever reports it and however often.
//   - A captured amount or currency that doesn't match the order, a second payment on an order already paid, or a
//     payment on an order made in another mode (a test order paid after the school went live: no money moved) is held
//     for the office (a mismatch), never posted automatically.
//   - Money that arrives after the dues were paid some other way (at the counter, say) is recorded and held on the
//     account as credit ("Advance (credit)" on the receipt), as the counter does with an excess payment.
//
//   GET  /v1/fees/online/config                      OnlinePayConfig: whether this school takes online payments now
//   POST /v1/fees/online/orders                      CreateOrderBody → ApiOnlineOrderCreated (201)
//   GET  /v1/fees/online/orders/:id                  ApiOnlineOrder: the order's status (the dialog polls it)
//   POST /v1/fees/online/orders/:id/return           ReturnBody → ApiOnlineOrder: the browser came back from checkout
//   GET  /v1/fees/online/reconciliation              ApiReconciliation: open mismatches and the last runs (the office)
//   POST /v1/fees/online/reconcile                   → ApiReconciliationRun: reconcile with the gateway now
//   POST /v1/fees/online/mismatches/:id/resolve      ResolveMismatchBody → ApiGatewayMismatch
//   GET  /v1/settings/payment-gateway                ApiGatewaySettings (never a secret)
//   PUT  /v1/settings/payment-gateway/:mode          SaveGatewayBody → ApiGatewayAccount
//   POST /v1/settings/payment-gateway/:mode/test     → ApiGatewayTest: "test connection"
//   POST /api/webhooks/payments/:provider/:token     the gateway's webhook (no session: the signature is the permission)
import type { PaymentMode as GatewayMode } from './uat'
import type { ApiReceipt } from './fee-counter'

export const GATEWAY_PROVIDERS = ['razorpay', 'simulated'] as const
export type GatewayProvider = (typeof GATEWAY_PROVIDERS)[number]

/** How long after it was made an order can still be paid from the dialog (the gateway may capture later; that counts). */
export const ORDER_OPEN_MINUTES = 30

/** The least a parent can pay online (₹1: the gateways' own minimum). */
export const MIN_ONLINE_PAISE = 100

export const GATEWAY_LIMITS = {
  keyId: 40,
  secret: 200,
  note: 300,
  /** A resolution's note must say something. */
  minNote: 5,
} as const

/** GET /v1/fees/online/config. */
export interface OnlinePayConfig {
  /** The school has a gateway connected and switched on for the mode it is in. */
  enabled: boolean
  provider: GatewayProvider | null
  /** test: no real money moves (UAT, handover, training, the demo). */
  mode: GatewayMode
}

/** POST /v1/fees/online/orders. The student is the API's id; the amount is checked against what is due. */
export interface CreateOrderBody {
  studentId: string
  amountPaise: number
}

/**
 * paid: the gateway confirmed it and the receipt is issued. processing: the browser came back, the gateway hasn't
 * confirmed yet. held: the gateway took a payment the school's office is checking. failed: the gateway said the payment
 * failed (nothing was recorded; the same order can be tried again while it is open). created: nothing yet. expired:
 * nothing happened within ORDER_OPEN_MINUTES.
 */
export type OnlineOrderStatus = 'created' | 'processing' | 'paid' | 'held' | 'failed' | 'expired'

export interface ApiOnlineOrder {
  id: string
  studentId: string
  amountPaise: number
  status: OnlineOrderStatus
  provider: GatewayProvider
  mode: GatewayMode
  createdAt: string
  /** paid: the receipt (GET /v1/fees/receipts/:id). */
  receiptId: string | null
  receiptNo: string | null
}

/** What the browser needs to open the gateway's checkout. Never a secret: Razorpay's key id is public by design. */
export type ApiCheckout =
  | {
      provider: 'razorpay'
      keyId: string
      providerOrderId: string
      amountPaise: number
      currency: 'INR'
      /** The school's name, shown on the checkout. */
      name: string
      description: string
    }
  | {
      provider: 'simulated'
      /** The local pay page (an app path). */
      url: string
    }

export interface ApiOnlineOrderCreated {
  order: ApiOnlineOrder
  checkout: ApiCheckout
}

/** POST /v1/fees/online/orders/:id/return: what the gateway's checkout handed the browser. */
export interface ReturnBody {
  providerPaymentId: string
  signature: string
}

// ── The office ──────────────────────────────────────────────────────────────────────────────────────────────────────

export const MISMATCH_KINDS = [
  'amount_mismatch',
  'currency_mismatch',
  'order_already_paid',
  'mode_mismatch',
  'missing_at_gateway',
  'refunded_at_gateway',
  'unsettled',
] as const
export type MismatchKind = (typeof MISMATCH_KINDS)[number]

/** The kinds whose payment is held (not on the account): the office may post it as received, or dismiss it. */
export const HELD_KINDS: readonly MismatchKind[] = [
  'amount_mismatch',
  'currency_mismatch',
  'order_already_paid',
  'mode_mismatch',
]

/**
 * The held kinds the office may post to the account once it has checked the gateway, and only while the school is in
 * the mode the order was made in (the server checks): a test order's payment is never posted once the school is live
 * (no money moved). A payment that isn't in rupees can only be dismissed.
 */
export const POSTABLE_KINDS: readonly MismatchKind[] = ['amount_mismatch', 'order_already_paid', 'mode_mismatch']

export const MISMATCH_LABEL: Record<MismatchKind, string> = {
  amount_mismatch: 'Amount differs from the order',
  currency_mismatch: 'Not paid in rupees',
  order_already_paid: 'Second payment on an order already paid',
  mode_mismatch: 'Paid in another mode than the school is in',
  missing_at_gateway: 'Recorded here, not found at the gateway',
  refunded_at_gateway: 'Refunded at the gateway',
  unsettled: 'Not settled to the bank yet',
}

export interface ApiGatewayMismatch {
  id: string
  kind: MismatchKind
  /** The payment is held: not on the student's account until the office posts it. */
  held: boolean
  provider: GatewayProvider
  providerPaymentId: string
  student: { id: string; name: string; admissionNo: string; sectionLabel: string | null }
  /** What the gateway says it took (null when it doesn't list the payment). */
  gatewayAmountPaise: number | null
  /** The order's amount, or what was recorded. */
  expectedAmountPaise: number | null
  detail: string | null
  foundBy: 'webhook' | 'reconciliation'
  foundAt: string
  /** The receipt of the payment, when it is on the account. */
  receiptNo: string | null
  resolution: { action: 'posted' | 'dismissed'; note: string; byName: string; at: string } | null
}

export interface ApiReconciliationRun {
  id: string
  ranAt: string
  status: 'ok' | 'failed'
  triggeredBy: 'job' | 'manual'
  runByName: string
  /** Our payments the gateway listed in the run's window. */
  gatewayPayments: number
  /** Captured at the gateway, never reported by a webhook: recorded now. */
  recovered: number
  /** As recovered, but held for the office. */
  held: number
  /** Mismatches this run found (new ones). */
  mismatches: number
  /** Settlements newly noted. */
  settled: number
  error: string | null
}

export interface ApiReconciliation {
  config: OnlinePayConfig
  /** Unresolved first, then the latest resolved ones. */
  mismatches: ApiGatewayMismatch[]
  /** The latest runs, newest first. */
  runs: ApiReconciliationRun[]
}

/** post: put the held payment on the account as the gateway captured it (a receipt). dismiss: looked at, with a note. */
export interface ResolveMismatchBody {
  action: 'post' | 'dismiss'
  note: string
}

export interface ResolveMismatchResult {
  mismatch: ApiGatewayMismatch
  /** post: the receipt it issued. */
  receipt: ApiReceipt | null
}

// ── Settings → Integrations ─────────────────────────────────────────────────────────────────────────────────────────

/** One mode's account, as Settings shows it. The secrets are write-only: only whether they are saved comes back. */
export interface ApiGatewayAccount {
  mode: GatewayMode
  provider: GatewayProvider
  /** The public key id, masked but for its prefix and last four characters. */
  keyIdMasked: string
  enabled: boolean
  /** Where the gateway must send its webhooks (paste it into the gateway's dashboard). */
  webhookUrl: string
  lastTestedAt: string | null
  lastTestOk: boolean | null
  lastTestMessage: string | null
  updatedAt: string
  updatedByName: string
}

export interface ApiGatewaySettings {
  /** The mode the school is in now (the database decides: test until it is live). */
  effectiveMode: GatewayMode
  test: ApiGatewayAccount | null
  live: ApiGatewayAccount | null
  /** The providers this server can connect: the simulated gateway never in production. */
  providers: GatewayProvider[]
}

/**
 * PUT /v1/settings/payment-gateway/:mode. A first save needs the key id and both secrets (the simulated gateway makes
 * its own); a later one may leave the secrets out to keep them (switching it on or off, say).
 */
export interface SaveGatewayBody {
  provider: GatewayProvider
  keyId?: string
  keySecret?: string
  webhookSecret?: string
  enabled: boolean
}

export interface ApiGatewayTest {
  ok: boolean
  message: string
  account: ApiGatewayAccount
}

/** "rzp_test_••••••••1a2B": enough to tell which key it is. */
export function maskKeyId(keyId: string): string {
  const prefix = /^(rzp_(?:test|live)_|sim_)/.exec(keyId)?.[1] ?? ''
  const rest = keyId.slice(prefix.length)
  return rest.length <= 4 ? `${prefix}${'•'.repeat(rest.length)}` : `${prefix}${'•'.repeat(8)}${rest.slice(-4)}`
}

/** A Razorpay key id belongs to its mode: rzp_test_… in test, rzp_live_… live. */
export function keyIdMatchesMode(provider: GatewayProvider, mode: GatewayMode, keyId: string): boolean {
  if (provider !== 'razorpay') return true
  return new RegExp(`^rzp_${mode}_[A-Za-z0-9]{8,30}$`).test(keyId)
}

/** The gateway's method as one of our payment modes: cards and EMI as card, UPI as UPI, everything else net banking. */
export function modeOfGatewayMethod(method: string): 'upi' | 'card' | 'netbanking' {
  if (method === 'upi') return 'upi'
  if (method === 'card' || method === 'emi') return 'card'
  return 'netbanking'
}

/** Whether an order is still open for the dialog, by when it was made. */
export function orderIsOpen(createdAt: string | Date, now: Date): boolean {
  return now.getTime() - new Date(createdAt).getTime() < ORDER_OPEN_MINUTES * 60_000
}
