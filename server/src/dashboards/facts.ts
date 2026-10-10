// The school's figures for its dashboards (Prompt 27; PRD ACA-6), worked out from the registers, the staff days, the
// syllabus plans and the fee ledger in one pass: a fixed number of statements whatever the school's size (the fee
// reading takes one per 500 accounts, as the fee summary does). Nothing is stored, so nothing can drift from its source.
//
// Every figure is read with the very query or rule its own screen uses (overviewOn for the registers, listPlans for
// the syllabus, schoolDues for the ledger), so a tile and the screen behind it agree by construction; the integration
// test compares them one by one. The result is role-independent: the route cuts it down to what the caller may see.
import { sql } from 'drizzle-orm'
import {
  ATTENDANCE_THRESHOLD,
  LATE_REGISTER_AFTER,
  feeStatusOf,
  isBelowThreshold,
  percentOf,
  schoolAttendance,
  sectionCount,
  staffIsPresent,
  syllabusAverages,
  type ApiDashboardAttendance,
  type ApiDashboardFees,
  type ApiDashboardStaff,
  type ApiDashboardStudents,
  type ApiDashboardSyllabus,
  type AttentionFacts,
} from '@shared/dashboards'
import type { StaffDayStatus } from '@shared/attendance-office'
import { DEMO_SCHOOL_NOW_TIME } from '@shared/learning'
import type { FeeStatus } from '@shared/types/fees'
import { overviewOn } from '../attendance/office'
import { istTime } from '../attendance/registers'
import type { SchoolScope } from '../db/school-scope'
import { schoolDues } from '../fees/readings'
import { feeYear } from '../fees/setup'
import { learningRefs, schoolDay } from '../learning/common'
import { listPlans } from '../learning/syllabus'
import type { Clock } from '../lib/clock'

export interface YearAttendance {
  /** Register days this year (the daily view: one per day with a register). */
  days: number
  /** Present and late days count one, a half day half. */
  score: number
}

/** Everything the dashboards show for one school, for every role (the route hides what a role may not see). */
export interface SchoolFacts {
  /** The school's day: the IST date, or the demo school's fixed day. */
  today: string
  /** The school's clock, IST "HH:MM" (the demo school: its fixed time). */
  time: string
  /** The academic year's first day: per-person attendance counts from here. */
  yearStartsOn: string
  computedAt: Date
  students: ApiDashboardStudents
  attendance: ApiDashboardAttendance
  staff: ApiDashboardStaff
  syllabus: ApiDashboardSyllabus
  /** Null when the school has no fee year yet. */
  fees: Required<ApiDashboardFees> | null
  alertFacts: Required<Omit<AttentionFacts, 'fees'>> & { fees: AttentionFacts['fees'] | null }
  /** Student id → this year's attendance (students with a register day). */
  studentYear: Map<string, YearAttendance>
  /** Staff id → this year's attendance (staff with a recorded day). */
  staffYear: Map<string, YearAttendance>
  /** Student id → fee status today (students with an account this year). */
  feeStatus: Map<string, FeeStatus>
}

/** The academic year the school's day is in (else the current one): its first day. */
export async function yearStart({ tx }: SchoolScope, today: string): Promise<string> {
  const { rows } = await tx.execute<{ starts_on: string }>(sql`
    SELECT starts_on::text AS starts_on FROM academic_years
     ORDER BY (starts_on <= ${today}::date AND ends_on >= ${today}::date) DESC, is_current DESC, starts_on DESC
     LIMIT 1`)
  return (
    rows[0]?.starts_on ?? `${Number(today.slice(5, 7)) >= 4 ? today.slice(0, 4) : Number(today.slice(0, 4)) - 1}-04-01`
  )
}

/**
 * Each student's register days and score this year, in the daily view: the latest register of each day (the highest
 * period's, else the morning register's), the rule of src/attendance/daily.ts, added up by the database.
 *
 * One statement: the year's registers by (school_id, register_date), their marks by the marks' primary key
 * (school_id, register_id, student_id), one sort for the DISTINCT ON. It reads every mark of the year once, which is
 * why the result is kept for SCHOOL_STATS_TTL_MS rather than worked out per request.
 */
