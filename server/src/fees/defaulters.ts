// Defaulters and the dues reports (Prompt 20; PRD FEE-9): who has something past its due date, how old it is, and what
// each section still owes. Every figure is the sum of account readings made now from the ledger (./readings.ts), the
// same reading the counter shows for one account, so a list total and the accounts it lists can't disagree.
import { sql } from 'drizzle-orm'
import {
  addAgeing,
  ageingBucket,
  byName,
  emptyAgeing,
  type ApiDefaulter,
  type ApiDefaultersPage,
  type ApiOutstandingReport,
  type ApiOutstandingRow,
  type DefaultersQuery,
  type ReminderChannel,
} from '@shared/fee-reports'
import { paidChannelFor } from '@shared/circulars'
import { parentAccountsByPhone } from '../auth/push-recipients'
import type { SchoolScope } from '../db/school-scope'
import { accountStudents, schoolDues, type AccountDuesRow, type DirectoryStudent } from './readings'
import type { FeeYear } from './setup'

export interface DefaulterRow extends AccountDuesRow {
  student: DirectoryStudent
}

/** A student the directory doesn't have (deleted under a reset mid-read): never an empty name on screen. */
const unknownStudent = (id: string): DirectoryStudent => ({
  id,
  name: 'Student',
  firstName: 'Student',
  admissionNo: '',
  status: 'active',
  sectionId: null,
  sectionLabel: null,
  classId: null,
  className: null,
  rollNo: null,
})

export type DefaulterFilter = Pick<DefaultersQuery, 'sectionId' | 'classId' | 'minDays' | 'minDuePaise' | 'bucket'>

/**
 * Every account with something overdue today that the filters match, longest overdue first (then the larger amount,
 * then the admission number, so pages are stable).
 */
export async function defaulterRows(
  scope: SchoolScope,
  year: FeeYear,
  today: string,
  filter: DefaulterFilter = {},
): Promise<{ rows: DefaulterRow[]; unreadable: number }> {
  const { rows, unreadable } = await schoolDues(scope, year.id, today)
  const students = await accountStudents(scope, year.id)
  const matched = rows
    .filter((r) => r.dues.overduePaise > 0)
    .map((r): DefaulterRow => ({
      ...r,
      student: students.get(r.account.studentId) ?? unknownStudent(r.account.studentId),
    }))
    .filter(
      (r) =>
        (!filter.sectionId || r.student.sectionId === filter.sectionId) &&
        (!filter.classId || r.student.classId === filter.classId) &&
        (filter.minDays === undefined || r.dues.daysOverdue >= filter.minDays) &&
        (filter.minDuePaise === undefined || r.dues.duePaise > filter.minDuePaise) &&
        (!filter.bucket || ageingBucket(r.dues.daysOverdue) === filter.bucket),
    )
    .sort(
      (a, b) =>
        b.dues.daysOverdue - a.dues.daysOverdue ||
        b.dues.overduePaise - a.dues.overduePaise ||
        a.student.admissionNo.localeCompare(b.student.admissionNo) ||
        a.account.id.localeCompare(b.account.id),
    )
  return { rows: matched, unreadable }
}

/** Each student's first guardian (the primary one, as the receipt names the parent). */
export async function firstGuardians(
  { tx }: SchoolScope,
  studentIds: readonly string[],
): Promise<Map<string, { name: string; phone: string }>> {
  if (!studentIds.length) return new Map()
  const { rows } = await tx.execute<{ student_id: string; name: string; phone: string }>(sql`
    SELECT DISTINCT ON (sg.student_id) sg.student_id, g.name, g.phone
      FROM student_guardians sg JOIN guardians g ON g.id = sg.guardian_id
     WHERE sg.student_id = ANY(${sql.param([...studentIds])}::uuid[])
     ORDER BY sg.student_id, sg.is_primary DESC, g.name, g.id`)
  return new Map(rows.map((r) => [r.student_id, { name: r.name, phone: r.phone }]))
}

/** The latest reminder of each account (a paid channel before the app, when one day has both). */
export async function lastReminders(
  { tx }: SchoolScope,
  accountIds: readonly string[],
): Promise<Map<string, { sentOn: string; channel: ReminderChannel }>> {
  if (!accountIds.length) return new Map()
  const { rows } = await tx.execute<{ account_id: string; sent_on: string; channel: ReminderChannel }>(sql`
    SELECT DISTINCT ON (account_id) account_id, sent_on::text AS sent_on, channel
      FROM fee_reminders
     WHERE account_id = ANY(${sql.param([...accountIds])}::uuid[])
     ORDER BY account_id, sent_on DESC, (channel <> 'app') DESC, created_at DESC`)
  return new Map(rows.map((r) => [r.account_id, { sentOn: r.sent_on, channel: r.channel }]))
}

/**
 * The students whose family a reminder could reach now: a guardian has an account (the bell and its push), or the
 * school has a paid channel on that the first guardian would get (shared/circulars.ts paidChannelFor). One query for
 * the guardians, one for their accounts.
 */
