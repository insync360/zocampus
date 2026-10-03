// Attendance registers, write side (Prompt 13; PRD ATT-1, ATT-3): submitting a register and correcting one. Each runs
// inside the route's transaction (withSchoolFor), which also stores the idempotent response and the audit entry, so
// everything commits together or not at all.
//
// A register is submitted once. The database refuses a second register for the same section, date and period (a
// unique constraint), so two phones racing can't both write one; the loser gets 409 with who submitted it. A resend
// of the same submission (same person, same Idempotency-Key) gets its own register back, even after the 24-hour key
// store has forgotten the key, through the key kept on the register (a phone that was offline for days).
import { sql } from 'drizzle-orm'
import {
  correctionChanges,
  registerCounts,
  rosterMismatch,
  type ApiRegister,
  type CorrectRegisterBody,
  type MarkChange,
  type MarkStatus,
  type SubmitRegisterBody,
} from '@shared/attendance'
import { attendanceCorrections, attendanceMarks, attendanceRegisters } from '../db/attendance-schema'
import type { SchoolScope } from '../db/school-scope'
import type { Clock } from '../lib/clock'
import { AppError } from '../lib/errors'
import { uuidv7 } from '../lib/uuid'
import { lockSeries, uuidArray } from '../people/common'
import { getRegister, registerAt, rosterOn, type RegisterRef, type RegisterSectionInfo } from './registers'

/** Who is submitting or correcting: their account, their staff record here (if any) and their name. */
export interface AttendanceActor {
  userId: string
  staffId: string | null
  name: string
}

/**
 * The actor for a write: their staff record here when they have one (its name), else `accountName`, the name on their
 * account (the route reads it through the sign-in module; identity tables stay with src/auth).
 */
export async function attendanceActor(
  { tx }: SchoolScope,
  userId: string,
  accountName: string,
): Promise<AttendanceActor> {
  const { rows } = await tx.execute<{ id: string; name: string }>(
    sql`SELECT id, name FROM staff WHERE user_id = ${userId} ORDER BY id LIMIT 1`,
  )
  if (rows[0]) return { userId, staffId: rows[0].id, name: rows[0].name }
  return { userId, staffId: null, name: accountName.trim() || 'School staff' }
}

/** A register's date must have come, fall in its section's academic year, and name a period of the bell schedule. */
async function checkSlot(
  { tx }: SchoolScope,
  clock: Clock,
  section: RegisterSectionInfo,
  date: string,
  period: number | null,
): Promise<void> {
  if (date > clock.todayIST())
    throw new AppError('bad_request', "A register can't be marked for a day that hasn't come.")
  if (date < section.yearStartsOn || date > section.yearEndsOn) {
    throw new AppError('bad_request', "That date isn't in this section's academic year.")
  }
  if (period !== null) {
    const { rows } = await tx.execute(sql`SELECT 1 FROM bell_periods WHERE period = ${period}`)
    if (!rows.length) throw new AppError('bad_request', "That period isn't in the school's bell schedule.")
  }
}

/** The register already at this slot, as a 409 the app can show ("already submitted by … at …"). */
async function alreadySubmitted(scope: SchoolScope, input: SubmitRegisterBody): Promise<AppError> {
  const existing = await registerAt(scope, input.sectionId, input.date, input.period)
  const register = existing ? await getRegister(scope, existing.id) : null
  return new AppError('conflict', 'This register was already submitted.', {
    details: {
      reason: 'already_submitted',
      registerId: register?.id ?? null,
      markedBy: register?.markedBy.name ?? null,
      markedAt: register?.markedAt ?? null,
    },
  })
}

/**
 * Submits a register (ATT-1): every student on the section's roster that day, once. Returns the register, and whether
 * this call created it (false: the same person's resend of the same submission, matched by its key).
 */
