// The student lifecycle's history (Prompt 34; PRD CORE-5): dated events that are only ever added to. Every function
// takes a SchoolScope, so the event is in the write's own transaction: a change of status and its event commit or roll
// back together (and the database refuses one without the other: migration 0033).
import { sql } from 'drizzle-orm'
import type { StudentStatus } from '@shared/people'
import type {
  ApiEnrolmentHistory,
  ApiLifecycleEvent,
  ApiStudentLifecycle,
  LifecycleEventKind,
  WithdrawalReason,
} from '@shared/student-lifecycle'
import type { SchoolScope } from '../db/school-scope'
import type { Clock } from '../lib/clock'
import { uuidv7 } from '../lib/uuid'

/** Who wrote something: their account (null for the system) and their name as it was. */
export interface LifecycleActor {
  userId: string | null
  name: string
}

/** The person writing, as the records name them: their staff name here, else their account's name. */
export async function lifecycleActor(
  { tx }: SchoolScope,
  userId: string,
  accountName: string | null,
): Promise<LifecycleActor> {
  const { rows } = await tx.execute<{ name: string }>(
    sql`SELECT name FROM staff WHERE user_id = ${userId} ORDER BY id LIMIT 1`,
  )
  return { userId, name: (rows[0]?.name?.trim() || accountName?.trim() || 'School office').slice(0, 200) }
}

export interface NewEvent {
  studentId: string
  kind: LifecycleEventKind
  effectiveOn: string
  fromStatus: StudentStatus | null
  toStatus: StudentStatus
  yearId?: string | null
  fromEnrolmentId?: string | null
  toEnrolmentId?: string | null
  reasonCode?: WithdrawalReason | null
  note?: string | null
  rolloverRunId?: string | null
}

/** Appends one event. The history is only ever added to. */
export async function recordEvent(
  scope: SchoolScope,
  clock: Clock,
  event: NewEvent,
  actor: LifecycleActor,
): Promise<string> {
  const id = uuidv7(clock.now().getTime())
  // txid is stamped by the database (a trigger): the value here is only a placeholder for the NOT NULL column.
  await scope.tx.execute(sql`
    INSERT INTO student_lifecycle_events (id, school_id, student_id, kind, effective_on, from_status, to_status,
                                          academic_year_id, from_enrolment_id, to_enrolment_id, reason_code, note,
                                          rollover_run_id, txid, created_by, created_by_name, created_at)
    VALUES (${id}::uuid, ${scope.schoolId}::uuid, ${event.studentId}::uuid, ${event.kind}, ${event.effectiveOn}::date,
            ${event.fromStatus}, ${event.toStatus}, ${event.yearId ?? null}::uuid,
            ${event.fromEnrolmentId ?? null}::uuid, ${event.toEnrolmentId ?? null}::uuid, ${event.reasonCode ?? null},
            ${event.note?.trim() || null}, ${event.rolloverRunId ?? null}::uuid, 0, ${actor.userId}::uuid,
            ${actor.name}, ${clock.now().toISOString()}::timestamptz)`)
  return id
}

interface EventRow extends Record<string, unknown> {
  id: string
  kind: LifecycleEventKind
  effective_on: string
  from_status: StudentStatus | null
  to_status: StudentStatus
  year_label: string | null
  from_section: string | null
  to_section: string | null
  reason_code: WithdrawalReason | null
  note: string | null
  rollover_run_id: string | null
  created_by_name: string
  created_at: Date | string
}

/**
 * A student's history: events and every year's enrolments, newest first, and the certificates issued. `notes`: whether
 * the caller reads the office's own words (roles that read office notes); others get the events without them.
 */
