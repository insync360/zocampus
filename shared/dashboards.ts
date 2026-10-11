// Dashboards and reports on real data (Prompt 27; PRD ACA-6, CMP-5): the contract between the API and the app, and the
// pure rules both sides compute with, so a tile and the screen behind it can't disagree.
//
//   GET  /v1/dashboard/school      ApiSchoolDashboard: the whole-school tiles and the "Needs attention" alerts (the
//                                  admin dashboard and the principal's Today share them)
//   GET  /v1/dashboard/students    ApiStudentFigures: each student's attendance this year and fee status, in the
//                                  caller's scope (whole school, a teacher's sections, a parent's children)
//   GET  /v1/dashboard/staff       ApiStaffFigures: each staff member's attendance this year (whole school)
//   GET  /v1/reports/:report       the reports the viewer shows from the server (below-threshold, data-gaps)
//   GET  /v1/compliance            ApiCompliance: the filings' readiness checks from the school's own records
//   POST /v1/reports/exports       ReportExportBody → a CSV file, audited (shared/fee-reports.ts has the fee exports)
//
// Nothing here is stored: every figure is worked out from the registers, the staff days, the syllabus plans and the fee
// ledger when it is asked for. The whole-school aggregate is kept in memory per school for SCHOOL_STATS_TTL_MS (a
// dashboard is opened far more often than its figures change), and dropped at once when anyone at the school writes
// through the same server.
//
// A block the role may not see is absent from the response and named in `hidden`; the screens then say "Not shown for
// your role" and never print ₹0 or 0% for it.
import type { ApiRegisterSection, MarkStatus } from './attendance'
import type { ApiHeadcount, ApiSectionDay, StaffDayStatus } from './attendance-office'
import { BEHIND_GAP } from './learning'
import type { FeeStatus } from './types/fees'

// ── Rules ───────────────────────────────────────────────────────────────────────────────────────────────────────────

/** Below this whole percentage a student is on the "low attendance" list (the alert, the lists, the report's default). */
export const ATTENDANCE_THRESHOLD = 75
/** The levels the below-threshold report offers. */
export const ATTENDANCE_THRESHOLDS = [75, 80, 85, 90] as const
/** A morning register still open at this time (IST) is "not marked"; one submitted after it was "marked late". */
export const LATE_REGISTER_AFTER = '10:30'
/** How long a school's aggregate is kept in memory. */
export const SCHOOL_STATS_TTL_MS = 60_000
/** The most rows a report answers with (a school's students at most); `truncated` says when it stopped there. */
export const REPORT_ROW_CAP = 5_000
/** An export refuses more rows than this instead of cutting the file short. */
export const REPORT_EXPORT_MAX_ROWS = 50_000
/** Rows per page an export writes before reading the next. */
export const REPORT_EXPORT_PAGE = 500

/**
 * A day's attendance score: present and late count the day, a half day half, absent and leave nothing (the rule of
 * attendancePercent in shared/attendance-office.ts, kept as a sum so the database can add it up).
 */
export function dayScore(status: MarkStatus | StaffDayStatus): number {
  return status === 'present' || status === 'late' ? 1 : status === 'halfday' ? 0.5 : 0
}

/** Attendance as a whole percentage from a score over a number of days; null when there are no days ("—"). */
export function percentOf(score: number, days: number): number | null {
  return days > 0 ? Math.round((score / days) * 100) : null
}

/** Whether a whole percentage is under the level: a student with no register days is never "below". */
export function isBelowThreshold(pct: number | null | undefined, threshold: number = ATTENDANCE_THRESHOLD): boolean {
  return pct !== null && pct !== undefined && pct < threshold
}

/** One section's register for the day, as the dashboards count it: its morning register, else its head count. */
export interface SectionCount {
  present: number
  total: number
}

export function sectionCount(day: Pick<ApiSectionDay, 'morning' | 'headcount'>): SectionCount | null {
  if (day.morning) return { present: day.morning.counts.present, total: day.morning.counts.total }
  if (day.headcount) return { present: day.headcount.present, total: day.headcount.total }
  return null
}

