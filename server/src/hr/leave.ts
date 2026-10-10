// Staff leave requests (Prompt 28; PRD HR-1): apply, decide, cancel, and what the rest of the product reads from
// approved leave: who is away on a day (staff attendance, the timetable's cover) and a month's leave without pay
// (payroll's loss of pay).
//
// Every write that touches one person's leave runs under that person's lock (lockStaffLeave) and counts days under the
// calendar's shared lock (lockCalendarForCount), so two applications can't both take the last days of a balance, two
// approvals can't both debit it, and no count is made on a holiday list that is changing. The database backs this up:
// one 'leave' entry per request and one approved leave per person per day (unique keys in migration 0027).
//
// Repositories take a SchoolScope (withSchool); the routes decide who may call them.
import { sql, type SQL } from 'drizzle-orm'
import {
  cancelLeaveProblem,
  LEAVE_PROBLEM_TEXT,
  leaveDays,
  leaveRequestProblem,
  mayDecideLeave,
  requestableHalfDays,
  type ApiStaffAway,
  type ApiStaffLeaveRequest,
  type ApiUnpaidLeave,
  type ApplyStaffLeaveBody,
  type LeaveDay,
  type StaffLeaveStatus,
} from '@shared/hr'
import type { Page } from '@shared/people'
import type { SchoolScope } from '../db/school-scope'
import type { Clock } from '../lib/clock'
import { istDateOf } from '../lib/clock'
import { AppError } from '../lib/errors'
import { uuidv7 } from '../lib/uuid'
import { balanceOf, ensureGrants, postEntry } from './balances'
import {
  calendarOf,
  ensureLeaveTypes,
  lockCalendarForCount,
  lockStaffLeave,
  onStaffThrough,
  toHrStaff,
  yearById,
  yearContaining,
  type HrActor,
  type HrStaffRow,
  type StoredLeaveType,
  type YearCalendar,
  type YearRow,
} from './common'

interface RequestRow extends Record<string, unknown> {
  id: string
  staff_id: string
  employee_id: string
  staff_name: string
  designation: string | null
  department: string | null
  leave_type_id: string
  type_code: string
  academic_year_id: string
  from_date: string
  to_date: string
  half_day: boolean
  half_days: number
  paid: boolean
  reason: string
  status: StaffLeaveStatus
  applied_by: string | null
  applied_at: Date | string
  decided_by_staff_id: string | null
  decided_by_name: string | null
  decided_at: Date | string | null
  decision_note: string | null
  cancelled_by_name: string | null
  cancelled_at: Date | string | null
  cancel_reason: string | null
}

const SELECT_REQUEST = sql`
  SELECT r.id, r.staff_id, st.employee_id, st.name AS staff_name, st.designation, st.department, r.leave_type_id,
         lt.code AS type_code, r.academic_year_id, r.from_date::text AS from_date, r.to_date::text AS to_date,
         r.half_day, r.half_days, r.paid, r.reason, r.status, r.applied_by, r.applied_at, r.decided_by_staff_id,
         r.decided_by_name, r.decided_at, r.decision_note, r.cancelled_by_name, r.cancelled_at, r.cancel_reason
    FROM staff_leave_requests r
    JOIN staff st ON st.school_id = r.school_id AND st.id = r.staff_id
    JOIN leave_types lt ON lt.school_id = r.school_id AND lt.id = r.leave_type_id`

const iso = (v: Date | string | null) => (v === null ? null : new Date(v).toISOString())
const day = (v: Date | string | null) => (v === null ? null : istDateOf(new Date(v)))

