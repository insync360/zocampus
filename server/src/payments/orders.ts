// Orders for online payments (Prompt 19; PRD FEE-8): the server's own record of what a parent set out to pay. Every
// function takes a SchoolScope.
//
// An order is made in three steps, so no database transaction is open while the gateway is called:
//   1. prepareOrder (a read): the school takes online payments now, the student has a fee account this year, the amount
//      is at least ₹1 and no more than is due, and who the parent is among the student's guardians;
//   2. the gateway makes its order (the adapter; the simulated gateway just mints an id);
//   3. saveOrder (the write, in the request's idempotent transaction): the gateway_orders row.
// From then on the row is the truth about the amount: a payment that doesn't match it is held (src/payments/record.ts).
//
// The browser coming back from checkout (noteReturn) is stored as an event and changes nothing else: an order becomes
// "paid" only when the gateway itself confirms the payment.
import { and, eq, sql } from 'drizzle-orm'
import { rupeesOfPaise } from '@shared/fee-ledger'
import {
  MIN_ONLINE_PAISE,
  ORDER_OPEN_MINUTES,
  orderIsOpen,
  type ApiOnlineOrder,
  type OnlineOrderStatus,
} from '@shared/fee-online'
import { feeAccounts } from '../db/fees-schema'
import { gatewayEvents, gatewayOrders } from '../db/payments-schema'
import type { SchoolScope } from '../db/school-scope'
import { accountReading } from '../fees/accounts'
import { feeYear } from '../fees/setup'
import { AppError } from '../lib/errors'
import { uuidv7 } from '../lib/uuid'
import { activeAccount, type GatewayAccountRow } from './accounts'

export interface PreparedOrder {
  /** The id our order will have (the gateway gets it as its reference). */
  id: string
  gateway: GatewayAccountRow
  feeAccountId: string
  studentId: string
  studentFirstName: string
  schoolName: string
  amountPaise: number
  payerGuardianId: string | null
  payerName: string | null
}

/** The order this Idempotency-Key already made, if any (a retry after the key store forgot the key). */
export async function orderOfKey({ tx }: SchoolScope, key: string): Promise<typeof gatewayOrders.$inferSelect | null> {
  const [row] = await tx.select().from(gatewayOrders).where(eq(gatewayOrders.idempotencyKey, key))
  return row ?? null
}

/**
 * Checks an order can be made and gathers what it needs. `payerPhone`: the signed-in parent's phone, matched to one of
 * the student's guardians (the receipt names who paid).
 */
