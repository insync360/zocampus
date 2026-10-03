// The console's attendance (Prompt 14; PRD ATT-4): today across the school (every section's morning register or head
// count, and who is absent), head counts for sections still on paper, and the corrections audit. Repositories take a
// SchoolScope (withSchool); the routes decide who may call them.
import { sql, type SQL } from 'drizzle-orm'
import type { ApiAttendanceActor, MarkChange } from '@shared/attendance'
import type {
  ApiAttendanceOverview,
  ApiCorrectionEntry,
  ApiHeadcount,
  ApiSectionDay,
  RecordHeadcountBody,
} from '@shared/attendance-office'
import type { Page } from '@shared/people'
import { sectionHeadcounts } from '../db/attendance-office-schema'
import type { SchoolScope } from '../db/school-scope'
import type { Clock } from '../lib/clock'
import { AppError } from '../lib/errors'
import { uuidv7 } from '../lib/uuid'
import { lockSeries, uuidArray } from '../people/common'
import { absenteesOn } from './daily'
import type { AttendanceActor } from './register-writes'
import { istTime, morningRegistersOn, rosterOn, type RegisterSectionInfo } from './registers'

interface HeadcountRow extends Record<string, unknown> {
  id: string
  section_id: string
  headcount_date: string
  present: number
  total: number
  recorded_at: Date | string
  recorded_by_staff_id: string | null
  recorded_by_name: string
  employee_id: string | null
}

const SELECT_HEADCOUNT = sql`
  SELECT h.id, h.section_id, h.headcount_date::text AS headcount_date, h.present, h.total, h.recorded_at,
         h.recorded_by_staff_id, h.recorded_by_name, st.employee_id
    FROM section_headcounts h
    LEFT JOIN staff st ON st.school_id = h.school_id AND st.id = h.recorded_by_staff_id`

const toHeadcount = (r: HeadcountRow): ApiHeadcount => ({
  id: r.id,
  sectionId: r.section_id,
  date: r.headcount_date,
  present: r.present,
  total: r.total,
  recordedAt: new Date(r.recorded_at).toISOString(),
  markedAt: istTime(r.recorded_at),
  recordedBy: { staffId: r.recorded_by_staff_id, employeeId: r.employee_id, name: r.recorded_by_name },
})

export async function headcountAt({ tx }: SchoolScope, sectionId: string, date: string): Promise<ApiHeadcount | null> {
  const { rows } = await tx.execute<HeadcountRow>(
    sql`${SELECT_HEADCOUNT} WHERE h.section_id = ${sectionId} AND h.headcount_date = ${date}::date`,
  )
  return rows[0] ? toHeadcount(rows[0]) : null
}

/**
 * The school on a date: this year's sections in class order, each with its class teacher, its roster's size, and its
 * morning register or head count; and the students absent in the daily view. Five statements whatever the size.
 */
export async function overviewOn(scope: SchoolScope, date: string): Promise<ApiAttendanceOverview> {
  const { rows: sections } = await scope.tx.execute<{
    id: string
    class_name: string
    section_name: string
    teacher_id: string | null
    teacher_name: string | null
    teacher_employee_id: string | null
    enrolled: number
    last_total: number | null
  }>(sql`
    SELECT s.id, cl.name AS class_name, s.name AS section_name, s.class_teacher_id AS teacher_id,
           t.name AS teacher_name, t.employee_id AS teacher_employee_id,
           (SELECT count(*)::int FROM enrolments e
             WHERE e.school_id = s.school_id AND e.section_id = s.id AND e.starts_on <= ${date}::date
               AND (e.ends_on IS NULL OR e.ends_on > ${date}::date)) AS enrolled,
           (SELECT h.total FROM section_headcounts h
             WHERE h.school_id = s.school_id AND h.section_id = s.id AND h.headcount_date <= ${date}::date
             ORDER BY h.headcount_date DESC LIMIT 1) AS last_total
      FROM sections s
      JOIN classes cl ON cl.school_id = s.school_id AND cl.id = s.class_id
      JOIN academic_years y ON y.school_id = s.school_id AND y.id = s.academic_year_id
      LEFT JOIN staff t ON t.school_id = s.school_id AND t.id = s.class_teacher_id
     WHERE y.starts_on <= ${date}::date AND y.ends_on >= ${date}::date
     ORDER BY cl.sort_order, cl.name, s.name`)
  const morning = new Map((await morningRegistersOn(scope, date)).map((r) => [r.section.id, r]))
  const { rows: counts } = await scope.tx.execute<HeadcountRow>(
    sql`${SELECT_HEADCOUNT} WHERE h.headcount_date = ${date}::date`,
  )
  const headcounts = new Map(counts.map((r) => [r.section_id, toHeadcount(r)]))
  const days: ApiSectionDay[] = sections.map((s) => {
    const classTeacher: ApiAttendanceActor | null = s.teacher_id
      ? { staffId: s.teacher_id, employeeId: s.teacher_employee_id, name: s.teacher_name ?? '' }
      : null
    return {
      section: {
        id: s.id,
        className: s.class_name,
        sectionName: s.section_name,
        label: `${s.class_name}-${s.section_name}`,
      },
      classTeacher,
      enrolled: s.enrolled,
      morning: morning.get(s.id) ?? null,
      headcount: headcounts.get(s.id) ?? null,
      lastHeadcountTotal: s.last_total,
    }
  })
  return { date, sections: days, absentees: await absenteesOn(scope, date) }
}

