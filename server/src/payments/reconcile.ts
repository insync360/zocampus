// Reconciliation against the gateway (Prompt 19; PRD FEE-8): nightly for every school that takes online payments (the
// gateway-reconcile job, 01:15 IST), and "Reconcile now" on the Day-end tab. For one school and its active gateway
// account it asks the gateway, with the school's own key, what it captured and settled in the last week, and then:
//
//   - a payment the gateway captured on one of our orders that we have no row for (its webhook never arrived: the
//     parent closed the browser and the gateway couldn't reach us) is recorded now, through the same recordCaptured the
//     webhook uses (so once, under the account's lock, checked against the order), or held if it doesn't fit;
//   - a payment we recorded that the gateway doesn't list, lists as not captured, or has refunded, and one that hasn't
//     settled three days on, becomes a mismatch for the accountant (once per kind and payment);
//   - each settlement is noted (id, UTR, the gateway's fee and tax), and an "unsettled" mismatch closes itself when its
//     payment's settlement arrives.
// Each payment is its own transaction; the gateway is never called inside one. The run is a row either way: a gateway
// that can't be reached is a failed run with the reason (never a key), and the job fails so pg-boss tries again.
import { and, desc, eq, gte, inArray, lte, sql } from 'drizzle-orm'
import { rupeesOfPaise, MAX_AMOUNT_PAISE } from '@shared/fee-ledger'
import {
  HELD_KINDS,
  POSTABLE_KINDS,
  type ApiGatewayMismatch,
  type ApiReconciliation,
  type ApiReconciliationRun,
  type OnlinePayConfig,
} from '@shared/fee-online'
import type { ApiReceipt } from '@shared/fee-counter'
import type { AuthSecrets } from '../auth/crypto'
import {
  gatewayMismatchResolutions,
  gatewayMismatches,
  gatewayOrders,
  gatewayPayments,
  gatewayReconciliationRuns,
  gatewaySettlements,
} from '../db/payments-schema'
import { feePayments } from '../db/fees-schema'
import type { Database } from '../db/pool'
import { withSchool, type SchoolScope } from '../db/school-scope'
import { lockAccounts } from '../fees/accounts'
import { readReceipt } from '../fees/counter'
import type { FeeActor } from '../fees/setup'
import type { SchoolEnqueue } from '../jobs/enqueue'
import { istDateOf, type Clock } from '../lib/clock'
import { AppError } from '../lib/errors'
import type { Logger } from '../lib/logger'
import { uuidv7 } from '../lib/uuid'
import type { MessageGateway } from '../messaging'
import { activeAccount, credentialsOf } from './accounts'
import { GatewayError, type GatewayPayment, type GatewaySettlement } from './gateway'
import type { Payments } from './index'
import { paymentModeFor, type ModePolicy } from './mode'
import { pushFeeNotifications, queueFeePush } from './notify'
import { bookingDay, noteMismatch, notifyFamily, postOnline, recordCaptured } from './record'

/** How far back a run looks. */
export const RECONCILE_LOOKBACK_MS = 7 * 86_400_000
/** A payment this fresh may not be in the gateway's list yet: it isn't called missing. */
export const RECONCILE_SETTLE_MS = 10 * 60_000
/** A recorded payment not settled this long after it was captured is a mismatch. */
export const UNSETTLED_AFTER_MS = 3 * 86_400_000

export const RECONCILE_JOB_ACTOR = { userId: null, name: 'Reconciliation job' } as const

export interface ReconcileDeps {
  db: Database
  clock: Clock
  log: Logger
  payments: Payments
  secrets: AuthSecrets
  gateway: MessageGateway
  enqueue: SchoolEnqueue
}

const toApiRun = (r: typeof gatewayReconciliationRuns.$inferSelect): ApiReconciliationRun => ({
  id: r.id,
  ranAt: r.ranAt.toISOString(),
  status: r.status,
  triggeredBy: r.triggeredBy,
  runByName: r.runByName,
  gatewayPayments: r.gatewayPayments,
  recovered: r.recovered,
  held: r.held,
  mismatches: r.mismatches,
  settled: r.settled,
  error: r.error,
})