export async function studentYearAttendance(
  { tx }: SchoolScope,
  from: string,
  to: string,
  /** Only these students (a teacher's class, a parent's children): their marks alone are read, by the student index. */
  studentIds?: readonly string[],
): Promise<Map<string, YearAttendance>> {
  if (studentIds && !studentIds.length) return new Map()
  const only = studentIds ? sql`AND m.student_id = ANY(${sql.param([...studentIds])}::uuid[])` : sql``
  const { rows } = await tx.execute<{ student_id: string; days: number; score: string }>(sql`
    SELECT d.student_id, count(*)::int AS days,
           sum(CASE d.status WHEN 'present' THEN 1 WHEN 'late' THEN 1 WHEN 'halfday' THEN 0.5 ELSE 0 END) AS score
      FROM (
        SELECT DISTINCT ON (m.student_id, r.register_date) m.student_id, m.status
          FROM attendance_registers r
          JOIN attendance_marks m ON m.school_id = r.school_id AND m.register_id = r.id
         WHERE r.register_date BETWEEN ${from}::date AND ${to}::date ${only}
         ORDER BY m.student_id, r.register_date, r.period DESC NULLS LAST
      ) d
     GROUP BY d.student_id`)
  return new Map(rows.map((r) => [r.student_id, { days: r.days, score: Number(r.score) }]))
}

/**
 * The figures of a few students (a teacher's class, a parent's children), read for them alone: no whole-school
 * aggregate is worked out or cached for a scoped caller. The same statements and rules as computeSchoolFacts.
 */
export async function scopedStudentFigures(
  scope: SchoolScope,
  clock: Clock,
  studentIds: readonly string[],
  want: { attendance: boolean; feeStatus: boolean },
): Promise<Pick<SchoolFacts, 'today' | 'yearStartsOn' | 'studentYear' | 'feeStatus'>> {
  const day = await schoolDay(scope, clock)
  const yearStartsOn = await yearStart(scope, day.today)
  const studentYear = want.attendance
    ? await studentYearAttendance(scope, yearStartsOn, day.today, studentIds)
    : new Map<string, YearAttendance>()
  const feeStatus = new Map<string, FeeStatus>()
  const year = want.feeStatus && studentIds.length ? await feeYear(scope) : null
  if (year) {
    const dues = await schoolDues(scope, year.id, clock.todayIST(), { studentIds })
    for (const r of dues.rows) feeStatus.set(r.account.studentId, feeStatusOf(r.dues))
  }
  return { today: day.today, yearStartsOn, studentYear, feeStatus }
}

/** Each staff member's recorded days and score this year (one row per person per day in staff_attendance). */
export async function staffYearAttendance(
  { tx }: SchoolScope,
  from: string,
  to: string,
): Promise<Map<string, YearAttendance>> {
  const { rows } = await tx.execute<{ staff_id: string; days: number; score: string }>(sql`
    SELECT a.staff_id, count(*)::int AS days,
           sum(CASE a.status WHEN 'present' THEN 1 WHEN 'late' THEN 1 WHEN 'halfday' THEN 0.5 ELSE 0 END) AS score
      FROM staff_attendance a
     WHERE a.attendance_date BETWEEN ${from}::date AND ${to}::date
     GROUP BY a.staff_id`)
  return new Map(rows.map((r) => [r.staff_id, { days: r.days, score: Number(r.score) }]))
}

/** Whether the school is open on a day: one of its working days (Monday to Saturday unless set) and not a holiday. */
async function schoolOpenOn({ tx }: SchoolScope, date: string): Promise<boolean> {
  // 1 = Monday … 7 = Sunday.
  const weekday = new Date(`${date}T00:00:00Z`).getUTCDay() || 7
  const { rows } = await tx.execute<{ working_days: number[] | null; holiday: boolean }>(sql`
    SELECT (SELECT t.working_days FROM timetable_settings t
              JOIN academic_years y ON y.school_id = t.school_id AND y.id = t.academic_year_id
             WHERE y.starts_on <= ${date}::date AND y.ends_on >= ${date}::date LIMIT 1) AS working_days,
           EXISTS (SELECT 1 FROM holidays h WHERE h.starts_on <= ${date}::date AND h.ends_on >= ${date}::date) AS holiday`)
  const row = rows[0]
  if (row?.holiday) return false
  return (row?.working_days ?? [1, 2, 3, 4, 5, 6]).includes(weekday)
}