export interface SchoolAttendance {
  /** Present in the registers and head counts in so far. */
  present: number
  /** The strength of those sections. */
  total: number
  /** present ÷ total (0–1); null until a register is in. */
  rate: number | null
  sections: number
  sectionsMarked: number
}

/**
 * The school's attendance for a day: present ÷ strength over the sections marked so far (the footer of the dashboard's
 * "Attendance by class" and of the attendance register report, and the "Attendance today" tile).
 */
export function schoolAttendance(days: readonly Pick<ApiSectionDay, 'morning' | 'headcount'>[]): SchoolAttendance {
  let present = 0
  let total = 0
  let marked = 0
  for (const d of days) {
    const count = sectionCount(d)
    if (!count) continue
    marked += 1
    present += count.present
    total += count.total
  }
  return { present, total, rate: total > 0 ? present / total : null, sections: days.length, sectionsMarked: marked }
}

/** Staff counted as in school for the day: present, late or a half day. */
export function staffIsPresent(status: StaffDayStatus): boolean {
  return status === 'present' || status === 'late' || status === 'halfday'
}

/** A fee account's status from what it owes today: overdue when anything is past its due date, due when anything is owed. */
export function feeStatusOf(dues: { overduePaise: number; duePaise: number }): FeeStatus {
  return dues.overduePaise > 0 ? 'overdue' : dues.duePaise > 0 ? 'due' : 'paid'
}

/** The plans' average actual and expected progress (whole %), as the Syllabus tile and the pacing report's footer. */
export function syllabusAverages(plans: readonly { actualPct: number; expectedPct: number }[]): {
  actualPct: number | null
  expectedPct: number | null
} {
  if (!plans.length) return { actualPct: null, expectedPct: null }
  const avg = (k: 'actualPct' | 'expectedPct') => Math.round(plans.reduce((s, p) => s + p[k], 0) / plans.length)
  return { actualPct: avg('actualPct'), expectedPct: avg('expectedPct') }
}

// ── "Needs attention" ───────────────────────────────────────────────────────────────────────────────────────────────

export const ATTENTION_KINDS = [
  'syllabus-behind',
  'low-attendance',
  'stale-progress',
  'fees-pending',
  'unmarked-registers',
] as const
export type AttentionKind = (typeof ATTENTION_KINDS)[number]
export type AttentionStatus = 'bad' | 'warn' | 'neutral'

interface AlertBase<K extends AttentionKind> {
  kind: K
  status: AttentionStatus
  /** The number the alert leads with (classes, students, teachers, registers). */
  count: number
}

/** Classes more than BEHIND_GAP points behind their syllabus plan. */
export interface SyllabusBehindAlert extends AlertBase<'syllabus-behind'> {
  /** The class-subjects behind, largest gap first. */
  items: { classLabel: string; subject: string; gap: number }[]
}
/** Students below the attendance threshold this year. */
export interface LowAttendanceAlert extends AlertBase<'low-attendance'> {
  threshold: number
}
/** Teachers with a plan not updated this week. */
export interface StaleProgressAlert extends AlertBase<'stale-progress'> {
  teachers: string[]
}
/** Students with fees past the due date. */
export interface FeesPendingAlert extends AlertBase<'fees-pending'> {
  outstandingPaise: number
  /** The next fee due date on the school calendar, if one is coming. */
  feeDue: { title: string; date: string } | null
}
/** Morning registers still open after LATE_REGISTER_AFTER, and those submitted after it. */
export interface UnmarkedRegistersAlert extends AlertBase<'unmarked-registers'> {
  unmarked: { label: string; classTeacher: string | null }[]
  late: { label: string; markedAt: string }[]
}

export type ApiAttentionAlert =
  SyllabusBehindAlert | LowAttendanceAlert | StaleProgressAlert | FeesPendingAlert | UnmarkedRegistersAlert

