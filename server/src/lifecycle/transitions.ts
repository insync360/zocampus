// The student lifecycle's transitions (Prompt 34; PRD CORE-5): withdrawal, reinstatement, and the status changes the
// student's file may make. Each runs inside the route's withSchoolFor transaction and writes its dated event with the
// change. Nothing historical is rewritten: a place in class is closed (status, ends_on), never deleted, and the
// student's ledger, report cards and attendance stay exactly as they were.
//
// A boarder's hostel bed is vacated on their last day, in the same transaction (src/hostel/vacate-hook.ts).
//
// What follows from a student no longer being active, without anything written here: registers list only students
// with an active place in the section, so no attendance is taken for them; late fees are charged only to students
// still at the school (src/fees/late-fees.ts); a parent's sign-in reaches only active children.
import { sql } from 'drizzle-orm'
import type { StudentStatus } from '@shared/people'
import { canTransition, eventKindFor, withdrawalDateProblem, type WithdrawalReason } from '@shared/student-lifecycle'
import type { SchoolScope } from '../db/school-scope'
import { vacateOnLeaving } from '../hostel/vacate-hook'
import type { Clock } from '../lib/clock'
import { AppError } from '../lib/errors'
import { uuidv7 } from '../lib/uuid'
import { lockSeries, mapConstraintErrors, type CurrentYear } from '../people/common'
import { recordEvent, type LifecycleActor } from './events'

interface OpenEnrolment extends Record<string, unknown> {
  id: string
  academic_year_id: string
  starts_on: string
  section_id: string
}

/** The student's status, with their row locked until the transaction ends: two transitions can't interleave. */
async function lockStudent({ tx }: SchoolScope, studentId: string): Promise<StudentStatus | null> {
  const { rows } = await tx.execute<{ status: StudentStatus }>(
    sql`SELECT status FROM students WHERE id = ${studentId} FOR UPDATE`,
  )
  return rows[0]?.status ?? null
}

/** The student's open places in class: this year's, and one already given in a year made ready for the rollover. */
async function openEnrolments({ tx }: SchoolScope, studentId: string): Promise<OpenEnrolment[]> {
  const { rows } = await tx.execute<OpenEnrolment>(sql`
    SELECT en.id, en.academic_year_id, en.starts_on::text AS starts_on, en.section_id
      FROM enrolments en
      JOIN academic_years y ON y.school_id = en.school_id AND y.id = en.academic_year_id
     WHERE en.student_id = ${studentId} AND en.status = 'active' AND y.archived_at IS NULL
     ORDER BY y.starts_on, en.starts_on`)
  return rows
}

const refused = (message: string) => new AppError('transition_refused', message)

/**
 * The school's current year itself (academic_years.is_current), whatever year the request is looking at: a student
 * leaves, and comes back into, the year the school is in. (A withdrawal sent while setting up next year must close
 * this year's place and certify this year's class.)
 */
async function schoolYear({ tx }: SchoolScope): Promise<CurrentYear | null> {
  const { rows } = await tx.execute<{ id: string; label: string; starts_on: string; ends_on: string }>(sql`
    SELECT id, label, starts_on::text AS starts_on, ends_on::text AS ends_on FROM academic_years
     WHERE is_current ORDER BY starts_on DESC LIMIT 1`)
  const r = rows[0]
  return r ? { id: r.id, label: r.label, startsOn: r.starts_on, endsOn: r.ends_on, archived: false } : null
}

/**
 * A place closed a moment ago may end after `day` (a withdrawal's place ends the day after the last day): when the
 * student gets a new place from `day`, the closed ones stop there, so nobody is on two registers on one day.
 */
export async function endClosedPlacesBy({ tx }: SchoolScope, studentId: string, day: string): Promise<void> {
  await tx.execute(sql`
    UPDATE enrolments e SET ends_on = GREATEST(e.starts_on, ${day}::date)
      FROM academic_years y
     WHERE y.school_id = e.school_id AND y.id = e.academic_year_id AND y.archived_at IS NULL
       AND e.student_id = ${studentId} AND e.status <> 'active' AND e.ends_on > ${day}::date`)
}