/**
 * Reconciles one school with its gateway. Null when the school has no active gateway account (nothing to reconcile).
 * Returns the run as stored: status 'failed' when the gateway couldn't be asked.
 */
export async function reconcileSchool(
  deps: ReconcileDeps,
  schoolId: string,
  opts: { triggeredBy: 'job' | 'manual'; actor: { userId: string | null; name: string } },
): Promise<ApiReconciliationRun | null> {
  const { db, clock } = deps
  const now = clock.now()
  const forceTest = deps.payments.forceTestMode
  const active = await withSchool(db, schoolId, (scope) => activeAccount(scope, { forceTest }))
  if (!active) return null
  const account = active.row
  const window = { from: new Date(now.getTime() - RECONCILE_LOOKBACK_MS), to: now }
  const counts = { gatewayPayments: 0, recovered: 0, held: 0, mismatches: 0, settled: 0 }
  const finish = (status: 'ok' | 'failed', error: string | null) =>
    withSchool(db, schoolId, async ({ tx }) => {
      const [run] = await tx
        .insert(gatewayReconciliationRuns)
        .values({
          id: uuidv7(now.getTime()),
          schoolId,
          gatewayAccountId: account.id,
          provider: account.provider,
          mode: account.mode,
          triggeredBy: opts.triggeredBy,
          windowFrom: window.from,
          windowTo: window.to,
          status,
          ...counts,
          error,
          ranAt: now,
          runBy: opts.actor.userId,
          runByName: opts.actor.name,
        })
        .returning()
      return toApiRun(run!)
    })

  // Ask the gateway first, outside any transaction, with the secrets opened only for these calls.
  let listed: GatewayPayment[]
  let settlements: GatewaySettlement[]
  try {
    const adapter = deps.payments.adapterOf(account.provider)
    const creds = credentialsOf(deps.secrets, account)
    listed = await adapter.listPayments(creds, window)
    settlements = await adapter.listSettlements(creds, window)
  } catch (error) {
    const message =
      error instanceof GatewayError || error instanceof AppError ? error.message : 'The gateway could not be asked.'
    deps.log.warn(
      { school_id: schoolId, provider: account.provider, reason: message },
      'reconciliation: gateway failed',
    )
    return finish('failed', message.slice(0, 300))
  }

  // Our orders at this account among what the gateway listed.
  const orderIds = [...new Set(listed.flatMap((p) => (p.orderId ? [p.orderId] : [])))]
  const ours = await withSchool(db, schoolId, async ({ tx }) => {
    if (!orderIds.length) return new Set<string>()
    const rows = await tx
      .select({ id: gatewayOrders.providerOrderId })
      .from(gatewayOrders)
      .where(and(eq(gatewayOrders.gatewayAccountId, account.id), inArray(gatewayOrders.providerOrderId, orderIds)))
    return new Set(rows.map((r) => r.id))
  })
  const mine = listed.filter((p) => p.orderId && ours.has(p.orderId))
  counts.gatewayPayments = mine.length

  let unrecorded = 0
  // 1. Captured at the gateway, never reported to us: recorded (or held) now. One transaction per payment.
  for (const payment of mine) {
    // Captured only: one the gateway has since refunded in full was never the school's money.
    if (payment.status !== 'captured') continue
    try {
      const { result, push } = await withSchool(db, schoolId, async (scope) => {
        const result = await recordCaptured(scope, account, payment, { source: 'reconciliation', now, forceTest })
        const ids = result.outcome === 'recorded' || result.outcome === 'held' ? result.notifications : []
        return { result, push: { ids, how: await queueFeePush(scope, deps.enqueue, ids) } }
      })
      if (result.outcome === 'recorded') counts.recovered++
      if (result.outcome === 'held') counts.held++
      if (push.how === 'inline') await pushFeeNotifications(deps, schoolId, push.ids)
    } catch (error) {
      // One payment that can't be recorded never stops the others, the comparison below or the run's own row.
      unrecorded++
      deps.log.error(
        { err: error, school_id: schoolId, payment: payment.id },
        'reconciliation: a payment could not be recorded',
      )
    }
  }

  // 2. What we hold against what the gateway says, the settlements, and the run itself.
  const byId = new Map(mine.map((p) => [p.id, p]))
  await withSchool(db, schoolId, async (scope) => {
    const { tx } = scope
    const held = await tx
      .select({ payment: gatewayPayments })
      .from(gatewayPayments)
      .innerJoin(
        gatewayOrders,
        and(eq(gatewayOrders.schoolId, gatewayPayments.schoolId), eq(gatewayOrders.id, gatewayPayments.orderId)),
      )
      .where(
        and(
          eq(gatewayOrders.gatewayAccountId, account.id),
          gte(gatewayPayments.capturedAt, window.from),
          lte(gatewayPayments.capturedAt, new Date(now.getTime() - RECONCILE_SETTLE_MS)),
        ),
      )
    const posted = new Set(
      held.length
        ? (
            await tx
              .select({ id: feePayments.gatewayPaymentId })
              .from(feePayments)
              .where(
                inArray(
                  feePayments.gatewayPaymentId,
                  held.map((h) => h.payment.id),
                ),
              )
          ).map((r) => r.id)
        : [],
    )
    const note = async (row: Parameters<typeof noteMismatch>[1]) => {
      if (await noteMismatch(scope, row)) counts.mismatches++
    }
    for (const { payment } of held) {
      // Only money on the account is compared: a held payment is already in front of the office.
      if (!posted.has(payment.id)) continue
      const theirs = byId.get(payment.providerPaymentId)
      const base = { payment, expectedAmountPaise: payment.amountPaise, foundBy: 'reconciliation' as const, now }
      if (!theirs) {
        await note({
          ...base,
          kind: 'missing_at_gateway',
          gatewayAmountPaise: null,
          detail: 'The gateway doesn’t list this payment. Check the gateway’s dashboard before relying on the receipt.',
        })
      } else if (theirs.status === 'refunded' || theirs.refundedPaise > 0) {
        await note({
          ...base,
          kind: 'refunded_at_gateway',
          gatewayAmountPaise: Math.max(0, theirs.amountPaise - theirs.refundedPaise),
          detail: `The gateway refunded ${rupeesOfPaise(theirs.refundedPaise || theirs.amountPaise)} of this payment. Record the refund against its receipt if the school gave the money back.`,
        })
      } else if (theirs.status !== 'captured') {
        await note({
          ...base,
          kind: 'missing_at_gateway',
          gatewayAmountPaise: 0,
          detail: `The gateway lists this payment as ${theirs.status}, not captured.`,
        })
      } else if (theirs.amountPaise !== payment.amountPaise) {
        await note({
          ...base,
          kind: 'amount_mismatch',
          gatewayAmountPaise: theirs.amountPaise,
          detail: `The gateway now lists ${rupeesOfPaise(theirs.amountPaise)}; ${rupeesOfPaise(payment.amountPaise)} was recorded.`,
        })
      }
    }

    // Settlements of our payments, once each.
    const known = new Set(
      (
        await tx
          .select({ id: gatewayPayments.providerPaymentId })
          .from(gatewayPayments)
          .where(eq(gatewayPayments.provider, account.provider))
      ).map((r) => r.id),
    )
    for (const s of settlements) {
      if (!known.has(s.paymentId)) continue
      const inserted = await tx
        .insert(gatewaySettlements)
        .values({
          id: uuidv7(now.getTime()),
          schoolId,
          provider: account.provider,
          providerPaymentId: s.paymentId,
          settlementId: s.settlementId,
          utr: s.utr,
          amountPaise: s.amountPaise,
          feePaise: s.feePaise,
          taxPaise: s.taxPaise,
          settledOn: s.settledOn,
        })
        .onConflictDoNothing()
        .returning({ id: gatewaySettlements.id })
      if (inserted.length) counts.settled++
    }

    // Recorded three days ago or more, and still no settlement.
    const { rows: unsettled } = await tx.execute<{ id: string; provider_payment_id: string; amount_paise: string }>(sql`
      SELECT gp.id, gp.provider_payment_id, gp.amount_paise
        FROM gateway_payments gp
        JOIN gateway_orders o ON o.id = gp.order_id
       WHERE o.gateway_account_id = ${account.id}
         AND gp.captured_at >= ${window.from.toISOString()}::timestamptz
         AND gp.captured_at < ${new Date(now.getTime() - UNSETTLED_AFTER_MS).toISOString()}::timestamptz
         AND EXISTS (SELECT 1 FROM fee_payments fp WHERE fp.gateway_payment_id = gp.id)
         AND NOT EXISTS (SELECT 1 FROM gateway_settlements s
                          WHERE s.provider = gp.provider AND s.provider_payment_id = gp.provider_payment_id)`)
    for (const u of unsettled) {
      await note({
        kind: 'unsettled',
        payment: { id: u.id, provider: account.provider, providerPaymentId: u.provider_payment_id },
        gatewayAmountPaise: null,
        expectedAmountPaise: Number(u.amount_paise),
        detail: 'Recorded more than three days ago and the gateway hasn’t settled it to the bank yet.',
        foundBy: 'reconciliation',
        now,
      })
    }
    // An "unsettled" that has settled since closes itself.
    const { rows: settledSince } = await tx.execute<{ id: string; settlement_id: string; settled_on: string }>(sql`
      SELECT m.id, s.settlement_id, s.settled_on::text AS settled_on
        FROM gateway_mismatches m
        JOIN gateway_settlements s ON s.provider = m.provider AND s.provider_payment_id = m.provider_payment_id
       WHERE m.kind = 'unsettled'
         AND NOT EXISTS (SELECT 1 FROM gateway_mismatch_resolutions r WHERE r.mismatch_id = m.id)`)
    for (const m of settledSince) {
      await tx
        .insert(gatewayMismatchResolutions)
        .values({
          id: uuidv7(now.getTime()),
          schoolId,
          mismatchId: m.id,
          action: 'dismissed',
          note: `Settled on ${m.settled_on} (${m.settlement_id}).`.slice(0, 300),
          resolvedOn: istDateOf(now),
          resolvedAt: now,
          resolvedBy: null,
          resolvedByName: RECONCILE_JOB_ACTOR.name,
        })
        .onConflictDoNothing()
    }
  })
  return unrecorded
    ? finish('failed', `${unrecorded} captured payment(s) could not be recorded. They will be tried again.`)
    : finish('ok', null)
}

