// Parent ↔ teacher threads (Prompt 23; COM-6): reading a person's threads, writing a message, opening a thread.
//
// Who sees a thread: the guardians of its child (a parent sees every thread of their own children) and the teacher in
// it. Nobody else, the school's admins and principal included, unless they are that teacher. Every query here filters
// by the caller's own children or staff record (from the session), never by an id the request names alone.
//
// A parent may write to a child's class teacher or a teacher of the child's section (context.ts teachesStudent); a
// teacher answers in her own threads. Both only within messaging hours (the route checks). Each message adds one to the
// other side's unread count and notifies them (notify.ts).
import { sql } from 'drizzle-orm'
import { THREAD_MESSAGE_LIMIT, type ApiThread, type ApiThreadMessage, type ThreadSide } from '@shared/threads'
import type { SchoolScope } from '../db/school-scope'
import { AppError } from '../lib/errors'
import { uuidv7 } from '../lib/uuid'
import { staffById, studentsById, teachersOf, type StaffInfo, type StudentInfo } from './context'

type ThreadRow = {
  id: string
  student_id: string
  staff_id: string
  guardian_id: string
  guardian_name: string
  last_message_at: string | Date
  last_from: ThreadSide
  parent_unread: number
  staff_unread: number
}

const iso = (v: string | Date) => new Date(v).toISOString()

/** The caller's side of a thread. */
export type Reader = { side: 'parent'; childIds: readonly string[] } | { side: 'staff'; staffId: string }

const THREAD_COLUMNS = sql`t.id, t.student_id, t.staff_id, t.guardian_id, g.name AS guardian_name, t.last_message_at,
  t.last_from, t.parent_unread, t.staff_unread`

/** The latest messages of each thread, oldest first, with each author's name. */
async function messagesOf({ tx }: SchoolScope, threadIds: readonly string[]): Promise<Map<string, ApiThreadMessage[]>> {
  const out = new Map<string, ApiThreadMessage[]>()
  if (!threadIds.length) return out
  const { rows } = await tx.execute<{
    id: string
    thread_id: string
    sender: ThreadSide
    guardian_id: string | null
    staff_id: string | null
    author: string | null
    body: string
    sent_at: string | Date
  }>(sql`
    SELECT m.id, m.thread_id, m.sender, m.guardian_id, m.staff_id, coalesce(g.name, st.name) AS author, m.body, m.sent_at
      FROM (
        SELECT x.*, row_number() OVER (PARTITION BY x.thread_id ORDER BY x.sent_at DESC, x.created_at DESC, x.id DESC) AS rn
          FROM thread_messages x WHERE x.thread_id = ANY(${sql.param([...threadIds])}::uuid[])
      ) m
      LEFT JOIN guardians g ON g.school_id = m.school_id AND g.id = m.guardian_id
      LEFT JOIN staff st ON st.school_id = m.school_id AND st.id = m.staff_id
     WHERE m.rn <= ${THREAD_MESSAGE_LIMIT}
     ORDER BY m.thread_id, m.sent_at, m.created_at, m.id`)
  for (const r of rows) {
    const list = out.get(r.thread_id) ?? []
    list.push({
      id: r.id,
      from: r.sender,
      authorId: (r.sender === 'parent' ? r.guardian_id : r.staff_id) ?? '',
      authorName: r.author ?? '',
      text: r.body,
      sentAt: iso(r.sent_at),
    })
    out.set(r.thread_id, list)
  }
  return out
}

function toThread(
  row: ThreadRow,
  side: ThreadSide,
  student: StudentInfo,
  staff: StaffInfo,
  messages: ApiThreadMessage[],
): ApiThread {
  return {
    id: row.id,
    student: personStudent(student),
    staff: { id: staff.id, employeeId: staff.employeeId, name: staff.name },
    guardian: { id: row.guardian_id, name: row.guardian_name },
    messages,
    unread: side === 'parent' ? row.parent_unread : row.staff_unread,
    lastMessageAt: iso(row.last_message_at),
    waiting: row.last_from === 'parent',
  }
}

const personStudent = (s: StudentInfo) => ({
  id: s.id,
  admissionNo: s.admissionNo,
  firstName: s.firstName,
  lastName: s.lastName,
  sectionLabel: s.sectionLabel,
})

/**
 * A parent's threads: every thread of their children, plus each child's class teacher with no thread yet (an empty
 * thread with id null, ready for a first message). Children in order, class teacher first.
 */