/** The day after an ISO date. */
export function nextDay(date: string): string {
  const next = new Date(`${date}T00:00:00Z`)
  next.setUTCDate(next.getUTCDate() + 1)
  return next.toISOString().slice(0, 10)
}

export interface LeaveInput {
  /** The student's last day; today when left out. */
  effectiveOn?: string
  to: 'withdrawn' | 'graduated'
  reasonCode?: WithdrawalReason
  note?: string | null
  rolloverRunId?: string | null
}

/**
 * An active student leaves: every open place in class is closed on their last day (as withdrawn, or completed for a
 * graduate), their status changes and the event is recorded. Returns the event.
 */
export async function leaveSchool(
  scope: SchoolScope,
  clock: Clock,
  studentId: string,
  input: LeaveInput,
  actor: LifecycleActor,
): Promise<{ eventId: string; effectiveOn: string; fromEnrolmentId: string | null }> {
  await lockSeries(scope, 'people.students')
  const status = await lockStudent(scope, studentId)
  if (!status) throw new AppError('not_found', 'No such student.')
  if (status !== 'active') {
    throw refused(
      status === 'withdrawn' ? 'This student has already been withdrawn.' : 'This student has already graduated.',
    )
  }
  const today = clock.todayIST()
  const effectiveOn = input.effectiveOn ?? today
  const year = await schoolYear(scope)
  const open = await openEnrolments(scope, studentId)
  const place = open.find((e) => e.academic_year_id === year?.id) ?? open[0] ?? null
  const problem = withdrawalDateProblem(effectiveOn, today, place && place.starts_on <= today ? place.starts_on : null)
  if (problem) throw new AppError('bad_request', problem)
  // An enrolment ends on the first day the student is no longer on the register (rosters read ends_on > date): the
  // day after their last day, so they are still marked on it.
  const dayAfter = nextDay(effectiveOn)
  for (const e of open) {
    // A place that starts later (next year's, given before the rollover) closes on its own first day.
    const endsOn = dayAfter < e.starts_on ? e.starts_on : dayAfter
    await scope.tx.execute(sql`
      UPDATE enrolments SET status = ${input.to === 'graduated' ? 'completed' : 'withdrawn'}, ends_on = ${endsOn}::date
       WHERE id = ${e.id}`)
  }
  await scope.tx.execute(sql`UPDATE students SET status = ${input.to} WHERE id = ${studentId}`)
  // A boarder loses their hostel bed on their last day (Hostel, audited; no fee changes).
  await vacateOnLeaving(scope, studentId, effectiveOn, { userId: actor.userId })
  const eventId = await recordEvent(
    scope,
    clock,
    {
      studentId,
      kind: input.to,
      effectiveOn,
      fromStatus: 'active',
      toStatus: input.to,
      yearId: place?.academic_year_id ?? year?.id ?? null,
      fromEnrolmentId: place?.id ?? null,
      reasonCode: input.to === 'withdrawn' ? (input.reasonCode ?? 'other') : null,
      note: input.note,
      rolloverRunId: input.rolloverRunId,
    },
    actor,
  )
  return { eventId, effectiveOn, fromEnrolmentId: place?.id ?? null }
}

/**
 * A student who left comes back: a new place in a section of the year the request works in (never the old one
 * reopened), their status is active again, and the event is recorded.
 */
