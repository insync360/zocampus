// Recording an online payment (Prompt 19; PRD FEE-8). The one place a gateway's "captured" becomes money on a fee
// account, whoever reports it: a verified webhook (applyWebhookEvent) or reconciliation asking the gateway with the
// school's key (src/payments/reconcile.ts). The browser never gets here.
//
// recordCaptured, in the caller's one withSchool transaction:
//   1. the order, by the gateway's order id, among THIS gateway account's orders in THIS school (the webhook's school
//      came from its URL token and its signature was checked with that account's secret, so an order id from another
//      school finds nothing): no such order means the payment isn't ours (the school's gateway account may take other
//      payments) and nothing is written;
//   2. the counter day: today's shared lock; a day the office has already closed can take no more receipts, so the
//      payment is booked on the next day (its receipt's date and day-end; when the money arrived stays on the payment);
//   3. the fee account's lock (lockAccounts), then "is there already a row for this gateway payment id?": a second
//      report of the same payment, at the same moment or a week later, finds the first and writes nothing;
//   4. the amount and currency against the SERVER'S order record, and "was this order already paid?": anything that
//      doesn't fit is held (a gateway_payments row with status 'held' and a mismatch for the office), never posted;
//   5. otherwise the gateway payment row and, through the counter's own postPayment, the fee payment, its ledger
//      entries (oldest dues first; what is more than is owed, because the dues were paid at the counter meanwhile, is
//      held as credit) and a receipt from the school's gapless series; the bell items for the family; the audit entry.
// The database repeats the promise: one gateway_payments row per (school, provider, payment id), one fee payment per
// gateway payment, one receipt per fee payment, one recorded payment per order (migration 0024's unique keys).
import { and, eq, sql } from 'drizzle-orm'
import { rupeesOfPaise } from '@shared/fee-ledger'
import { modeOfGatewayMethod, type MismatchKind } from '@shared/fee-online'
import { feePaymentLink, pushLanguageOf, type NotificationKey } from '@shared/notifications'
import { parentAccountsByPhone } from '../auth/push-recipients'
import { auditLog } from '../db/core-schema'
import { feeAccounts } from '../db/fees-schema'
import {
  gatewayEvents,
  gatewayMismatches,
  gatewayOrders,
  gatewayPayments,
  type EventOutcome,
  type HoldReason,
  type PaymentSource,
} from '../db/payments-schema'
import type { SchoolScope } from '../db/school-scope'
import { closingOn, lockCounterDay, postPayment } from '../fees/counter'
import { liveAccountId, lockAccounts } from '../fees/accounts'
import type { FeeActor } from '../fees/setup'
import { istDateOf } from '../lib/clock'
import { uuidv7 } from '../lib/uuid'
import type { GatewayAccountRow } from './accounts'
import type { GatewayEvent, GatewayPayment } from './gateway'
import { paymentModeFor } from './mode'

/** How an online payment's records name who took it. */
export const ONLINE_ACTOR: FeeActor = { userId: null, name: 'Online payment' }

export type OrderRow = typeof gatewayOrders.$inferSelect
export type GatewayPaymentRow = typeof gatewayPayments.$inferSelect

export type CapturedResult =
  | { outcome: 'ignored' }
  | { outcome: 'duplicate'; gatewayPaymentId: string }
  | { outcome: 'recorded'; gatewayPaymentId: string; receiptId: string; receiptNo: string; notifications: string[] }
  | { outcome: 'held'; gatewayPaymentId: string; reason: HoldReason; notifications: string[] }