export async function parentThreads(scope: SchoolScope, childIds: readonly string[]): Promise<ApiThread[]> {
  if (!childIds.length) return []
  const { rows } = await scope.tx.execute<ThreadRow>(sql`
    SELECT ${THREAD_COLUMNS}
      FROM message_threads t JOIN guardians g ON g.school_id = t.school_id AND g.id = t.guardian_id
     WHERE t.student_id = ANY(${sql.param([...childIds])}::uuid[])`)
  const teachers = await teachersOf(scope, childIds)
  const classTeachers = teachers.filter((t) => t.classTeacher)
  const students = await studentsById(scope, childIds)
  const staff = await staffById(scope, [
    ...new Set([...rows.map((r) => r.staff_id), ...classTeachers.map((t) => t.staffId)]),
  ])
  const messages = await messagesOf(
    scope,
    rows.map((r) => r.id),
  )
  const threads: (ApiThread & { classTeacher: boolean })[] = []
  for (const row of rows) {
    const student = students.get(row.student_id)
    const teacher = staff.get(row.staff_id)
    if (!student || !teacher) continue
    threads.push({
      ...toThread(row, 'parent', student, teacher, messages.get(row.id) ?? []),
      classTeacher: student.classTeacherId === row.staff_id,
    })
  }
  for (const t of classTeachers) {
    if (rows.some((r) => r.student_id === t.studentId && r.staff_id === t.staffId)) continue
    const student = students.get(t.studentId)
    const teacher = staff.get(t.staffId)
    if (!student || !teacher) continue
    threads.push({
      id: null,
      student: personStudent(student),
      staff: { id: teacher.id, employeeId: teacher.employeeId, name: teacher.name },
      guardian: null,
      messages: [],
      unread: 0,
      lastMessageAt: null,
      waiting: false,
      classTeacher: true,
    })
  }
  const order = (t: ApiThread & { classTeacher: boolean }) =>
    `${t.student.firstName} ${t.student.lastName} ${t.student.id}|${t.classTeacher ? 0 : 1}|${t.staff.name}`
  return threads.sort((a, b) => order(a).localeCompare(order(b))).map(({ classTeacher: _c, ...t }) => t)
}

/** The most threads a teacher's list returns (newest first). */
export const STAFF_THREAD_LIMIT = 100

/** A teacher's own threads, newest first. */
export async function staffThreads(scope: SchoolScope, staffId: string): Promise<ApiThread[]> {
  const { rows } = await scope.tx.execute<ThreadRow>(sql`
    SELECT ${THREAD_COLUMNS}
      FROM message_threads t JOIN guardians g ON g.school_id = t.school_id AND g.id = t.guardian_id
     WHERE t.staff_id = ${staffId}::uuid
     ORDER BY t.last_message_at DESC, t.id DESC
     LIMIT ${STAFF_THREAD_LIMIT}`)
  const students = await studentsById(
    scope,
    rows.map((r) => r.student_id),
  )
  const staff = await staffById(scope, [staffId])
  const messages = await messagesOf(
    scope,
    rows.map((r) => r.id),
  )
  return rows.flatMap((row) => {
    const student = students.get(row.student_id)
    const teacher = staff.get(row.staff_id)
    return student && teacher ? [toThread(row, 'staff', student, teacher, messages.get(row.id) ?? [])] : []
  })
}

/** One thread, if the reader is a party to it (else null: the same answer as a thread that doesn't exist). */
export async function threadFor(
  scope: SchoolScope,
  reader: Reader,
  id: string,
  lock = false,
): Promise<{ id: string; studentId: string; staffId: string } | null> {
  const { rows } = await scope.tx.execute<{ id: string; student_id: string; staff_id: string }>(sql`
    SELECT id, student_id, staff_id FROM message_threads
     WHERE id = ${id}::uuid
       AND ${
         reader.side === 'parent'
           ? sql`student_id = ANY(${sql.param([...reader.childIds])}::uuid[])`
           : sql`staff_id = ${reader.staffId}::uuid`
       }
     ${lock ? sql`FOR UPDATE` : sql``}`)
  const row = rows[0]
  return row ? { id: row.id, studentId: row.student_id, staffId: row.staff_id } : null
}