export async function reinstateStudent(
  scope: SchoolScope,
  clock: Clock,
  studentId: string,
  input: { sectionId: string; rollNo?: number; note?: string | null },
  actor: LifecycleActor,
): Promise<{ eventId: string; enrolmentId: string }> {
  await lockSeries(scope, 'people.students')
  const status = await lockStudent(scope, studentId)
  if (!status) throw new AppError('not_found', 'No such student.')
  if (status === 'active') throw refused('This student is already active.')
  const year = await schoolYear(scope)
  const { rows: sections } = year
    ? await scope.tx.execute<{ id: string }>(
        sql`SELECT id FROM sections WHERE id = ${input.sectionId} AND academic_year_id = ${year.id}`,
      )
    : { rows: [] }
  if (!year || !sections[0]) throw new AppError('bad_request', 'Choose a section of this academic year.')
  const today = clock.todayIST()
  const startsOn = today < year.startsOn ? year.startsOn : today
  const { rows: already } = await scope.tx.execute<{ id: string }>(sql`
    SELECT id FROM enrolments WHERE student_id = ${studentId} AND academic_year_id = ${year.id} AND status = 'active'`)
  let enrolmentId = already[0]?.id
  await endClosedPlacesBy(scope, studentId, startsOn)
  if (!enrolmentId) {
    const { rows: next } = await scope.tx.execute<{ n: number }>(sql`
      SELECT coalesce(max(roll_no), 0)::int + 1 AS n FROM enrolments
       WHERE academic_year_id = ${year.id} AND section_id = ${input.sectionId} AND status = 'active'`)
    const newId = uuidv7(clock.now().getTime())
    enrolmentId = newId
    await mapConstraintErrors(
      () =>
        scope.tx.execute(sql`
          INSERT INTO enrolments (id, school_id, student_id, academic_year_id, section_id, roll_no, status, starts_on)
          VALUES (${newId}::uuid, ${scope.schoolId}::uuid, ${studentId}::uuid, ${year.id}::uuid,
                  ${input.sectionId}::uuid, ${input.rollNo ?? next[0]?.n ?? 1}, 'active', ${startsOn}::date)`),
      { roll: 'That roll number is taken in the section.' },
    )
  }
  await scope.tx.execute(sql`UPDATE students SET status = 'active' WHERE id = ${studentId}`)
  const eventId = await recordEvent(
    scope,
    clock,
    {
      studentId,
      kind: 'reinstated',
      effectiveOn: startsOn,
      fromStatus: status,
      toStatus: 'active',
      yearId: year.id,
      toEnrolmentId: enrolmentId,
      note: input.note,
    },
    actor,
  )
  return { eventId, enrolmentId }
}

/**
 * A status change made on the student's file (PATCH /students/:id): the same transitions, through the same functions,
 * so the file can't move a student in a way the lifecycle doesn't allow or without its event. Becoming active again
 * needs a place in class this year already (PUT /students/:id/enrolment), as before.
 */
export async function changeStatus(
  scope: SchoolScope,
  clock: Clock,
  studentId: string,
  to: StudentStatus,
  actor: LifecycleActor,
): Promise<void> {
  const { rows } = await scope.tx.execute<{ status: StudentStatus }>(
    sql`SELECT status FROM students WHERE id = ${studentId}`,
  )
  const from = rows[0]?.status
  if (!from) throw new AppError('not_found', 'No such student.')
  if (from === to) return
  if (!canTransition(from, to) || !eventKindFor(from, to)) {
    throw refused(`A ${from} student can’t become ${to}. Reinstate them first.`)
  }
  const note = 'Status changed on the student’s file'
  if (to !== 'active') {
    await leaveSchool(scope, clock, studentId, { to, reasonCode: 'other', note }, actor)
    return
  }
  await lockSeries(scope, 'people.students')
  await lockStudent(scope, studentId)
  const year = await schoolYear(scope)
  const { rows: placed } = year
    ? await scope.tx.execute<{ id: string; starts_on: string }>(sql`
        SELECT id, starts_on::text AS starts_on FROM enrolments
         WHERE student_id = ${studentId} AND academic_year_id = ${year.id} AND status = 'active'`)
    : { rows: [] }
  if (!year || !placed[0]) {
    throw new AppError(
      'conflict',
      'The student has no section this year. Place them in one first (PUT /students/:id/enrolment).',
    )
  }
  const today = clock.todayIST()
  await scope.tx.execute(sql`UPDATE students SET status = 'active' WHERE id = ${studentId}`)
  await recordEvent(
    scope,
    clock,
    {
      studentId,
      kind: 'reinstated',
      effectiveOn: today < placed[0].starts_on ? placed[0].starts_on : today,
      fromStatus: from,
      toStatus: 'active',
      yearId: year.id,
      toEnrolmentId: placed[0].id,
      note,
    },
    actor,
  )
}