/** What the alerts are built from. A part the role may not see (or that doesn't apply) is left undefined. */
export interface AttentionFacts {
  syllabus?: { classLabel: string; sectionId: string; subject: string; teacher: string; gap: number; stale: boolean }[]
  lowAttendance?: { count: number; threshold: number }
  fees?: { students: number; outstandingPaise: number; feeDue: { title: string; date: string } | null }
  registers?: {
    /** False before LATE_REGISTER_AFTER or on a day the school is closed: nothing is "not marked" yet. */
    due: boolean
    unmarked: { label: string; classTeacher: string | null }[]
    late: { label: string; markedAt: string }[]
  }
}

/**
 * The school-wide "Needs attention" list, in its fixed order. An alert with nothing to report is left out, so an
 * empty list means nothing needs attention (or nothing the role may see does).
 */
export function buildAttentionAlerts(facts: AttentionFacts): ApiAttentionAlert[] {
  const alerts: ApiAttentionAlert[] = []
  if (facts.syllabus) {
    const behind = facts.syllabus.filter((p) => p.gap > BEHIND_GAP).sort((a, b) => b.gap - a.gap)
    const classes = new Set(behind.map((p) => p.sectionId)).size
    if (classes) {
      alerts.push({
        kind: 'syllabus-behind',
        status: 'bad',
        count: classes,
        items: behind.map((p) => ({ classLabel: p.classLabel, subject: p.subject, gap: p.gap })),
      })
    }
  }
  if (facts.lowAttendance && facts.lowAttendance.count > 0) {
    alerts.push({
      kind: 'low-attendance',
      status: 'warn',
      count: facts.lowAttendance.count,
      threshold: facts.lowAttendance.threshold,
    })
  }
  if (facts.syllabus) {
    const teachers = [...new Set(facts.syllabus.filter((p) => p.stale).map((p) => p.teacher))]
    if (teachers.length) alerts.push({ kind: 'stale-progress', status: 'warn', count: teachers.length, teachers })
  }
  if (facts.fees && facts.fees.students > 0) {
    alerts.push({
      kind: 'fees-pending',
      status: 'warn',
      count: facts.fees.students,
      outstandingPaise: facts.fees.outstandingPaise,
      feeDue: facts.fees.feeDue,
    })
  }
  if (facts.registers?.due && facts.registers.unmarked.length > 0) {
    alerts.push({
      kind: 'unmarked-registers',
      status: 'neutral',
      count: facts.registers.unmarked.length,
      unmarked: facts.registers.unmarked,
      late: facts.registers.late,
    })
  }
  return alerts
}

// ── Contract: the school dashboard ──────────────────────────────────────────────────────────────────────────────────

export const DASHBOARD_BLOCKS = ['students', 'attendance', 'staff', 'syllabus', 'fees'] as const
export type DashboardBlock = (typeof DASHBOARD_BLOCKS)[number]

export interface ApiDashboardStudents {
  /** Students enrolled this year (active). */
  count: number
  /** This year's sections. */
  sections: number
}

export interface ApiDashboardAttendance extends SchoolAttendance {
  /** Students absent today in the daily view (their latest register). */
  absentToday: number
  threshold: number
  /** Students below the threshold this year (of those with a register day). */
  belowThreshold: number
  /** Students with at least one register day this year. */
  studentsCounted: number
}

export interface ApiDashboardStaff {
  /** Staff in school today: present, late or a half day. */
  present: number
  /** Staff on the rolls today. */
  total: number
  /** Teaching staff on the rolls. */
  teaching: number
  onLeave: number
  /** Staff with a day recorded today (a check-in, a device record or the office's entry). */
  recorded: number
  /** present ÷ total (0–1); null until anyone's day is recorded (the tile prints "—", never 0%). */
  rate: number | null
}

export interface ApiDashboardSyllabus {
  plans: number
  /** The plans' average progress; null when there are no plans. */
  actualPct: number | null
  expectedPct: number | null
  /** Class-subjects more than BEHIND_GAP points behind. */
  behind: number
  /** Teachers with a plan not updated this week. */
  staleTeachers: number
}

export interface ApiDashboardFees {
  /** The server's IST date: money is always dated by it (for the demo school too). */
  today: string
  collectedTodayPaise: number
  collectedThisMonthPaise: number
  /** With the fee_dues field rule only. */
  outstandingPaise?: number
  outstandingStudents?: number
}