function toRequest(r: RequestRow): ApiStaffLeaveRequest {
  return {
    id: r.id,
    staff: toHrStaff({
      id: r.staff_id,
      employee_id: r.employee_id,
      name: r.staff_name,
      designation: r.designation,
      department: r.department,
    }),
    typeCode: r.type_code,
    from: r.from_date,
    to: r.to_date,
    halfDay: r.half_day,
    halfDays: Number(r.half_days),
    paid: r.paid,
    reason: r.reason,
    status: r.status,
    appliedAt: iso(r.applied_at)!,
    appliedOn: day(r.applied_at)!,
    decidedAt: iso(r.decided_at),
    decidedOn: day(r.decided_at),
    decidedBy: r.decided_by_name ? { staffId: r.decided_by_staff_id, name: r.decided_by_name } : null,
    decisionNote: r.decision_note,
    cancelledAt: iso(r.cancelled_at),
    cancelledBy: r.cancelled_by_name ? { name: r.cancelled_by_name } : null,
    cancelReason: r.cancel_reason,
  }
}

export async function getRequest({ tx }: SchoolScope, id: string): Promise<ApiStaffLeaveRequest | null> {
  const { rows } = await tx.execute<RequestRow>(sql`${SELECT_REQUEST} WHERE r.id = ${id}`)
  return rows[0] ? toRequest(rows[0]) : null
}

/** The request's row, locked for the rest of the transaction (call it under the person's lock). */
async function lockedRequest({ tx }: SchoolScope, id: string): Promise<RequestRow | null> {
  const { rows } = await tx.execute<RequestRow>(sql`${SELECT_REQUEST} WHERE r.id = ${id} FOR UPDATE OF r`)
  return rows[0] ?? null
}

export interface RequestListOptions {
  staffId?: string
  status?: StaffLeaveStatus
  /** Requests overlapping these dates. */
  from?: string
  to?: string
  page: number
  limit: number
}

/** Requests: those waiting first, then newest (by the day they start, then when they were made). */
export async function listRequests(
  scope: SchoolScope,
  options: RequestListOptions,
): Promise<Page<ApiStaffLeaveRequest>> {
  const where: SQL[] = [sql`true`]
  if (options.staffId) where.push(sql`r.staff_id = ${options.staffId}`)
  if (options.status) where.push(sql`r.status = ${options.status}`)
  if (options.to) where.push(sql`r.from_date <= ${options.to}::date`)
  if (options.from) where.push(sql`r.to_date >= ${options.from}::date`)
  const condition = sql.join(where, sql` AND `)
  const { rows: totals } = await scope.tx.execute<{ n: number }>(
    sql`SELECT count(*)::int AS n FROM staff_leave_requests r WHERE ${condition}`,
  )
  const { rows } = await scope.tx.execute<RequestRow>(sql`${SELECT_REQUEST} WHERE ${condition}
     ORDER BY (r.status = 'pending') DESC, r.from_date DESC, r.applied_at DESC, r.id
     LIMIT ${options.limit} OFFSET ${(options.page - 1) * options.limit}`)
  return { items: rows.map(toRequest), total: totals[0]?.n ?? 0, page: options.page, limit: options.limit }
}

/** How many of a person's requests their own list returns: a few years' worth. */
const OWN_LIST_LIMIT = 300

/** A person's own requests, newest first. */
export async function requestsOf(scope: SchoolScope, staffId: string): Promise<ApiStaffLeaveRequest[]> {
  const { rows } = await scope.tx.execute<RequestRow>(sql`${SELECT_REQUEST} WHERE r.staff_id = ${staffId}
     ORDER BY r.applied_at DESC, r.from_date DESC, r.id LIMIT ${OWN_LIST_LIMIT}`)
  return rows.map(toRequest)
}

const refusal = (reason: string, message: string, details: Record<string, unknown> = {}) =>
  new AppError('conflict', message, { details: { reason, ...details } })

const sumHalfDays = (days: readonly LeaveDay[]) => days.reduce((n, d) => n + d.halfDays, 0)

