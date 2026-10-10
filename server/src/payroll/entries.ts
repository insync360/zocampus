// Loans and adjustments (Prompt 29; PRD HR-4).
//
// A loan or salary advance is repaid from pay by instalments: each run takes this month's instalment, never more than
// is still owed, and never more than there is to pay. What is owed is never stored: it is the principal less the
// loan's lines in locked runs.
//
// An adjustment is a one-off earning or deduction that waits for the next run: how a locked month is corrected ("a
// locked run never changes"), and how variable pay (exam duty, overtime) is paid. The run that locks with it applies
// it; until a run has it, it can be cancelled.
//
// Neither is ever edited or deleted: a wrong one is cancelled, with a reason, and written again. Nobody writes one for
// themselves. Repositories take a SchoolScope (withSchool); the routes decide who may call them.
import { sql, type SQL } from 'drizzle-orm'
import type { AdjustmentBody, ApiAdjustment, ApiLoan, LoanBody, PayLineKind } from '@shared/payroll'
import type { SchoolScope } from '../db/school-scope'
import { hrStaffById, toHrStaff, type HrActor } from '../hr/common'
import type { Clock } from '../lib/clock'
import { istDateOf } from '../lib/clock'
import { AppError } from '../lib/errors'
import { uuidv7 } from '../lib/uuid'
import { lastLockedMonth, lockPayroll, refusal } from './structures'

async function otherStaff(scope: SchoolScope, staffId: string, actor: HrActor, what: string) {
  if (actor.staffId === staffId) {
    throw new AppError('forbidden', `You can't record ${what} for yourself.`, { details: { reason: 'own_pay' } })
  }
  const staff = await hrStaffById(scope, staffId)
  if (!staff) throw new AppError('not_found', 'No such staff member.')
  return staff
}

// ── Loans ───────────────────────────────────────────────────────────────────────────────────────────────────────────

interface LoanRow extends Record<string, unknown> {
  id: string
  staff_id: string
  employee_id: string
  name: string
  designation: string | null
  department: string | null
  kind: 'advance' | 'loan'
  description: string
  principal_paise: string | number
  instalment_paise: string | number
  start_month: string
  status: 'active' | 'cancelled'
  created_by_name: string
  created_at: Date | string
  recovered: string | number
}

const SELECT_LOAN = sql`
  SELECT ln.id, ln.staff_id, st.employee_id, st.name, st.designation, st.department, ln.kind, ln.description,
         ln.principal_paise, ln.instalment_paise, ln.start_month, ln.status, ln.created_by_name, ln.created_at,
         coalesce((SELECT sum(l.amount_paise) FROM payslip_lines l
                     JOIN payroll_runs r ON r.school_id = l.school_id AND r.id = l.run_id
                    WHERE l.school_id = ln.school_id AND l.loan_id = ln.id
                      AND r.status IN ('locked', 'published')), 0) AS recovered
    FROM staff_loans ln JOIN staff st ON st.school_id = ln.school_id AND st.id = ln.staff_id`

function toLoan(r: LoanRow): ApiLoan {
  const principalPaise = Number(r.principal_paise)
  const recoveredPaise = Number(r.recovered)
  const outstandingPaise = Math.max(0, principalPaise - recoveredPaise)
  return {
    id: r.id,
    staff: toHrStaff({ ...r, id: r.staff_id }),
    kind: r.kind,
    description: r.description,
    principalPaise,
    instalmentPaise: Number(r.instalment_paise),
    startMonth: r.start_month,
    recoveredPaise,
    outstandingPaise,
    status: r.status === 'cancelled' ? 'cancelled' : outstandingPaise === 0 ? 'closed' : 'active',
    createdOn: istDateOf(new Date(r.created_at)),
    createdByName: r.created_by_name,
  }
}

export async function listLoans({ tx }: SchoolScope): Promise<ApiLoan[]> {
  const { rows } = await tx.execute<LoanRow>(sql`${SELECT_LOAN} ORDER BY ln.created_at DESC, ln.id LIMIT 1000`)
  return rows.map(toLoan)
}

