// The payroll run (Prompt 29; PRD HR-4): draft → calculated → locked → published.
//
//   createRun     one run per school per month (a unique key), one open run at a time, months only forward. Asking
//                 again for a month whose run is still open answers with that run; a locked month is refused.
//   calculateRun  works the month out (src/payroll/calculate.ts) and replaces the run's payslips. Any number of times
//                 while the run is open.
//   discardRun    throws an open run's working figures away (nothing was paid: claims and adjustments stay waiting).
//   lockRun       works the month out AGAIN and locks only if it is exactly what was calculated and what the person
//                 approving was shown; otherwise it says so and nothing is locked. From here the run, its payslips and
//                 lines never change (migration 0029's triggers, for every writer); its adjustments are applied.
//   publishRun    shows the payslips to the staff and marks the month's claims paid, exactly the claims on the
//                 payslips, once (settlePayrollClaims).
//
// Every one of these runs under the school's payroll lock (lockPayroll), in one transaction: two clicks at once can't
// make two runs, calculate over a lock, or lock or publish twice.
//
// Repositories take a SchoolScope (withSchool); the routes decide who may call them.
import { sql } from 'drizzle-orm'
import {
  addMonths,
  BLOCKING_EXCEPTIONS,
  daysInMonth,
  monthEnd,
  monthLabel,
  monthOf,
  monthStart,
  rowColumns,
  type ApiPayrollRow,
  type ApiPayrollRun,
  type ApiPayrollRunDetail,
  type ApiPayrollRuns,
  type LockRunBody,
} from '@shared/payroll'
import { addDaysIso, type ApiClaim } from '@shared/hr'
import { payrollRuns, payslipLines, payslips, payslipStatutory } from '../db/payroll-schema'
import type { SchoolScope } from '../db/school-scope'
import { settlePayrollClaims } from '../hr/claims'
import { toHrStaff, type HrActor } from '../hr/common'
import type { Clock } from '../lib/clock'
import { AppError } from '../lib/errors'
import { uuidv7 } from '../lib/uuid'
import { computeRun, type ComputedRun } from './calculate'
import { runRows, SELECT_RUN, toRun, type RunRow } from './payslips'
import { ensureSalaryTemplates, lockPayroll, refusal } from './structures'

async function runById({ tx }: SchoolScope, id: string, forUpdate = false): Promise<RunRow | null> {
  const { rows } = await tx.execute<RunRow>(
    sql`${SELECT_RUN} WHERE r.id = ${id} ${forUpdate ? sql`FOR UPDATE` : sql``}`,
  )
  return rows[0] ?? null
}

async function runByMonth({ tx }: SchoolScope, month: string): Promise<RunRow | null> {
  const { rows } = await tx.execute<RunRow>(sql`${SELECT_RUN} WHERE r.month = ${month}`)
  return rows[0] ?? null
}

/** GET /payroll/runs: every run, newest first, and the month a new one may be started for. */
export async function listRuns(scope: SchoolScope, today: string): Promise<ApiPayrollRuns> {
  const { rows } = await scope.tx.execute<RunRow>(sql`${SELECT_RUN} ORDER BY r.month DESC LIMIT 240`)
  const currentMonth = monthOf(today)
  const latest = rows[0]
  const open = rows.some((r) => r.status === 'draft' || r.status === 'calculated')
  const after = latest ? addMonths(latest.month, 1) : currentMonth
  return {
    today,
    currentMonth,
    nextMonth: open || after > currentMonth ? null : latest ? after : currentMonth,
    runs: rows.map(toRun),
  }
}

export async function runDetail(scope: SchoolScope, id: string): Promise<ApiPayrollRunDetail | null> {
  const run = await runById(scope, id)
  if (!run) return null
  return { run: toRun(run), rows: await runRows(scope, id), notOnPayroll: run.not_on_payroll }
}

/** A computed month as the register shows it (a preview, or what was just calculated). */
function computedRows(computed: ComputedRun, ids?: ReadonlyMap<string, string>): ApiPayrollRow[] {
  return computed.rows.map((r) => {
    const lines = r.slip.lines.map(({ claimId: _c, adjustmentId: _a, loanId: _l, ...line }) => line)
    return {
      payslipId: ids?.get(r.staff.id) ?? null,
      staff: toHrStaff(r.staff),
      monthDays: computed.monthDays,
      paidHalfDays: r.slip.paidHalfDays,
      lopHalfDays: r.slip.lopHalfDays,
      lopDays: r.lop.days,
      ...rowColumns(lines),
      earnings: lines.filter((l) => l.kind === 'earning'),
      deductions: lines.filter((l) => l.kind === 'deduction'),
      exceptions: r.exceptions,
      hasBank: r.bank !== null,
    }
  })
}