const nextDay = (iso: string) => new Date(Date.parse(`${iso}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10)

/**
 * The counter day a payment arriving now is booked on, with that day's shared lock held: today, or the day after once
 * today's counter is closed (a closed day's totals are frozen and it takes no more receipts; a day that hasn't started
 * can't have been closed).
 */
export async function bookingDay(scope: SchoolScope, now: Date): Promise<string> {
  const today = istDateOf(now)
  await lockCounterDay(scope, today, false)
  if (!(await closingOn(scope, today))) return today
  const tomorrow = nextDay(today)
  await lockCounterDay(scope, tomorrow, false)
  return tomorrow
}

/** The order a gateway order id names, among one gateway account's orders (this school's: the scope's RLS). */
export async function orderOfProviderId(
  { tx }: SchoolScope,
  gatewayAccountId: string,
  providerOrderId: string,
): Promise<OrderRow | null> {
  const [order] = await tx
    .select()
    .from(gatewayOrders)
    .where(
      and(eq(gatewayOrders.gatewayAccountId, gatewayAccountId), eq(gatewayOrders.providerOrderId, providerOrderId)),
    )
  return order ?? null
}

async function studentOfAccount({ tx }: SchoolScope, accountId: string) {
  const { rows } = await tx.execute<{ student_id: string; first_name: string }>(sql`
    SELECT s.id AS student_id, s.first_name FROM fee_accounts a JOIN students s ON s.id = a.student_id
     WHERE a.id = ${accountId}`)
  return rows[0]!
}

/**
 * A bell item for each parent account of the student's family (a guardian who has never signed in has none), once per
 * dedupe key. Returns the ids still to push (the new ones, and any an earlier attempt wrote but didn't push).
 */
export async function notifyFamily(
  scope: SchoolScope,
  accountId: string,
  key: NotificationKey,
  vars: Record<string, string>,
  dedupe: string,
  now: Date,
): Promise<string[]> {
  const { tx, schoolId } = scope
  const student = await studentOfAccount(scope, accountId)
  const { rows: guardians } = await tx.execute<{ phone: string; language: string }>(sql`
    SELECT g.phone, g.language FROM student_guardians sg JOIN guardians g ON g.id = sg.guardian_id
     WHERE sg.student_id = ${student.student_id} ORDER BY sg.is_primary DESC, g.id`)
  const accounts = await parentAccountsByPhone(scope, [...new Set(guardians.map((g) => g.phone))])
  // One item per person; the primary guardian's language wins when two guardian rows share a phone.
  const people = new Map<string, string>()
  for (const a of accounts) {
    if (!people.has(a.userId)) people.set(a.userId, guardians.find((g) => g.phone === a.phone)?.language ?? 'en')
  }
  if (!people.size) return []
  const at = now.toISOString()
  const values = [...people].map(
    ([userId, language]) => sql`(${uuidv7(now.getTime())}::uuid, ${schoolId}::uuid, ${userId}::uuid, ${key},
      ${JSON.stringify({ name: student.first_name, ...vars })}::jsonb,
      ${JSON.stringify({ studentId: student.student_id })}::jsonb,
      ${feePaymentLink(student.student_id)}, 'fin', ${pushLanguageOf(language)}, ${dedupe}, ${at}::timestamptz)`,
  )
  await tx.execute(sql`
    INSERT INTO notifications (id, school_id, user_id, title_key, title_vars, params, link, module, language,
                               dedupe_key, created_at)
    VALUES ${sql.join(values, sql`, `)}
    ON CONFLICT (school_id, user_id, dedupe_key) WHERE dedupe_key IS NOT NULL DO NOTHING`)
  const { rows } = await tx.execute<{ id: string }>(
    sql`SELECT id FROM notifications WHERE dedupe_key = ${dedupe} AND pushed_at IS NULL`,
  )
  return rows.map((r) => r.id)
}

/** The audit entry of a write nobody is signed in for (a webhook, the nightly reconciliation): actor 'system'. */
async function auditSystem(
  scope: SchoolScope,
  action: string,
  entity: { type: string; id: string; key: string },
  after: Record<string, unknown>,
): Promise<void> {
  await scope.tx.insert(auditLog).values({
    id: uuidv7(),
    schoolId: scope.schoolId,
    actorType: 'system',
    actorId: null,
    action,
    entityType: entity.type,
    entityId: entity.id,
    entityKey: entity.key,
    before: null,
    after,
  })
}

/** When the gateway says it made the payment, unless that is implausible (then: now). */
function capturedAtOf(payment: GatewayPayment, order: OrderRow, now: Date): Date {
  const at = payment.at.getTime()
  return at >= order.createdAt.getTime() - 5 * 60_000 && at <= now.getTime() + 5 * 60_000 ? payment.at : now
}

async function insertMismatch(
  { tx, schoolId }: SchoolScope,
  row: {
    kind: MismatchKind
    payment: Pick<GatewayPaymentRow, 'id' | 'provider' | 'providerPaymentId'>
    gatewayAmountPaise: number | null
    expectedAmountPaise: number | null
    detail: string | null
    foundBy: PaymentSource
    now: Date
  },
): Promise<boolean> {
  const inserted = await tx
    .insert(gatewayMismatches)
    .values({
      id: uuidv7(row.now.getTime()),
      schoolId,
      kind: row.kind,
      provider: row.payment.provider,
      providerPaymentId: row.payment.providerPaymentId,
      gatewayPaymentId: row.payment.id,
      gatewayAmountPaise: row.gatewayAmountPaise,
      expectedAmountPaise: row.expectedAmountPaise,
      detail: row.detail,
      foundBy: row.foundBy,
      foundAt: row.now,
    })
    .onConflictDoNothing()
    .returning({ id: gatewayMismatches.id })
  return inserted.length > 0
}

/** A mismatch about a payment already on our books (reconciliation's, or a refund webhook's). True when it is new. */
export function noteMismatch(scope: SchoolScope, row: Parameters<typeof insertMismatch>[1]): Promise<boolean> {
  return insertMismatch(scope, row)
}

/**
 * Records a payment the gateway captured (see the file header). `payment` is what the gateway itself said (a verified
 * webhook's entity, or its API's answer), never anything the browser sent.
 */
export async function recordCaptured(
  scope: SchoolScope,
  account: GatewayAccountRow,
  payment: GatewayPayment,
  opts: { source: PaymentSource; now: Date; forceTest?: boolean },
): Promise<CapturedResult> {
  const { tx, schoolId } = scope
  const { now, source } = opts
  if (payment.status !== 'captured' || !payment.orderId) return { outcome: 'ignored' }
  const order = await orderOfProviderId(scope, account.id, payment.orderId)
  if (!order) return { outcome: 'ignored' }

  // The counter's lock order: the day, then the account.
  const day = await bookingDay(scope, now)
  await lockAccounts(scope, [order.accountId])

  // Under the account's lock: a report of this payment that committed meanwhile is seen here.
  const [seen] = await tx
    .select({ id: gatewayPayments.id })
    .from(gatewayPayments)
    .where(and(eq(gatewayPayments.provider, account.provider), eq(gatewayPayments.providerPaymentId, payment.id)))
  if (seen) return { outcome: 'duplicate', gatewayPaymentId: seen.id }

  const [paid] = await tx
    .select({ id: gatewayPayments.id })
    .from(gatewayPayments)
    .where(and(eq(gatewayPayments.orderId, order.id), eq(gatewayPayments.status, 'recorded')))
  // An order made in test mode and paid after the school went live (or the other way round) is not this mode's money:
  // a test payment moves none at all. Never posted.
  const schoolMode = await paymentModeFor(scope, { forceTest: opts.forceTest })
  const reason: HoldReason | null =
    order.mode !== schoolMode || account.mode !== order.mode
      ? 'mode_mismatch'
      : payment.currency !== 'INR' || order.currency !== 'INR'
        ? 'currency_mismatch'
        : payment.amountPaise !== order.amountPaise
          ? 'amount_mismatch'
          : paid
            ? 'order_already_paid'
            : null

  const gatewayPaymentId = uuidv7(now.getTime())
  const row = {
    id: gatewayPaymentId,
    schoolId,
    orderId: order.id,
    accountId: order.accountId,
    provider: account.provider,
    providerPaymentId: payment.id,
    amountPaise: payment.amountPaise,
    currency: payment.currency,
    method: payment.method,
    status: reason ? ('held' as const) : ('recorded' as const),
    holdReason: reason,
    source,
    capturedAt: capturedAtOf(payment, order, now),
  }
  await tx.insert(gatewayPayments).values(row)
  const amount =
    payment.currency === 'INR' ? rupeesOfPaise(payment.amountPaise) : `${payment.currency} ${payment.amountPaise / 100}`

  if (reason) {
    await insertMismatch(scope, {
      kind: reason,
      payment: row,
      gatewayAmountPaise: payment.amountPaise,
      expectedAmountPaise: order.amountPaise,
      detail:
        reason === 'mode_mismatch'
          ? `A ${order.mode}-mode order was paid while the school is in ${schoolMode} mode (${amount}). ${order.mode === 'test' ? 'No real money moved.' : 'Check the gateway before doing anything with it.'}`
          : reason === 'amount_mismatch'
            ? `The gateway captured ${amount}; the order was for ${rupeesOfPaise(order.amountPaise)}.`
            : reason === 'currency_mismatch'
              ? `The gateway captured ${amount}; the order was in rupees.`
              : `The order was already paid; the gateway captured ${amount} on it again.`,
      foundBy: source,
      now,
    })
    await auditSystem(
      scope,
      'fee_payment.online_held',
      { type: 'gateway_payment', id: gatewayPaymentId, key: payment.id },
      { reason, gatewayAmount: amount, orderAmount: rupeesOfPaise(order.amountPaise), source },
    )
    // A test payment after go-live moved no money: nothing to tell the family.
    if (reason === 'mode_mismatch' && order.mode === 'test') {
      return { outcome: 'held', gatewayPaymentId, reason, notifications: [] }
    }
    const notifications = await notifyFamily(
      scope,
      order.accountId,
      'notice.feePaymentHeld',
      { amount },
      `fee-held:${gatewayPaymentId}`,
      now,
    )
    return { outcome: 'held', gatewayPaymentId, reason, notifications }
  }

  const posted = await postOnline(scope, { order, gatewayPayment: row, day, now })
  await auditSystem(
    scope,
    'fee_payment.online',
    { type: 'fee_receipt', id: posted.receiptId, key: posted.receiptNo },
    {
      receiptNo: posted.receiptNo,
      amount,
      mode: modeOfGatewayMethod(payment.method),
      gatewayPayment: payment.id,
      source,
    },
  )
  const notifications = await notifyFamily(
    scope,
    order.accountId,
    'notice.feePaid',
    { amount, receipt: posted.receiptNo },
    `fee-paid:${gatewayPaymentId}`,
    now,
  )
  return { outcome: 'recorded', gatewayPaymentId, ...posted, notifications }
}

/**
 * Posts a gateway payment to its order's fee account through the counter's postPayment. The caller holds the booking
 * day's shared lock and the account's lock, and has checked that no fee payment names this gateway payment.
 */
export async function postOnline(
  scope: SchoolScope,
  input: {
    order: Pick<OrderRow, 'accountId' | 'payerGuardianId' | 'payerName'>
    gatewayPayment: Pick<GatewayPaymentRow, 'id' | 'providerPaymentId' | 'amountPaise' | 'method'>
    day: string
    now: Date
    /** Who put it on the account: the gateway's confirmation by default, the office when it posts a held payment. */
    actor?: FeeActor
    remarks?: string | null
  },
): Promise<{ paymentId: string; receiptId: string; receiptNo: string }> {
  const { order, gatewayPayment } = input
  // Prompt 34: an order made before the year rollover names an account of the archived year, whose ledger is closed
  // and whose balance was carried forward. The money goes where the balance now is: the same student's account this
  // year, locked like the order's own. The order and the gateway payment keep naming the account they were made for.
  const accountId = await liveAccountId(scope, order.accountId, input.actor ?? ONLINE_ACTOR)
  if (accountId !== order.accountId) await lockAccounts(scope, [accountId])
  const [account] = await scope.tx.select().from(feeAccounts).where(eq(feeAccounts.id, accountId))
  if (!account) throw new Error(`postOnline: order's fee account ${order.accountId} is gone`)
  const mode = modeOfGatewayMethod(gatewayPayment.method)
  // A method we have no mode for (a wallet, pay later) is kept in words beside the mode it is filed under.
  const known = ['upi', 'card', 'emi', 'netbanking'].includes(gatewayPayment.method)
  return postPayment(scope, {
    account,
    day: input.day,
    amountPaise: gatewayPayment.amountPaise,
    mode,
    channel: 'online',
    reference: gatewayPayment.providerPaymentId,
    bank: null,
    remarks:
      input.remarks ?? (known ? null : `Paid by ${gatewayPayment.method.replaceAll('_', ' ')} through the gateway`),
    actor: input.actor ?? ONLINE_ACTOR,
    idempotencyKey: null,
    payerGuardianId: order.payerGuardianId,
    payerName: order.payerName,
    gatewayPaymentId: gatewayPayment.id,
    now: input.now,
  })
}

/** The gateway says a payment on one of our orders failed: nothing is recorded; the family is told once. */
async function noteFailed(
  scope: SchoolScope,
  account: GatewayAccountRow,
  payment: GatewayPayment,
  now: Date,
): Promise<{ outcome: 'failed' | 'ignored'; notifications: string[] }> {
  if (!payment.orderId) return { outcome: 'ignored', notifications: [] }
  const order = await orderOfProviderId(scope, account.id, payment.orderId)
  if (!order) return { outcome: 'ignored', notifications: [] }
  const notifications = await notifyFamily(
    scope,
    order.accountId,
    'notice.feePaymentFailed',
    // The order's amount: what the parent set out to pay.
    { amount: rupeesOfPaise(order.amountPaise) },
    `fee-failed:${order.id}:${payment.id}`,
    now,
  )
  return { outcome: 'failed', notifications }
}

/** The gateway refunded (part of) a payment we recorded: the office must see it; the ledger is not touched. */
async function noteGatewayRefund(
  scope: SchoolScope,
  account: GatewayAccountRow,
  payment: GatewayPayment,
  now: Date,
): Promise<EventOutcome> {
  const [ours] = await scope.tx
    .select()
    .from(gatewayPayments)
    .where(and(eq(gatewayPayments.provider, account.provider), eq(gatewayPayments.providerPaymentId, payment.id)))
  if (!ours) return 'ignored'
  await insertMismatch(scope, {
    kind: 'refunded_at_gateway',
    payment: ours,
    gatewayAmountPaise: Math.max(0, payment.amountPaise - payment.refundedPaise),
    expectedAmountPaise: ours.amountPaise,
    detail: `The gateway refunded ${payment.refundedPaise > 0 ? rupeesOfPaise(payment.refundedPaise) : payment.status === 'refunded' ? rupeesOfPaise(payment.amountPaise) : 'part'} of this payment. Record the refund against its receipt if the school gave the money back.`,
    foundBy: 'webhook',
    now,
  })
  return 'noted'
}

/**
 * The event as stored: as it arrived, unless it is big (a gateway's event is a few KB; the column takes 64 KB of jsonb,
 * which can be several times its text, and the row must never be the reason a payment isn't recorded), in which case
 * what identifies it.
 */
function storablePayload(payload: Record<string, unknown>, event: GatewayEvent): Record<string, unknown> {
  if (Buffer.byteLength(JSON.stringify(payload)) <= 12_000) return payload
  return {
    truncated: true,
    event: event.type,
    paymentId: event.payment?.id ?? null,
    orderId: event.payment?.orderId ?? null,
  }
}

export interface AppliedEvent {
  outcome: EventOutcome
  /** Bell items to push once the transaction has committed. */
  notifications: string[]
}

/**
 * Applies a webhook event whose signature was verified with this account's secret, in the caller's withSchool
 * transaction, and stores it (gateway_events, unique per event id, so a replay does nothing and says "duplicate").
 */
export async function applyWebhookEvent(
  scope: SchoolScope,
  account: GatewayAccountRow,
  event: GatewayEvent,
  opts: { payload: Record<string, unknown>; now: Date; forceTest?: boolean },
): Promise<AppliedEvent> {
  const { tx, schoolId } = scope
  const [replay] = await tx
    .select({ id: gatewayEvents.id })
    .from(gatewayEvents)
    .where(and(eq(gatewayEvents.provider, account.provider), eq(gatewayEvents.eventId, event.eventId)))
  if (replay) return { outcome: 'duplicate', notifications: [] }

  let outcome: EventOutcome = 'ignored'
  let notifications: string[] = []
  const payment = event.payment
  if (payment) {
    if ((event.type === 'payment.captured' || event.type === 'order.paid') && payment.status === 'captured') {
      const result = await recordCaptured(scope, account, payment, {
        source: 'webhook',
        now: opts.now,
        forceTest: opts.forceTest,
      })
      outcome = result.outcome
      if (result.outcome === 'recorded' || result.outcome === 'held') notifications = result.notifications
    } else if (event.type === 'payment.failed' && payment.status === 'failed') {
      const result = await noteFailed(scope, account, payment, opts.now)
      outcome = result.outcome
      notifications = result.notifications
    } else if (
      event.type === 'refund.processed' ||
      (!event.type.startsWith('refund.') && payment.status === 'refunded')
    ) {
      // Only a refund that happened: refund.created and refund.failed say nothing has been handed back (whatever
      // running total their payment entity carries).
      outcome = await noteGatewayRefund(scope, account, payment, opts.now)
    }
  }
  // Two deliveries of one event at the same moment both get here; the payment was dealt with once (above, under the
  // account's lock) and the event is stored once.
  await tx
    .insert(gatewayEvents)
    .values({
      id: uuidv7(opts.now.getTime()),
      schoolId,
      gatewayAccountId: account.id,
      provider: account.provider,
      eventId: event.eventId,
      eventType: event.type,
      source: 'webhook',
      providerOrderId: payment?.orderId ?? null,
      providerPaymentId: payment?.id ?? null,
      outcome,
      payload: storablePayload(opts.payload, event),
      receivedAt: opts.now,
    })
    .onConflictDoNothing()
  return { outcome, notifications }
}