/**
 * A staff member applies for their own leave (pending). Refused when the dates aren't a request (shared/hr.ts
 * leaveRequestProblem: bad order, a half day over a range, across 31 March, no working day …), when they overlap one
 * of the person's pending or approved requests (409), or when the type's balance, less what is already asked for,
 * doesn't cover the days (409). Days are the working days on the school's calendar: weekly offs and holidays don't
 * count.
 */
export async function applyLeave(
  scope: SchoolScope,
  clock: Clock,
  staff: HrStaffRow,
  input: ApplyStaffLeaveBody,
  context: { today: string; userId: string },
): Promise<ApiStaffLeaveRequest> {
  const types = await ensureLeaveTypes(scope, clock)
  const type = types.find((t) => t.code === input.typeCode)
  if (!type)
    throw new AppError('bad_request', 'The school has no such leave type.', { details: { reason: 'no_such_type' } })
  await lockCalendarForCount(scope)
  await lockStaffLeave(scope, staff.id)
  const year = await yearContaining(scope, input.from)
  const calendar: YearCalendar = year ? await calendarOf(scope, year) : { workingDays: [], holidays: [] }
  const request = { from: input.from, to: input.halfDay ? input.from : input.to, halfDay: input.halfDay === true }
  const problem = leaveRequestProblem({ ...request, to: input.to }, { today: context.today, year, calendar })
  if (problem) throw new AppError('bad_request', LEAVE_PROBLEM_TEXT[problem], { details: { reason: problem } })
  if (!year) throw new AppError('bad_request', LEAVE_PROBLEM_TEXT.outside_year, { details: { reason: 'outside_year' } })
  if (request.from < staff.joining_date || !onStaffThrough(staff, request.to)) {
    throw new AppError('bad_request', 'Those dates are outside your time on the staff.', {
      details: { reason: 'not_on_staff' },
    })
  }

  const { rows: clashes } = await scope.tx.execute<{ id: string; status: string }>(sql`
    SELECT id, status FROM staff_leave_requests
     WHERE staff_id = ${staff.id} AND status IN ('pending', 'approved')
       AND from_date <= ${request.to}::date AND to_date >= ${request.from}::date
     ORDER BY from_date LIMIT 1`)
  if (clashes[0]) {
    throw refusal('overlapping_request', 'You already have a leave request for some of those days.', {
      requestId: clashes[0].id,
      status: clashes[0].status,
    })
  }

  const halfDays = sumHalfDays(leaveDays(request, calendar))
  await ensureGrants(scope, clock, year, types, staff)
  const balance = await balanceOf(scope, year, type, staff)
  if (balance && requestableHalfDays(balance) < halfDays) {
    throw refusal('insufficient_balance', `You don't have enough ${type.code} left for those days.`, {
      availableHalfDays: balance.availableHalfDays,
      pendingHalfDays: balance.pendingHalfDays,
      requestedHalfDays: halfDays,
    })
  }

  const id = uuidv7(clock.now().getTime())
  await scope.tx.execute(sql`
    INSERT INTO staff_leave_requests (id, school_id, staff_id, leave_type_id, academic_year_id, from_date, to_date,
                                      half_day, half_days, paid, reason, status, applied_by, applied_at)
    VALUES (${id}::uuid, ${scope.schoolId}::uuid, ${staff.id}::uuid, ${type.id}::uuid, ${year.id}::uuid,
            ${request.from}::date, ${request.to}::date, ${request.halfDay}, ${halfDays}, ${type.paid},
            ${input.reason.trim()}, 'pending', ${context.userId}::uuid, ${clock.now().toISOString()}::timestamptz)`)
  return (await getRequest(scope, id))!
}

async function typeOf(scope: SchoolScope, clock: Clock, typeId: string): Promise<StoredLeaveType> {
  const type = (await ensureLeaveTypes(scope, clock)).find((t) => t.id === typeId)
  if (!type) throw new Error(`leave type ${typeId} is missing`)
  return type
}

