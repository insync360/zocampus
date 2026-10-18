// PTMs (Prompt 23; COM-7): a PTM is a calendar event of type ptm (calendar_events, Prompt 22: on the school calendar
// once) with a setup: its times, slot length, teachers and classes (ptm_setups). Parents book a slot with a child's
// teacher; the console sees every teacher's slots and which family took each.
//
// Booking: one family per teacher's slot and one booking per child per PTM, both enforced by unique constraints
// (migration 0020). The insert uses ON CONFLICT DO NOTHING: of two parents booking the same slot at once, the second
// insert waits for the first transaction, then finds the conflict and inserts nothing, and the API answers 409 with
// what happened (slot_taken, or already_booked when the child has a slot already).
import { sql } from 'drizzle-orm'
import {
  isPtmSlot,
  ptmSlotTimes,
  PTM_TITLE,
  type ApiFamilyPtm,
  type ApiPtm,
  type CreatePtmBody,
  type PtmSection,
  type PtmSetupBase,
  type PtmTeacher,
} from '@shared/threads'
import { istParts } from '@shared/threads'
import type { SchoolScope } from '../db/school-scope'
import { AppError } from '../lib/errors'
import { uuidv7 } from '../lib/uuid'
import { isHoliday, studentsById, teachesStudent } from './context'

type SetupRow = {
  id: string
  event_id: string
  title: string
  starts_on: string
  starts_at: string
  ends_at: string
  slot_minutes: number
  teacher_ids: string[]
  section_ids: string[]
  invited_at: string | Date | null
}

const hhmm = (t: string) => t.slice(0, 5)

/** PTM setups with their calendar event, by date (all, or those for any of these sections). */
async function setupRows({ tx }: SchoolScope, filter: { sectionIds?: readonly string[]; eventId?: string } = {}) {
  const { rows } = await tx.execute<SetupRow>(sql`
    SELECT p.id, p.event_id, e.title, e.starts_on::text AS starts_on, p.starts_at::text AS starts_at,
           p.ends_at::text AS ends_at, p.slot_minutes, p.teacher_ids, p.section_ids, p.invited_at
      FROM ptm_setups p JOIN calendar_events e ON e.school_id = p.school_id AND e.id = p.event_id
     WHERE TRUE
       ${filter.eventId ? sql`AND p.event_id = ${filter.eventId}::uuid` : sql``}
       ${filter.sectionIds ? sql`AND p.section_ids && ${sql.param([...filter.sectionIds])}::uuid[]` : sql``}
     ORDER BY e.starts_on, p.starts_at, p.id`)
  return rows
}

/** The teachers of these setups (name, designation, the class they are class teacher of this year). */
async function teacherInfo({ tx }: SchoolScope, ids: readonly string[]): Promise<Map<string, PtmTeacher>> {
  if (!ids.length) return new Map()
  const { rows } = await tx.execute<{
    id: string
    employee_id: string
    name: string
    designation: string | null
    class_label: string | null
  }>(sql`
    SELECT st.id, st.employee_id, st.name, st.designation,
           (SELECT c.name || '-' || sec.name FROM sections sec
              JOIN academic_years y ON y.school_id = sec.school_id AND y.id = sec.academic_year_id AND y.id = (SELECT app_year_id())
              JOIN classes c ON c.school_id = sec.school_id AND c.id = sec.class_id
             WHERE sec.class_teacher_id = st.id ORDER BY c.sort_order, sec.name LIMIT 1) AS class_label
      FROM staff st WHERE st.id = ANY(${sql.param([...ids])}::uuid[])`)
  return new Map(
    rows.map((r) => [
      r.id,
      { id: r.id, employeeId: r.employee_id, name: r.name, designation: r.designation, classLabel: r.class_label },
    ]),
  )
}