/** The school's active students: the ones every list, count and report here is about. */
async function activeStudentIds({ tx }: SchoolScope): Promise<Set<string>> {
  const { rows } = await tx.execute<{ id: string }>(sql`SELECT id FROM students WHERE status = 'active'`)
  return new Set(rows.map((r) => r.id))
}

async function staffToday({ tx }: SchoolScope, date: string): Promise<ApiDashboardStaff> {
  // Everyone on the rolls that day (someone who has left counts up to their last working day), with their day if any.
  const { rows } = await tx.execute<{ staff_type: string; status: StaffDayStatus | null }>(sql`
    SELECT st.staff_type, a.status
      FROM staff st
      LEFT JOIN staff_attendance a
        ON a.school_id = st.school_id AND a.staff_id = st.id AND a.attendance_date = ${date}::date
     WHERE st.status <> 'left' OR st.last_working_day >= ${date}::date`)
  const present = rows.filter((r) => r.status && staffIsPresent(r.status)).length
  const recorded = rows.filter((r) => r.status).length
  return {
    present,
    total: rows.length,
    teaching: rows.filter((r) => r.staff_type === 'teaching').length,
    onLeave: rows.filter((r) => r.status === 'leave').length,
    recorded,
    // Nobody's day is in yet (before the first check-in, a Sunday): there is no rate to show, not 0%.
    rate: recorded ? present / rows.length : null,
  }
}

/** The next fee due date on the school calendar, on or after a day. */
async function nextFeeDue({ tx }: SchoolScope, from: string): Promise<{ title: string; date: string } | null> {
  const { rows } = await tx.execute<{ title: string; starts_on: string }>(sql`
    SELECT title, starts_on::text AS starts_on FROM calendar_events
     WHERE event_type = 'fee_due' AND starts_on >= ${from}::date
     ORDER BY starts_on, id LIMIT 1`)
  return rows[0] ? { title: rows[0].title, date: rows[0].starts_on } : null
}

/**
 * Collected today and this month: the receipts that stand (issued, not cancelled), exactly as the fee summary and
 * day-end count them.
 */
async function collected({ tx }: SchoolScope, today: string): Promise<{ todayPaise: number; monthPaise: number }> {
  const { rows } = await tx.execute<{ today_paise: string | null; month_paise: string | null }>(sql`
    SELECT sum(p.amount_paise) FILTER (WHERE r.issued_on = ${today}::date) AS today_paise,
           sum(p.amount_paise) AS month_paise
      FROM fee_receipts r JOIN fee_payments p ON p.id = r.payment_id
     WHERE r.issued_on BETWEEN ${`${today.slice(0, 7)}-01`}::date AND ${today}::date
       AND NOT EXISTS (SELECT 1 FROM fee_receipt_cancellations x WHERE x.receipt_id = r.id)`)
  return { todayPaise: Number(rows[0]?.today_paise ?? 0), monthPaise: Number(rows[0]?.month_paise ?? 0) }
}