/** Replaces a request's days with `days` (an approval, or a recount). */
async function writeDays(
  scope: SchoolScope,
  request: Pick<RequestRow, 'id' | 'staff_id' | 'paid'>,
  days: readonly LeaveDay[],
): Promise<void> {
  await scope.tx.execute(sql`DELETE FROM staff_leave_days WHERE leave_request_id = ${request.id}`)
  if (!days.length) return
  // Under the person's lock nothing else can add a day now, so this check holds until the insert; the table's key
  // (one approved leave per person per day) is the backstop if the lock were ever skipped.
  const { rows: taken } = await scope.tx.execute<{ leave_date: string }>(sql`
    SELECT leave_date::text AS leave_date FROM staff_leave_days
     WHERE staff_id = ${request.staff_id} AND leave_date = ANY(${sql.param(days.map((d) => d.date))}::date[])
     ORDER BY leave_date LIMIT 1`)
  if (taken[0]) {
    throw refusal('overlapping_request', 'This person is already on approved leave on one of those days.', {
      date: taken[0].leave_date,
    })
  }
  const values = days.map(
    (d) => sql`(${scope.schoolId}::uuid, ${request.staff_id}::uuid, ${d.date}::date, ${request.id}::uuid,
                ${d.halfDays}, ${request.paid})`,
  )
  await scope.tx.execute(sql`
    INSERT INTO staff_leave_days (school_id, staff_id, leave_date, leave_request_id, half_days, paid)
    VALUES ${sql.join(values, sql`, `)}`)
}

/**
 * The decision on a pending request, by someone who decides leave and is not its applicant (403 otherwise: nobody
 * decides their own). Approving counts the days again on today's calendar, checks the balance still covers them,
 * writes the days and debits the ledger once. A request decided already is refused (409): a decision is made once.
 */