async function sectionInfo({ tx }: SchoolScope, ids: readonly string[]): Promise<Map<string, PtmSection>> {
  if (!ids.length) return new Map()
  const { rows } = await tx.execute<{ id: string; class_name: string; section_name: string }>(sql`
    SELECT sec.id, c.name AS class_name, sec.name AS section_name
      FROM sections sec JOIN classes c ON c.school_id = sec.school_id AND c.id = sec.class_id
     WHERE sec.id = ANY(${sql.param([...ids])}::uuid[])`)
  return new Map(rows.map((r) => [r.id, { id: r.id, className: r.class_name, sectionName: r.section_name }]))
}

async function baseOf(scope: SchoolScope, rows: SetupRow[]): Promise<Map<string, PtmSetupBase>> {
  const teachers = await teacherInfo(scope, [...new Set(rows.flatMap((r) => r.teacher_ids))])
  const sections = await sectionInfo(scope, [...new Set(rows.flatMap((r) => r.section_ids))])
  return new Map(
    rows.map((r) => [
      r.id,
      {
        eventId: r.event_id,
        title: r.title,
        date: r.starts_on,
        start: hhmm(r.starts_at),
        end: hhmm(r.ends_at),
        slotMinutes: r.slot_minutes,
        teachers: r.teacher_ids.flatMap((id) => teachers.get(id) ?? []),
        sections: r.section_ids.flatMap((id) => sections.get(id) ?? []),
        invitedAt: r.invited_at ? new Date(r.invited_at).toISOString() : null,
      },
    ]),
  )
}

type BookingRow = {
  ptm_id: string
  staff_id: string
  slot_time: string
  student_id: string
  guardian_name: string | null
  booked_by: string | null
  booked_at: string | Date
}

async function bookingsOf({ tx }: SchoolScope, ptmIds: readonly string[]): Promise<BookingRow[]> {
  if (!ptmIds.length) return []
  const { rows } = await tx.execute<BookingRow>(sql`
    SELECT b.ptm_id, b.staff_id, b.slot_time::text AS slot_time, b.student_id, g.name AS guardian_name, b.booked_by,
           b.booked_at
      FROM ptm_bookings b LEFT JOIN guardians g ON g.school_id = b.school_id AND g.id = b.guardian_id
     WHERE b.ptm_id = ANY(${sql.param([...ptmIds])}::uuid[])
     ORDER BY b.ptm_id, b.staff_id, b.slot_time`)
  return rows
}

/** Every PTM with every booking and the family behind it (the console). */
export async function consolePtms(scope: SchoolScope): Promise<ApiPtm[]> {
  const rows = await setupRows(scope)
  const base = await baseOf(scope, rows)
  const bookings = await bookingsOf(
    scope,
    rows.map((r) => r.id),
  )
  const students = await studentsById(scope, [...new Set(bookings.map((b) => b.student_id))])
  return rows.map((r) => ({
    ...base.get(r.id)!,
    bookings: bookings
      .filter((b) => b.ptm_id === r.id)
      .flatMap((b) => {
        const s = students.get(b.student_id)
        if (!s) return []
        return [
          {
            staffId: b.staff_id,
            time: hhmm(b.slot_time),
            student: {
              id: s.id,
              admissionNo: s.admissionNo,
              firstName: s.firstName,
              lastName: s.lastName,
              sectionLabel: s.sectionLabel,
            },
            guardianName: b.guardian_name,
            inApp: b.booked_by !== null,
            bookedAt: new Date(b.booked_at).toISOString(),
          },
        ]
      }),
  }))
}

/**
 * The PTMs a parent's children are in (their section is one of its classes), the times other families took with each
 * teacher (never who), and the children's own bookings.
 */