/** Works the school's figures out afresh (see the header). */
export async function computeSchoolFacts(scope: SchoolScope, clock: Clock): Promise<SchoolFacts> {
  const day = await schoolDay(scope, clock)
  const now = clock.now()
  const time = day.demo ? DEMO_SCHOOL_NOW_TIME : istTime(now)
  const yearStartsOn = await yearStart(scope, day.today)

  // ── Attendance: the console's Today, read once ──
  const overview = await overviewOn(scope, day.today)
  const totals = schoolAttendance(overview.sections)
  // Only active students: someone who has left keeps their registers, but is in no list, count or alert here (the
  // "below 75%" count must be the students the list and the report show).
  const active = await activeStudentIds(scope)
  const studentYear = new Map(
    [...(await studentYearAttendance(scope, yearStartsOn, day.today))].filter(([studentId]) => active.has(studentId)),
  )
  let below = 0
  for (const y of studentYear.values()) if (isBelowThreshold(percentOf(y.score, y.days))) below += 1
  const attendance: ApiDashboardAttendance = {
    ...totals,
    absentToday: overview.absentees.length,
    threshold: ATTENDANCE_THRESHOLD,
    belowThreshold: below,
    studentsCounted: studentYear.size,
  }
  const open = await schoolOpenOn(scope, day.today)
  const registers: Required<AttentionFacts>['registers'] = {
    due: open && time >= LATE_REGISTER_AFTER,
    unmarked: overview.sections
      .filter((s) => !sectionCount(s))
      .map((s) => ({ label: s.section.label, classTeacher: s.classTeacher?.name ?? null })),
    late: overview.sections.flatMap((s) => {
      const markedAt = (s.morning ?? s.headcount)?.markedAt
      return markedAt && markedAt > LATE_REGISTER_AFTER ? [{ label: s.section.label, markedAt }] : []
    }),
  }

  // ── Staff ──
  const staff = await staffToday(scope, day.today)
  const staffYear = await staffYearAttendance(scope, yearStartsOn, day.today)

  // ── Syllabus: every plan with the figures the academics screens show ──
  const plans = await listPlans(scope, { all: true }, day.today)
  const refs = await learningRefs(scope, {
    sectionIds: plans.map((p) => p.sectionId),
    subjectIds: plans.map((p) => p.subjectId),
    teacherIds: plans.map((p) => p.teacherId),
  })
  const sectionLabel = new Map(refs.sections.map((s) => [s.id, s.label]))
  const subjectName = new Map(refs.subjects.map((s) => [s.id, s.shortName ?? s.name]))
  const teacherName = new Map(refs.teachers.map((t) => [t.id, t.name]))
  const syllabusFacts = plans.map((p) => ({
    classLabel: sectionLabel.get(p.sectionId) ?? '',
    sectionId: p.sectionId,
    subject: subjectName.get(p.subjectId) ?? '',
    teacher: teacherName.get(p.teacherId) ?? '',
    gap: p.gap,
    stale: p.stale,
  }))
  const syllabus: ApiDashboardSyllabus = {
    plans: plans.length,
    ...syllabusAverages(plans),
    behind: plans.filter((p) => p.behind).length,
    staleTeachers: new Set(plans.filter((p) => p.stale).map((p) => p.teacherId)).size,
  }

  // ── Fees: the ledger, read once, on the server's real day (money is never dated by the demo's fixed day) ──
  const feeDay = clock.todayIST()
  const year = await feeYear(scope)
  let fees: SchoolFacts['fees'] = null
  let feeFacts: AttentionFacts['fees'] | null = null
  const feeStatus = new Map<string, FeeStatus>()
  if (year) {
    const dues = await schoolDues(scope, year.id, feeDay)
    let outstandingPaise = 0
    let outstandingStudents = 0
    for (const r of dues.rows) {
      outstandingPaise += r.dues.overduePaise
      if (r.dues.overduePaise > 0) outstandingStudents += 1
      feeStatus.set(r.account.studentId, feeStatusOf(r.dues))
    }
    const { todayPaise, monthPaise } = await collected(scope, feeDay)
    fees = {
      today: feeDay,
      collectedTodayPaise: todayPaise,
      collectedThisMonthPaise: monthPaise,
      outstandingPaise,
      outstandingStudents,
    }
    feeFacts = { students: outstandingStudents, outstandingPaise, feeDue: await nextFeeDue(scope, day.today) }
  }

  return {
    today: day.today,
    time,
    yearStartsOn,
    computedAt: now,
    students: { count: active.size, sections: overview.sections.length },
    attendance,
    staff,
    syllabus,
    fees,
    alertFacts: {
      syllabus: syllabusFacts,
      lowAttendance: { count: below, threshold: ATTENDANCE_THRESHOLD },
      registers,
      fees: feeFacts,
    },
    studentYear,
    staffYear,
    feeStatus,
  }
}