export async function prepareOrder(
  scope: SchoolScope,
  input: {
    studentId: string
    amountPaise: number
    payerPhone: string | null
    today: string
    now: Date
    forceTest?: boolean
  },
): Promise<PreparedOrder> {
  const { tx } = scope
  const active = await activeAccount(scope, { forceTest: input.forceTest })
  if (!active) {
    throw new AppError('conflict', 'The school doesn’t take online payments right now. Please pay at the fee counter.')
  }
  const year = await feeYear(scope)
  if (!year) throw new AppError('not_found', 'This student has no fee account this year.')
  const [account] = await tx
    .select()
    .from(feeAccounts)
    .where(and(eq(feeAccounts.studentId, input.studentId), eq(feeAccounts.academicYearId, year.id)))
  if (!account) throw new AppError('not_found', 'This student has no fee account this year.')
  const { reading } = await accountReading(scope, account, year.id, input.today)
  const duePaise = reading.instalments.reduce((sum, i) => sum + i.remainingPaise, 0)
  if (duePaise <= 0) throw new AppError('bad_request', 'Nothing is due on this account.')
  if (input.amountPaise < MIN_ONLINE_PAISE) throw new AppError('bad_request', 'The least you can pay online is ₹1.')
  // A payment the parent came back from and the gateway hasn't confirmed yet: taking another now is how a family pays
  // twice. It clears when the gateway confirms or fails it, or the order's half hour runs out.
  const { rows: pending } = await tx.execute<{ amount_paise: string }>(sql`
    SELECT o.amount_paise
      FROM gateway_orders o
     WHERE o.account_id = ${account.id}
       AND o.created_at > ${new Date(input.now.getTime() - ORDER_OPEN_MINUTES * 60_000).toISOString()}::timestamptz
       AND NOT EXISTS (SELECT 1 FROM gateway_payments gp WHERE gp.order_id = o.id)
       AND EXISTS (
         SELECT 1 FROM gateway_events r
          WHERE r.gateway_account_id = o.gateway_account_id AND r.provider_order_id = o.provider_order_id
            AND r.source = 'return'
            -- That same payment's failure, never another attempt's.
            AND NOT EXISTS (
              SELECT 1 FROM gateway_events f
               WHERE f.gateway_account_id = o.gateway_account_id AND f.provider_order_id = o.provider_order_id
                 AND f.provider_payment_id = r.provider_payment_id AND f.outcome = 'failed'))
     LIMIT 1`)
  if (pending[0]) {
    throw new AppError(
      'payment_pending',
      `A payment of ${rupeesOfPaise(Number(pending[0].amount_paise))} is still being confirmed by the bank. Please wait for it before paying again: nothing is lost, and the receipt will appear here.`,
    )
  }
  if (input.amountPaise > duePaise) {
    throw new AppError('bad_request', `You can pay up to ${rupeesOfPaise(duePaise)}, which is what is due.`)
  }
  const { rows } = await tx.execute<{ first_name: string; school_name: string }>(sql`
    SELECT s.first_name, (SELECT name FROM schools) AS school_name FROM students s WHERE s.id = ${input.studentId}`)
  const { rows: payers } = input.payerPhone
    ? await tx.execute<{ id: string; name: string }>(sql`
        SELECT g.id, g.name FROM student_guardians sg JOIN guardians g ON g.id = sg.guardian_id
         WHERE sg.student_id = ${input.studentId} AND g.phone = ${input.payerPhone}
         ORDER BY sg.is_primary DESC, g.id LIMIT 1`)
    : { rows: [] }
  return {
    id: uuidv7(input.now.getTime()),
    gateway: active.row,
    feeAccountId: account.id,
    studentId: input.studentId,
    studentFirstName: rows[0]!.first_name,
    schoolName: rows[0]!.school_name,
    amountPaise: input.amountPaise,
    payerGuardianId: payers[0]?.id ?? null,
    payerName: payers[0]?.name.trim().slice(0, 200) ?? null,
  }
}

/** Writes the order once the gateway has made its own. */
export async function saveOrder(
  scope: SchoolScope,
  prepared: PreparedOrder,
  input: { providerOrderId: string; createdBy: string; idempotencyKey: string | null; now: Date; forceTest?: boolean },
): Promise<ApiOnlineOrder> {
  const { tx, schoolId } = scope
  // The account the order was prepared on must still be the one the school uses (it wasn't switched off or replaced
  // while the gateway was being called).
  const active = await activeAccount(scope, { forceTest: input.forceTest })
  if (!active || active.row.id !== prepared.gateway.id || active.row.keyId !== prepared.gateway.keyId) {
    throw new AppError('conflict', 'The school’s payment gateway changed just now. Please try again.')
  }
  await tx.insert(gatewayOrders).values({
    id: prepared.id,
    schoolId,
    gatewayAccountId: prepared.gateway.id,
    provider: prepared.gateway.provider,
    mode: prepared.gateway.mode,
    accountId: prepared.feeAccountId,
    amountPaise: prepared.amountPaise,
    currency: 'INR',
    providerOrderId: input.providerOrderId,
    createdBy: input.createdBy,
    payerGuardianId: prepared.payerGuardianId,
    payerName: prepared.payerName,
    idempotencyKey: input.idempotencyKey,
    createdAt: input.now,
  })
  return (await readOrder(scope, prepared.id, input.now))!
}

type OrderStatusRow = {
  id: string
  student_id: string
  amount_paise: string
  provider: ApiOnlineOrder['provider']
  mode: ApiOnlineOrder['mode']
  created_at: Date | string
  receipt_id: string | null
  receipt_no: string | null
  captured: boolean
  return_pending: boolean
  any_failed: boolean
}