export async function familyPtms(scope: SchoolScope, childIds: readonly string[]): Promise<ApiFamilyPtm[]> {
  if (!childIds.length) return []
  const children = await studentsById(scope, childIds)
  const sectionIds = [...new Set([...children.values()].map((c) => c.sectionId).filter((x): x is string => x !== null))]
  if (!sectionIds.length) return []
  const rows = await setupRows(scope, { sectionIds })
  const base = await baseOf(scope, rows)
  const bookings = await bookingsOf(
    scope,
    rows.map((r) => r.id),
  )
  const mine = new Set(childIds)
  return rows.map((r) => {
    const taken: Record<string, string[]> = {}
    for (const b of bookings) {
      if (b.ptm_id !== r.id || mine.has(b.student_id)) continue
      ;(taken[b.staff_id] ??= []).push(hhmm(b.slot_time))
    }
    return {
      ...base.get(r.id)!,
      taken,
      bookings: bookings
        .filter((b) => b.ptm_id === r.id && mine.has(b.student_id))
        .map((b) => ({
          staffId: b.staff_id,
          studentId: b.student_id,
          time: hhmm(b.slot_time),
          bookedAt: new Date(b.booked_at).toISOString(),
        })),
    }
  })
}

/** This year's sections, for a PTM's classes and its audience. */
async function currentSectionIds({ tx }: SchoolScope): Promise<string[]> {
  const { rows } = await tx.execute<{ id: string }>(sql`
    SELECT sec.id FROM sections sec
      JOIN academic_years y ON y.school_id = sec.school_id AND y.id = sec.academic_year_id AND y.id = (SELECT app_year_id())`)
  return rows.map((r) => r.id)
}

/** "All parents", or "Parents of 10-A, 9-B". */
async function audienceOf(scope: SchoolScope, sectionIds: readonly string[]): Promise<string> {
  const all = await currentSectionIds(scope)
  if (all.length && all.every((id) => sectionIds.includes(id))) return 'All parents'
  const sections = await sectionInfo(scope, sectionIds)
  const labels = sectionIds.flatMap((id) => {
    const s = sections.get(id)
    return s ? [`${s.className}-${s.sectionName}`] : []
  })
  return `Parents of ${labels.join(', ')}`.slice(0, 60)
}

/**
 * Creates a PTM: its calendar event (type ptm) and its setup. The date must be after today (the school's clock), a
 * school day; the teachers this school's staff; the classes this year's sections.
 */
export async function createPtm(
  scope: SchoolScope,
  input: CreatePtmBody,
  userId: string,
  now: Date,
): Promise<{ eventId: string; audience: string }> {
  const today = istParts(now).date
  if (!ptmSlotTimes(input.start, input.end, input.slotMinutes).length) {
    throw new AppError('bad_request', 'The end time must leave room for at least one slot.')
  }
  if (input.date <= today) throw new AppError('bad_request', 'Pick a date after today.')
  if (new Date(`${input.date}T00:00:00Z`).getUTCDay() === 0)
    throw new AppError('bad_request', 'School is closed on Sundays.')
  if (await isHoliday(scope, input.date)) throw new AppError('bad_request', 'School is closed that day (a holiday).')
  const teacherIds = [...new Set(input.teacherIds)]
  const sectionIds = [...new Set(input.sectionIds)]
  const { rows: staffRows } = await scope.tx.execute<{ n: number }>(sql`
    SELECT count(*)::int AS n FROM staff WHERE id = ANY(${sql.param(teacherIds)}::uuid[]) AND status <> 'left'`)
  if ((staffRows[0]?.n ?? 0) !== teacherIds.length) throw new AppError('bad_request', 'Choose teachers on the staff.')
  const current = new Set(await currentSectionIds(scope))
  if (!sectionIds.every((id) => current.has(id))) throw new AppError('bad_request', 'Choose classes from this year.')
  const audience = await audienceOf(scope, sectionIds)
  const eventId = uuidv7(now.getTime())
  await scope.tx.execute(sql`
    INSERT INTO calendar_events (id, school_id, title, event_type, starts_on, ends_on, audience, created_by)
    VALUES (${eventId}::uuid, ${scope.schoolId}::uuid, ${PTM_TITLE}, 'ptm', ${input.date}::date, ${input.date}::date,
            ${audience}, ${userId}::uuid)`)
  await scope.tx.execute(sql`
    INSERT INTO ptm_setups (id, school_id, event_id, starts_at, ends_at, slot_minutes, teacher_ids, section_ids,
                            created_by)
    VALUES (${uuidv7(now.getTime())}::uuid, ${scope.schoolId}::uuid, ${eventId}::uuid, ${input.start}::time,
            ${input.end}::time, ${input.slotMinutes}, ${sql.param(teacherIds)}::uuid[], ${sql.param(sectionIds)}::uuid[],
            ${userId}::uuid)`)
  return { eventId, audience }
}