export async function submitRegister(
  scope: SchoolScope,
  clock: Clock,
  actor: AttendanceActor,
  section: RegisterSectionInfo,
  input: SubmitRegisterBody,
  submissionKey: string,
): Promise<{ register: ApiRegister; created: boolean }> {
  const { tx, schoolId } = scope
  // A resend of a submission that went through (whatever has changed since) gets its register back.
  const resent = await submissionByKey(scope, actor.userId, submissionKey)
  if (resent) return resentRegister(scope, resent, input)

  await checkSlot(scope, clock, section, input.date, input.period)
  const roster = await rosterOn(scope, section.id, input.date)
  const mismatch = rosterMismatch(
    roster.map((s) => s.id),
    input.marks.map((m) => m.studentId),
  )
  if (mismatch.missing.length || mismatch.extra.length || mismatch.duplicate.length) {
    throw new AppError('bad_request', 'A register marks every student in the section once.', {
      details: { reason: 'roster_mismatch', ...mismatch },
    })
  }

  const id = uuidv7(clock.now().getTime())
  const inserted = await tx
    .insert(attendanceRegisters)
    .values({
      id,
      schoolId,
      sectionId: section.id,
      registerDate: input.date,
      period: input.period,
      submittedBy: actor.userId,
      submittedByStaffId: actor.staffId,
      submittedByName: actor.name,
      submittedAt: clock.now(),
      submissionKey,
    })
    .onConflictDoNothing()
    .returning({ id: attendanceRegisters.id })
  if (!inserted.length) {
    // Another register holds the slot (someone else, or this person with a different key), or this person's same key
    // committed a moment ago in a concurrent request.
    const raced = await submissionByKey(scope, actor.userId, submissionKey)
    if (raced) return resentRegister(scope, raced, input)
    throw await alreadySubmitted(scope, input)
  }
  await tx
    .insert(attendanceMarks)
    .values(input.marks.map((m) => ({ schoolId, registerId: id, studentId: m.studentId, status: m.status })))
  const register = await getRegister(scope, id)
  return { register: register!, created: true }
}

interface KeyedSubmission {
  id: string
  sectionId: string
  date: string
  period: number | null
}

async function submissionByKey({ tx }: SchoolScope, userId: string, key: string): Promise<KeyedSubmission | null> {
  const { rows } = await tx.execute<{ id: string; section_id: string; register_date: string; period: number | null }>(
    sql`SELECT id, section_id, register_date::text AS register_date, period FROM attendance_registers
         WHERE submitted_by = ${userId} AND submission_key = ${key}`,
  )
  const row = rows[0]
  return row ? { id: row.id, sectionId: row.section_id, date: row.register_date, period: row.period } : null
}

async function resentRegister(
  scope: SchoolScope,
  resent: KeyedSubmission,
  input: SubmitRegisterBody,
): Promise<{ register: ApiRegister; created: boolean }> {
  if (resent.sectionId !== input.sectionId || resent.date !== input.date || resent.period !== input.period) {
    throw new AppError('idempotency_key_reused', 'That Idempotency-Key was already used for another register.')
  }
  return { register: (await getRegister(scope, resent.id))!, created: false }
}

/** What the audit log keeps of a register: where, when, and its counts (the marks themselves are in the table). */
export function registerAuditView(register: ApiRegister): Record<string, unknown> {
  return {
    sectionId: register.section.id,
    section: register.section.label,
    registerDate: register.date,
    period: register.period,
    ...registerCounts(register.marks.map((m) => m.status)),
  }
}

/**
 * Corrects a submitted register (ATT-3): changes the named marks and records why. Only marks that really change are
 * written; a correction that changes nothing is refused. Serialised per register, so two corrections at once can't
 * both read the same "before".
 */
export async function correctRegister(
  scope: SchoolScope,
  clock: Clock,
  actor: AttendanceActor,
  ref: RegisterRef,
  input: CorrectRegisterBody,
): Promise<{ register: ApiRegister; changes: MarkChange[] }> {
  const { tx, schoolId } = scope
  await lockSeries(scope, `attendance-register:${ref.id}`)
  const { rows } = await tx.execute<{ student_id: string; status: MarkStatus }>(
    sql`SELECT student_id, status FROM attendance_marks WHERE register_id = ${ref.id}`,
  )
  const before = new Map(rows.map((r) => [r.student_id, r.status]))
  const ids = input.marks.map((m) => m.studentId)
  const unknown = ids.filter((id) => !before.has(id))
  const duplicate = ids.filter((id, i) => ids.indexOf(id) !== i)
  if (unknown.length || duplicate.length) {
    throw new AppError('bad_request', 'A correction changes students on this register, each once.', {
      details: { reason: 'not_on_register', unknown, duplicate: [...new Set(duplicate)] },
    })
  }
  const changes = correctionChanges(before, input.marks)
  if (!changes.length) throw new AppError('bad_request', 'Nothing to change: every mark is as it was.')

  await tx.execute(sql`
    UPDATE attendance_marks m SET status = v.status
      FROM unnest(${uuidArray(changes.map((c) => c.studentId))}, ${sql.param(changes.map((c) => c.to))}::text[])
           AS v(student_id, status)
     WHERE m.register_id = ${ref.id} AND m.student_id = v.student_id`)
  await tx.insert(attendanceCorrections).values({
    id: uuidv7(clock.now().getTime()),
    schoolId,
    registerId: ref.id,
    reason: input.reason,
    changes,
    correctedBy: actor.userId,
    correctedByStaffId: actor.staffId,
    correctedByName: actor.name,
    correctedAt: clock.now(),
  })
  const register = await getRegister(scope, ref.id)
  return { register: register!, changes }
}