/** The nightly job: every school that takes online payments now (gateway_schools(): ids only). */
export async function runReconciliationJob(deps: ReconcileDeps): Promise<Record<string, number>> {
  const { rows } = await deps.db.execute<{ id: string }>(sql`SELECT id FROM gateway_schools()`)
  const totals = { schools: rows.length, recovered: 0, held: 0, mismatches: 0, failed: 0 }
  for (const { id } of rows) {
    try {
      const run = await reconcileSchool(deps, id, { triggeredBy: 'job', actor: RECONCILE_JOB_ACTOR })
      if (!run) continue
      totals.recovered += run.recovered
      totals.held += run.held
      totals.mismatches += run.mismatches
      if (run.status === 'failed') totals.failed++
    } catch (error) {
      totals.failed++
      deps.log.error({ err: error, school_id: id }, 'reconciliation: the school’s run failed')
    }
  }
  if (totals.failed) {
    throw new Error(`reconciliation: ${totals.failed} of ${rows.length} schools failed (pg-boss will retry)`)
  }
  return totals
}

// ── What the office sees ────────────────────────────────────────────────────────────────────────────────────────────

type MismatchRow = {
  id: string
  kind: ApiGatewayMismatch['kind']
  provider: ApiGatewayMismatch['provider']
  provider_payment_id: string
  gateway_amount_paise: string | null
  expected_amount_paise: string | null
  detail: string | null
  found_by: ApiGatewayMismatch['foundBy']
  found_at: Date | string
  student_id: string
  first_name: string
  last_name: string | null
  admission_no: string
  section_label: string | null
  receipt_no: string | null
  action: 'posted' | 'dismissed' | null
  note: string | null
  resolved_by_name: string | null
  resolved_at: Date | string | null
}