/** An order with its status (see OnlineOrderStatus); null when the school has none with that id. */
export async function readOrder({ tx }: SchoolScope, id: string, now: Date): Promise<ApiOnlineOrder | null> {
  const { rows } = await tx.execute<OrderStatusRow>(sql`
    SELECT o.id, a.student_id, o.amount_paise, o.provider, o.mode, o.created_at,
           paid.receipt_id, paid.receipt_no,
           EXISTS (SELECT 1 FROM gateway_payments gp WHERE gp.order_id = o.id) AS captured,
           -- A return the gateway signed for a payment it hasn't since reported as failed. Compared per payment:
           -- an earlier attempt's failure (webhooks arrive in any order) says nothing about a later attempt.
           EXISTS (SELECT 1 FROM gateway_events r
                    WHERE r.gateway_account_id = o.gateway_account_id AND r.provider_order_id = o.provider_order_id
                      AND r.source = 'return'
                      AND NOT EXISTS (SELECT 1 FROM gateway_events f
                                       WHERE f.gateway_account_id = r.gateway_account_id
                                         AND f.provider_order_id = r.provider_order_id
                                         AND f.provider_payment_id = r.provider_payment_id
                                         AND f.outcome = 'failed')) AS return_pending,
           EXISTS (SELECT 1 FROM gateway_events e
                    WHERE e.gateway_account_id = o.gateway_account_id AND e.provider_order_id = o.provider_order_id
                      AND e.outcome = 'failed') AS any_failed
      FROM gateway_orders o
      JOIN fee_accounts a ON a.id = o.account_id
      LEFT JOIN LATERAL (
        SELECT r.id AS receipt_id, r.receipt_no
          FROM gateway_payments gp
          JOIN fee_payments fp ON fp.gateway_payment_id = gp.id
          JOIN fee_receipts r ON r.payment_id = fp.id
         WHERE gp.order_id = o.id
         ORDER BY r.seq LIMIT 1
      ) paid ON true
     WHERE o.id = ${id}`)
  const o = rows[0]
  if (!o) return null
  const status: OnlineOrderStatus = o.receipt_id
    ? 'paid'
    : o.captured
      ? 'held'
      : o.return_pending
        ? 'processing'
        : o.any_failed
          ? 'failed'
          : orderIsOpen(new Date(o.created_at), now)
            ? 'created'
            : 'expired'
  return {
    id: o.id,
    studentId: o.student_id,
    amountPaise: Number(o.amount_paise),
    status,
    provider: o.provider,
    mode: o.mode,
    createdAt: new Date(o.created_at).toISOString(),
    receiptId: o.receipt_id,
    receiptNo: o.receipt_no,
  }
}

/** The order's row, with the student it is for (the scope check of a parent reading or returning to one). */
export async function orderWithStudent({ tx }: SchoolScope, id: string) {
  const { rows } = await tx.execute<{ student_id: string }>(sql`
    SELECT a.student_id FROM gateway_orders o JOIN fee_accounts a ON a.id = o.account_id WHERE o.id = ${id}`)
  if (!rows[0]) return null
  const [order] = await tx.select().from(gatewayOrders).where(eq(gatewayOrders.id, id))
  return order ? { order, studentId: rows[0].student_id } : null
}

/**
 * Stores the browser's signed return from checkout (the caller verified the signature). Evidence that the parent came
 * back, and what makes the dialog say "processing"; never proof of payment.
 */
export async function noteReturn(
  { tx, schoolId }: SchoolScope,
  order: typeof gatewayOrders.$inferSelect,
  providerPaymentId: string,
  now: Date,
): Promise<void> {
  await tx
    .insert(gatewayEvents)
    .values({
      id: uuidv7(now.getTime()),
      schoolId,
      gatewayAccountId: order.gatewayAccountId,
      provider: order.provider,
      eventId: `return:${providerPaymentId}`,
      eventType: 'checkout.return',
      source: 'return',
      providerOrderId: order.providerOrderId,
      providerPaymentId,
      outcome: 'noted',
      payload: { providerOrderId: order.providerOrderId, providerPaymentId },
      receivedAt: now,
    })
    .onConflictDoNothing()
}