export async function decideLeave(
  scope: SchoolScope,
  clock: Clock,
  id: string,
  input: { decision: 'approved' | 'rejected'; note?: string | null },
  actor: HrActor,
): Promise<{ before: ApiStaffLeaveRequest; after: ApiStaffLeaveRequest }> {
  const seen = await getRequest(scope, id)
  if (!seen) throw new AppError('not_found', 'No such leave request.')
  if (!mayDecideLeave(actor, { staffId: seen.staff.id })) {
    throw new AppError('forbidden', "You can't decide your own leave request.", { details: { reason: 'own_request' } })
  }
  await lockCalendarForCount(scope)
  await lockStaffLeave(scope, seen.staff.id)
  const row = await lockedRequest(scope, id)
  if (!row) throw new AppError('not_found', 'No such leave request.')
  const before = toRequest(row)
  // The account check too (the row's CHECK would refuse it anyway): an applicant with a second account-less role.
  if (row.applied_by && row.applied_by === actor.userId) {
    throw new AppError('forbidden', "You can't decide your own leave request.", { details: { reason: 'own_request' } })
  }
  if (row.status !== 'pending') {
    throw refusal('already_decided', 'This request was already decided.', {
      status: row.status,
      decidedBy: row.decided_by_name,
    })
  }
  const now = clock.now().toISOString()
  const note = input.note?.trim() || null
  let halfDays = Number(row.half_days)
  if (input.decision === 'approved') {
    const year = await yearById(scope, row.academic_year_id)
    if (!year) throw new Error(`academic year ${row.academic_year_id} is missing`)
    const type = await typeOf(scope, clock, row.leave_type_id)
    const days = leaveDays(
      { from: row.from_date, to: row.to_date, halfDay: row.half_day },
      await calendarOf(scope, year),
    )
    halfDays = sumHalfDays(days)
    if (halfDays === 0) {
      throw refusal('no_working_days', 'Those dates have no working days any more: reject the request instead.')
    }
    const { rows: staffRows } = await scope.tx.execute<{ id: string; joining_date: string }>(
      sql`SELECT id, joining_date::text AS joining_date FROM staff WHERE id = ${row.staff_id}`,
    )
    const person = staffRows[0]!
    await ensureGrants(scope, clock, year, [type], person)
    // Against the balance itself, counted now: what other requests are still waiting for is not theirs yet, so it
    // doesn't block this one (whichever is approved first takes the days; the next is refused if none are left).
    const balance = await balanceOf(scope, year, type, person, { exceptRequestId: id })
    if (balance && balance.availableHalfDays < halfDays) {
      throw refusal('insufficient_balance', `${row.staff_name} doesn't have enough ${type.code} left for those days.`, {
        availableHalfDays: balance.availableHalfDays,
        pendingHalfDays: balance.pendingHalfDays,
        requestedHalfDays: halfDays,
      })
    }
    // A teacher already assigned to cover a class on a day they would be away for: the office moves the cover first,
    // so no class is left with a substitute who is on leave.
    const fullDays = days.filter((d) => d.halfDays === 2).map((d) => d.date)
    if (fullDays.length) {
      const { rows: covering } = await scope.tx.execute<{ on_date: string }>(sql`
        SELECT on_date::text AS on_date FROM substitutions
         WHERE substitute_id = ${row.staff_id} AND on_date = ANY(${sql.param(fullDays)}::date[])
         ORDER BY on_date LIMIT 1`)
      if (covering[0]) {
        throw refusal(
          'covering',
          `${row.staff_name} is assigned to cover a class on ${covering[0].on_date}. Remove that cover first.`,
          { date: covering[0].on_date },
        )
      }
    }
    await writeDays(scope, row, days)
    if (type.quotaHalfDays !== null) {
      await postEntry(scope, clock, {
        staffId: row.staff_id,
        leaveTypeId: row.leave_type_id,
        yearId: row.academic_year_id,
        kind: 'leave',
        halfDays: -halfDays,
        leaveRequestId: id,
        by: { userId: actor.userId, name: actor.name },
      })
    }
  }
  const updated = await scope.tx.execute(sql`
    UPDATE staff_leave_requests
       SET status = ${input.decision}, half_days = ${halfDays}, decided_by = ${actor.userId}::uuid,
           decided_by_staff_id = ${actor.staffId}::uuid, decided_by_name = ${actor.name},
           decided_at = ${now}::timestamptz, decision_note = ${note}
     WHERE id = ${id} AND status = 'pending'`)
  if (!updated.rowCount) throw refusal('already_decided', 'This request was already decided.')
  return { before, after: (await getRequest(scope, id))! }
}

/** What an approved request has taken from the ledger so far (its debit, less any recount credits), in half days. */
async function debitedHalfDays({ tx }: SchoolScope, requestId: string): Promise<number> {
  const { rows } = await tx.execute<{ taken: string | number }>(sql`
    SELECT coalesce(-sum(half_days), 0) AS taken FROM leave_balance_entries WHERE leave_request_id = ${requestId}`)
  return Number(rows[0]?.taken ?? 0)
}

/**
 * Cancels a request (shared/hr.ts cancelLeaveProblem: the applicant withdraws a pending one, or an approved one that
 * hasn't started; someone who decides leave cancels another person's at any time). An approved request's days go and
 * the ledger is credited with exactly what the request had taken, as a reversal entry: nothing is edited.
 */