/** A month can be run once it has begun: never a month ahead of the school's day. */
function checkMonth(month: string, today: string): void {
  if (month > monthOf(today)) {
    throw new AppError(
      'bad_request',
      `${monthLabel(month)} has not begun: payroll is run for this month or an earlier one.`,
    )
  }
}

/**
 * GET /payroll/preview?month=: the month worked out as it stands, nothing written. A month that already has a run
 * answers with that run as stored.
 */
export async function previewRun(scope: SchoolScope, month: string, today: string): Promise<ApiPayrollRunDetail> {
  const existing = await runByMonth(scope, month)
  if (existing && existing.status !== 'draft') return (await runDetail(scope, existing.id))!
  checkMonth(month, today)
  const computed = await computeRun(scope, month, today)
  const run: ApiPayrollRun = existing
    ? toRun(existing)
    : {
        id: null,
        month,
        status: 'none',
        origin: 'run',
        monthDays: computed.monthDays,
        workingDays: computed.workingDays,
        asOf: today,
        payDate: null,
        headcount: 0,
        grossPaise: 0,
        deductionsPaise: 0,
        netPaise: 0,
        digest: null,
        calculatedOn: null,
        calculatedByName: null,
        lockedOn: null,
        lockedByName: null,
        publishedOn: null,
        publishedByName: null,
      }
  return {
    run: {
      ...run,
      workingDays: computed.workingDays,
      asOf: today,
      headcount: computed.headcount,
      grossPaise: computed.grossPaise,
      deductionsPaise: computed.deductionsPaise,
      netPaise: computed.netPaise,
    },
    rows: computedRows(computed),
    notOnPayroll: computed.notOnPayroll,
  }
}

/**
 * Starts the month's run as a draft. Idempotent: while that month's run is open it is returned as it is (created:
 * false), so two people starting the same month get the same run. A locked month is refused (409): it can never be run
 * twice.
 */
export async function createRun(
  scope: SchoolScope,
  clock: Clock,
  month: string,
  actor: HrActor,
  today: string,
): Promise<{ run: ApiPayrollRun; created: boolean }> {
  await lockPayroll(scope)
  checkMonth(month, today)
  const existing = await runByMonth(scope, month)
  if (existing) {
    if (existing.status === 'locked' || existing.status === 'published') {
      throw refusal('payroll_locked', `${monthLabel(month)}'s payroll is locked. A month is run once.`, {
        month,
        status: existing.status,
      })
    }
    return { run: toRun(existing), created: false }
  }
  const { rows: others } = await scope.tx.execute<{ month: string; status: string }>(
    sql`SELECT month, status FROM payroll_runs ORDER BY month DESC LIMIT 1`,
  )
  const latest = others[0]
  if (latest && (latest.status === 'draft' || latest.status === 'calculated')) {
    throw refusal('run_open', `Finish ${monthLabel(latest.month)}'s payroll first: lock it or discard it.`, {
      month: latest.month,
    })
  }
  if (latest && latest.month >= month) {
    throw refusal('month_passed', `Payroll has already been run for ${monthLabel(latest.month)}. Months go forward.`, {
      month: latest.month,
    })
  }
  // One month at a time, none skipped: a skipped month could never be paid afterwards.
  if (latest && month !== addMonths(latest.month, 1)) {
    throw refusal(
      'month_skipped',
      `Run ${monthLabel(addMonths(latest.month, 1))} first: payroll months are run in order.`,
      {
        nextMonth: addMonths(latest.month, 1),
      },
    )
  }
  await ensureSalaryTemplates(scope, clock)
  const id = uuidv7(clock.now().getTime())
  await scope.tx.insert(payrollRuns).values({
    id,
    schoolId: scope.schoolId,
    month,
    origin: 'run',
    status: 'draft',
    monthDays: daysInMonth(month),
    createdBy: actor.userId,
    createdByName: actor.name,
    createdAt: clock.now(),
  })
  return { run: toRun((await runById(scope, id))!), created: true }
}

const CHUNK = 200

