// The rollover's pre-flight checks (Prompt 34; PRD CORE-6). A BLOCKER stops the commit until it is put right: the
// plan can't be carried out as it stands, or money could go astray. A WARNING is unfinished work the old year would be
// archived with exactly as it is: nothing breaks, but it can never be finished afterwards, so the person committing
// has to tick each one. The dry run shows both; the commit runs them again under its locks.
import { createHash } from 'node:crypto'
import { sql } from 'drizzle-orm'
import { MAX_AMOUNT_PAISE } from '@shared/fee-ledger'
import { ORDER_OPEN_MINUTES } from '@shared/fee-online'
import {
  rolloverOpensOn,
  type ApiRolloverCheck,
  type ApiRolloverPreflight,
  type RolloverBlocker,
  type RolloverWarning,
} from '@shared/rollover'
import type { SchoolScope } from '../db/school-scope'
import type { Clock } from '../lib/clock'
import { isPracticeSchool, type YearRow } from './common'
import type { LoadedPlan } from './plan'

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

/**
 * The hash the person reviews and the commit is given back: the plan's, with the checks as they stood (each code and
 * its count). So a warning ticked for 2 waiting requests is no tick for 7: the commit answers plan_changed.
 */
export function reviewedHash(planHash: string, checks: ApiRolloverPreflight): string {
  const lines = [...checks.blockers, ...checks.warnings].map((c) => `${c.code}=${c.count}`).sort()
  return createHash('sha256')
    .update(`${planHash}|${lines.join(',')}`)
    .digest('hex')
}

