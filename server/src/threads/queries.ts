// Parent queries (Prompt 23; COM-6): a parent raises one about a child, the school replies from the console (under
// the team's name), sets its status and who it is with; the console's 24 h / 48 h pills come from its timestamps.
//
// Numbers: Q-<n> per school, gapless and never shared. The next number is taken under a per-school advisory lock held
// to the end of the raising transaction, so two parents raising at once queue for it (the second sees the first's
// row once it commits); UNIQUE (school_id, number) backs it up. A rolled-back raise releases the lock without using its
// number. The demo school's series continues from Q-1025 (its seeded Q-1021 and Q-1024).
import { sql } from 'drizzle-orm'
import {
  nextQueryNumber,
  queryAgeHours,
  queryRef,
  QUERY_TEAM_LABEL,
  responsePill,
  type ApiParentQuery,
  type ApiQueryMessage,
  type QueryCategory,
  type QueryStatus,
} from '@shared/threads'
import type { SchoolScope } from '../db/school-scope'
import { uuidv7 } from '../lib/uuid'
import { staffById, studentsById } from './context'

type QueryRow = {
  id: string
  number: number
  student_id: string
  guardian_id: string
  guardian_name: string
  guardian_phone: string
  category: QueryCategory
  status: QueryStatus
  assignee_staff_id: string | null
  raised_at: string | Date
  last_activity_at: string | Date
  resolved_at: string | Date | null
}

const iso = (v: string | Date) => new Date(v).toISOString()

const QUERY_COLUMNS = sql`q.id, q.number, q.student_id, q.guardian_id, g.name AS guardian_name, g.phone AS guardian_phone,
  q.category, q.status, q.assignee_staff_id, q.raised_at, q.last_activity_at, q.resolved_at`

/** The most queries a list returns, most recently active first. */
export const QUERY_LIST_LIMIT = 500