/** Replaces a run's payslips with a computed month. The run must be open (the triggers refuse anything else). */
async function writePayslips(scope: SchoolScope, clock: Clock, runId: string, computed: ComputedRun) {
  const { tx, schoolId } = scope
  await tx.execute(sql`DELETE FROM payslip_statutory WHERE run_id = ${runId}`)
  await tx.execute(sql`DELETE FROM payslip_lines WHERE run_id = ${runId}`)
  await tx.execute(sql`DELETE FROM payslips WHERE run_id = ${runId}`)
  const now = clock.now().getTime()
  const ids = new Map<string, string>()
  const slipRows: (typeof payslips.$inferInsert)[] = []
  const lineRows: (typeof payslipLines.$inferInsert)[] = []
  const statutoryRows: (typeof payslipStatutory.$inferInsert)[] = []
  for (const r of computed.rows) {
    const id = uuidv7(now)
    ids.set(r.staff.id, id)
    slipRows.push({
      id,
      schoolId,
      runId,
      staffId: r.staff.id,
      month: computed.month,
      employeeId: r.staff.employee_id,
      staffName: r.staff.name,
      designation: r.staff.designation,
      department: r.staff.department,
      joiningDate: r.staff.joining_date,
      templateName: r.templateName,
      monthDays: computed.monthDays,
      paidHalfDays: r.slip.paidHalfDays,
      lopHalfDays: r.slip.lopHalfDays,
      lopLeaveHalfDays: r.lop.leaveHalfDays,
      lopAttendanceHalfDays: r.lop.attendanceHalfDays,
      notEmployedHalfDays: r.lop.notEmployedHalfDays,
      lopDays: r.lop.days,
      fullEarnings: r.fullEarnings,
      exceptions: r.exceptions,
      grossPaise: r.slip.grossPaise,
      deductionsPaise: r.slip.deductionsPaise,
      netPaise: r.slip.netPaise,
      bankName: r.bank?.bankName ?? null,
      bankIfsc: r.bank?.ifsc ?? null,
      bankHolderName: r.bank?.holderName ?? null,
      bankAccountLast4: r.bank?.last4 ?? null,
      bankAccountSealed: r.bank?.sealed ?? null,
    })
    r.slip.lines.forEach((line, i) =>
      lineRows.push({
        id: uuidv7(now),
        schoolId,
        payslipId: id,
        runId,
        kind: line.kind,
        code: line.code,
        label: line.label,
        amountPaise: line.amountPaise,
        fullPaise: line.fullPaise ?? null,
        sort: i,
        claimId: line.claimId ?? null,
        adjustmentId: line.adjustmentId ?? null,
        loanId: line.loanId ?? null,
        forMonth: line.forMonth ?? null,
        halfDays: line.halfDays ?? null,
      }),
    )
    // The month under the statutory rules (migration 0032): the payslip's own month, then each earlier locked month
    // it adds contributions for. The employee's side is what the lines above take; the lock checks it to the paisa.
    const st = r.slip.statutory
    if (st) {
      const base = { schoolId, payslipId: id, runId, staffId: r.staff.id }
      statutoryRows.push({
        ...base,
        id: uuidv7(now),
        forMonth: computed.month,
        own: true,
        pfApplies: st.pfApplies,
        esiApplies: st.esiApplies,
        ptApplies: st.ptApplies,
        grossWagesPaise: r.slip.regularGrossPaise,
        ...st.own,
        tdsPaise: r.slip.lines
          .filter((l) => l.kind === 'deduction' && l.code === 'tds')
          .reduce((sum, l) => sum + l.amountPaise, 0),
        // Whole days of loss of pay: a half day worked is a day wages were earned on.
        ncpDays: Math.floor(r.slip.lopHalfDays / 2),
        pfFull: st.pfFull,
      })
      for (const a of r.arrears) {
        statutoryRows.push({
          ...base,
          id: uuidv7(now),
          forMonth: a.forMonth,
          own: false,
          pfApplies: a.pfApplies,
          esiApplies: a.esiApplies,
          ptApplies: a.ptApplies,
          grossWagesPaise: a.returnedPaise,
          ...a.amounts,
        })
      }
    }
  }
  for (let i = 0; i < slipRows.length; i += CHUNK) await tx.insert(payslips).values(slipRows.slice(i, i + CHUNK))
  for (let i = 0; i < lineRows.length; i += CHUNK) await tx.insert(payslipLines).values(lineRows.slice(i, i + CHUNK))
  for (let i = 0; i < statutoryRows.length; i += CHUNK) {
    await tx.insert(payslipStatutory).values(statutoryRows.slice(i, i + CHUNK))
  }
  return ids
}

const openOrRefuse = (run: RunRow) => {
  if (run.status === 'locked' || run.status === 'published') {
    throw refusal('payroll_locked', `${monthLabel(run.month)}'s payroll is locked: it never changes.`, {
      month: run.month,
      status: run.status,
    })
  }
}