/** A head count's date must have come and fall in the section's year. */
function checkHeadcountDate(clock: Clock, section: RegisterSectionInfo, date: string): void {
  if (date > clock.todayIST())
    throw new AppError('bad_request', "A head count can't be recorded for a day that hasn't come.")
  if (date < section.yearStartsOn || date > section.yearEndsOn) {
    throw new AppError('bad_request', "That date isn't in this section's academic year.")
  }
}

/**
 * Records a section's head count for a day (ATT-4), or replaces the day's count. Only for a section with no students
 * on School OS that day (a section with a roster is marked by name, in a register). Serialised per section and day.
 */
export async function recordHeadcount(
  scope: SchoolScope,
  clock: Clock,
  actor: AttendanceActor,
  section: RegisterSectionInfo,
  input: RecordHeadcountBody,
): Promise<{ before: ApiHeadcount | null; after: ApiHeadcount }> {
  checkHeadcountDate(clock, section, input.date)
  if (input.present > input.total) throw new AppError('bad_request', 'More present than in the class.')
  await lockSeries(scope, `headcount:${section.id}:${input.date}`)
  if ((await rosterOn(scope, section.id, input.date)).length) {
    throw new AppError('conflict', "This section's students are on School OS: mark its register instead.", {
      details: { reason: 'has_roster' },
    })
  }
  const before = await headcountAt(scope, section.id, input.date)
  const now = clock.now()
  await scope.tx
    .insert(sectionHeadcounts)
    .values({
      id: uuidv7(now.getTime()),
      schoolId: scope.schoolId,
      sectionId: section.id,
      headcountDate: input.date,
      present: input.present,
      total: input.total,
      recordedBy: actor.userId,
      recordedByStaffId: actor.staffId,
      recordedByName: actor.name,
      recordedAt: now,
    })
    .onConflictDoUpdate({
      target: [sectionHeadcounts.schoolId, sectionHeadcounts.sectionId, sectionHeadcounts.headcountDate],
      set: {
        present: input.present,
        total: input.total,
        recordedBy: actor.userId,
        recordedByStaffId: actor.staffId,
        recordedByName: actor.name,
        recordedAt: now,
      },
    })
  return { before, after: (await headcountAt(scope, section.id, input.date))! }
}

interface CorrectionEntryRow extends Record<string, unknown> {
  id: string
  register_id: string
  reason: string
  changes: MarkChange[]
  corrected_at: Date | string
  corrected_by_staff_id: string | null
  corrected_by_name: string
  employee_id: string | null
  section_id: string
  class_name: string
  section_name: string
  register_date: string
  period: number | null
}

export interface CorrectionListOptions {
  from: string
  to: string
  sectionId?: string
  page: number
  limit: number
}

/** Corrections to registers dated between two dates, newest first, with the students they changed. */
export async function listCorrections(
  scope: SchoolScope,
  options: CorrectionListOptions,
): Promise<Page<ApiCorrectionEntry>> {
  const where: SQL[] = [sql`r.register_date BETWEEN ${options.from}::date AND ${options.to}::date`]
  if (options.sectionId) where.push(sql`r.section_id = ${options.sectionId}`)
  const condition = sql.join(where, sql` AND `)
  const from = sql`FROM attendance_corrections k
    JOIN attendance_registers r ON r.school_id = k.school_id AND r.id = k.register_id
    JOIN sections s ON s.school_id = r.school_id AND s.id = r.section_id
    JOIN classes cl ON cl.school_id = s.school_id AND cl.id = s.class_id
    LEFT JOIN staff st ON st.school_id = k.school_id AND st.id = k.corrected_by_staff_id`
  const { rows: totals } = await scope.tx.execute<{ n: number }>(
    sql`SELECT count(*)::int AS n ${from} WHERE ${condition}`,
  )
  const { rows } = await scope.tx.execute<CorrectionEntryRow>(sql`
    SELECT k.id, k.register_id, k.reason, k.changes, k.corrected_at, k.corrected_by_staff_id, k.corrected_by_name,
           st.employee_id, r.section_id, cl.name AS class_name, s.name AS section_name,
           r.register_date::text AS register_date, r.period
      ${from} WHERE ${condition}
     ORDER BY k.corrected_at DESC, k.id DESC
     LIMIT ${options.limit} OFFSET ${(options.page - 1) * options.limit}`)
  const studentIds = [...new Set(rows.flatMap((r) => r.changes.map((c) => c.studentId)))]
  const { rows: students } = studentIds.length
    ? await scope.tx.execute<{ id: string; admission_no: string; first_name: string; last_name: string | null }>(
        sql`SELECT id, admission_no, first_name, last_name FROM students WHERE id = ANY(${uuidArray(studentIds)})`,
      )
    : { rows: [] }
  const byId = new Map(students.map((s) => [s.id, s]))
  const items = rows.map((r): ApiCorrectionEntry => ({
    id: r.id,
    registerId: r.register_id,
    at: new Date(r.corrected_at).toISOString(),
    atTime: istTime(r.corrected_at),
    by: { staffId: r.corrected_by_staff_id, employeeId: r.employee_id, name: r.corrected_by_name },
    reason: r.reason,
    changes: r.changes,
    section: {
      id: r.section_id,
      className: r.class_name,
      sectionName: r.section_name,
      label: `${r.class_name}-${r.section_name}`,
    },
    date: r.register_date,
    period: r.period,
    students: [...new Set(r.changes.map((c) => c.studentId))].flatMap((id) => {
      const s = byId.get(id)
      return s
        ? [{ id: s.id, admissionNo: s.admission_no, firstName: s.first_name, lastName: s.last_name, rollNo: null }]
        : []
    }),
  }))
  return { items, total: totals[0]?.n ?? 0, page: options.page, limit: options.limit }
}