/** The next Q-number, under the school's lock (held until the transaction ends). */
export async function takeQueryNumber({ tx, schoolId }: SchoolScope): Promise<number> {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`parent_query_number:${schoolId}`}, 0))`)
  const { rows } = await tx.execute<{ highest: number | null }>(sql`SELECT max(number) AS highest FROM parent_queries`)
  return nextQueryNumber(rows[0]?.highest ?? null)
}

/** Who a new query is with: an academic one with the child's class teacher; the rest wait for the office to assign. */
async function defaultAssignee(scope: SchoolScope, studentId: string, category: QueryCategory) {
  if (category !== 'Academics') return null
  return (await studentsById(scope, [studentId])).get(studentId)?.classTeacherId ?? null
}

export async function raiseQuery(
  scope: SchoolScope,
  input: {
    studentId: string
    guardian: { id: string; name: string }
    category: QueryCategory
    text: string
    userId: string
    now: Date
  },
): Promise<{ id: string; number: number }> {
  const number = await takeQueryNumber(scope)
  const id = uuidv7()
  const at = input.now.toISOString()
  const assignee = await defaultAssignee(scope, input.studentId, input.category)
  await scope.tx.execute(sql`
    INSERT INTO parent_queries (id, school_id, number, student_id, guardian_id, category, status, assignee_staff_id,
                                raised_by, raised_at, last_activity_at)
    VALUES (${id}::uuid, ${scope.schoolId}::uuid, ${number}, ${input.studentId}::uuid, ${input.guardian.id}::uuid,
            ${input.category}, 'open', ${assignee}::uuid, ${input.userId}::uuid, ${at}::timestamptz, ${at}::timestamptz)`)
  await addQueryMessage(scope, {
    queryId: id,
    sender: 'parent',
    authorName: input.guardian.name,
    userId: input.userId,
    text: input.text,
    now: input.now,
  })
  return { id, number }
}

export async function addQueryMessage(
  scope: SchoolScope,
  input: { queryId: string; sender: 'parent' | 'school'; authorName: string; userId: string; text: string; now: Date },
): Promise<string> {
  const id = uuidv7()
  await scope.tx.execute(sql`
    INSERT INTO query_messages (id, school_id, query_id, sender, author_name, author_user_id, body, sent_at)
    VALUES (${id}::uuid, ${scope.schoolId}::uuid, ${input.queryId}::uuid, ${input.sender}, ${input.authorName},
            ${input.userId}::uuid, ${input.text}, ${input.now.toISOString()}::timestamptz)`)
  return id
}

/** A query's row (locked for a write), or null. `childIds` limits it to a parent's own children. */
export async function queryRow(
  { tx }: SchoolScope,
  id: string,
  options: { childIds?: readonly string[]; lock?: boolean } = {},
): Promise<QueryRow | null> {
  const { rows } = await tx.execute<QueryRow>(sql`
    SELECT ${QUERY_COLUMNS}
      FROM parent_queries q JOIN guardians g ON g.school_id = q.school_id AND g.id = q.guardian_id
     WHERE q.id = ${id}::uuid
       ${options.childIds ? sql`AND q.student_id = ANY(${sql.param([...options.childIds])}::uuid[])` : sql``}
     ${options.lock ? sql`FOR UPDATE OF q` : sql``}`)
  return rows[0] ?? null
}

/** Queries as the reader sees them: a parent's children's (`childIds`), or the whole school's (the console). */
export async function listQueries(
  scope: SchoolScope,
  filter: { childIds: readonly string[] } | { all: true } | { ids: readonly string[] },
  now: Date,
): Promise<ApiParentQuery[]> {
  const where =
    'all' in filter
      ? sql`TRUE`
      : 'ids' in filter
        ? sql`q.id = ANY(${sql.param([...filter.ids])}::uuid[])`
        : sql`q.student_id = ANY(${sql.param([...filter.childIds])}::uuid[])`
  const { rows } = await scope.tx.execute<QueryRow>(sql`
    SELECT ${QUERY_COLUMNS}
      FROM parent_queries q JOIN guardians g ON g.school_id = q.school_id AND g.id = q.guardian_id
     WHERE ${where}
     ORDER BY q.last_activity_at DESC, q.id DESC
     LIMIT ${QUERY_LIST_LIMIT}`)
  if (!rows.length) return []
  const students = await studentsById(
    scope,
    rows.map((r) => r.student_id),
  )
  const staff = await staffById(scope, [
    ...new Set(rows.map((r) => r.assignee_staff_id).filter((x): x is string => x !== null)),
  ])
  const { rows: messageRows } = await scope.tx.execute<{
    id: string
    query_id: string
    sender: 'parent' | 'school'
    author_name: string
    body: string
    sent_at: string | Date
  }>(sql`
    SELECT id, query_id, sender, author_name, body, sent_at FROM query_messages
     WHERE query_id = ANY(${sql.param(rows.map((r) => r.id))}::uuid[])
     ORDER BY query_id, sent_at, created_at, id`)
  const messages = new Map<string, ApiQueryMessage[]>()
  for (const m of messageRows) {
    const list = messages.get(m.query_id) ?? []
    list.push({ id: m.id, from: m.sender, author: m.author_name, text: m.body, sentAt: iso(m.sent_at) })
    messages.set(m.query_id, list)
  }
  return rows.flatMap((r) => {
    const student = students.get(r.student_id)
    if (!student) return []
    const assignee = r.assignee_staff_id ? staff.get(r.assignee_staff_id) : undefined
    const resolvedAt = r.resolved_at ? iso(r.resolved_at) : null
    const ageHours = queryAgeHours(iso(r.raised_at), resolvedAt, now)
    const query: ApiParentQuery = {
      id: r.id,
      ref: queryRef(r.number),
      number: r.number,
      student: {
        id: student.id,
        admissionNo: student.admissionNo,
        firstName: student.firstName,
        lastName: student.lastName,
        sectionLabel: student.sectionLabel,
      },
      guardian: { id: r.guardian_id, name: r.guardian_name },
      guardianPhone: r.guardian_phone,
      category: r.category,
      status: r.status,
      assignee: assignee ? { id: assignee.id, employeeId: assignee.employeeId, name: assignee.name } : null,
      raisedAt: iso(r.raised_at),
      updatedAt: iso(r.last_activity_at),
      resolvedAt,
      ageHours,
      pill: responsePill(ageHours),
      messages: messages.get(r.id) ?? [],
    }
    return [query]
  })
}

/** The name a school reply goes out under: the team's, or for an academic query the assigned teacher's. */
export async function schoolAuthor(scope: SchoolScope, row: Pick<QueryRow, 'category' | 'assignee_staff_id'>) {
  if (row.category === 'Academics' && row.assignee_staff_id) {
    const teacher = (await staffById(scope, [row.assignee_staff_id])).get(row.assignee_staff_id)
    if (teacher) return teacher.name
  }
  return QUERY_TEAM_LABEL[row.category]
}

/** A reply from the parent: the query's activity time moves. */
export async function touchQuery({ tx }: SchoolScope, id: string, now: Date): Promise<void> {
  await tx.execute(sql`
    UPDATE parent_queries SET last_activity_at = greatest(last_activity_at, ${now.toISOString()}::timestamptz)
     WHERE id = ${id}::uuid`)
}

/** A reply from the school: an open query moves to in progress, and its first reply is stamped. */
export async function markSchoolReply({ tx }: SchoolScope, id: string, now: Date): Promise<void> {
  const at = now.toISOString()
  await tx.execute(sql`
    UPDATE parent_queries
       SET status = CASE WHEN status = 'open' THEN 'in_progress' ELSE status END,
           first_reply_at = coalesce(first_reply_at, ${at}::timestamptz),
           last_activity_at = greatest(last_activity_at, ${at}::timestamptz)
     WHERE id = ${id}::uuid`)
}

/** Sets the status and/or assignee. Resolving stamps resolved_at; reopening clears it. */
export async function updateQuery(
  { tx }: SchoolScope,
  row: QueryRow,
  change: { status?: QueryStatus; assigneeStaffId?: string },
  now: Date,
): Promise<void> {
  const at = now.toISOString()
  const status = change.status ?? row.status
  const resolvedAt =
    status === 'resolved' ? (row.status === 'resolved' && row.resolved_at ? iso(row.resolved_at) : at) : null
  await tx.execute(sql`
    UPDATE parent_queries
       SET status = ${status}, resolved_at = ${resolvedAt}::timestamptz,
           assignee_staff_id = ${change.assigneeStaffId ?? row.assignee_staff_id}::uuid,
           last_activity_at = ${change.status && change.status !== row.status ? sql`greatest(last_activity_at, ${at}::timestamptz)` : sql`last_activity_at`}
     WHERE id = ${row.id}::uuid`)
}

export type { QueryRow }