/** Works the month out on the school's day and replaces the run's payslips: draft or calculated → calculated. */
export async function calculateRun(
  scope: SchoolScope,
  clock: Clock,
  runId: string,
  actor: HrActor,
  today: string,
): Promise<{ before: ApiPayrollRun; detail: ApiPayrollRunDetail }> {
  await lockPayroll(scope)
  const run = await runById(scope, runId, true)
  if (!run) throw new AppError('not_found', 'No such payroll run.')
  openOrRefuse(run)
  const computed = await computeRun(scope, run.month, today)
  if (!computed.rows.length) {
    throw refusal('nobody_to_pay', 'Nobody has a salary structure for this month yet. Assign structures first.')
  }
  const ids = await writePayslips(scope, clock, runId, computed)
  await scope.tx.execute(sql`
    UPDATE payroll_runs
       SET status = 'calculated', working_days = ${computed.workingDays},
           working_weekdays = ${sql.param(computed.workingWeekdays)}::smallint[],
           not_on_payroll = ${JSON.stringify(computed.notOnPayroll)}::jsonb, as_of = ${today}::date,
           calc_digest = ${computed.digest}, headcount = ${computed.headcount}, gross_paise = ${computed.grossPaise},
           deductions_paise = ${computed.deductionsPaise}, net_paise = ${computed.netPaise},
           statutory = ${JSON.stringify(computed.statutory)}::jsonb,
           calculated_by = ${actor.userId}::uuid, calculated_by_name = ${actor.name},
           calculated_at = ${clock.now().toISOString()}::timestamptz
     WHERE id = ${runId}`)
  return {
    before: toRun(run),
    detail: {
      run: toRun((await runById(scope, runId))!),
      rows: computedRows(computed, ids),
      notOnPayroll: computed.notOnPayroll,
    },
  }
}

/** Throws an open run away. Nothing was paid: its claims and adjustments wait for the next calculation. */
export async function discardRun(scope: SchoolScope, runId: string): Promise<ApiPayrollRun> {
  await lockPayroll(scope)
  const run = await runById(scope, runId, true)
  if (!run) throw new AppError('not_found', 'No such payroll run.')
  openOrRefuse(run)
  await scope.tx.execute(sql`DELETE FROM payslip_statutory WHERE run_id = ${runId}`)
  await scope.tx.execute(sql`DELETE FROM payslip_lines WHERE run_id = ${runId}`)
  await scope.tx.execute(sql`DELETE FROM payslips WHERE run_id = ${runId}`)
  await scope.tx.execute(sql`DELETE FROM payroll_runs WHERE id = ${runId}`)
  return toRun(run)
}

/** Salary day: within the month, or up to a month after it. */
function payDateOf(month: string, asked: string | undefined): string {
  const payDate = asked ?? monthEnd(month)
  if (payDate < monthStart(month) || payDate > addDaysIso(monthEnd(month), 31)) {
    throw new AppError('bad_request', 'Salary day is in the payroll month or the month after it.')
  }
  return payDate
}

/**
 * Locks a calculated run. The month is worked out again first: if anything a payslip pays, takes or is paid to differs
 * from what was calculated (leave decided since, attendance corrected, a claim moved, a structure or bank account
 * changed), or the totals are not what the approver was shown, nothing is locked and the answer says to calculate
 * again. A run with a payslip that pays less than nothing can't be locked. Locking applies the run's adjustments.
 */