/** One PTM's setup, or null. */
export async function ptmSetup(
  scope: SchoolScope,
  eventId: string,
): Promise<(SetupRow & { base: PtmSetupBase }) | null> {
  const [row] = await setupRows(scope, { eventId })
  if (!row) return null
  return { ...row, base: (await baseOf(scope, [row])).get(row.id)! }
}

/**
 * Books a slot for a child (the caller has checked the child is theirs). 404 for a PTM the child isn't in; 400 for a
 * teacher or time that isn't one of its slots, or a PTM already past; 409 slot_taken / already_booked.
 */
export async function bookSlot(
  scope: SchoolScope,
  input: { eventId: string; studentId: string; staffId: string; time: string; guardianId: string; userId: string },
  now: Date,
): Promise<{ id: string; ptmId: string }> {
  const setup = await ptmSetup(scope, input.eventId)
  const child = (await studentsById(scope, [input.studentId])).get(input.studentId)
  if (!setup || !child?.sectionId || !setup.section_ids.includes(child.sectionId)) {
    throw new AppError('not_found', 'No such PTM for this child.')
  }
  const today = istParts(now)
  if (setup.starts_on < today.date) throw new AppError('bad_request', 'This PTM is over.')
  if (!setup.teacher_ids.includes(input.staffId) || !(await teachesStudent(scope, input.staffId, input.studentId))) {
    throw new AppError('bad_request', "Book with your child's teacher at this PTM.")
  }
  if (!isPtmSlot(input.time, setup.base.start, setup.base.end, setup.slot_minutes)) {
    throw new AppError('bad_request', 'That is not one of the PTM’s slots.')
  }
  if (setup.starts_on === today.date && input.time <= today.time) {
    throw new AppError('bad_request', 'That slot has already gone. Pick a later time.')
  }
  const id = uuidv7(now.getTime())
  const { rows } = await scope.tx.execute<{ id: string }>(sql`
    INSERT INTO ptm_bookings (id, school_id, ptm_id, staff_id, slot_time, student_id, guardian_id, booked_by, booked_at)
    VALUES (${id}::uuid, ${scope.schoolId}::uuid, ${setup.id}::uuid, ${input.staffId}::uuid, ${input.time}::time,
            ${input.studentId}::uuid, ${input.guardianId}::uuid, ${input.userId}::uuid, ${now.toISOString()}::timestamptz)
    ON CONFLICT DO NOTHING
    RETURNING id`)
  if (rows[0]) return { id: rows[0].id, ptmId: setup.id }
  // Nothing was inserted: a unique constraint held. Say which (a committed booking is visible to this new statement).
  const { rows: booked } = await scope.tx.execute<{ n: number }>(sql`
    SELECT count(*)::int AS n FROM ptm_bookings WHERE ptm_id = ${setup.id}::uuid AND student_id = ${input.studentId}::uuid`)
  if ((booked[0]?.n ?? 0) > 0) {
    throw new AppError('already_booked', `${child.firstName} already has a slot at this PTM. One booking per child.`)
  }
  throw new AppError('slot_taken', 'That slot was just taken by another family. Pick another time.')
}

/** Marks the PTM's invites sent. */
export async function markInvited(scope: SchoolScope, setupId: string, now: Date): Promise<void> {
  await scope.tx.execute(
    sql`UPDATE ptm_setups SET invited_at = ${now.toISOString()}::timestamptz WHERE id = ${setupId}::uuid`,
  )
}

/** Whether a PTM covers every one of this year's sections (its invite then goes to all parents). */
export async function coversWholeSchool(scope: SchoolScope, sectionIds: readonly string[]): Promise<boolean> {
  const all = await currentSectionIds(scope)
  return all.length > 0 && all.every((id) => sectionIds.includes(id))
}
