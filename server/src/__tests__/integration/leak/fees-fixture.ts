// Rows in the fee tables (Prompt 16: fee_structures, fee_heads, instalments, route_fees, student_routes,
// one_time_heads, concession_rules, fee_accounts, ledger_entries; Prompt 17: fee_payments, fee_receipts,
// fee_receipt_cancellations, day_closings, bank_deposits, and a receipt series in number_series) for a leak-suite
// school, written as the API writes them: inside withSchool, as app_user, through the fee repositories.
import { sql } from 'drizzle-orm'
import { concessionRules, oneTimeHeads, routeFees, studentRoutes } from '../../../db/fees-schema'
import type { Database } from '../../../db/pool'
import { withSchool } from '../../../db/school-scope'
import { generateAccounts } from '../../../fees/accounts'
import { cancelReceipt, collectPayment } from '../../../fees/counter'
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
    const pay = (amountPaise: number) =>
      collectPayment(scope, { studentId, amountPaise, mode: 'cash', actor, idempotencyKey: uuidv7(), now })
    await pay(100_000)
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
  })
}