/** GET /v1/dashboard/school */
export interface ApiSchoolDashboard {
  /** The school's day the attendance, staff and syllabus figures are for: the IST date (the demo school: its fixed day). */
  today: string
  /** The school's clock when the figures were worked out, IST "HH:MM" (the demo school: its fixed time). */
  time: string
  /** When they were worked out (ISO); at most SCHOOL_STATS_TTL_MS old. */
  computedAt: string
  /** Blocks this role may not see (the school's permission table), each absent below. */
  hidden: DashboardBlock[]
  students?: ApiDashboardStudents
  attendance?: ApiDashboardAttendance
  staff?: ApiDashboardStaff
  syllabus?: ApiDashboardSyllabus
  /** Absent too when the school has no fee year yet. */
  fees?: ApiDashboardFees
  /** Only the alerts whose module the role may see. */
  alerts: ApiAttentionAlert[]
}

// ── Contract: per-person figures ────────────────────────────────────────────────────────────────────────────────────

export interface ApiStudentFigure {
  studentId: string
  admissionNo: string
  /** Whole % this year in the daily view; null when the student has no register day. With Attendance view only. */
  attendancePct?: number | null
  /** Register days this year. */
  attendanceDays?: number
  /** With Finance view and the fee_dues rule only; null when the student has no fee account this year. */
  feeStatus?: FeeStatus | null
}

/** GET /v1/dashboard/students */
export interface ApiStudentFigures {
  today: string
  /** The first day counted (the academic year's start). */
  from: string
  threshold: number
  /** Whether the role may see each figure (false: the property is absent on every row). */
  shows: { attendance: boolean; feeStatus: boolean }
  students: ApiStudentFigure[]
}

export interface ApiStaffFigure {
  staffId: string
  employeeId: string
  /** Whole % of the days recorded this year; null when none are. */
  attendancePct: number | null
  days: number
}

/** GET /v1/dashboard/staff */
export interface ApiStaffFigures {
  today: string
  from: string
  staff: ApiStaffFigure[]
}

// ── Contract: reports ───────────────────────────────────────────────────────────────────────────────────────────────

/** The reports of the library, and where each stands for a real school. */
export const REPORT_IDS = [
  'attendance-register',
  'below-threshold',
  'fee-collection',
  'outstanding-by-class',
  'concession-register',
  'defaulters',
  'payroll-register',
  'syllabus-pacing',
  'exam-analysis',
  'admissions-funnel',
  'transport-roster',
  'library-overdue',
  'data-gaps',
] as const
export type ReportId = (typeof REPORT_IDS)[number]

/**
 * 'live': on real data. 'pending': its module isn't on School OS yet (the prompt that brings it is named). 'v1.1': a
 * module that arrives after launch; real schools see "Coming in v1.1". The demo school keeps every report.
 */
export type ReportAvailability = { state: 'live' } | { state: 'pending'; reason: string } | { state: 'v1.1' }

export const REPORT_AVAILABILITY: Record<ReportId, ReportAvailability> = {
  'attendance-register': { state: 'live' },
  'below-threshold': { state: 'live' },
  'fee-collection': { state: 'live' },
  'outstanding-by-class': { state: 'live' },
  'concession-register': { state: 'live' },
  defaulters: { state: 'live' },
  // Prompt 29: the same rows as HR → Payroll run, from the payroll API.
  'payroll-register': { state: 'live' },
  'syllabus-pacing': { state: 'live' },
  // Prompt 26: the analysis is worked out from the published exam's frozen report cards.
  'exam-analysis': { state: 'live' },
  'admissions-funnel': { state: 'v1.1' },
  'transport-roster': { state: 'v1.1' },
  'library-overdue': { state: 'v1.1' },
  'data-gaps': { state: 'live' },
}

export interface ApiReportStudent {
  id: string
  admissionNo: string
  name: string
  /** "10-A"; null when the student has no section this year. */
  sectionLabel: string | null
  sectionId: string | null
  className: string | null
  rollNo: number | null
  /** The first guardian; the phone only with the guardian_phones field rule. */
  guardianName: string | null
  guardianPhone?: string | null
}