async function mismatchRows({ tx }: SchoolScope, where: ReturnType<typeof sql>): Promise<ApiGatewayMismatch[]> {
  const { rows } = await tx.execute<MismatchRow>(sql`
    SELECT m.id, m.kind, m.provider, m.provider_payment_id, m.gateway_amount_paise, m.expected_amount_paise, m.detail,
           m.found_by, m.found_at, s.id AS student_id, s.first_name, s.last_name, s.admission_no,
           (SELECT c.name || '-' || sec.name FROM enrolments e JOIN sections sec ON sec.id = e.section_id
              JOIN classes c ON c.id = sec.class_id
             WHERE e.student_id = s.id AND e.academic_year_id = a.academic_year_id
             ORDER BY (e.status = 'active') DESC, e.starts_on DESC LIMIT 1) AS section_label,
           (SELECT r.receipt_no FROM fee_payments fp JOIN fee_receipts r ON r.payment_id = fp.id
             WHERE fp.gateway_payment_id = gp.id LIMIT 1) AS receipt_no,
           x.action, x.note, x.resolved_by_name, x.resolved_at
      FROM gateway_mismatches m
      JOIN gateway_payments gp ON gp.id = m.gateway_payment_id
      JOIN fee_accounts a ON a.id = gp.account_id
      JOIN students s ON s.id = a.student_id
      LEFT JOIN gateway_mismatch_resolutions x ON x.mismatch_id = m.id
     WHERE ${where}
     ORDER BY (x.id IS NULL) DESC, m.found_at DESC, m.id DESC
     LIMIT 200`)
  return rows.map((m): ApiGatewayMismatch => ({
    id: m.id,
    kind: m.kind,
    // Held: not on the account (no receipt names its gateway payment).
    held: HELD_KINDS.includes(m.kind) && m.receipt_no === null,
    provider: m.provider,
    providerPaymentId: m.provider_payment_id,
    student: {
      id: m.student_id,
      name: [m.first_name, m.last_name].filter(Boolean).join(' '),
      admissionNo: m.admission_no,
      sectionLabel: m.section_label,
    },
    gatewayAmountPaise: m.gateway_amount_paise === null ? null : Number(m.gateway_amount_paise),
    expectedAmountPaise: m.expected_amount_paise === null ? null : Number(m.expected_amount_paise),
    detail: m.detail,
    foundBy: m.found_by,
    foundAt: new Date(m.found_at).toISOString(),
    receiptNo: m.receipt_no,
    resolution:
      m.action === null
        ? null
        : {
            action: m.action,
            note: m.note ?? '',
            byName: m.resolved_by_name ?? '',
            at: new Date(m.resolved_at!).toISOString(),
          },
  }))
}