export async function cancelLeave(
  scope: SchoolScope,
  clock: Clock,
  id: string,
  input: { reason?: string | null },
  actor: HrActor & { mayDecide: boolean },
  today: string,
): Promise<{ before: ApiStaffLeaveRequest; after: ApiStaffLeaveRequest }> {
  const seen = await getRequest(scope, id)
  if (!seen) throw new AppError('not_found', 'No such leave request.')
  await lockStaffLeave(scope, seen.staff.id)
  const row = await lockedRequest(scope, id)
  if (!row) throw new AppError('not_found', 'No such leave request.')
  const before = toRequest(row)
  const problem = cancelLeaveProblem({ status: row.status, from: row.from_date, staffId: row.staff_id }, actor, today)
  if (problem === 'not_yours') throw new AppError('forbidden', "You can't cancel someone else's leave.")
  if (problem === 'already_closed')
    throw refusal('already_closed', 'This request is already closed.', { status: row.status })
  if (problem === 'started') {
    throw refusal('started', 'This leave has started. Ask the principal or the office to cancel it.')
  }
  if (row.status === 'approved') {
    await scope.tx.execute(sql`DELETE FROM staff_leave_days WHERE leave_request_id = ${id}`)
    const taken = await debitedHalfDays(scope, id)
    if (taken > 0) {
      await postEntry(scope, clock, {
        staffId: row.staff_id,
        leaveTypeId: row.leave_type_id,
        yearId: row.academic_year_id,
        kind: 'leave_reversal',
        halfDays: taken,
        leaveRequestId: id,
        by: { userId: actor.userId, name: actor.name },
      })
    }
  }
  await scope.tx.execute(sql`
    UPDATE staff_leave_requests
       SET status = 'cancelled', cancelled_by = ${actor.userId}::uuid, cancelled_by_name = ${actor.name},
           cancelled_at = ${clock.now().toISOString()}::timestamptz, cancel_reason = ${input.reason?.trim() || null}
     WHERE id = ${id}`)
  return { before, after: (await getRequest(scope, id))! }
}

/** What a recount did: approved requests whose days changed, and how many balances it left below zero. */
export interface RecountResult {
  changed: number
  overdrawn: number
}

/**
 * Counts again every pending and approved request that overlaps [from, to], after the calendar changed there: a
 * holiday added, moved or removed, or the school's working weekdays (call it in the change's transaction, under
 * lockCalendarForChange). A pending request just gets its new count. An approved one gets its days rewritten whenever
 * the SET of days differs (a holiday moved inside a leave changes the dates and not the count), and the ledger a
 * recount entry for the difference in the count: a day that became a holiday is credited back, a day that became a
 * working day again is debited. That debit is not refused when the balance can't cover it (the leave was approved
 * and the person is away): the request is counted in `overdrawn`, which the change's audit entry records, so HR can
 * see it and adjust.
 *
 * `keepBefore` (a change of the working weekdays, which has no date of its own): days before it stay exactly as they
 * were taken and debited; only days from it onward are counted on the new calendar. A holiday change passes none: a
 * holiday has its date, and one declared after the day (a rain holiday) does give the day back.
 */