export interface ApiBelowThresholdRow extends ApiReportStudent {
  attendancePct: number
  days: number
}

/** GET /v1/reports/below-threshold?threshold=&sectionId= */
export interface ApiBelowThresholdReport {
  today: string
  from: string
  threshold: number
  /** Lowest first. */
  rows: ApiBelowThresholdRow[]
  /** Students with a register day this year (the report covers these), and the lowest percentage among them. */
  studentsCounted: number
  lowestPct: number | null
  truncated: boolean
}

/** GET /v1/reports/data-gaps?className=: students with a field UDISE+ or the board needs still blank. */
export interface ApiDataGapsReport {
  rows: ApiReportStudent[]
  /** Students checked (enrolled this year). */
  students: number
  truncated: boolean
}

/** The reports the server writes as a file (the fee reports go through POST /v1/fees/exports). */
export const REPORT_EXPORTS = ['attendance-register', 'below-threshold', 'syllabus-pacing', 'data-gaps'] as const
export type ReportExport = (typeof REPORT_EXPORTS)[number]

/** POST /v1/reports/exports: the report as the viewer shows it, with the viewer's filters. */
export interface ReportExportBody {
  report: ReportExport
  /** attendance-register, syllabus-pacing, data-gaps: one class ("7"). */
  className?: string
  /** attendance-register: only marked or unmarked sections. */
  status?: 'marked' | 'unmarked'
  /** below-threshold: the level (default ATTENDANCE_THRESHOLD) and one section. */
  threshold?: number
  sectionId?: string
  /** syllabus-pacing: only plans more than BEHIND_GAP points behind. */
  behind?: boolean
}

/** "attendance-register-2026-10-11.csv" */
export function reportFileName(report: ReportExport, today: string): string {
  return `${report}-${today}.csv`
}

/** The attendance register report's rows: one per section, as the dashboard's "Attendance by class". */
export interface AttendanceRegisterRow {
  section: ApiRegisterSection
  classTeacher: string | null
  present: number | null
  total: number
  markedAt: string | null
  markedBy: string | null
}

export function attendanceRegisterRow(day: ApiSectionDay): AttendanceRegisterRow {
  const count = sectionCount(day)
  const marked: Pick<ApiHeadcount, 'markedAt'> | null = day.morning ?? day.headcount
  return {
    section: day.section,
    classTeacher: day.classTeacher?.name ?? null,
    present: count ? count.present : null,
    total: count ? count.total : day.enrolled,
    markedAt: marked?.markedAt ?? null,
    markedBy: day.morning?.markedBy.name ?? day.headcount?.recordedBy.name ?? null,
  }
}

// ── Contract: compliance (CMP-5) ────────────────────────────────────────────────────────────────────────────────────

export const COMPLIANCE_FILINGS = ['udise', 'cbse-loc', 'rte', 'payroll-filings', 'fee-return', 'inspection'] as const
export type ComplianceFiling = (typeof COMPLIANCE_FILINGS)[number]
export type ComplianceStatus = 'complete' | 'attention' | 'missing'

/** Where a check's "Fix" button goes; the app maps it to its own route and label. */
export type ComplianceFix =
  'data-gaps' | 'data-gaps-top-class' | 'attendance-unmarked' | 'fee-structure' | 'students' | 'payroll' | 'statutory'

/**
 * One readiness check, worked out from the school's own records. The console is English, so the wording is the
 * server's. A check about something School OS doesn't hold yet says so (status `attention`) rather than passing.
 */
export interface ApiComplianceCheck {
  /** Unique within its filing. */
  id: string
  filing: ComplianceFiling
  status: ComplianceStatus
  label: string
  detail: string
  fix?: ComplianceFix
}

/** GET /v1/compliance */
export interface ApiCompliance {
  /** The school's day the checks were worked out for. */
  today: string
  /** The current academic year's label ("2026-27"); null before one is set up. */
  yearLabel: string | null
  checks: ApiComplianceCheck[]
}
