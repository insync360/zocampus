// Rows in the online-payment tables (Prompt 19: gateway_accounts, gateway_orders, gateway_payments, gateway_events,
// gateway_mismatches, gateway_mismatch_resolutions, gateway_settlements, gateway_reconciliation_runs,
// sim_gateway_payments, and an online fee payment with its receipt and ledger entries) for a leak-suite school, written
// as the API writes them: inside withSchool, as app_user, through the payments code, on the simulated gateway. Needs
// loadFeesFixture first (the fee accounts).
import { sql } from 'drizzle-orm'
import { AuthSecrets } from '../../../auth/crypto'
import { gatewayReconciliationRuns, gatewaySettlements } from '../../../db/payments-schema'
import type { Database } from '../../../db/pool'
import { withSchool } from '../../../db/school-scope'
import { uuidv7 } from '../../../lib/uuid'
import { credentialsOf, saveAccount } from '../../../payments/accounts'
import { eventOfBody } from '../../../payments/gateway'
import { prepareOrder, saveOrder } from '../../../payments/orders'
import { resolveMismatch } from '../../../payments/reconcile'
import { applyWebhookEvent, recordCaptured } from '../../../payments/record'
import { simId, simMakePayment, simWebhookFor } from '../../../payments/simulated'

/** A key for the fixture only (the leak suite reads no secret back). */
const secrets = new AuthSecrets('leak-fixture-secret-of-at-least-32-bytes')

export async function loadPaymentsFixture(app: Database, schoolId: string): Promise<void> {
  const now = new Date('2026-10-02T06:00:00.000Z')
  const actor = { userId: null, name: 'Leak Fixture' }
  await withSchool(app, schoolId, async (scope) => {
    const { tx } = scope
    const { after: account } = await saveAccount(scope, {
      mode: 'test',
      body: { provider: 'simulated', enabled: true },
      providers: ['simulated'],
      secrets,
      actor,
    })
    const creds = credentialsOf(secrets, account)
    const { rows } = await tx.execute<{ student_id: string }>(
      sql`SELECT student_id FROM fee_accounts ORDER BY student_id DESC LIMIT 1`,
    )
    const prepared = await prepareOrder(scope, {
      studentId: rows[0]!.student_id,
      amountPaise: 20_000,
      payerPhone: null,
      today: '2026-10-02',
      now,
    })
    const providerOrderId = simId('order_sim_')
    await saveOrder(scope, prepared, { providerOrderId, createdBy: uuidv7(), idempotencyKey: uuidv7(), now })
    // Paid on the simulated gateway's page, and its webhook applied: a recorded payment with a receipt.
    const paid = await simMakePayment(scope, creds, {
      providerOrderId,
      amountPaise: 20_000,
      outcome: 'success',
      method: 'upi',
      now,
    })
    const hook = simWebhookFor(creds, paid)
    await applyWebhookEvent(scope, account, eventOfBody(hook.body, hook.headers['x-sim-event-id']), {
      payload: JSON.parse(hook.body) as Record<string, unknown>,
      now,
    })
    // A second capture on the same order, for a different amount: held, with a mismatch, which the office dismisses.
    const held = await recordCaptured(
      scope,
      account,
      { ...paid, id: simId('pay_sim_'), amountPaise: 10_000 },
      { source: 'reconciliation', now },
    )
    if (held.outcome !== 'held') throw new Error(`payments fixture: expected a held payment, got ${held.outcome}`)
    const { rows: mismatches } = await tx.execute<{ id: string }>(sql`SELECT id FROM gateway_mismatches LIMIT 1`)
    await resolveMismatch(scope, {
      mismatchId: mismatches[0]!.id,
      action: 'dismiss',
      note: 'Leak fixture dismissal',
      actor,
      now,
    })
    await tx.insert(gatewaySettlements).values({
      id: uuidv7(),
      schoolId,
      provider: 'simulated',
      providerPaymentId: paid.id,
      settlementId: 'setl_sim_20261003',
      utr: 'SIMUTR20261003',
      amountPaise: 20_000,
      feePaise: 400,
      taxPaise: 72,
      settledOn: '2026-10-03',
    })
    await tx.insert(gatewayReconciliationRuns).values({
      id: uuidv7(),
      schoolId,
      gatewayAccountId: account.id,
      provider: 'simulated',
      mode: 'test',
      triggeredBy: 'job',
      windowFrom: new Date(now.getTime() - 7 * 86_400_000),
      windowTo: now,
      status: 'ok',
      gatewayPayments: 1,
      recovered: 0,
      held: 1,
      mismatches: 0,
      settled: 1,
      error: null,
      ranAt: now,
      runBy: null,
      runByName: 'Leak Fixture',
    })
  })
}