export async function recountLeave(
  scope: SchoolScope,
  clock: Clock,
  range: { from: string; to: string },
  actor: HrActor,
  options: { reason?: string; keepBefore?: string } = {},
): Promise<RecountResult> {
  const reason = options.reason ?? 'The holiday list changed'
  const keepBefore = options.keepBefore
  const { rows } = await scope.tx.execute<RequestRow>(sql`${SELECT_REQUEST}
     WHERE r.status IN ('pending', 'approved') AND r.from_date <= ${range.to}::date AND r.to_date >= ${range.from}::date
     ORDER BY r.staff_id, r.from_date, r.id`)
  const years = new Map<string, { year: YearRow; calendar: YearCalendar }>()
  const result: RecountResult = { changed: 0, overdrawn: 0 }
  /** The balances a recount debited (person, type, year): checked once each, after every entry is in. */
  const debited = new Map<string, Pick<RequestRow, 'staff_id' | 'leave_type_id' | 'academic_year_id'>>()
  let lockedStaff = ''
  for (const seen of rows) {
    if (seen.staff_id !== lockedStaff) {
      // In staff id order (the query's), so two changes at once take the locks the same way round.
      await lockStaffLeave(scope, seen.staff_id)
      lockedStaff = seen.staff_id
    }
    const row = await lockedRequest(scope, seen.id)
    if (!row || (row.status !== 'pending' && row.status !== 'approved')) continue
    let entry = years.get(row.academic_year_id)
    if (!entry) {
      const year = await yearById(scope, row.academic_year_id)
      if (!year) continue
      entry = { year, calendar: await calendarOf(scope, year) }
      years.set(row.academic_year_id, entry)
    }
    const counted = leaveDays({ from: row.from_date, to: row.to_date, halfDay: row.half_day }, entry.calendar)
    if (row.status === 'pending') {
      // Nothing is taken yet: the request simply asks for what its dates come to now.
      const asked = sumHalfDays(counted)
      if (asked !== Number(row.half_days)) {
        await scope.tx.execute(sql`UPDATE staff_leave_requests SET half_days = ${asked} WHERE id = ${row.id}`)
      }
      continue
    }
    {
      const { rows: stored } = await scope.tx.execute<{ leave_date: string; half_days: number }>(sql`
        SELECT leave_date::text AS leave_date, half_days FROM staff_leave_days
         WHERE leave_request_id = ${row.id} ORDER BY leave_date`)
      // Days already taken (before keepBefore) stay as they are; the rest are counted on the calendar as it is now.
      const days: LeaveDay[] = keepBefore
        ? [
            ...stored
              .filter((d) => d.leave_date < keepBefore)
              .map((d): LeaveDay => ({ date: d.leave_date, halfDays: Number(d.half_days) === 1 ? 1 : 2 })),
            ...counted.filter((d) => d.date >= keepBefore),
          ]
        : counted
      const halfDays = sumHalfDays(days)
      const same =
        stored.length === days.length &&
        stored.every((d, i) => d.leave_date === days[i]!.date && Number(d.half_days) === days[i]!.halfDays)
      if (!same) {
        await writeDays(scope, row, days)
        result.changed++
      }
      const type = await typeOf(scope, clock, row.leave_type_id)
      if (type.quotaHalfDays !== null) {
        const taken = await debitedHalfDays(scope, row.id)
        if (taken !== halfDays) {
          await postEntry(scope, clock, {
            staffId: row.staff_id,
            leaveTypeId: row.leave_type_id,
            yearId: row.academic_year_id,
            kind: 'leave_recount',
            halfDays: taken - halfDays,
            leaveRequestId: row.id,
            reason,
            by: { userId: actor.userId, name: actor.name },
          })
          if (halfDays > taken) {
            debited.set(`${row.staff_id}|${row.leave_type_id}|${row.academic_year_id}`, row)
          }
        }
      }
      if (halfDays !== Number(row.half_days)) {
        await scope.tx.execute(sql`UPDATE staff_leave_requests SET half_days = ${halfDays} WHERE id = ${row.id}`)
      }
    }
  }
  // Once every entry is in: a credit to another request on the same balance may have covered a debit.
  for (const balance of debited.values()) {
    if ((await ledgerBalance(scope, balance)) < 0) result.overdrawn++
  }
  return result
}

/** The ledger's sum for a person, type and year (the grant is posted: a request of theirs was approved). */
async function ledgerBalance(
  { tx }: SchoolScope,
  row: Pick<RequestRow, 'staff_id' | 'leave_type_id' | 'academic_year_id'>,
): Promise<number> {
  const { rows } = await tx.execute<{ balance: string | number }>(sql`
    SELECT coalesce(sum(half_days), 0) AS balance FROM leave_balance_entries
     WHERE staff_id = ${row.staff_id} AND leave_type_id = ${row.leave_type_id}
       AND academic_year_id = ${row.academic_year_id}`)
  return Number(rows[0]?.balance ?? 0)
}

// ── What others read ────────────────────────────────────────────────────────────────────────────────────────────────