/** The thread for a child and teacher, created (as this guardian's) if there is none. Locked for the write. */
export async function threadForPair(
  scope: SchoolScope,
  input: { studentId: string; staffId: string; guardianId: string; now: Date },
): Promise<string> {
  const id = uuidv7()
  await scope.tx.execute(sql`
    INSERT INTO message_threads (id, school_id, student_id, staff_id, guardian_id, last_message_at, last_from)
    VALUES (${id}::uuid, ${scope.schoolId}::uuid, ${input.studentId}::uuid, ${input.staffId}::uuid,
            ${input.guardianId}::uuid, ${input.now.toISOString()}::timestamptz, 'parent')
    ON CONFLICT (school_id, student_id, staff_id) DO NOTHING`)
  const { rows } = await scope.tx.execute<{ id: string }>(sql`
    SELECT id FROM message_threads WHERE student_id = ${input.studentId}::uuid AND staff_id = ${input.staffId}::uuid
       FOR UPDATE`)
  const found = rows[0]
  if (!found) throw new AppError('conflict', 'The conversation could not be started. Try again.')
  return found.id
}

/**
 * Adds a message to a thread the caller may write in (the caller has checked), bumps the other side's unread count and
 * marks the writer's side read (they have seen everything up to their own message).
 */
export async function addMessage(
  scope: SchoolScope,
  input: {
    threadId: string
    from: ThreadSide
    guardianId: string | null
    staffId: string | null
    userId: string
    text: string
    now: Date
  },
): Promise<string> {
  const id = uuidv7()
  const at = input.now.toISOString()
  await scope.tx.execute(sql`
    INSERT INTO thread_messages (id, school_id, thread_id, sender, guardian_id, staff_id, author_user_id, body, sent_at)
    VALUES (${id}::uuid, ${scope.schoolId}::uuid, ${input.threadId}::uuid, ${input.from}, ${input.guardianId}::uuid,
            ${input.staffId}::uuid, ${input.userId}::uuid, ${input.text}, ${at}::timestamptz)`)
  await scope.tx.execute(
    input.from === 'parent'
      ? sql`UPDATE message_threads SET last_message_at = ${at}::timestamptz, last_from = 'parent',
               staff_unread = staff_unread + 1, parent_unread = 0, parent_read_at = ${at}::timestamptz
             WHERE id = ${input.threadId}::uuid`
      : sql`UPDATE message_threads SET last_message_at = ${at}::timestamptz, last_from = 'staff',
               parent_unread = parent_unread + 1, staff_unread = 0, staff_read_at = ${at}::timestamptz
             WHERE id = ${input.threadId}::uuid`,
  )
  return id
}

/** The caller's side opened the thread: its unread count goes to 0. */
export async function markThreadRead(scope: SchoolScope, threadId: string, side: ThreadSide, now: Date): Promise<void> {
  await scope.tx.execute(
    side === 'parent'
      ? sql`UPDATE message_threads SET parent_unread = 0, parent_read_at = ${now.toISOString()}::timestamptz
             WHERE id = ${threadId}::uuid AND parent_unread > 0`
      : sql`UPDATE message_threads SET staff_unread = 0, staff_read_at = ${now.toISOString()}::timestamptz
             WHERE id = ${threadId}::uuid AND staff_unread > 0`,
  )
}

/**
 * One thread as the reader sees it after a write, carrying only the message just written (the client adds it to the
 * conversation it has). The response is kept 24 hours for idempotent replays: it must not hold a second copy of the
 * whole conversation.
 */
export async function readThread(
  scope: SchoolScope,
  reader: Reader,
  threadId: string,
  messageId: string,
): Promise<ApiThread> {
  const { rows } = await scope.tx.execute<ThreadRow>(sql`
    SELECT ${THREAD_COLUMNS}
      FROM message_threads t JOIN guardians g ON g.school_id = t.school_id AND g.id = t.guardian_id
     WHERE t.id = ${threadId}::uuid`)
  const row = rows[0]
  if (!row) throw new AppError('not_found', 'No such conversation.')
  const student = (await studentsById(scope, [row.student_id])).get(row.student_id)
  const staff = (await staffById(scope, [row.staff_id])).get(row.staff_id)
  if (!student || !staff) throw new AppError('not_found', 'No such conversation.')
  const messages = ((await messagesOf(scope, [threadId])).get(threadId) ?? []).filter((m) => m.id === messageId)
  return toThread(row, reader.side, student, staff, messages)
}
