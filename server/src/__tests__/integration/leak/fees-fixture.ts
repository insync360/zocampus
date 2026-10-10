// Rows in the fee tables (Prompt 16: fee_structures, fee_heads, instalments, route_fees, student_routes,
// one_time_heads, concession_rules, fee_accounts, ledger_entries; Prompt 17: fee_payments, fee_receipts,
// fee_receipt_cancellations, day_closings, bank_deposits, and a receipt series in number_series; Prompt 18:
// concession_requests, concession_decisions, late_fee_rules, fee_refunds, fee_refund_decisions, and late-fee, refund
// and request-named concession entries) for a leak-suite school, written as the API writes them: inside withSchool, as
// app_user, through the fee repositories.
import { sql } from 'drizzle-orm'
import { concessionRules, oneTimeHeads, routeFees, studentRoutes } from '../../../db/fees-schema'
import type { Database } from '../../../db/pool'
import { withSchool } from '../../../db/school-scope'
import { generateAccounts } from '../../../fees/accounts'
import { decideConcession, requestConcession } from '../../../fees/concessions'
import { cancelReceipt, collectPayment } from '../../../fees/counter'
import { runLateFees, writeLateFeeRule } from '../../../fees/late-fees'
import { decideRefund, requestRefund } from '../../../fees/refunds'
import { sendReminders } from '../../../fees/reminders'
import { closeDay, recordDeposit } from '../../../fees/day-end'
import { feeYear, writeStructureVersion } from '../../../fees/setup'
import { uuidv7 } from '../../../lib/uuid'

export async function loadFeesFixture(app: Database, schoolId: string): Promise<void> {
  await withSchool(app, schoolId, async (scope) => {
    const { tx } = scope
    const year = (await feeYear(scope))!
    const actor = { userId: null, name: 'Leak Fixture' }
    const { rows: classes } = await tx.execute<{ id: string }>(sql`SELECT id FROM classes ORDER BY name`)
    for (const c of classes) {
      await writeStructureVersion(scope, {
        yearId: year.id,
        classId: c.id,
        baseVersion: null,
        heads: [
          { name: 'Tuition', category: 'tuition', amountPaise: 3_000_000, frequency: 'termly' },
          { name: 'Transport', category: 'transport', amountPaise: 1_000_000, frequency: 'termly' },
        ],
        instalments: [
          { seq: 1, name: 'Term 1', dueDate: '2026-06-10' },
          { seq: 2, name: 'Term 2', dueDate: '2026-09-15' },
        ],
        source: 'edit',
        actor,
      })
    }
    const routeId = uuidv7()
    await tx.insert(routeFees).values({
      id: routeId,
      schoolId,
      academicYearId: year.id,
      routeKey: 'r1',
      name: 'Route 1',
      amountPaise: 900_000,
    })
    const { rows: students } = await tx.execute<{ student_id: string }>(
      sql`SELECT student_id FROM enrolments WHERE status = 'active' ORDER BY student_id LIMIT 1`,
    )
    await tx
      .insert(studentRoutes)
      .values({ schoolId, academicYearId: year.id, studentId: students[0]!.student_id, routeFeeId: routeId })
    await tx.insert(oneTimeHeads).values({
      id: uuidv7(),
      schoolId,
      academicYearId: year.id,
      position: 1,
      name: 'Admission fee',
      amountPaise: 1_000_000,
      refundable: false,
    })
    await tx.insert(concessionRules).values({
      id: uuidv7(),
      schoolId,
      academicYearId: year.id,
      ruleKey: 'sibling',
      version: 1,
      name: 'Sibling discount',
      kind: 'percent',
      percentBp: 1_000,
      capPaise: 300_000,
      appliesTo: 'tuition',
      automatic: 'sibling',
      eligibility: 'Younger siblings',
      approverRole: 'accountant',
      active: true,
      createdByName: 'Leak Fixture',
    })
    await tx.insert(concessionRules).values({
      id: uuidv7(),
      schoolId,
      academicYearId: year.id,
      ruleKey: 'merit',
      version: 1,
      name: 'Merit scholarship',
      kind: 'fixed',
      amountPaise: 500_000,
      appliesTo: 'all',
      eligibility: 'Top performers',
      approverRole: 'principal',
      active: true,
      createdByName: 'Leak Fixture',
    })
    await generateAccounts(scope, { year, effectiveOn: '2026-06-01', actor })
  })
  // The counter: two receipts (one cancelled), the day closed and its cash deposited.
  const now = new Date('2026-10-02T05:00:00.000Z')
  await withSchool(app, schoolId, async (scope) => {
    const actor = { userId: null, name: 'Leak Fixture' }
    const { rows } = await scope.tx.execute<{ student_id: string }>(
      sql`SELECT student_id FROM fee_accounts ORDER BY student_id LIMIT 1`,
    )
    const studentId = rows[0]!.student_id
    const { rows: guardians } = await scope.tx.execute<{ guardian_id: string }>(
      sql`SELECT guardian_id FROM student_guardians WHERE student_id = ${studentId} ORDER BY guardian_id LIMIT 1`,
    )
    const pay = (amountPaise: number) =>
      collectPayment(scope, {
        studentId,
        amountPaise,
        mode: 'cash',
        actor,
        idempotencyKey: uuidv7(),
        now,
        payerGuardianId: guardians[0]?.guardian_id ?? null,
      })
    const { receipt: kept } = await pay(100_000)
    const { receipt } = await pay(50_000)
    await cancelReceipt(scope, { receiptId: receipt.id, reason: 'Leak fixture cancellation', actor, now })
    const day = await closeDay(scope, { actor, now })
    await recordDeposit(scope, day.closing!.id, {
      depositedOn: '2026-10-02',
      amountPaise: 100_000,
      reference: 'LEAK-1',
      actor,
      now,
    })
    // Prompt 18: a concession asked for and approved, the late-fee rule and a run, a refund asked for and approved.
    const { request } = await requestConcession(scope, {
      studentId,
      ruleKey: 'merit',
      reason: 'Leak fixture merit',
      actor,
      idempotencyKey: uuidv7(),
      now,
    })
    await decideConcession(scope, { requestId: request.id, decision: 'approved', actor, now })
    await writeLateFeeRule(scope, {
      body: { baseVersion: null, kind: 'fixed', amountPaise: 5_000, per: 'day', graceDays: 0, active: true },
      actor,
      today: '2026-10-02',
      now,
    })
    await runLateFees(scope, { today: '2026-10-02', actor, now })
    const { refund } = await requestRefund(scope, {
      receiptId: kept.id,
      amountPaise: 10_000,
      mode: 'cash',
      reason: 'Leak fixture refund',
      actor,
      idempotencyKey: uuidv7(),
      now,
    })
    await decideRefund(scope, { refundId: refund.id, decision: 'approved', actor, now })
    // Prompt 20: a reminder run for every account with something overdue (fee_reminder_runs, fee_reminders).
    const { rows: everyone } = await scope.tx.execute<{ student_id: string }>(sql`SELECT student_id FROM fee_accounts`)
    const { run } = await sendReminders(
      scope,
      { enqueue: async () => uuidv7() },
      {
        studentIds: everyone.map((r) => r.student_id),
        paid: false,
        today: '2026-10-02',
        now,
        actor,
        estimatedPaise: 0,
      },
    )
    if (!run.accounts) throw new Error('leak fixture: no account was reminded')
  })
}