/** Who is on approved leave on which days between two dates, in date order. */
export async function awayBetween({ tx }: SchoolScope, from: string, to: string): Promise<ApiStaffAway[]> {
  const { rows } = await tx.execute<{
    staff_id: string
    employee_id: string
    name: string
    designation: string | null
    department: string | null
    leave_request_id: string
    type_code: string
    leave_date: string
    half_days: number
  }>(sql`
    SELECT d.staff_id, st.employee_id, st.name, st.designation, st.department, d.leave_request_id,
           lt.code AS type_code, d.leave_date::text AS leave_date, d.half_days
      FROM staff_leave_days d
      JOIN staff st ON st.school_id = d.school_id AND st.id = d.staff_id
      JOIN staff_leave_requests r ON r.school_id = d.school_id AND r.id = d.leave_request_id
      JOIN leave_types lt ON lt.school_id = r.school_id AND lt.id = r.leave_type_id
     WHERE d.leave_date BETWEEN ${from}::date AND ${to}::date
     ORDER BY d.leave_date, st.name, d.staff_id`)
  return rows.map((r) => ({
    staff: toHrStaff({ ...r, id: r.staff_id }),
    requestId: r.leave_request_id,
    typeCode: r.type_code,
    date: r.leave_date,
    halfDays: Number(r.half_days) === 1 ? 1 : 2,
  }))
}

/** Staff on approved leave for the whole of `date` (the timetable: they can't teach or cover that day). */
export async function staffOnFullDayLeave({ tx }: SchoolScope, date: string): Promise<string[]> {
  const { rows } = await tx.execute<{ staff_id: string }>(
    sql`SELECT staff_id FROM staff_leave_days WHERE leave_date = ${date}::date AND half_days = 2`,
  )
  return rows.map((r) => r.staff_id)
}

/**
 * Approved leave without pay in a month ("2026-09"): each person's unpaid half days and their dates. Payroll's loss of
 * pay (Prompt 29) reads this; the days were counted on the school's calendar when the leave was approved, so holidays
 * and weekly offs are already left out.
 */
export async function unpaidLeaveIn({ tx }: SchoolScope, month: string): Promise<ApiUnpaidLeave> {
  const first = `${month}-01`
  const { rows } = await tx.execute<{
    staff_id: string
    employee_id: string
    name: string
    designation: string | null
    department: string | null
    leave_date: string
    half_days: number
  }>(sql`
    SELECT d.staff_id, st.employee_id, st.name, st.designation, st.department, d.leave_date::text AS leave_date,
           d.half_days
      FROM staff_leave_days d
      JOIN staff st ON st.school_id = d.school_id AND st.id = d.staff_id
     WHERE NOT d.paid AND d.leave_date >= ${first}::date AND d.leave_date < (${first}::date + interval '1 month')
     ORDER BY st.name, d.staff_id, d.leave_date`)
  const items: ApiUnpaidLeave['items'] = []
  for (const r of rows) {
    let item = items.at(-1)
    if (!item || item.staff.id !== r.staff_id) {
      item = { staff: toHrStaff({ ...r, id: r.staff_id }), halfDays: 0, days: [] }
      items.push(item)
    }
    const halfDays = Number(r.half_days) === 1 ? 1 : 2
    item.halfDays += halfDays
    item.days.push({ date: r.leave_date, halfDays })
  }
  return { month, items }
}

/**
 * The locked payroll months a request's dates touch (Prompt 29). Leave without pay that is approved, cancelled or
 * counted again in such a month can't change that month's payslips (a locked run never changes): the difference is
 * settled by the next payroll run, as a line of its own. The routes record these months with the change.
 */
export async function lockedPayrollMonths({ tx }: SchoolScope, from: string, to: string): Promise<string[]> {
  const { rows } = await tx.execute<{ month: string }>(sql`
    SELECT month FROM payroll_runs
     WHERE status IN ('locked', 'published') AND month BETWEEN ${from.slice(0, 7)} AND ${to.slice(0, 7)}
     ORDER BY month`)
  return rows.map((r) => r.month)
}