/** Whether the school takes online payments now, with which gateway and in which mode. */
export async function onlineConfig(scope: SchoolScope, policy: ModePolicy = {}): Promise<OnlinePayConfig> {
  const active = await activeAccount(scope, policy)
  return active
    ? { enabled: true, provider: active.row.provider, mode: active.mode }
    : { enabled: false, provider: null, mode: await paymentModeFor(scope, policy) }
}

/** The Day-end tab's "Online payments" card: open mismatches first, then resolved ones, and the latest runs. */
export async function readReconciliation(scope: SchoolScope, policy: ModePolicy = {}): Promise<ApiReconciliation> {
  const runs = await scope.tx
    .select()
    .from(gatewayReconciliationRuns)
    .orderBy(desc(gatewayReconciliationRuns.ranAt), desc(gatewayReconciliationRuns.id))
    .limit(10)
  return {
    config: await onlineConfig(scope, policy),
    mismatches: await mismatchRows(scope, sql`true`),
    runs: runs.map(toApiRun),
  }
}

export interface ResolveInput {
  mismatchId: string
  action: 'post' | 'dismiss'
  note: string
  actor: FeeActor
  now: Date
  /** Staging: the school is in test mode whatever its state (payments-config.ts). */
  forceTest?: boolean
}

/**
 * Resolves a mismatch, once. dismiss: a row saying what was done about it. post (a held payment only): the money goes
 * on the account as the gateway captured it, with a receipt, through the same path as every payment; the office has
 * checked it against the gateway. A payment not in rupees can't be posted.
 */