export async function lockRun(
  scope: SchoolScope,
  clock: Clock,
  runId: string,
  body: LockRunBody,
  actor: HrActor,
  today: string,
): Promise<{ before: ApiPayrollRun; detail: ApiPayrollRunDetail }> {
  await lockPayroll(scope)
  const run = await runById(scope, runId, true)
  if (!run) throw new AppError('not_found', 'No such payroll run.')
  openOrRefuse(run)
  if (run.status !== 'calculated') {
    throw refusal('not_calculated', 'Calculate the run before locking it.', { status: run.status })
  }
  if (
    run.calc_digest !== body.expectedDigest ||
    Number(run.net_paise) !== body.expectedNetPaise ||
    Number(run.headcount) !== body.expectedHeadcount
  ) {
    throw refusal('changed', 'The run was calculated again since you opened it. Check the new totals, then lock.', {
      netPaise: Number(run.net_paise),
      headcount: Number(run.headcount),
      digest: run.calc_digest,
    })
  }
  const computed = await computeRun(scope, run.month, today)
  if (computed.digest !== run.calc_digest) {
    throw refusal(
      'stale',
      'Something has changed since the run was calculated (leave, attendance, a claim, a structure, a bank account, a TDS entry or a statutory rule). Calculate it again, check it, then lock.',
      { netPaise: computed.netPaise, headcount: computed.headcount },
    )
  }
  const blocked = computed.rows.filter((r) => r.exceptions.some((x) => BLOCKING_EXCEPTIONS.includes(x.code)))
  if (blocked.length) {
    const ruleMissing = blocked.some((r) => r.exceptions.some((x) => x.code === 'statutory_rule_missing'))
    throw refusal(
      'blocked',
      ruleMissing
        ? 'A statutory rule is missing for this month (see the flagged payslips). Enter it under HR → Statutory, or switch that deduction off there, then calculate again.'
        : `${blocked[0]!.staff.name}'s deductions exceed their pay. Change them, then calculate again.`,
      {
        staff: blocked.map((r) => r.staff.name),
      },
    )
  }
  const payDate = payDateOf(run.month, body.payDate)
  await scope.tx.execute(sql`
    UPDATE payroll_runs
       SET status = 'locked', pay_date = ${payDate}::date, locked_by = ${actor.userId}::uuid,
           locked_by_name = ${actor.name}, locked_at = ${clock.now().toISOString()}::timestamptz
     WHERE id = ${runId} AND status = 'calculated'`)
  await scope.tx.execute(sql`
    UPDATE payroll_adjustments a SET status = 'applied', applied_run_id = ${runId}::uuid
     WHERE a.status = 'pending'
       AND a.id IN (SELECT l.adjustment_id FROM payslip_lines l WHERE l.run_id = ${runId} AND l.adjustment_id IS NOT NULL)`)
  return { before: toRun(run), detail: (await runDetail(scope, runId))! }
}

export interface PublishResult {
  before: ApiPayrollRun
  run: ApiPayrollRun
  /** The claims this run paid, now marked paid. */
  claims: ApiClaim[]
  /** Whose payslips are now theirs to see. */
  staffIds: string[]
}

/**
 * Publishes a locked run: the staff see their payslips, and the claims on those payslips are marked paid on salary
 * day. The claims settled must be exactly the claims the payslips paid; anything else stops the publish (it can't
 * happen while migration 0029's claim guard stands, and must never pass silently if it could).
 */
export async function publishRun(
  scope: SchoolScope,
  clock: Clock,
  runId: string,
  actor: HrActor,
): Promise<PublishResult> {
  await lockPayroll(scope)
  const run = await runById(scope, runId, true)
  if (!run) throw new AppError('not_found', 'No such payroll run.')
  if (run.status === 'published') {
    throw refusal('already_published', `${monthLabel(run.month)}'s payslips are already published.`)
  }
  if (run.status !== 'locked') throw refusal('not_locked', 'Lock the run before publishing its payslips.')
  await scope.tx.execute(sql`
    UPDATE payroll_runs
       SET status = 'published', published_by = ${actor.userId}::uuid, published_by_name = ${actor.name},
           published_at = ${clock.now().toISOString()}::timestamptz
     WHERE id = ${runId} AND status = 'locked'`)
  const { rows: onSlips } = await scope.tx.execute<{ claim_id: string }>(
    sql`SELECT claim_id FROM payslip_lines WHERE run_id = ${runId} AND claim_id IS NOT NULL ORDER BY claim_id`,
  )
  // Only the claims on this run's payslips: one set for the month that no payslip carries stays approved (its
  // owner has no payslip here), to be given another month or paid separately.
  const claims = await settlePayrollClaims(
    scope,
    clock,
    run.month,
    run.pay_date!,
    actor,
    onSlips.map((r) => r.claim_id),
  )
  const settled = claims.map((c) => c.id).sort()
  if (settled.length !== onSlips.length || settled.some((id, i) => id !== onSlips[i]!.claim_id)) {
    throw new AppError(
      'conflict',
      'The claims set for this month are not the claims on its payslips. Nothing was published.',
      { details: { reason: 'claims_mismatch' } },
    )
  }
  const { rows: paid } = await scope.tx.execute<{ staff_id: string }>(
    sql`SELECT staff_id FROM payslips WHERE run_id = ${runId} ORDER BY staff_id`,
  )
  return {
    before: toRun(run),
    run: toRun((await runById(scope, runId))!),
    claims,
    staffIds: paid.map((r) => r.staff_id),
  }
}

/** A run for the audit log: its month, state and totals in rupees. */
export const runView = (r: ApiPayrollRun) => ({
  month: r.month,
  status: r.status,
  staff: r.headcount,
  grossRupees: r.grossPaise / 100,
  deductionsRupees: r.deductionsPaise / 100,
  netRupees: r.netPaise / 100,
  payDate: r.payDate,
})