export async function readLifecycle(
  { tx }: SchoolScope,
  studentId: string,
  options: { notes: boolean },
): Promise<ApiStudentLifecycle | null> {
  const { rows: students } = await tx.execute<{ status: StudentStatus }>(
    sql`SELECT status FROM students WHERE id = ${studentId}`,
  )
  if (!students[0]) return null
  const { rows: events } = await tx.execute<EventRow>(sql`
    SELECT e.id, e.kind, e.effective_on::text AS effective_on, e.from_status, e.to_status, y.label AS year_label,
           (SELECT c.name || '-' || sec.name FROM enrolments en
              JOIN sections sec ON sec.school_id = en.school_id AND sec.id = en.section_id
              JOIN classes c ON c.school_id = sec.school_id AND c.id = sec.class_id
             WHERE en.school_id = e.school_id AND en.id = e.from_enrolment_id) AS from_section,
           (SELECT c.name || '-' || sec.name FROM enrolments en
              JOIN sections sec ON sec.school_id = en.school_id AND sec.id = en.section_id
              JOIN classes c ON c.school_id = sec.school_id AND c.id = sec.class_id
             WHERE en.school_id = e.school_id AND en.id = e.to_enrolment_id) AS to_section,
           e.reason_code, e.note, e.rollover_run_id, e.created_by_name, e.created_at
      FROM student_lifecycle_events e
      LEFT JOIN academic_years y ON y.school_id = e.school_id AND y.id = e.academic_year_id
     WHERE e.student_id = ${studentId}
     ORDER BY e.effective_on DESC, e.event_no DESC`)
  const { rows: enrolments } = await tx.execute<{
    id: string
    year_label: string
    class_name: string
    section_name: string
    roll_no: number | null
    status: ApiEnrolmentHistory['status']
    starts_on: string
    ends_on: string | null
  }>(sql`
    SELECT en.id, y.label AS year_label, c.name AS class_name, sec.name AS section_name, en.roll_no, en.status,
           en.starts_on::text AS starts_on, en.ends_on::text AS ends_on
      FROM enrolments en
      JOIN academic_years y ON y.school_id = en.school_id AND y.id = en.academic_year_id
      JOIN sections sec ON sec.school_id = en.school_id AND sec.id = en.section_id
      JOIN classes c ON c.school_id = sec.school_id AND c.id = sec.class_id
     WHERE en.student_id = ${studentId}
     ORDER BY y.starts_on DESC, en.starts_on DESC, en.created_at DESC, en.id DESC`)
  const { rows: certificates } = await tx.execute<{
    id: string
    certificate_no: string
    issued_on: string
    issued_by_name: string
    event_id: string
    left_on: string
  }>(sql`
    SELECT c.id, c.certificate_no, c.issued_on::text AS issued_on, c.issued_by_name, c.lifecycle_event_id AS event_id,
           e.effective_on::text AS left_on
      FROM student_certificates c
      JOIN student_lifecycle_events e ON e.school_id = c.school_id AND e.id = c.lifecycle_event_id
     WHERE c.student_id = ${studentId} ORDER BY c.issued_on DESC, c.seq DESC`)
  return {
    studentId,
    status: students[0].status,
    events: events.map((e): ApiLifecycleEvent => ({
      id: e.id,
      kind: e.kind,
      effectiveOn: e.effective_on,
      fromStatus: e.from_status,
      toStatus: e.to_status,
      yearLabel: e.year_label,
      fromSection: e.from_section,
      toSection: e.to_section,
      reasonCode: e.reason_code,
      note: options.notes ? e.note : null,
      byRollover: e.rollover_run_id !== null,
      byName: e.created_by_name,
      at: new Date(e.created_at).toISOString(),
    })),
    enrolments: enrolments.map((e) => ({
      id: e.id,
      yearLabel: e.year_label,
      className: e.class_name,
      sectionName: e.section_name,
      label: `${e.class_name}-${e.section_name}`,
      rollNo: e.roll_no,
      status: e.status,
      startsOn: e.starts_on,
      endsOn: e.ends_on,
    })),
    certificates: certificates.map((c) => ({
      id: c.id,
      kind: 'transfer' as const,
      certificateNo: c.certificate_no,
      issuedOn: c.issued_on,
      issuedByName: c.issued_by_name,
      eventId: c.event_id,
      leftOn: c.left_on,
    })),
  }
}