export async function resolveMismatch(
  scope: SchoolScope,
  input: ResolveInput,
): Promise<{ mismatch: ApiGatewayMismatch; receipt: ApiReceipt | null; notifications: string[] }> {
  const { tx, schoolId } = scope
  const note = input.note.trim()
  if (note.length < 5) throw new AppError('bad_request', 'Say what was done about it.')
  const [mismatch] = await tx.select().from(gatewayMismatches).where(eq(gatewayMismatches.id, input.mismatchId))
  if (!mismatch) throw new AppError('not_found', 'No such mismatch.')
  const [payment] = await tx.select().from(gatewayPayments).where(eq(gatewayPayments.id, mismatch.gatewayPaymentId))
  if (!payment) throw new Error(`resolveMismatch: mismatch ${mismatch.id} has no gateway payment`)

  // The counter's lock order (day, then account), whatever the action: resolutions of one account are serialised.
  const day = await bookingDay(scope, input.now)
  await lockAccounts(scope, [payment.accountId])
  const [done] = await tx
    .select({ id: gatewayMismatchResolutions.id })
    .from(gatewayMismatchResolutions)
    .where(eq(gatewayMismatchResolutions.mismatchId, mismatch.id))
  if (done) throw new AppError('conflict', 'This was already resolved.')

  let feePaymentId: string | null = null
  let receiptId: string | null = null
  let notifications: string[] = []
  if (input.action === 'post') {
    if (payment.status !== 'held' || !HELD_KINDS.includes(mismatch.kind)) {
      throw new AppError('bad_request', 'Only a held payment can be posted to the account.')
    }
    if (!POSTABLE_KINDS.includes(mismatch.kind)) {
      throw new AppError('bad_request', 'This payment can’t be posted. Dismiss it with a note.')
    }
    // Whatever it was held for: money goes on the books only in the mode it was paid in. A test order's payment is
    // never posted once the school is live (no money moved), and a live order's waits until the school is live again.
    const [held] = await tx
      .select({ mode: gatewayOrders.mode })
      .from(gatewayOrders)
      .where(eq(gatewayOrders.id, payment.orderId))
    const schoolMode = await paymentModeFor(scope, { forceTest: input.forceTest })
    if (!held || held.mode !== schoolMode) {
      throw new AppError(
        'bad_request',
        `This payment was made on a ${held?.mode ?? 'different'}-mode order and the school is in ${schoolMode} mode, so it can’t be posted${held?.mode === 'test' ? ': no real money moved. Dismiss it with a note.' : ' now.'}`,
      )
    }
    if (payment.currency !== 'INR') {
      throw new AppError('bad_request', 'A payment that isn’t in rupees can’t be posted. Refund it at the gateway.')
    }
    if (payment.amountPaise > MAX_AMOUNT_PAISE) {
      throw new AppError('bad_request', 'That is more than one payment can be.')
    }
    const [already] = await tx
      .select({ id: feePayments.id })
      .from(feePayments)
      .where(eq(feePayments.gatewayPaymentId, payment.id))
    if (already) throw new AppError('conflict', 'This payment is already on the account.')
    const [order] = await tx.select().from(gatewayOrders).where(eq(gatewayOrders.id, payment.orderId))
    const posted = await postOnline(scope, {
      order: order!,
      gatewayPayment: payment,
      day,
      now: input.now,
      actor: input.actor,
      remarks: `Held payment posted by the office: ${note}`.slice(0, 200),
    })
    feePaymentId = posted.paymentId
    receiptId = posted.receiptId
    notifications = await notifyFamily(
      scope,
      payment.accountId,
      'notice.feePaid',
      { amount: rupeesOfPaise(payment.amountPaise), receipt: posted.receiptNo },
      `fee-paid:${payment.id}`,
      input.now,
    )
  }
  await tx.insert(gatewayMismatchResolutions).values({
    id: uuidv7(input.now.getTime()),
    schoolId,
    mismatchId: mismatch.id,
    action: input.action === 'post' ? 'posted' : 'dismissed',
    note,
    feePaymentId,
    resolvedOn: istDateOf(input.now),
    resolvedAt: input.now,
    resolvedBy: input.actor.userId,
    resolvedByName: input.actor.name,
  })
  const [after] = await mismatchRows(scope, sql`m.id = ${mismatch.id}`)
  return { mismatch: after!, receipt: receiptId ? await readReceipt(scope, receiptId) : null, notifications }
}