async function loanById({ tx }: SchoolScope, id: string, lock?: SQL): Promise<ApiLoan | null> {
  const { rows } = await tx.execute<LoanRow>(sql`${SELECT_LOAN} WHERE ln.id = ${id} ${lock ?? sql``}`)
  return rows[0] ? toLoan(rows[0]) : null
}

export async function createLoan(scope: SchoolScope, clock: Clock, body: LoanBody, actor: HrActor): Promise<ApiLoan> {
  await lockPayroll(scope)
  await otherStaff(scope, body.staffId, actor, 'a loan')
  if (body.instalmentPaise > body.principalPaise) {
    throw new AppError('bad_request', 'An instalment is at most the amount lent.')
  }
  const locked = await lastLockedMonth(scope)
  if (locked && body.startMonth <= locked) {
    throw refusal('payroll_locked', `Payroll is locked up to ${locked}. Start the repayment in a later month.`, {
      lockedMonth: locked,
    })
  }
  const id = uuidv7(clock.now().getTime())
  await scope.tx.execute(sql`
    INSERT INTO staff_loans (id, school_id, staff_id, kind, description, principal_paise, instalment_paise, start_month,
                             created_by, created_by_name, created_at)
    VALUES (${id}::uuid, ${scope.schoolId}::uuid, ${body.staffId}::uuid, ${body.kind}, ${body.description.trim()},
            ${body.principalPaise}, ${body.instalmentPaise}, ${body.startMonth}, ${actor.userId}::uuid, ${actor.name},
            ${clock.now().toISOString()}::timestamptz)`)
  return (await loanById(scope, id))!
}

/** Stops a loan's recovery from the next calculation on. What locked runs have taken stays taken. */
export async function cancelLoan(
  scope: SchoolScope,
  clock: Clock,
  id: string,
  reason: string,
  actor: HrActor,
): Promise<{ before: ApiLoan; after: ApiLoan }> {
  await lockPayroll(scope)
  const before = await loanById(scope, id, sql`FOR UPDATE OF ln`)
  if (!before) throw new AppError('not_found', 'No such loan.')
  if (actor.staffId === before.staff.id) {
    throw new AppError('forbidden', "You can't cancel your own loan.", { details: { reason: 'own_pay' } })
  }
  if (before.status !== 'active')
    throw refusal('already_closed', 'This loan is already closed.', { status: before.status })
  await scope.tx.execute(sql`
    UPDATE staff_loans
       SET status = 'cancelled', cancelled_by = ${actor.userId}::uuid, cancelled_by_name = ${actor.name},
           cancelled_at = ${clock.now().toISOString()}::timestamptz, cancel_reason = ${reason.trim()}
     WHERE id = ${id} AND status = 'active'`)
  return { before, after: (await loanById(scope, id))! }
}

export const loanView = (l: ApiLoan) => ({
  staffId: l.staff.id,
  staff: l.staff.name,
  kind: l.kind,
  principalRupees: l.principalPaise / 100,
  instalmentRupees: l.instalmentPaise / 100,
  startMonth: l.startMonth,
  status: l.status,
})

// ── Adjustments ─────────────────────────────────────────────────────────────────────────────────────────────────────

interface AdjustmentRow extends Record<string, unknown> {
  id: string
  staff_id: string
  employee_id: string
  name: string
  designation: string | null
  department: string | null
  kind: PayLineKind
  label: string
  reason: string
  amount_paise: string | number
  for_month: string | null
  status: 'pending' | 'applied' | 'cancelled'
  applied_month: string | null
  created_by_name: string
  created_at: Date | string
}

const SELECT_ADJUSTMENT = sql`
  SELECT a.id, a.staff_id, st.employee_id, st.name, st.designation, st.department, a.kind, a.label, a.reason,
         a.amount_paise, a.for_month, a.status, r.month AS applied_month, a.created_by_name, a.created_at
    FROM payroll_adjustments a
    JOIN staff st ON st.school_id = a.school_id AND st.id = a.staff_id
    LEFT JOIN payroll_runs r ON r.school_id = a.school_id AND r.id = a.applied_run_id`