export async function reachableStudents(scope: SchoolScope, studentIds: readonly string[]): Promise<Set<string>> {
  if (!studentIds.length) return new Set()
  const { rows } = await scope.tx.execute<{ student_id: string; phone: string; has_whatsapp: boolean }>(sql`
    SELECT sg.student_id, g.phone, g.has_whatsapp
      FROM student_guardians sg JOIN guardians g ON g.id = sg.guardian_id
     WHERE sg.student_id = ANY(${sql.param([...new Set(studentIds)])}::uuid[])
     ORDER BY sg.student_id, sg.is_primary DESC, g.name, g.id`)
  const { rows: school } = await scope.tx.execute<{ messaging_channels: string[] | null }>(
    sql`SELECT messaging_channels FROM schools WHERE id = ${scope.schoolId}`,
  )
  const channels = (['whatsapp', 'sms'] as const).filter((c) => (school[0]?.messaging_channels ?? []).includes(c))
  const withApp = new Set(
    (await parentAccountsByPhone(scope, [...new Set(rows.map((r) => r.phone))])).map((a) => a.phone),
  )
  const out = new Set<string>()
  const seen = new Set<string>()
  for (const r of rows) {
    // The first row of a student is their first guardian: the one a paid message goes to.
    if (!seen.has(r.student_id) && paidChannelFor(channels, r.has_whatsapp)) out.add(r.student_id)
    seen.add(r.student_id)
    if (withApp.has(r.phone)) out.add(r.student_id)
  }
  return out
}

/** Defaulter rows as the API answers them (the guardian and the last reminder looked up for these rows only). */
export async function toApiDefaulters(scope: SchoolScope, rows: readonly DefaulterRow[]): Promise<ApiDefaulter[]> {
  const guardians = await firstGuardians(
    scope,
    rows.map((r) => r.student.id),
  )
  const reminders = await lastReminders(
    scope,
    rows.map((r) => r.account.id),
  )
  const reach = await reachableStudents(
    scope,
    rows.map((r) => r.student.id),
  )
  return rows.map((r) => {
    const guardian = guardians.get(r.student.id)
    return {
      student: {
        id: r.student.id,
        name: r.student.name,
        admissionNo: r.student.admissionNo,
        sectionLabel: r.student.sectionLabel,
        rollNo: r.student.rollNo,
      },
      sectionId: r.student.sectionId,
      guardianName: guardian?.name ?? null,
      guardianPhone: guardian?.phone ?? null,
      duePaise: r.dues.duePaise,
      overduePaise: r.dues.overduePaise,
      since: r.dues.since!,
      daysOverdue: r.dues.daysOverdue,
      bucket: ageingBucket(r.dues.daysOverdue),
      ageing: r.dues.ageing,
      lastReminder: reminders.get(r.account.id) ?? null,
      reachable: reach.has(r.student.id),
    }
  })
}

/** A page of defaulters, with the totals of everything the filters match. The cursor is the place in the list. */
export async function listDefaulters(
  scope: SchoolScope,
  year: FeeYear,
  today: string,
  query: DefaultersQuery & { limit: number },
): Promise<ApiDefaultersPage> {
  const { rows } = await defaulterRows(scope, year, today, query)
  const start = query.cursor ? Number(query.cursor) : 0
  const page = rows.slice(start, start + query.limit)
  const ageing = emptyAgeing()
  let overdue = 0
  let due = 0
  for (const r of rows) {
    overdue += r.dues.overduePaise
    due += r.dues.duePaise
    addAgeing(ageing, r.dues.ageing)
  }
  return {
    today,
    items: await toApiDefaulters(scope, page),
    nextCursor: start + query.limit < rows.length ? String(start + query.limit) : null,
    totals: { students: rows.length, overduePaise: overdue, duePaise: due, ageing },
  }
}

const NO_SECTION = 'No class'

/** What each section still owes today, with the overdue part aged (see the header). */
export async function outstandingReport(
  scope: SchoolScope,
  year: FeeYear,
  today: string,
): Promise<ApiOutstandingReport> {
  const { rows, unreadable } = await schoolDues(scope, year.id, today)
  const students = await accountStudents(scope, year.id)
  const blank = (): ApiOutstandingReport['totals'] => ({
    students: 0,
    dueStudents: 0,
    overdueStudents: 0,
    duePaise: 0,
    overduePaise: 0,
    creditPaise: 0,
    ageing: emptyAgeing(),
  })
  const bySection = new Map<string, ApiOutstandingRow>()
  const totals = blank()
  for (const r of rows) {
    const s = students.get(r.account.studentId)
    const key = s?.sectionId ?? ''
    const row =
      bySection.get(key) ??
      ({
        sectionId: s?.sectionId ?? null,
        sectionLabel: s?.sectionLabel ?? NO_SECTION,
        className: s?.className ?? null,
        ...blank(),
      } satisfies ApiOutstandingRow)
    for (const into of [row, totals]) {
      into.students++
      if (r.dues.duePaise > 0) into.dueStudents++
      if (r.dues.overduePaise > 0) into.overdueStudents++
      into.duePaise += r.dues.duePaise
      into.overduePaise += r.dues.overduePaise
      into.creditPaise += r.dues.creditPaise
      addAgeing(into.ageing, r.dues.ageing)
    }
    bySection.set(key, row)
  }
  return {
    today,
    rows: [...bySection.values()].sort(
      (a, b) => Number(a.sectionId === null) - Number(b.sectionId === null) || byName(a.sectionLabel, b.sectionLabel),
    ),
    totals,
    unreadable,
  }
}