export async function preflight(
  scope: SchoolScope,
  clock: Clock,
  from: YearRow,
  to: YearRow,
  loaded: LoadedPlan,
): Promise<ApiRolloverPreflight> {
  const { tx } = scope
  const { plan } = loaded
  const blockers: ApiRolloverCheck<RolloverBlocker>[] = []
  const warnings: ApiRolloverCheck<RolloverWarning>[] = []
  const today = clock.todayIST()

  // The year has to be over: attendance, leave and fees of its last day still belong to it. A demo school or a
  // training sandbox may try the rollover on any day.
  const opensOn = rolloverOpensOn({ endsOn: from.ends_on })
  if (today < opensOn && !(await isPracticeSchool(scope))) {
    blockers.push({
      code: 'too_early',
      title: `${from.label} runs until ${from.ends_on}`,
      detail: `The rollover opens on ${opensOn}, the day after the year ends. Until then you can make ${to.label} ready, decide who is detained or leaving, and review the plan.`,
      count: 1,
      items: [],
    })
  }

  const unplaced = plan.students.filter((s) => s.problem === 'no_section')
  if (unplaced.length) {
    const wanted = [...new Set(unplaced.map((s) => s.fromLabel))]
    blockers.push({
      code: 'no_section',
      title: `${plural(unplaced.length, 'student')} with no section in ${to.label}`,
      detail: `Their class has no section of the same name in ${to.label}. Make the next year ready again (it adds the sections promotions need), or choose a section for each of them.`,
      count: unplaced.length,
      items: wanted.slice(0, 12),
    })
  }

  const missing = plan.feeClasses.filter((c) => !loaded.structures.has(c.classId))
  if (missing.length) {
    blockers.push({
      code: 'no_fee_structure',
      title: `${plural(missing.length, 'class', 'classes')} with no fee structure for ${to.label}`,
      detail: `Fee accounts for ${to.label} are opened from each class's fee structure. Copy this year's structures, or set them in Fees → Structure with ${to.label} chosen as the year.`,
      count: missing.length,
      items: missing.map((c) => `Class ${c.className}`),
    })
  }

  const tooLarge = plan.carries.filter((c) => Math.abs(c.amountPaise) > MAX_AMOUNT_PAISE)
  if (tooLarge.length) {
    blockers.push({
      code: 'balance_too_large',
      title: `${plural(tooLarge.length, 'fee account')} with a balance over ₹1 crore`,
      detail: 'A balance that large is a mistake in the ledger. Correct it before the year is closed.',
      count: tooLarge.length,
      items: [],
    })
  }

  // A payment a parent has started and the gateway hasn't settled would land on the old year's account.
  const { rows: orders } = await tx.execute<{ n: number }>(sql`
    SELECT count(*)::int AS n
      FROM gateway_orders o
      JOIN fee_accounts a ON a.school_id = o.school_id AND a.id = o.account_id AND a.academic_year_id = ${from.id}
     WHERE o.created_at > ${new Date(clock.now().getTime() - ORDER_OPEN_MINUTES * 60_000).toISOString()}::timestamptz
       AND NOT EXISTS (SELECT 1 FROM gateway_payments gp WHERE gp.school_id = o.school_id AND gp.order_id = o.id)`)
  if (orders[0]?.n) {
    blockers.push({
      code: 'online_payments_open',
      title: `${plural(orders[0].n, 'online payment')} still in progress`,
      detail: `A parent started paying in the last ${ORDER_OPEN_MINUTES} minutes and the bank hasn't confirmed it yet. Wait for it to finish (at most ${ORDER_OPEN_MINUTES} minutes) and try again.`,
      count: orders[0].n,
      items: [],
    })
  }

  // Money the gateway took that is on nobody's account yet (held for the office to check): it can only be posted to
  // the account it was held for, which the rollover closes.
  const { rows: held } = await tx.execute<{ n: number }>(sql`
    SELECT count(*)::int AS n
      FROM gateway_payments gp
      JOIN fee_accounts a ON a.school_id = gp.school_id AND a.id = gp.account_id AND a.academic_year_id = ${from.id}
     WHERE gp.status = 'held'
       AND NOT EXISTS (SELECT 1 FROM fee_payments fp WHERE fp.school_id = gp.school_id AND fp.gateway_payment_id = gp.id)
       AND EXISTS (
         SELECT 1 FROM gateway_mismatches m
          WHERE m.school_id = gp.school_id AND m.gateway_payment_id = gp.id
            AND NOT EXISTS (SELECT 1 FROM gateway_mismatch_resolutions r
                             WHERE r.school_id = m.school_id AND r.mismatch_id = m.id))`)
  if (held[0]?.n) {
    blockers.push({
      code: 'online_payments_held',
      title: `${plural(held[0].n, 'online payment')} held for checking`,
      detail:
        'The gateway took this money but it is on no account yet. Post it to the account or dismiss it in Fees → Day-end → Online payments first.',
      count: held[0].n,
      items: [],
    })
  }

  // Today's counter: receipts taken today that no day-end has closed yet.
  const { rows: counter } = await tx.execute<{ n: number }>(sql`
    SELECT count(*)::int AS n FROM fee_receipts r
     WHERE r.issued_on = ${today}::date
       AND NOT EXISTS (SELECT 1 FROM fee_receipt_cancellations x WHERE x.school_id = r.school_id AND x.receipt_id = r.id)
       AND NOT EXISTS (SELECT 1 FROM day_closings d WHERE d.school_id = r.school_id AND d.closed_on = r.issued_on)`)
  if (counter[0]?.n) {
    blockers.push({
      code: 'counter_open',
      title: `Today's fee counter is still open (${plural(counter[0].n, 'receipt')})`,
      detail:
        'Close the day in Fees → Day-end first, so every collection of the old year is counted before its balances are carried forward.',
      count: counter[0].n,
      items: [],
    })
  }

  if (plan.totals.students === 0) {
    warnings.push({
      code: 'no_students',
      title: `No student has a class in ${from.label}`,
      detail: `Nobody will be promoted. ${to.label} becomes the current year and ${from.label} is archived.`,
      count: 0,
      items: [],
    })
  }

  const { rows: exams } = await tx.execute<{ name: string }>(
    sql`SELECT name FROM exams WHERE academic_year_id = ${from.id} AND status <> 'published' ORDER BY name`,
  )
  if (exams.length) {
    warnings.push({
      code: 'exams_unpublished',
      title: `${plural(exams.length, 'exam')} not published`,
      detail: `Once ${from.label} is archived no marks can be entered and these results can never be published: families will not see them.`,
      count: exams.length,
      items: exams.map((e) => e.name).slice(0, 12),
    })
  }

  const { rows: leave } = await tx.execute<{ n: number }>(sql`
    SELECT count(*)::int AS n FROM staff_leave_requests WHERE academic_year_id = ${from.id} AND status = 'pending'`)
  if (leave[0]?.n) {
    warnings.push({
      code: 'leave_pending',
      title: `${plural(leave[0].n, 'staff leave request')} waiting for a decision`,
      detail: `They can't be approved or rejected after ${from.label} is archived, and the leave carried forward is worked out without them.`,
      count: leave[0].n,
      items: [],
    })
  }

  const { rows: concessions } = await tx.execute<{ n: number }>(sql`
    SELECT count(*)::int AS n
      FROM concession_requests q
      JOIN fee_accounts a ON a.school_id = q.school_id AND a.id = q.account_id AND a.academic_year_id = ${from.id}
     WHERE NOT EXISTS (SELECT 1 FROM concession_decisions d WHERE d.school_id = q.school_id AND d.request_id = q.id)`)
  if (concessions[0]?.n) {
    warnings.push({
      code: 'concessions_pending',
      title: `${plural(concessions[0].n, 'concession request')} waiting for a decision`,
      detail: `They can't be approved after ${from.label} is archived: the dues are carried forward without the concession. Ask again in ${to.label} if it still applies.`,
      count: concessions[0].n,
      items: [],
    })
  }

  const { rows: refunds } = await tx.execute<{ n: number }>(sql`
    SELECT count(*)::int AS n
      FROM fee_refunds f
      JOIN fee_accounts a ON a.school_id = f.school_id AND a.id = f.account_id AND a.academic_year_id = ${from.id}
     WHERE NOT EXISTS (SELECT 1 FROM fee_refund_decisions d WHERE d.school_id = f.school_id AND d.refund_id = f.id)`)
  if (refunds[0]?.n) {
    warnings.push({
      code: 'refunds_pending',
      title: `${plural(refunds[0].n, 'refund')} waiting for approval`,
      detail: `A refund is paid back against the receipt's own account, which is closed with ${from.label}: these can't be approved afterwards. Decide them first.`,
      count: refunds[0].n,
      items: [],
    })
  }

  // Payroll months are calendar months, not the academic year's, so an open run doesn't stop the rollover; but the
  // leave it counts can no longer change once the year is archived.
  const { rows: payroll } = await tx.execute<{ month: string }>(sql`
    SELECT month FROM payroll_runs
     WHERE origin = 'run' AND status IN ('draft', 'calculated')
       AND month BETWEEN to_char(${from.starts_on}::date, 'YYYY-MM') AND to_char(${from.ends_on}::date, 'YYYY-MM')
     ORDER BY month`)
  if (payroll.length) {
    warnings.push({
      code: 'payroll_open',
      title: `${plural(payroll.length, 'payroll month')} not locked`,
      detail: `Leave for ${from.label} can't be changed after it is archived, so these months' loss of pay stays as the leave records stand now.`,
      count: payroll.length,
      items: payroll.map((p) => p.month),
    })
  }

  // A rollover run some days into the new year: what was recorded in the old year's classes since it ended stays
  // there, and the new places count from the new year's first day.
  const { rows: late } = await tx.execute<{ registers: number; homework: number }>(sql`
    SELECT (SELECT count(*)::int FROM attendance_registers r
              JOIN sections s ON s.school_id = r.school_id AND s.id = r.section_id AND s.academic_year_id = ${from.id}
             WHERE r.register_date > ${from.ends_on}::date) AS registers,
           (SELECT count(*)::int FROM homework h
              JOIN sections s ON s.school_id = h.school_id AND s.id = h.section_id AND s.academic_year_id = ${from.id}
             WHERE h.created_at::date > ${from.ends_on}::date) AS homework`)
  const lateCount = (late[0]?.registers ?? 0) + (late[0]?.homework ?? 0)
  if (lateCount) {
    warnings.push({
      code: 'late_records',
      title: `${plural(lateCount, 'record')} made in ${from.label}'s classes after it ended`,
      detail: `Registers and homework entered since ${from.ends_on} stay with the old classes in the archived year; the new classes start on ${to.starts_on} with none of them.`,
      count: lateCount,
      items: [
        ...(late[0]?.registers ? [plural(late[0].registers, 'attendance register')] : []),
        ...(late[0]?.homework ? [plural(late[0].homework, 'homework post')] : []),
      ],
    })
  }

  const { rows: adrift } = await tx.execute<{ n: number }>(sql`
    SELECT count(*)::int AS n FROM students s
     WHERE s.status = 'active'
       AND NOT EXISTS (SELECT 1 FROM enrolments e WHERE e.school_id = s.school_id AND e.student_id = s.id
                          AND e.status = 'active' AND e.academic_year_id IN (${from.id}, ${to.id}))`)
  if (adrift[0]?.n) {
    warnings.push({
      code: 'unplaced_active',
      title: `${plural(adrift[0].n, 'active student')} with no class this year`,
      detail: `They are not in any section of ${from.label}, so the rollover leaves them as they are. Place them in a section or withdraw them.`,
      count: adrift[0].n,
      items: [],
    })
  }

  return { blockers, warnings }
}