const toAdjustment = (r: AdjustmentRow): ApiAdjustment => ({
  id: r.id,
  staff: toHrStaff({ ...r, id: r.staff_id }),
  kind: r.kind,
  label: r.label,
  reason: r.reason,
  amountPaise: Number(r.amount_paise),
  forMonth: r.for_month,
  status: r.status,
  appliedMonth: r.applied_month,
  createdOn: istDateOf(new Date(r.created_at)),
  createdByName: r.created_by_name,
})

export async function listAdjustments(
  { tx }: SchoolScope,
  status?: 'pending' | 'applied' | 'cancelled',
): Promise<ApiAdjustment[]> {
  const { rows } = await tx.execute<AdjustmentRow>(sql`${SELECT_ADJUSTMENT}
     ${status ? sql`WHERE a.status = ${status}` : sql``} ORDER BY a.created_at DESC, a.id LIMIT 1000`)
  return rows.map(toAdjustment)
}

async function adjustmentById({ tx }: SchoolScope, id: string, lock?: SQL): Promise<ApiAdjustment | null> {
  const { rows } = await tx.execute<AdjustmentRow>(sql`${SELECT_ADJUSTMENT} WHERE a.id = ${id} ${lock ?? sql``}`)
  return rows[0] ? toAdjustment(rows[0]) : null
}

export async function createAdjustment(
  scope: SchoolScope,
  clock: Clock,
  body: AdjustmentBody,
  actor: HrActor,
): Promise<ApiAdjustment> {
  await lockPayroll(scope)
  await otherStaff(scope, body.staffId, actor, 'an adjustment')
  const id = uuidv7(clock.now().getTime())
  await scope.tx.execute(sql`
    INSERT INTO payroll_adjustments (id, school_id, staff_id, kind, label, reason, amount_paise, for_month, created_by,
                                     created_by_name, created_at)
    VALUES (${id}::uuid, ${scope.schoolId}::uuid, ${body.staffId}::uuid, ${body.kind}, ${body.label.trim()},
            ${body.reason.trim()}, ${body.amountPaise}, ${body.forMonth ?? null}, ${actor.userId}::uuid, ${actor.name},
            ${clock.now().toISOString()}::timestamptz)`)
  return (await adjustmentById(scope, id))!
}

/** Withdraws an adjustment no run has taken. One on an open run's payslips needs that run calculated again first. */
export async function cancelAdjustment(
  scope: SchoolScope,
  clock: Clock,
  id: string,
  reason: string,
  actor: HrActor,
): Promise<{ before: ApiAdjustment; after: ApiAdjustment }> {
  await lockPayroll(scope)
  const before = await adjustmentById(scope, id, sql`FOR UPDATE OF a`)
  if (!before) throw new AppError('not_found', 'No such adjustment.')
  if (actor.staffId === before.staff.id) {
    throw new AppError('forbidden', "You can't cancel your own adjustment.", { details: { reason: 'own_pay' } })
  }
  if (before.status !== 'pending') {
    throw refusal(
      'already_closed',
      before.status === 'applied' ? 'A locked run has already applied it.' : 'It is already cancelled.',
      {
        status: before.status,
      },
    )
  }
  // An open run's payslips may be carrying it: that run is discarded (or locked) first, so its figures stay true.
  const { rows: carrying } = await scope.tx.execute<{ run_id: string }>(
    sql`SELECT DISTINCT run_id FROM payslip_lines WHERE adjustment_id = ${id}`,
  )
  if (carrying.length) {
    throw refusal('in_open_run', 'The open payroll run has this adjustment on a payslip. Discard that run first.', {})
  }
  await scope.tx.execute(sql`
    UPDATE payroll_adjustments
       SET status = 'cancelled', cancelled_by = ${actor.userId}::uuid, cancelled_by_name = ${actor.name},
           cancelled_at = ${clock.now().toISOString()}::timestamptz, cancel_reason = ${reason.trim()}
     WHERE id = ${id} AND status = 'pending'`)
  return { before, after: (await adjustmentById(scope, id))! }
}

export const adjustmentView = (a: ApiAdjustment) => ({
  staffId: a.staff.id,
  staff: a.staff.name,
  kind: a.kind,
  label: a.label,
  amountRupees: a.amountPaise / 100,
  forMonth: a.forMonth,
  status: a.status,
})
