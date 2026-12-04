// Single source of mock data. Import from '@/mock'; never hard-code numbers in a screen.
//
// Static fixtures (school, sections, staff, timetable…) are exported directly.
// Data that screens can change (students, attendance, homework, syllabus, exams, marks, leave, enquiries,
// announcements, payments, fee accounts) lives in the zustand store; read it through the selectors below.
// A screen that shows live data should call useLiveData() from '@/store' so it re-renders on writes.
import { useDataStore } from '@/store/data'
import { usePeopleCache } from '@/store/peopleCache'
import { useThreadsCache } from '@/store/threadsCache'
import { ptmSlotTimes, responsePill } from '@shared/threads'
import { useSession } from '@/store/session'
import { isApiSource } from '@/data/source'
import { DEMO_SCHOOL } from '@/data/people/bridge'
import {
  cachedChildren,
  cachedGuardian,
  cachedLastNoteDates,
  cachedScopedSectionIds,
  cachedSection,
  cachedStaff,
  cachedStaffList,
  cachedStaffProfile,
  cachedStudent,
  cachedStudents,
  childrenLoaded,
  rosterLoaded,
  staffLoaded,
  studentsLoaded,
} from '@/data/people/read'
import {
  cachedApprovedLeave,
  cachedCorrections,
  cachedPending,
  cachedPeriodRegister,
  cachedRegisterRecords,
  cachedRegisterRoster,
  cachedRegisterSummaries,
  marksKnown,
  rangeLoaded,
  registerKnown,
  type PeriodRegisterView,
} from '@/data/attendance/read'
import { attendanceToday, schoolNowTime } from '@/data/attendance/today'
import { cachedAlerts, cachedSchoolFigures, ready, schoolDashboardLoaded, studentFiguresLoaded, type SchoolFigures } from '@/data/dashboards/read'
import type { ApiAttentionAlert } from '@shared/dashboards'
import type { BellPeriod } from './types'
import {
  cachedEventMeta,
  cachedEvents,
  cachedHolidays,
  cachedInbox,
  cachedInboxItem,
  cachedRecipients,
  cachedScheduled,
  cachedSent,
  cachedStats,
  cachedTemplates,
  commsLoaded,
} from '@/data/comms/read'
import { apiIdOf as peopleApiIdOf } from '@/data/people/read'
import {
  cachedChildDone,
  cachedHomeworkEntry,
  cachedLearningToday,
  cachedPlanMeta,
  cachedPlans,
  cachedSectionHomework,
  cachedWeekStart,
  homeworkSectionLoaded,
  plansLoaded,
} from '@/data/learning/read'
import { BEHIND_GAP, isStale, syllabusProgress, weekStartOf } from '@shared/learning'
import { isApprovedPaper, paperStage } from '@shared/exams'
import {
  cachedAnalysis,
  cachedCard,
  cachedScores,
  cachedSectionCards,
  cachedStudentResults,
  examOfCard,
  reportCardViewOf,
  resultViewOf,
  studentOfCard,
  type ExamResultView,
  type ReportCardView,
} from '@/data/exams/results-read'
import {
  cachedExam,
  cachedExamMeta,
  cachedExamSection,
  cachedExamSubject,
  cachedExams,
  cachedPaper,
  cachedPaperMarks,
  cachedPapersOf,
} from '@/data/exams/read'
import type { ModerationEntry, PaperEntry } from '@/store/examsCache'
import {
  cachedAway,
  cachedBalancesOf, hrBalancesKnown,
  cachedClaims,
  cachedClaimsOf,
  cachedHrHolidays,
  cachedHrStaff,
  cachedHrStaffList,
  cachedLeaveRequests,
  cachedLeaveRequestsOf,
  cachedLeaveTypes,
  cachedWorkingDays,
  previewLeaveDays,
} from '@/data/hr/read'
// Prompt 29: payroll runs, salary structures and payslips from the API.
import {
  asCachedRow,
  cachedAssignment,
  cachedAssignmentCount,
  cachedBank,
  cachedNextEffective,
  cachedOpenMonth,
  cachedPayrollRows,
  cachedPayrollRun,
  cachedPayrollRuns,
  cachedPayslip,
  cachedPayslipsOf,
  cachedSalary,
  cachedSalaryPreview,
  cachedTemplates as cachedSalaryTemplates,
} from '@/data/payroll/read'
import { salaryFromTemplate } from './data/staffRecords'
import type { SalaryTemplate } from './types'
import { policyFrom } from '@/data/hr/normalize'
import type { HrStaffRef } from '@/store/hrCache'
import {
  cachedCorrections as cachedOfficeCorrections,
  cachedDailyAttendance,
  cachedDailyRecord,
  cachedLeaveOf,
  cachedMonthRoster,
  cachedOverview,
  cachedStaffDay,
  cachedStaffDays,
  daysKnown,
  staffDayKnown,
  staffDaysKnown,
} from '@/data/attendance/office-read'
import {
  cachedBells,
  cachedFreeTeachers,
  cachedTimetableSection,
  cachedTimetableSections,
  cachedTimetableSubject,
  cachedTimetableSubjects,
  cachedTimetableTeacher,
  cachedTimetableTeachers,
  cachedTimetableView,
  EMPTY_TIMETABLE,
  schoolTimetableLoaded,
  staffFromTimetable,
  timetableLoaded,
  timetableTodayIso,
  type TimetableView,
} from '@/data/timetable/read'
import { TODAY, TODAY_ISO, NOW_TIME, bellSchedule, calendarEvents, holidayNames, lunchBreak, sections, subjects, routes } from './data/school'
import { progressReports, reportRemarks } from './data/academics'
import { staff, TEACHING } from './data/staff'
import { feeAccounts as fixtureFeeAccounts, guardians, payments as fixturePayments } from './data/students'
import { ENQUIRY_STAGES, MESSAGING_HOURS, PTM, ptmTakenSlots } from './data/comms'
import { addDays } from './data/util'
import type {
  Announcement,
  AttendanceCorrection,
  AttendanceRecord,
  CalendarEvent,
  Enquiry,
  EnquiryStage,
  Exam,
  Guardian,
  Homework,
  Mark,
  MessageThread,
  ParentQuery,
  ProgressReport,
  DailyCollection,
  ReportRemark,
  SchoolSection,
  SchoolStats,
  Student,
  StudentLeaveRequest,
  SyllabusPlan,
  TimetableSlot,
} from './types'
import type { ModuleKey } from '@/lib/design'
import { formatDate, formatINR, formatTime, parseISODate } from '@/lib/format'

export * from './types'
export { school, academicYears, TODAY, TODAY_ISO, NOW_TIME, schoolStats, sections, subjects, bellSchedule, lunchBreak, routes, calendarEvents, feeStructures } from './data/school'
export { staff, staffAttendance, payslips, TEACHING } from './data/staff'
export { guardians, HISTORY_DAYS, ABSENT_STREAK_IDS, attendancePctOf } from './data/students'
export { timetableSlots } from './data/timetable'
export { ENQUIRY_STAGES, MESSAGING_HOURS, PTM, galleryAlbums } from './data/comms'
export { progressReports } from './data/academics'
export * from './styleguide'
// Parallel tracks: each track adds imports, re-exports and selectors only inside its own regions.
// #region track-staff imports and exports
import { homeworkSeenBy } from './data/staffClass'
import { buildMarksImportRows, examPublishedOn } from './data/staffMarks'
import { sum, toISO } from './data/util'
import type { ClassSubject, LeaveRequest, MarkSubmission, MarksImportRow, PaperCell, PaperStatus, PayslipView, ReimbursementClaim, StudentRemark, Subject } from './types'
import { attendancePctOf } from './data/students'
import { payslips as staffPayslips } from './data/staff'
import { LEAVE_ENTITLEMENT, LEAVE_TYPE_NAME, PAYSLIP_PAID_ON } from './data/staffMe'
export { DEMO_HOMEWORK_ATTACHMENT } from './data/staffClass'
export { MARKS_IMPORT_FILE } from './data/staffMarks'
export { DEMO_RECEIPT_FILE, LEAVE_ENTITLEMENT, LEAVE_TYPE_NAME } from './data/staffMe'
export { ASK_AI_SUGGESTIONS, expensesThisMonth } from './data/principal'
import { coScholasticGrades, CO_SCHOLASTIC_AREAS, termRemarks } from './data/reportCards'
export { CO_SCHOLASTIC_AREAS, CO_SCHOLASTIC_SCALE, TERMS } from './data/reportCards'
import { COMM_TEMPLATES, ptmTakenBy, QUERY_TEAM } from './data/communication'
import type { ConsolePtm, MessageTemplate, ScheduledCircular } from './types'
export { COMPOSE_VARIABLES, MESSAGE_RATES, QUERY_TEAM } from './data/communication'
// #endregion track-staff imports and exports
// #region track-console imports and exports
import { feeCollections, schoolSections, STUDENTS_BELOW_75, syllabusSnapshots } from './data/console'
import { schoolStats as consoleStats } from './data/school'
import type { StatusKey as ConsoleStatusKey } from '@/lib/design'
import { formatINRShort as consoleINRShort } from '@/lib/format'
export { schoolSections, syllabusSnapshots, feeCollections, admissionsThisWeek, STUDENTS_BELOW_75, SETUP_STEPS, UNMARKED_SECTION_IDS } from './data/console'
import { blankHealth, CERTIFICATE_TYPES, certificateSerial } from './data/studentRecords'
import { PAYMENT_MODE_LABEL as consoleModeLabel } from '@/lib/fees'
import type { CertificateType, StudentHealth, StudentNote } from './types'
export {
  ADMISSION_CLASSES,
  CERTIFICATE_TYPES,
  DOCUMENT_TYPES,
  HEALTH_TERMS,
  IMPORT_COLUMNS,
  IMPORT_FIELDS,
  IMPORT_FILE,
  INCIDENT_CATEGORIES,
  NOTE_CATEGORIES,
  guardianHasApp,
  importSample,
  incidentCategory,
  validateImportRow,
} from './data/studentRecords'
import type { Staff as ConsoleStaff, StaffAttendance as ConsoleStaffAttendance, StaffAttendanceEntry } from './types'
import { staffAttendance as consoleStaffDays } from './data/staff'
export { DEPARTMENTS, PERIOD_NORM, STAFF_DOCUMENT_TYPES, salaryFromTemplate } from './data/staffRecords'
export { APP_CHECKIN_STAFF } from './data/attendanceConsole'
import type { AttendanceStatus as ConsoleAttendanceStatus } from './types'
import type { Substitution as ConsoleSubstitution } from './types'
import { weeklyPlanFor } from './data/timetableConsole'
export { ONCE_A_DAY_SUBJECTS, SUBJECT_ROOMS, weeklyPlanFor } from './data/timetableConsole'
// #endregion track-console imports and exports
// #region track-ops imports and exports
import { AY_START, CONCESSION_APPROVERS, oneTimeFees as opsOneTimeFees, previousYearHeads as opsPreviousYearHeads } from './data/fees'
import { cachedDraftPlan, cachedFeeSetupView, EMPTY_FEE_SETUP, type FeeSetupView, type RouteFeeRow } from '@/data/fees/read'
import {
  cachedCollections,
  cachedDayClosing,
  cachedDayClosings,
  cachedDayEnd,
  cachedFeeAccount,
  cachedAccountActivity,
  cachedFeeLedger,
  cachedPayments,
  cachedReceiptPayment,
  feeAccountLoaded,
  type AccountActivity,
} from '@/data/fees/counter-read'
import {
  cachedConcessionRegister,
  cachedConcessionRequests,
  cachedConcessionRules,
  concessionsLoaded,
} from '@/data/fees/concessions'
import {
  cachedFeeFiguresState,
  type FeeFiguresState,
  cachedCheques,
  cachedCollectionByClass,
  cachedCollectionByHead,
  cachedCollectionByMode,
  cachedCollectionSeries,
  cachedDailyCollections,
  cachedDefaulters,
  cachedOutstandingByClass,
  cachedSchoolFeeStats,
  chequesLoaded,
  collectionsLoaded,
  defaultersLoaded,
  feeSummaryLoaded,
  outstandingLoaded,
} from '@/data/fees/reports-read'
import type { LineItem as FeeLineItem, OneTimeFee } from './types'
import { academicYears as opsAcademicYears, feeStructures as opsFeeStructures, school as opsSchool } from './data/school'
import { admissionsArchive, ENQUIRY_EXTRAS, RTE_FILLED, SEATS_PER_SECTION, WAITLIST } from './data/admissions'
import { ATTENDANCE_NOT_LOCKED, ESI_WAGE_LIMIT, FORM16 as opsForm16, LEAVE_POLICIES as opsLeavePolicies, OTHER_DEDUCTIONS, PT_MONTHLY, STAFF_BANK } from './data/hr'
import { AUDITED_ACCOUNTS, FEE_INCREASE_CAP, RTE_INCOME_CERTIFICATES_PENDING, RTE_REIMBURSEMENT_PER_CHILD, SCHOOL_CODES, UDISE_PROFILE_UPDATED } from './data/compliance'
import { schoolStats as opsSchoolStats } from './data/school'
import { formatMonthYear as opsFormatMonthYear, formatNumber as opsFormatNumber } from '@/lib/format'
import type { ComplianceCheck, ComplianceReportId, ReportSchedule } from './types'
export { AUDITED_ACCOUNTS, COMPLIANCE_DUE, RTE_REIMBURSEMENT_PER_CHILD, SCHOOL_CODES } from './data/compliance'
import { staffAttendance as staffAttendanceFixture } from './data/staff'
import type {
  ChequeEntry,
  ConcessionRequest,
  ConcessionRule,
  DayClosing,
  EnquirySource,
  FeeAccount,
  FeeReminder,
  Holiday,
  LeavePolicy,
  LeaveType,
  // LeaveRequest is imported in the track-staff region above.
  Payment,
  PaymentMode,
  PayrollRow,
  PayrollRun,
  Payslip,
  SalaryAssignment,
  Staff,
} from './types'
import { instalmentRemaining } from '@/lib/fees'
import { FINE_PER_DAY, LIBRARY_BOOKS } from './data/library'
import { VEHICLES } from './data/transport'
import type { BusVehicle, EarlyExitPass, LibraryBook, LibraryLoan, PickupPerson, TransportAlertSettings, VisitorEntry } from './types'
export { AY_START, REMINDER_COST, SCHOOL_BANK, concessionAmount, oneTimeFees, previousYearHeads } from './data/fees'
export { COUNSELLOR_IDS, ENQUIRY_DOCUMENTS, LOST_REASONS, SEASON_START, SEATS_PER_SECTION } from './data/admissions'
export { ESI_WAGE_LIMIT, FORM16, LEAVE_POLICIES, PT_MONTHLY, STAFF_BANK } from './data/hr'
export { TRANSPORT_ALERT_LOG, VEHICLES } from './data/transport'
export { FINE_PER_DAY, LOAN_DAYS, STAFF_LOAN_DAYS } from './data/library'
import { APP_ROLE_PERMISSION, DLT_TEMPLATES as opsDltTemplates, emailFor as opsEmailFor } from './data/settings'
import type { AuditEntry, LoginRole, UserLogin } from './types'
export {
  BACKUPS,
  BIOMETRIC_DEVICES,
  BOARDS,
  CBSE_PRESETS,
  DLT_TEMPLATES,
  DPDP_CONSENT,
  FIELD_PERMISSION_LABEL,
  INTEGRATION_NAME,
  LANGUAGE_OPTIONS,
  LOGIN_ROLE_LABEL,
  PERMISSION_LEVELS,
  PERMISSION_ROLES,
  PERMISSION_ROLE_LABEL,
  RETENTION_LABEL,
  RETENTION_OPTIONS,
  emailFor,
} from './data/settings'
// #endregion track-ops imports and exports

const live = () => useDataStore.getState()

// Prompt 9: in a real (API) session the people selectors below read the client cache that the screens' loaders fill
// (src/data/people, docs/backend/ui-migration-pattern.md); a dev-switcher session reads the mock store as before.
const api = isApiSource
/**
 * In an API session, whether people the cache hasn't loaded may come from the mock: only for the demo school, whose
 * database is the mock (screens still on the mock keep working). Any other school sees only what the API returned.
 */
const demoFallback = () => useSession.getState().school?.subdomain === DEMO_SCHOOL
/** A signed-in session at a real (non-demo) school: nothing from the mock may show there, loaded or not. */
const realSchool = () => api() && !demoFallback()

/**
 * Exams (Prompts 25 and 26): in an API session exams, marks and results come from the API only, for the demo school
 * too (its exams are seeded and its screens load them); a session that hasn't loaded them has none, never the mock's.
 */
const examsFromApi = () => api()
/** An exam by id: the cache's in an API session, else the mock's. */
const findExam = (examId: string): Exam | undefined => (api() ? cachedExam(examId) : live().exams.find((e) => e.id === examId))
/** An exam by id (a published exam named only by a student's results included). */
export const getExam = findExam
/**
 * A paper's submission as the teacher's screen shows it: submitted and waiting, or approved (by the exam cell or the
 * principal) once someone has. A draft (never submitted, or sent back) has none.
 */
const submissionOf = (p: PaperEntry): MarkSubmission | undefined => {
  const base = { examId: p.examId, sectionId: p.sectionId, subjectId: p.subjectId, by: p.submittedBy ?? '', at: p.submittedAt ?? '' }
  if (p.status === 'submitted') return base
  if (!isApprovedPaper(p.status)) return undefined
  return { ...base, status: 'approved', ...(p.decidedBy ? { decidedBy: p.decidedBy } : {}), ...(p.decidedByRole ? { decidedByRole: p.decidedByRole } : {}) }
}

/**
 * The timetable the selectors read (Prompt 12): the mock store in a dev-switcher session; in an API session the
 * timetable cache once a load has answered; before that the mock for the demo school only, and nothing at all for any
 * other school (never the demo's timetable).
 */
function tt(): TimetableView {
  if (!api()) return live()
  if (timetableLoaded()) return cachedTimetableView()
  return demoFallback() ? live() : EMPTY_TIMETABLE
}

// ── Lookups ───────────────────────────────────────────────────────────────────
export const fullName = (s: Pick<Student, 'firstName' | 'lastName'>) => `${s.firstName} ${s.lastName}`
export const getSection = (id: string) =>
  (api() ? (cachedSection(id) ?? cachedTimetableSection(id) ?? cachedExamSection(id)) : undefined) ?? sections.find((s) => s.id === id)
/** "sec-10a" → "10-A" */
export const sectionLabel = (id: string) => {
  const s = getSection(id) ?? schoolSections.find((x) => x.id === id)
  return s ? `${s.className}-${s.sectionName}` : id
}
export const getSubject = (id: string) =>
  (api() ? (cachedTimetableSubject(id) ?? cachedExamSubject(id)) : undefined) ?? subjects.find((s) => s.id === id) ?? live().extraSubjects.find((s) => s.id === id)
/** Fixture staff, then staff added in the console this session. */
export const getStaff = (id: string) => {
  if (api()) {
    const cached = cachedStaff(id)
    if (cached) return cached
    // A real school's teachers the people cache doesn't hold (a teacher can't list the staff): the timetable's names.
    if (!demoFallback()) {
      const named = cachedTimetableTeacher(id)
      if (named) return staffFromTimetable(named)
      // Prompt 28: someone HR's lists named (a leave request, a claim) whom the people cache doesn't hold.
      const hr = cachedHrStaff(id)
      return hr ? staffFromHr(hr) : undefined
    }
  }
  return staff.find((s) => s.id === id) ?? live().extraStaff.find((s) => s.id === id)
}
/** A staff member as HR's responses name them: who they are, nothing the people module owns. */
function staffFromHr(ref: HrStaffRef): ConsoleStaff {
  return {
    id: ref.id,
    employeeId: ref.employeeId,
    name: ref.name,
    type: 'teaching',
    department: ref.department,
    designation: ref.designation,
    joiningDate: '',
    subjectIds: [],
    sectionIds: [],
    attendancePct: 0,
    leaveBalance: { CL: 0, SL: 0, EL: 0 },
    salary: { basic: 0, allowances: [], deductions: [] },
  }
}
/**
 * Staff leave requests and claims (Prompt 28): the HR cache in an API session, the demo school included (its leave
 * and claims are seeded on the server, so the mock's are never read there); the mock store in a dev-switcher session.
 */
const staffLeave = (): LeaveRequest[] => (api() ? cachedLeaveRequests() : live().leaveRequests)
const staffClaims = (): ReimbursementClaim[] => (api() ? cachedClaims() : live().claims)
/** The day leave and claims are dated by: the demo's fixed day, or a real school's IST day (attendanceToday). */
export const hrToday = (): string => (api() ? attendanceToday() : TODAY_ISO)
/**
 * Fixture guardians, then guardians created when an enquiry is admitted (store), then guardians added in the
 * students console (Add student, import). Edits made in the console are applied on top.
 */
export const getGuardian = (id: string) => {
  const cached = api() ? cachedGuardian(id) : undefined
  if (cached || (api() && !demoFallback())) return cached
  const g = guardians.find((x) => x.id === id) ?? live().admittedGuardians.find((x) => x.id === id) ?? live().extraGuardians.find((x) => x.id === id)
  const edit = live().guardianEdits[id]
  return g && edit ? { ...g, ...edit } : g
}
export const getRoute = (id: string) => routes.find((r) => r.id === id)

// ── Selectors ─────────────────────────────────────────────────────────────────
export function getStudent(id: string): Student | undefined {
  if (api()) {
    const cached = cachedStudent(id)
    // Once the whole list in scope is loaded, a student it doesn't have isn't there; before that, screens still on the
    // mock keep finding the demo's students.
    if (cached || studentsLoaded() || !demoFallback()) return cached
  }
  return live().students.find((s) => s.id === id)
}

/** Every student on ZoCampus (the students list). */
export function getAllStudents(): Student[] {
  return api() && (studentsLoaded() || !demoFallback()) ? cachedStudents() : live().students
}

/** Students added in the console this session, newest first ("New" pill). */
export function getNewStudentIds(): string[] {
  return api() ? usePeopleCache.getState().newStudentIds : live().newStudentIds
}

export function getStudentsBySection(sectionId: string): Student[] {
  const pool = api() && (rosterLoaded(sectionId) || !demoFallback()) ? cachedStudents() : live().students
  return pool.filter((s) => s.sectionId === sectionId).sort((a, b) => a.rollNo - b.rollNo)
}

/** The signed-in person's sections from the API (a teacher's own), or null in a mock session or before they load. */
export function getScopedSectionIds(): string[] | null {
  return api() ? cachedScopedSectionIds() : null
}

export function getGuardiansOf(studentId: string): Guardian[] {
  const student = getStudent(studentId)
  return (student?.guardianIds ?? []).map(getGuardian).filter((g): g is Guardian => Boolean(g))
}

export function getChildrenOf(guardianId: string): Student[] {
  if (api() && (childrenLoaded() || !demoFallback())) {
    // The parent's own session: the API's list of their children (linked by their phone, AUTH-2).
    if (guardianId === useSession.getState().currentUser?.id) return cachedChildren()
    return cachedStudents().filter((s) => s.guardianIds.includes(guardianId))
  }
  return live().students.filter((s) => s.guardianIds.includes(guardianId))
}

/** A teacher's periods on a date (Monday–Saturday), in period order. */
export function getTodayPeriods(teacherId: string, date: Date = TODAY): TimetableSlot[] {
  const day = date.getDay()
  if (day === 0) return []
  // The timetable lives in the store (Timetable builder) or, in an API session, the timetable cache; a substitute takes
  // the period of a teacher who is away that day.
  return withSubstitutions(tt().timetable.filter((t) => t.day === day), date)
    .filter((t) => t.teacherId === teacherId)
    .sort((a, b) => a.period - b.period)
}

/** month = "2026-09" */
export function getAttendance(studentId: string, month: string) {
  return live()
    .attendance.filter((r) => r.studentId === studentId && r.date.startsWith(month))
    .sort((a, b) => a.date.localeCompare(b.date))
}

// ── Syllabus (Prompt 24: in an API session, the plans the API returned) ──
/** Whether the syllabus selectors read the API's plans: once loaded, and at once for any school but the demo. */
const learningPlans = () => api() && (plansLoaded() || !demoFallback())

/**
 * The day syllabus figures are for: the mock's fixed day, or in an API session the server's day (the IST date; the
 * demo school's fixed day), so expected %, "behind" and "not updated this week" agree with the API everywhere.
 */
export function learningToday(): string {
  if (!api()) return TODAY_ISO
  return cachedLearningToday() || attendanceToday()
}

/** This week's Monday for the "not updated this week" rule (WEEK_START_ISO in a mock session). */
export function weekStartISO(): string {
  if (!api()) return WEEK_START_ISO
  return cachedWeekStart() || weekStartOf(learningToday())
}

/** The class-subject's chapter plan (none for a class tracked only by its weekly figures). */
export function getSyllabus(sectionId: string, subjectId: string): SyllabusPlan | undefined {
  if (learningPlans()) return cachedPlans().find((p) => p.sectionId === sectionId && p.subjectId === subjectId && !cachedPlanMeta(p.id)?.tracked)
  return live().syllabus.find((p) => p.sectionId === sectionId && p.subjectId === subjectId)
}

/** A chapter plan by id (the console's plan page); undefined for a tracked-only row. */
export function getSyllabusPlan(planId: string): SyllabusPlan | undefined {
  if (learningPlans()) return cachedPlans().find((p) => p.id === planId && !cachedPlanMeta(p.id)?.tracked)
  return live().syllabus.find((p) => p.id === planId)
}

/** Actual = average chapter progress. Expected = where the target dates say we should be today. Both 0–100. */
export function getSyllabusProgress(plan: SyllabusPlan, todayISO: string = learningToday()) {
  return syllabusProgress(plan.chapters, todayISO)
}

// Prompt 17: in an API session a fee account and its payments come from the ledger (the counter's and the parent's
// loaders); the demo school falls back to the mock until the account has loaded, any other school sees nothing.
export function getFeeAccount(studentId: string) {
  if (api() && (feeAccountLoaded(studentId) || !demoFallback())) return cachedFeeAccount(studentId)
  return live().feeAccounts.find((a) => a.studentId === studentId)
}

/** A student's payments, newest first. */
export function getPayments(studentId: string) {
  if (api() && (feeAccountLoaded(studentId) || !demoFallback())) return cachedPayments(studentId) ?? []
  return live()
    .payments.filter((p) => p.studentId === studentId)
    .sort((a, b) => `${b.date}${b.time ?? ''}`.localeCompare(`${a.date}${a.time ?? ''}`) || b.receiptNo.localeCompare(a.receiptNo))
}

/**
 * A student's account activity, newest first (the counter's Ledger list): payments, and in an API session the refunds,
 * late fees and concessions in the account's ledger too (Prompt 18). The mock has payments only.
 */
export function getAccountActivity(studentId: string): AccountActivity[] {
  if (api() && (feeAccountLoaded(studentId) || !demoFallback())) return cachedAccountActivity(studentId) ?? []
  return getPayments(studentId).map((p) => ({ kind: 'payment', id: p.id, date: p.date, payment: p }))
}

/** One payment (a receipt) by id: the print page. In an API session the receipt the API returned. */
export function getPaymentById(id: string): Payment | undefined {
  if (api()) {
    const receipt = cachedReceiptPayment(id)
    if (receipt || !demoFallback()) return receipt
  }
  return live().payments.find((p) => p.id === id)
}

export function getHomework(sectionId: string): Homework[] {
  // Prompt 24: the section's homework from the API once loaded (at once for any school but the demo).
  const list = api() && (homeworkSectionLoaded(sectionId) || !demoFallback()) ? cachedSectionHomework(sectionId) : live().homework.filter((h) => h.sectionId === sectionId)
  return [...list].sort((a, b) => b.postedAt.localeCompare(a.postedAt) || b.id.localeCompare(a.id))
}

/** Whether a stored file can be downloaded for this homework (API sessions; seeded homework names a file without one). */
export const homeworkHasFile = (id: string) => Boolean(api() && cachedHomeworkEntry(id)?.hasFile)

/** Whether a parent ticked this homework done for this student (the store's homeworkDone in a mock session). */
export function isHomeworkDone(studentId: string, homeworkId: string): boolean {
  if (api()) {
    const childDone = cachedChildDone(studentId)
    if (childDone) return childDone.includes(homeworkId)
    const entry = cachedHomeworkEntry(homeworkId)
    if (entry?.doneStudentIds) return entry.doneStudentIds.includes(peopleApiIdOf(studentId) ?? studentId)
    if (entry || !demoFallback()) return false
  }
  return live().homeworkDone.includes(`${studentId}:${homeworkId}`)
}

/** Marks for one exam and subject, for every student in the section, in roll order. */
export function getMarks(examId: string, sectionId: string, subjectId: string): (Mark & { student: Student })[] {
  // Prompt 25: a paper loaded from the API (the teacher's entry table): its class and marks.
  const loaded = api() ? cachedPaperMarks(examId, sectionId, subjectId) : undefined
  if (loaded) {
    const byStudent = new Map(loaded.marks.map((m) => [m.studentId, m]))
    return loaded.students.map((student) => ({
      ...(byStudent.get(student.id) ?? { examId, studentId: student.id, subjectId, marks: null, absent: false }),
      student,
    }))
  }
  const roster = getStudentsBySection(sectionId)
  // An API session never reads the mock's marks (the demo school's are seeded): a paper not loaded yet is blank.
  if (api()) {
    return roster.map((student) => ({ examId, studentId: student.id, subjectId, marks: null, absent: false, student }))
  }
  const byStudent = new Map(
    live()
      .marks.filter((m) => m.examId === examId && m.subjectId === subjectId)
      .map((m) => [m.studentId, m]),
  )
  return roster.map((student) => ({
    ...(byStudent.get(student.id) ?? { examId, studentId: student.id, subjectId, marks: null, absent: false }),
    student,
  }))
}

export function getEnquiriesByStage(): Record<EnquiryStage, Enquiry[]> {
  const out = Object.fromEntries(ENQUIRY_STAGES.map((s) => [s, [] as Enquiry[]])) as Record<EnquiryStage, Enquiry[]>
  for (const e of live().enquiries) out[e.stage].push(e)
  return out
}

export interface PendingApproval {
  id: string
  kind: 'leave' | 'marks'
  title: string
  detail: string
  requestedBy: string
  /** ISO date the request was raised */
  date: string
  refId: string
}

/** What is waiting for the principal: pending leave requests and exams in moderation. */
export function getPendingApprovals(): PendingApproval[] {
  const leaveRequests = staffLeave()
  // Prompt 26: in an API session an exam waits for publishing once every one of its papers is approved.
  const exams = api()
    ? cachedExams().filter((e) => {
        const papers = cachedPapersOf(e.id)
        return e.status === 'moderation' && papers.length > 0 && papers.every((p) => isApprovedPaper(p.status))
      })
    : live().exams.filter((e) => e.status === 'moderation')
  const leaves: PendingApproval[] = leaveRequests
    .filter((l) => l.status === 'pending')
    .map((l) => {
      const who = getStaff(l.staffId)?.name ?? l.staffId
      return {
        id: `appr-${l.id}`,
        kind: 'leave',
        title: `${who}: ${l.type} leave`,
        detail: l.from === l.to ? `${l.from} · ${l.reason}` : `${l.from} to ${l.to} · ${l.reason}`,
        requestedBy: who,
        date: l.appliedOn,
        refId: l.id,
      }
    })
  const moderation: PendingApproval[] = exams
    .map((e) => ({ id: `appr-${e.id}`, kind: 'marks', title: `${e.name}: publish marks`, detail: `${e.sectionIds.length} sections`, requestedBy: 'Exam cell', date: TODAY_ISO, refId: e.id }))
  return [...leaves, ...moderation]
}

// ── Inbox and notifications ───────────────────────────────────────────────────
type RoleKey = 'parent' | 'teacher' | 'principal' | 'staff' | 'admin' | 'accountant'

/**
 * Announcements a role receives, newest first. Parents don't see staff-only notices. Prompt 22: in an API session a
 * parent's are their own inbox from the API (only circulars addressed to them), and everyone else's are the school's
 * sent circulars (the console's); the demo school falls back to the mock until they load, any other school never does.
 */
export function getInbox(role: RoleKey): Announcement[] {
  if (api()) {
    const loaded = commsLoaded()
    if (role !== 'admin' && role !== 'accountant') {
      // A parent's circulars, or a staff member's own notices.
      if (loaded.inbox || !demoFallback()) return cachedInbox()
    } else if (loaded.console || !demoFallback()) return cachedSent()
  }
  return live()
    .announcements.filter((a) => role !== 'parent' || a.audience !== 'All staff')
    .sort((a, b) => b.sentAt.localeCompare(a.sentAt))
}

export interface NotificationItem {
  id: string
  /** 'alert': an item from the API's notification centre (Prompt 15), which carries its own link. */
  kind: 'announcement' | 'approval' | 'payment' | 'task' | 'alert'
  /** English fallback; circular titles are data and stay as written. */
  title: string
  /** Shell key for the titles this file writes, so the bell follows the app language (Prompt 33). */
  titleKey?:
    | 'notice.leave'
    | 'notice.payment'
    | 'notice.marksPending'
    | 'notice.absent'
    | 'notice.messagingCap'
    | 'notice.circular'
    | 'notice.message'
    | 'notice.homework'
    | 'notice.syllabusNudge'
    | 'notice.results'
    | 'notice.feeReminder'
    | 'notice.feePaid'
    | 'notice.feePaymentFailed'
    | 'notice.feePaymentHeld'
    | 'notice.leaveApproved'
    | 'notice.leaveRejected'
    | 'notice.leaveCancelled'
    | 'notice.claim'
    | 'notice.claimApproved'
    | 'notice.claimRejected'
    | 'notice.claimPaid'
    | 'notice.payslip'
    | 'notice.supportRequest'
    | 'notice.supportBreakGlass'
    | 'notice.ticketReply'
    | 'notice.ticketResolved'
  /** Values for that key. `leaveType` is a code the shell translates ("CL" → Casual leave). */
  titleVars?: Record<string, string>
  /** ISO date-time */
  at: string
  module: ModuleKey
  unread: boolean
  refId: string
  /** Where a click goes (API items: an app path). */
  link?: string
}

/** Newest first. The bell shows the first five. */
export function getNotifications(role: RoleKey, userId?: string): NotificationItem[] {
  const { payments, exams, marks } = live()
  // Prompt 28: in an API session a leave request reaches the bell as the server's own item (notice.leave), so the
  // mock's approvals are never added.
  const leaveRequests = api() ? [] : live().leaveRequests
  const items: NotificationItem[] = getInbox(role).map((a) => ({
    id: `n-${a.id}`, kind: 'announcement', title: a.title, at: a.sentAt, module: 'com', unread: a.unread, refId: a.id,
  }))

  if (role === 'principal' || role === 'admin') {
    for (const l of leaveRequests.filter((x) => x.status === 'pending')) {
      const who = getStaff(l.staffId)?.name ?? l.staffId
      items.push({
        id: `n-${l.id}`, kind: 'approval', title: `${who} requested ${l.type} leave`,
        titleKey: 'notice.leave', titleVars: { name: who, leaveType: l.type },
        at: `${l.appliedOn}T09:00`, module: 'hr', unread: true, refId: l.id,
      })
    }
  }
  if (role === 'accountant' || role === 'admin') {
    for (const p of payments.filter((x) => x.date === TODAY_ISO)) {
      const s = getStudent(p.studentId)
      const from = s ? fullName(s) : p.studentId
      items.push({
        id: `n-${p.id}`, kind: 'payment', title: `${formatINR(p.amount)} received from ${from}`,
        titleKey: 'notice.payment', titleVars: { amount: formatINR(p.amount), name: from },
        at: `${p.date}T10:00`, module: 'fin', unread: false, refId: p.id,
      })
    }
  }
  if (role === 'teacher' && userId) {
    const teacher = getStaff(userId)
    for (const exam of exams.filter((e) => e.status === 'marks_entry')) {
      for (const subjectId of teacher?.subjectIds ?? []) {
        const pending = (teacher?.sectionIds ?? []).filter((sec) =>
          getStudentsBySection(sec).some((st) => marks.find((m) => m.examId === exam.id && m.studentId === st.id && m.subjectId === subjectId)?.marks == null),
        )
        if (pending.length) {
          const vars = { exam: exam.name, subject: getSubject(subjectId)?.name ?? '', classes: pending.map(sectionLabel).join(', ') }
          items.push({
            id: `n-${exam.id}-${subjectId}`, kind: 'task', title: `${vars.exam}: ${vars.subject} marks pending for ${vars.classes}`,
            titleKey: 'notice.marksPending', titleVars: vars,
            at: `${TODAY_ISO}T08:00`, module: 'aca', unread: true, refId: exam.id,
          })
        }
      }
    }
  }
  return items.sort((a, b) => b.at.localeCompare(a.at))
}

// ── Global search ─────────────────────────────────────────────────────────────
export interface SearchResult {
  id: string
  kind: 'student' | 'staff' | 'receipt'
  title: string
  subtitle: string
}

/** Students, staff and receipts matching the query (5 each). `studentIds` limits students and receipts, e.g. to a parent's children. */
export function searchAll(query: string, scope?: { studentIds?: string[]; teachingStaffOnly?: boolean }) {
  const q = query.trim().toLowerCase()
  const empty = { students: [] as SearchResult[], staff: [] as SearchResult[], receipts: [] as SearchResult[] }
  if (q.length < 2) return empty
  const allowed = (id: string) => !scope?.studentIds || scope.studentIds.includes(id)
  // A real school searches the people the API has given this session (its own students and staff), never the demo's;
  // receipts aren't searchable there yet.
  const real = realSchool()

  const students = (real ? cachedStudents() : live().students)
    .filter((s) => allowed(s.id) && (fullName(s).toLowerCase().includes(q) || s.admissionNo.toLowerCase().includes(q)))
    .slice(0, 5)
    .map((s) => ({ id: s.id, kind: 'student' as const, title: fullName(s), subtitle: `${sectionLabel(s.sectionId)} · Roll ${s.rollNo} · ${s.admissionNo}` }))

  const people = (real ? cachedStaffList() : staff)
    .filter((s) => (!scope?.teachingStaffOnly || s.type === 'teaching') && [s.name, s.employeeId, s.designation].some((v) => v.toLowerCase().includes(q)))
    .slice(0, 5)
    .map((s) => ({ id: s.id, kind: 'staff' as const, title: s.name, subtitle: `${s.designation} · ${s.employeeId}` }))

  const receipts = (real ? [] : live().payments)
    .filter((p) => allowed(p.studentId) && p.receiptNo.toLowerCase().includes(q))
    .slice(0, 5)
    .map((p) => {
      const s = getStudent(p.studentId)
      return { id: p.id, kind: 'receipt' as const, title: p.receiptNo, subtitle: `${formatINR(p.amount)} · ${s ? fullName(s) : ''} · ${formatDate(parseISODate(p.date))}` }
    })

  return { students, staff: people, receipts }
}

// ── Parent portal ─────────────────────────────────────────────────────────────
/** "Maths" rather than "Mathematics". */
export const subjectShort = (id: string) => {
  const s = getSubject(id)
  return s?.shortName ?? s?.name ?? id
}

/**
 * A student's attendance for a day: the latest register that day (a period register overrides the
 * morning one, a later period overrides an earlier one). So a period absence reaches the parent.
 */
export function getDailyRecord(studentId: string, date: string): AttendanceRecord | undefined {
  // Prompt 14: in an API session the days come from the API (the same rule, applied by the server); the demo school
  // falls back to the mock for students not loaded, any other school never does.
  if (api() && (daysKnown(studentId) || !demoFallback())) return cachedDailyRecord(studentId, date)
  return live()
    .attendance.filter((r) => r.studentId === studentId && r.date === date)
    .sort((a, b) => (a.period ?? 0) - (b.period ?? 0))
    .pop()
}

/** One record per day (the latest register that day), oldest first. month = "2026-09", or "" for all. */
export function getDailyAttendance(studentId: string, month: string): AttendanceRecord[] {
  if (api() && (daysKnown(studentId) || !demoFallback())) return cachedDailyAttendance(studentId, month)
  const byDate = new Map<string, AttendanceRecord>()
  for (const r of live().attendance) {
    if (r.studentId !== studentId || !r.date.startsWith(month)) continue
    const prev = byDate.get(r.date)
    if (!prev || (r.period ?? 0) >= (prev.period ?? 0)) byDate.set(r.date, r)
  }
  return [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date))
}

/** Today's attendance for a student (latest register today), if marked. */
export function getTodayAttendance(studentId: string): AttendanceRecord | undefined {
  const today = attendanceToday()
  // A screen that loaded today's overview but not the student's days (the principal's People): the overview's
  // absentees say who is absent today, in the same daily view.
  if (api() && !daysKnown(studentId)) {
    const overview = cachedOverview(today)
    const absent = overview?.absentees.find((a) => a.studentId === studentId)
    if (absent) return { id: `day-${studentId}-${today}`, studentId, date: today, status: 'absent', ...(absent.period ? { period: absent.period } : {}) }
    // Not absent in a section whose morning register is in: present (late or a half day show once the days load).
    const sectionId = getStudent(studentId)?.sectionId
    const day = overview?.sections.find((s) => s.sectionId === sectionId)?.morning
    if (overview && day) return { id: `day-${studentId}-${today}`, studentId, date: today, status: 'present', markedAt: day.markedAt }
    if (overview || !demoFallback()) return undefined
  }
  return getDailyRecord(studentId, today)
}

/** Whether a notice is addressed to this student's parents, judged from its audience. */
export function isForStudent(a: Announcement, s: Student): boolean {
  const section = getSection(s.sectionId)
  const route = s.routeId ? getRoute(s.routeId) : undefined
  if (a.audience === 'All parents') return true
  if (a.audience === `Class ${sectionLabel(s.sectionId)} parents` || a.audience === `Class ${section?.className} parents`) return true
  if (route && a.audience === `${route.name} parents`) return true
  const range = a.audience.match(/^Classes (\d+)[–-](\d+) parents$/)
  const cls = Number(section?.className)
  return Boolean(range && cls >= Number(range[1]) && cls <= Number(range[2]))
}

/** Notices for one child's parents, newest first. */
export function getInboxFor(studentId: string): Announcement[] {
  // Prompt 22: the API says which of the parent's children each circular is for.
  if (api() && (commsLoaded().inbox || !demoFallback())) {
    const apiId = peopleApiIdOf(studentId) ?? studentId
    return cachedInbox().filter((a) => a.studentIds.includes(apiId))
  }
  const s = getStudent(studentId)
  return s ? getInbox('parent').filter((a) => isForStudent(a, s)) : []
}

// Prompt 31: circulars written from a message template can be read in the template's Hindi or Kannada wording.
import { formatDate as i18nFormatDate, formatINR as i18nFormatINR, parseISODate as i18nParseISODate } from '@/lib/format'

/**
 * A circular's body in Hindi or Kannada, from its message template (Communication → Templates, with this session's
 * edits), filled for one child's family. Undefined when the circular wasn't written from a template.
 */
export function getCircularTranslation(a: Announcement, lang: 'hi' | 'kn', studentId: string): string | undefined {
  if (!a.templateId) return undefined
  // Prompt 22: in an API session the inbox carries the template's Hindi and Kannada text with the circular.
  const fromApi = api() ? cachedInboxItem(a.id)?.translations : undefined
  const template = fromApi ? { bodies: { en: a.body, ...fromApi } } : api() ? undefined : getTemplates().find((t) => t.id === a.templateId)
  const s = getStudent(studentId)
  if (!template || !s) return undefined
  const next = getFeeAccount(studentId)?.instalments.find((i) => i.status !== 'paid')
  const dateIn = (iso?: string) => (iso ? i18nFormatDate(i18nParseISODate(iso), { lang }) : '')
  const vars: Record<string, string> = {
    student_name: fullName(s),
    class: sectionLabel(s.sectionId),
    due_amount: next ? i18nFormatINR(Math.max(0, next.amount - (next.paidAmount ?? 0))) : '',
    due_date: dateIn(next?.dueDate),
    ...Object.fromEntries(Object.entries(a.templateVars ?? {}).map(([k, v]) => [k, /^\d{4}-\d{2}-\d{2}$/.test(v) ? dateIn(v) : v])),
  }
  return template.bodies[lang].replace(/\{(\w+)\}/g, (m, k: string) => vars[k] ?? m)
}

/** The student's marks in the most recent published exam for their section. */
export function getLatestExamMarks(studentId: string) {
  // Prompt 26: the latest published result from the API (the frozen card), once the student's results have loaded.
  if (api()) {
    const latest = cachedStudentResults(studentId)?.results.at(-1)
    if (!latest) return undefined
    return {
      exam: examOfCard(latest.card, latest.examId),
      rows: latest.card.subjects.map((s) => ({ subjectId: s.subjectId, maxMarks: s.maxMarks, marks: s.marks, absent: s.absent })),
    }
  }
  const s = getStudent(studentId)
  if (!s) return undefined
  const lastDate = (e: Exam) => e.subjects.reduce((d, x) => (x.date > d ? x.date : d), '')
  const exam = live()
    .exams.filter((e) => e.status === 'published' && e.sectionIds.includes(s.sectionId))
    .sort((a, b) => lastDate(b).localeCompare(lastDate(a)))[0]
  if (!exam) return undefined
  const all = live().marks
  const rows = exam.subjects.map((sub) => {
    const m = all.find((x) => x.examId === exam.id && x.studentId === studentId && x.subjectId === sub.subjectId)
    return { subjectId: sub.subjectId, maxMarks: sub.maxMarks, marks: m?.marks ?? null, absent: m?.absent ?? false }
  })
  return { exam, rows }
}

export function getStudentLeaves(studentId: string): StudentLeaveRequest[] {
  // Prompt 14: student leave is on the API (the demo's requests are seeded), so an API session reads only the cache.
  if (api()) return cachedLeaveOf(studentId)
  return live().studentLeaves.filter((l) => l.studentId === studentId)
}

/**
 * The holiday's name if the school is closed that day. One source: HR's editable holiday list (HR → Holidays), plus any
 * holiday added in Communication → Calendar this session. The fixture calendar's holidays are the same days as HR's list.
 */
export function getHoliday(iso: string): string | undefined {
  // Prompt 22: in an API session the school's one holiday list comes from the API (the calendar's load).
  if (api() && (commsLoaded().calendar || !demoFallback())) {
    return cachedHolidays().find((h) => h.date <= iso && iso <= (h.endDate ?? h.date))?.name
  }
  return findHoliday(iso)?.name ?? live().extraEvents.find((e) => e.type === 'holiday' && e.date <= iso && iso <= (e.endDate ?? e.date))?.title
}

/** Calendar events on a date, including multi-day events that span it. */
export function getEventsOn(iso: string): CalendarEvent[] {
  return getCalendarEvents().filter((e) => e.date <= iso && iso <= (e.endDate ?? e.date))
}

/** The section's weekly timetable (Mon–Sat × 8 periods). */
export function getSectionTimetable(sectionId: string): TimetableSlot[] {
  return tt().timetable.filter((t) => t.sectionId === sectionId)
}

/** The period in progress at a time ("11:05" → 4), "lunch", or undefined outside school hours. */
/**
 * The school's bell schedule (Prompt 27): the API's in a signed-in session (every timetable load carries it), the
 * mock's otherwise. The demo school falls back to the mock until a load answers; any other school never does.
 */
export function getBellSchedule(): BellPeriod[] {
  if (api()) {
    const bells = cachedBells()
    if (bells || !demoFallback()) return bells ?? []
  }
  return bellSchedule
}

/** The lunch break: the longest gap between two periods of the school's bell schedule (the mock's fixture otherwise). */
export function getLunchBreak(): { afterPeriod: number; startTime: string; endTime: string } | undefined {
  if (!api() || (!cachedBells() && demoFallback())) return lunchBreak
  const bells = getBellSchedule()
  let best: { afterPeriod: number; startTime: string; endTime: string } | undefined
  let longest = 0
  const minutes = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5))
  for (let i = 0; i + 1 < bells.length; i++) {
    const gap = minutes(bells[i + 1]!.startTime) - minutes(bells[i]!.endTime)
    if (gap > longest) {
      longest = gap
      best = { afterPeriod: bells[i]!.period, startTime: bells[i]!.endTime, endTime: bells[i + 1]!.startTime }
    }
  }
  return best
}

/** The period (or lunch) at a time of day: now by the school's clock unless a time is given. */
export function getCurrentPeriod(time: string = schoolNowTime()): number | 'lunch' | undefined {
  const p = getBellSchedule().find((b) => b.startTime <= time && time < b.endTime)
  if (p) return p.period
  const lunch = getLunchBreak()
  if (lunch && lunch.startTime <= time && time < lunch.endTime) return 'lunch'
  return undefined
}

/** Exams that include the section, in date order of their first paper. */
export function getExamsForSection(sectionId: string): Exam[] {
  return (examsFromApi() ? cachedExams() : live().exams)
    .filter((e) => e.sectionIds.includes(sectionId))
    .sort((a, b) => (a.subjects[0]?.date ?? '').localeCompare(b.subjects[0]?.date ?? ''))
}

/** One student's result in an exam: per-subject marks with the class average, totals, and rank among classmates with every paper marked. */
export function getExamResult(examId: string, studentId: string): ExamResultView | undefined {
  // Prompt 26: the frozen report card from the API. Only a published result is ever there for a family; the class
  // average is there only for staff (a family's copy leaves it out).
  if (api()) {
    const found = cachedCard(studentId, examId)
    return found ? resultViewOf(found.card, examOfCard(found.card, examId)) : undefined
  }
  const s = getStudent(studentId)
  const exam = live().exams.find((e) => e.id === examId)
  if (!s || !exam) return undefined
  const roster = getStudentsBySection(s.sectionId)
  const inSection = new Set(roster.map((r) => r.id))
  const marks = live().marks.filter((m) => m.examId === examId && inSection.has(m.studentId))
  const markOf = (sid: string, subjectId: string) => marks.find((m) => m.studentId === sid && m.subjectId === subjectId)

  const rows = exam.subjects.map(({ subjectId, maxMarks }) => {
    const scored = marks.filter((m) => m.subjectId === subjectId && m.marks != null)
    const mine = markOf(studentId, subjectId)
    return {
      subjectId,
      maxMarks,
      marks: mine?.marks ?? null,
      absent: mine?.absent ?? false,
      classAvg: scored.length ? scored.reduce((a, m) => a + (m.marks ?? 0), 0) / scored.length : null,
    }
  })

  const scoredRows = rows.filter((r) => r.marks != null)
  const total = scoredRows.reduce((a, r) => a + (r.marks ?? 0), 0)
  const totalMax = scoredRows.reduce((a, r) => a + r.maxMarks, 0)
  const fullMax = rows.reduce((a, r) => a + r.maxMarks, 0)
  const complete = rows.length > 0 && rows.every((r) => r.marks != null)
  const totals = roster
    .map((st) => exam.subjects.map((sub) => markOf(st.id, sub.subjectId)?.marks ?? null))
    .filter((v) => v.every((x) => x != null))
    .map((v) => v.reduce<number>((a, x) => a + (x ?? 0), 0))
  const classAvgTotal = rows.every((r) => r.classAvg != null) ? rows.reduce((a, r) => a + (r.classAvg ?? 0), 0) : null

  return {
    exam,
    rows,
    total,
    totalMax,
    pct: totalMax ? (total / totalMax) * 100 : null,
    /** Only when every paper is marked. */
    rank: complete ? 1 + totals.filter((t) => t > total).length : undefined,
    rankOf: totals.length,
    classSize: roster.length,
    classAvgTotal,
    classAvgPct: classAvgTotal != null && fullMax ? (classAvgTotal / fullMax) * 100 : null,
  }
}

/** The class teacher's remarks for a student in a monthly report (generic if none recorded). */
export function getReportRemark(reportId: string, studentId: string): ReportRemark {
  const found = reportRemarks.find((r) => r.reportId === reportId && r.studentId === studentId)
  if (found) return found
  const s = getStudent(studentId)
  return { reportId, studentId, academics: 'Good', behaviour: 'Good', sports: '—', interest: '—', observation: `${s?.firstName ?? 'The student'} is making steady progress.` }
}

// ── Teacher portal ────────────────────────────────────────────────────────────
/**
 * A register for a section on a date: present count (incl. late and half day), class size, when and by whom.
 * period undefined = the morning (daily) register. Undefined if not submitted.
 */
export function getPeriodRegister(sectionId: string, period?: number, date: string = attendanceToday()): PeriodRegisterView | undefined {
  // Prompt 13: in an API session the registers come from the API (src/data/attendance); the demo school falls back to
  // the mock for days not loaded (screens still on the mock, such as the console), any other school never does.
  if (api() && (registerKnown(sectionId, date, period) || !demoFallback())) return cachedPeriodRegister(sectionId, period, date)
  const recs = live().attendance.filter((r) => r.date === date && r.period === period && getStudent(r.studentId)?.sectionId === sectionId)
  if (!recs.length) return undefined
  const present = recs.filter((r) => r.status === 'present' || r.status === 'late' || r.status === 'halfday').length
  return { present, total: recs.length, markedAt: recs[0].markedAt, markedBy: recs[0].markedBy }
}

/** The register's records keyed by student id (empty if not submitted). */
export function getRegisterRecords(sectionId: string, date: string, period?: number): Map<string, AttendanceRecord> {
  if (api() && (marksKnown(sectionId, date, period) || !demoFallback())) return cachedRegisterRecords(sectionId, date, period)
  const ids = new Set(getStudentsBySection(sectionId).map((s) => s.id))
  return new Map(live().attendance.filter((r) => r.date === date && r.period === period && ids.has(r.studentId)).map((r) => [r.studentId, r]))
}

/**
 * The students on a register, in roll order. In an API session, the roster the API gave when the register was opened
 * (a teacher's taught or covered section isn't among her people), with the people cache's record where it has one;
 * otherwise the section's students.
 */
export function getRegisterStudents(sectionId: string, date: string, period?: number): Student[] {
  const roster = api() ? cachedRegisterRoster(sectionId, date, period) : undefined
  if (!roster) return getStudentsBySection(sectionId)
  return roster.map(
    (r) =>
      getStudent(r.id) ?? {
        id: r.id,
        admissionNo: r.admissionNo,
        firstName: r.firstName,
        lastName: r.lastName,
        sectionId,
        rollNo: r.rollNo,
        dob: '',
        gender: 'O' as Student['gender'], // not shown on a register; the API's roster doesn't carry it
        house: '',
        guardianIds: [],
        siblingIds: [],
        apaarId: '',
        attendancePct: 0,
        feeStatus: 'due' as const,
      },
  )
}

/** A submission saved on this phone and not yet sent (API session, offline), if any. */
export function getPendingSubmission(sectionId: string, date: string, period?: number) {
  return api() ? cachedPending(sectionId, date, period) : undefined
}

export function getCorrections(sectionId: string, date: string, period?: number): AttendanceCorrection[] {
  if (api() && (marksKnown(sectionId, date, period) || !demoFallback())) return cachedCorrections(sectionId, date, period)
  return live().attendanceCorrections.filter((c) => c.sectionId === sectionId && c.date === date && c.period === period)
}

/**
 * Approved leave (parent request) covering a date for a student. An API session takes what the API reported with the
 * register, then the requests loaded (Prompt 14); never the mock's.
 */
export function getApprovedLeave(studentId: string, date: string = attendanceToday()): Pick<StudentLeaveRequest, 'reason' | 'note'> | undefined {
  if (api()) {
    return cachedApprovedLeave(studentId, date) ?? cachedLeaveOf(studentId).find((l) => l.status === 'approved' && l.from <= date && date <= l.to)
  }
  return live().studentLeaves.find((l) => l.studentId === studentId && l.status === 'approved' && l.from <= date && date <= l.to)
}

export interface RegisterSummary {
  date: string
  sectionId: string
  period?: number
  present: number
  late: number
  absent: number
  total: number
  markedAt?: string
  markedBy?: string
  /** Who submitted it, as recorded (API registers). */
  markedByName?: string
}

/** Every submitted register for the sections since `fromDate`, newest first (daily and period registers). */
export function getRegisterSummaries(sectionIds: string[], fromDate: string): RegisterSummary[] {
  if (api() && (rangeLoaded(fromDate, attendanceToday()) || !demoFallback())) return cachedRegisterSummaries(sectionIds, fromDate)
  const sectionOf = new Map(live().students.map((s) => [s.id, s.sectionId]))
  const groups = new Map<string, RegisterSummary>()
  for (const r of live().attendance) {
    if (r.date < fromDate) continue
    const sectionId = sectionOf.get(r.studentId)
    if (!sectionId || !sectionIds.includes(sectionId)) continue
    const key = `${r.date}|${sectionId}|${r.period ?? 0}`
    let g = groups.get(key)
    if (!g) {
      g = { date: r.date, sectionId, period: r.period, present: 0, late: 0, absent: 0, total: 0, markedAt: r.markedAt, markedBy: r.markedBy }
      groups.set(key, g)
    }
    g.total += 1
    if (r.status === 'present' || r.status === 'halfday') g.present += 1
    else if (r.status === 'late') {
      g.present += 1
      g.late += 1
    } else if (r.status === 'absent' || r.status === 'leave') g.absent += 1
  }
  return [...groups.values()].sort(
    (a, b) => b.date.localeCompare(a.date) || a.sectionId.localeCompare(b.sectionId) || (b.period ?? 0) - (a.period ?? 0),
  )
}

/** Today's check-in record for a staff member. */
export function getStaffToday(staffId: string) {
  // Prompt 14: check-ins are on the API; the demo school falls back to the mock for a day not loaded.
  if (api()) {
    const today = attendanceToday()
    if (staffDayKnown(staffId, today) || !demoFallback()) return cachedStaffDay(staffId, today)
  }
  return live().staffToday.find((r) => r.staffId === staffId)
}

/** A teacher's own threads with parents (Prompt 23: her waiting-messages panel on Today). */
export function getStaffThreads(staffId: string): MessageThread[] {
  if (threadsFromApi('threads')) return threadsCache().threads
  return live().messageThreads.filter((t) => t.staffId === staffId)
}

/** Threads where a parent wrote last and the teacher hasn't replied. */
export function getWaitingMessages(staffId: string): MessageThread[] {
  // Prompt 23: a teacher's own threads from the API (it sends only hers).
  if (threadsFromApi('threads')) return threadsCache().threads.filter((t) => t.waiting)
  return live().messageThreads.filter((t) => t.staffId === staffId && t.messages[t.messages.length - 1]?.from === 'parent')
}

/** Calendar events from today through the next `days - 1` days. */
export function getUpcomingEvents(days = 7) {
  // The school's day: the real date for a real school, the mock's fixed day otherwise.
  const today = attendanceToday()
  const end = addDays(today, days - 1)
  return getCalendarEvents().filter((e) => (e.endDate ?? e.date) >= today && e.date <= end).sort((a, b) => a.date.localeCompare(b.date))
}

export function getTeacherPlans(teacherId: string) {
  if (learningPlans()) return cachedPlans().filter((p) => p.teacherId === teacherId && !cachedPlanMeta(p.id)?.tracked)
  return live().syllabus.filter((p) => p.teacherId === teacherId)
}

/** Exams in marks entry where the teacher still has blank (not absent) marks, with the sections affected. */
export function getPendingMarkExams(teacherId: string) {
  // Prompt 25: the API lists a teacher's own papers, each with its entered and total counts.
  if (examsFromApi()) {
    return cachedExams()
      .filter((e) => e.status === 'marks_entry')
      .flatMap((exam) => {
        const open = cachedPapersOf(exam.id).filter((p) => p.status === 'draft' && p.entered < p.total)
        return [...new Set(open.map((p) => p.subjectId))].map((subjectId) => ({
          exam,
          subjectId,
          sectionIds: open.filter((p) => p.subjectId === subjectId).map((p) => p.sectionId),
        }))
      })
  }
  const teacher = getStaff(teacherId)
  const { exams, marks } = live()
  return exams
    .filter((e) => e.status === 'marks_entry')
    .flatMap((exam) =>
      (teacher?.subjectIds ?? []).map((subjectId) => ({
        exam,
        subjectId,
        sectionIds: (teacher?.sectionIds ?? []).filter(
          (sec) =>
            exam.sectionIds.includes(sec) &&
            getStudentsBySection(sec).some((st) => {
              const m = marks.find((x) => x.examId === exam.id && x.studentId === st.id && x.subjectId === subjectId)
              return !m || (m.marks == null && !m.absent)
            }),
        ),
      })),
    )
    .filter((x) => x.sectionIds.length > 0)
}

// ── Parent inbox ──────────────────────────────────────────────────────────────
// Prompt 23: threads, queries and PTMs come from the API in a real session (src/store/threadsCache.ts). The demo school
// falls back to the mock until each loads; any other school never sees the demo's.
const threadsCache = () => useThreadsCache.getState()
const threadsFromApi = (part: 'threads' | 'queries' | 'ptms') => api() && (threadsCache().loaded[part] || !demoFallback())

/** A family's class-teacher threads (one per child). */
export function getThreadsForGuardian(guardianId: string): MessageThread[] {
  // The API sends only the caller's own family's threads (and an empty one per child's class teacher).
  if (threadsFromApi('threads')) return threadsCache().threads
  const children = getChildrenOf(guardianId).map((c) => c.id)
  return live().messageThreads.filter((t) => t.guardianId === guardianId || children.includes(t.studentId))
}

/** Whether parents can message right now: school days (Mon–Sat), 9 AM to 5 PM. */
export function canMessageNow(date: Date = TODAY, time: string = NOW_TIME): boolean {
  // The server decides, by the school's clock (the demo's fixed day for the demo school).
  if (threadsFromApi('threads')) return threadsCache().canMessageNow
  return date.getDay() !== 0 && !getHoliday(TODAY_ISO) && time >= MESSAGING_HOURS.start && time < MESSAGING_HOURS.end
}

/**
 * The teacher a child's PTM slot is booked with: the class teacher of the child's section. In an API session the PTMs
 * name their teachers with the class each is class teacher of (a parent's people cache knows the child's section but not
 * its class teacher), so the teacher comes from there; the mock reads the section's class teacher.
 */
export function getPtmClassTeacher(child: Pick<Student, 'sectionId'>): { id: string; name: string } | undefined {
  if (threadsFromApi('ptms')) {
    const label = sectionLabel(child.sectionId)
    for (const p of threadsCache().ptms) {
      if (!p.sectionIds.includes(child.sectionId)) continue
      const t = p.teachers.find((x) => x.classLabel === label)
      if (t) return { id: t.id, name: t.name }
    }
    return undefined
  }
  const teacher = getStaff(getSection(child.sectionId)?.classTeacherId ?? '')
  return teacher ? { id: teacher.id, name: teacher.name } : undefined
}

export function getPtmBooking(studentId: string, eventId: string = PTM.eventId) {
  if (threadsFromApi('ptms')) return threadsCache().ptms.find((p) => p.eventId === eventId)?.bookings.find((b) => b.studentId === studentId)
  return live().ptmBookings.find((b) => b.eventId === eventId && b.studentId === studentId)
}

/**
 * Every PTM slot with a teacher for one PTM (the fixture PTM on 12 Sep, or one set up in Communication → PTM): free,
 * taken by another parent, or this student's booking. Other families' fixture bookings only apply to the fixture PTM.
 */
export function getPtmSlots(staffId: string, studentId: string, eventId: string = PTM.eventId) {
  if (threadsFromApi('ptms')) {
    const ptm = threadsCache().ptms.find((p) => p.eventId === eventId)
    if (!ptm) return []
    const others = ptm.taken[staffId] ?? []
    const own = ptm.bookings.filter((b) => b.staffId === staffId)
    return ptmSlotTimes(ptm.start, ptm.end, ptm.slotMinutes).map((time) => {
      const mine = own.some((b) => b.time === time && b.studentId === studentId)
      // A sibling's slot with the same teacher is taken too.
      const taken = others.includes(time) || own.some((b) => b.time === time && b.studentId !== studentId)
      return { time, status: (mine ? 'mine' : taken ? 'taken' : 'free') as 'free' | 'taken' | 'mine' }
    })
  }
  const toMin = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3))
  const toTime = (m: number) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`
  const setup = getPtmSetups().find((p) => p.eventId === eventId)
  const { start, end, slotMinutes } = setup ?? PTM
  const others = eventId === PTM.eventId ? (ptmTakenSlots[staffId] ?? []) : []
  const bookings = live().ptmBookings.filter((b) => b.eventId === eventId && b.staffId === staffId)
  const slots: { time: string; status: 'free' | 'taken' | 'mine' }[] = []
  for (let m = toMin(start); m < toMin(end); m += slotMinutes) {
    const time = toTime(m)
    const mine = bookings.some((b) => b.time === time && b.studentId === studentId)
    const taken = others.includes(time) || bookings.some((b) => b.time === time && b.studentId !== studentId)
    slots.push({ time, status: mine ? 'mine' : taken ? 'taken' : 'free' })
  }
  return slots
}

/** A family's queries, most recently updated first. */
export function getQueriesFor(guardianId: string): ParentQuery[] {
  if (threadsFromApi('queries')) return [...threadsCache().queries].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
  const children = getChildrenOf(guardianId).map((c) => c.id)
  return live()
    .queries.filter((q) => q.guardianId === guardianId || children.includes(q.studentId))
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
}

/** Progress reports published for the student's section, newest first. */
export function getReportsFor(studentId: string): ProgressReport[] {
  const s = getStudent(studentId)
  if (!s) return []
  return progressReports.filter((r) => r.sectionIds.includes(s.sectionId)).sort((a, b) => b.publishedOn.localeCompare(a.publishedOn))
}

// #region track-staff selectors
/** Tomorrow's date: the default due date for new homework. */
export const TOMORROW_ISO = addDays(TODAY_ISO, 1)

/** The class-subjects a teacher teaches (from the live timetable), highest class first: 10-A Maths, 9-B Maths, 8-A Maths. */
export function getTeacherClassSubjects(teacherId: string): ClassSubject[] {
  const found = new Map<string, ClassSubject>()
  for (const t of tt().timetable) {
    const key = `${t.sectionId}|${t.subjectId}`
    if (t.teacherId === teacherId && !found.has(key)) found.set(key, { sectionId: t.sectionId, subjectId: t.subjectId })
  }
  const grade = (c: ClassSubject) => Number(getSection(c.sectionId)?.className ?? 0)
  return [...found.values()].sort(
    (a, b) =>
      grade(b) - grade(a) ||
      sectionLabel(a.sectionId).localeCompare(sectionLabel(b.sectionId)) ||
      subjectShort(a.subjectId).localeCompare(subjectShort(b.subjectId)),
  )
}

/** Homework posted for one class-subject, newest first. */
export function getClassHomework(sectionId: string, subjectId: string): Homework[] {
  return getHomework(sectionId).filter((h) => h.subjectId === subjectId)
}

/** Mock read receipts: how many of the class's families have opened a homework. New homework starts at 0. */
export function getHomeworkSeen(hw: Homework) {
  // Prompt 24: real reads from the API (families who opened it, of the class's students).
  const entry = api() ? cachedHomeworkEntry(hw.id) : undefined
  if (entry?.seen !== undefined && entry.total !== undefined) return { seen: entry.seen, total: entry.total }
  const total = getStudentsBySection(hw.sectionId).length
  if (api() && (entry || !demoFallback())) return { seen: 0, total }
  return { seen: Math.min(homeworkSeenBy[hw.id] ?? 0, total), total }
}

export interface SyllabusTrendPoint {
  date: string
  /** 0–100 */
  expectedPct: number
  /** 0–100; null after today. */
  actualPct: number | null
}

/**
 * Expected vs actual progress across the plan's term: the first target start, the 1st of each month, today and the
 * last target end. Expected comes from the target dates. Actual counts chapters completed by each date; today's point
 * is the live figure (it includes chapters in progress). There is no actual after today.
 */
export function getSyllabusTrend(plan: SyllabusPlan, todayISO: string = learningToday()): SyllabusTrendPoint[] {
  const { chapters } = plan
  if (!chapters.length) return []
  const start = chapters.reduce((m, c) => (c.targetStart < m ? c.targetStart : m), chapters[0].targetStart)
  const end = chapters.reduce((m, c) => (c.targetEnd > m ? c.targetEnd : m), chapters[0].targetEnd)
  const dates = new Set([start, end])
  if (start <= todayISO && todayISO <= end) dates.add(todayISO)
  const cursor = parseISODate(start)
  cursor.setDate(1)
  cursor.setMonth(cursor.getMonth() + 1)
  while (toISO(cursor) < end) {
    dates.add(toISO(cursor))
    cursor.setMonth(cursor.getMonth() + 1)
  }
  const current = getSyllabusProgress(plan, todayISO).actualPct
  return [...dates].sort().map((date) => ({
    date,
    expectedPct: getSyllabusProgress(plan, date).expectedPct,
    actualPct:
      date > todayISO ? null : date === todayISO ? current : Math.round((chapters.filter((c) => c.actualEnd && c.actualEnd <= date).length * 100) / chapters.length),
  }))
}

// ── Marks entry (Prompt 12) ──
/** When a published exam's results went out to parents. */
export function getExamPublishedOn(examId: string): string | undefined {
  if (api()) return cachedExamMeta(examId)?.publishedOn ?? undefined
  return live().examPublications[examId] ?? examPublishedOn[examId]
}

/** The teacher's submission of an exam's marks for a class and subject, if submitted (the marks are then locked). */
export function getMarkSubmission(examId: string, sectionId: string, subjectId: string) {
  // Prompt 25: the paper's own status from the API (a teacher's submit locks it).
  if (api()) {
    const paper = cachedPaper(examId, sectionId, subjectId)
    return paper ? submissionOf(paper) : undefined
  }
  return live().markSubmissions.find((m) => m.examId === examId && m.sectionId === sectionId && m.subjectId === subjectId)
}

/** What the exam cell or the principal last said about a paper the teacher has again: who sent it back, when and why. */
export function getPaperSentBack(examId: string, sectionId: string, subjectId: string): { by?: string; at?: string; reason?: string } | undefined {
  const paper = api() ? cachedPaper(examId, sectionId, subjectId) : undefined
  return paper?.sentBackAt ? { by: paper.sentBackBy, at: paper.sentBackAt, reason: paper.sentBackReason } : undefined
}

/** The exam cell's changes to a loaded paper's marks outside marks entry (moderation edits and corrections), oldest first. */
export function getMarkModerations(examId: string, sectionId: string, subjectId: string): ModerationEntry[] {
  return api() ? (cachedPaperMarks(examId, sectionId, subjectId)?.moderations ?? []) : []
}

/** A mock Excel upload for the class: a row per student with two deliberate errors (marks above the maximum, an unknown roll). */
export function getMarksImportPreview(examId: string, sectionId: string, subjectId: string): MarksImportRow[] {
  const max = findExam(examId)?.subjects.find((s) => s.subjectId === subjectId)?.maxMarks ?? 100
  return buildMarksImportRows(getStudentsBySection(sectionId), max)
}

// ── Students and Me (Prompt 13) ──
/** A student's remarks, newest first. */
export function getStudentRemarks(studentId: string): StudentRemark[] {
  return live()
    .studentRemarks.filter((r) => r.studentId === studentId)
    .sort((a, b) => b.date.localeCompare(a.date))
}

/** One month of the daily view (latest register each day): the percentage and the counts. month = "2026-09". */
export function getMonthAttendance(studentId: string, month: string) {
  const records = getDailyAttendance(studentId, month)
  const count = (status: string) => records.filter((r) => r.status === status).length
  return {
    records,
    pct: attendancePctOf(records),
    days: records.filter((r) => r.status !== 'holiday').length,
    present: count('present'),
    absent: count('absent'),
    late: count('late'),
    halfday: count('halfday'),
    leave: count('leave'),
  }
}

/** Homework for the student's section that their parents ticked as done. */
export function getHomeworkCompletion(studentId: string) {
  const s = getStudent(studentId)
  const list = s ? getHomework(s.sectionId) : []
  return { done: list.filter((h) => isHomeworkDone(studentId, h.id)).length, total: list.length }
}

/** Parent leave requests still waiting for the class teacher. */
export function getPendingStudentLeaves(studentId: string) {
  return getStudentLeaves(studentId).filter((l) => l.status === 'pending')
}

/** Whether a role may see fee details on a student's profile. */
/** Reads the one permission table, Settings → Roles & permissions (roleCanViewFees in the track-ops selectors). */
export const canViewFees = (role: string | null | undefined) => roleCanViewFees(role)

/** A staff member's leave requests, newest first. */
export function getStaffLeaveRequests(staffId: string) {
  return (api() ? cachedLeaveRequestsOf(staffId) : live().leaveRequests.filter((l) => l.staffId === staffId)).sort(
    (a, b) => b.appliedOn.localeCompare(a.appliedOn) || b.from.localeCompare(a.from),
  )
}

/** The leave types with a balance, in the order the tiles and HR's columns show them. */
const BALANCE_TYPES = ['CL', 'SL', 'EL'] as const

/**
 * Days left of each leave type against the year's entitlement. A mock session reads the staff record; an API session
 * the balance the server derives from its ledger (Prompt 28): the three standard types always, then any other type the
 * school gives a quota. `known` is false until the person's balances have loaded (and when the load was refused or
 * failed): the numbers are then placeholders, and a screen shows "—" rather than a zero nobody measured.
 */
export function getLeaveBalance(staffId: string): { type: LeaveType; name: string; left: number; total: number; known: boolean }[] {
  if (api()) {
    const balances = cachedBalancesOf(staffId)
    const types = cachedLeaveTypes()
    const known = hrBalancesKnown(staffId)
    const nameOf = (code: string) => types.find((t) => t.code === code)?.name ?? LEAVE_TYPE_NAME[code as LeaveType] ?? code
    const row = (code: string) => {
      const b = balances.find((x) => x.type === code)
      return { type: code as LeaveType, name: nameOf(code), left: b?.left ?? 0, total: b?.entitled ?? 0, known }
    }
    const standard: readonly string[] = BALANCE_TYPES
    return [...BALANCE_TYPES.map(row), ...balances.filter((b) => !standard.includes(b.type)).map((b) => row(b.type))]
  }
  const s = getStaff(staffId)
  return BALANCE_TYPES.map((type) => ({ type, name: LEAVE_TYPE_NAME[type], left: s?.leaveBalance[type] ?? 0, total: LEAVE_ENTITLEMENT[type], known: true }))
}

/** "CL 8 · SL 10 · EL 11": a person's days left, or "—" while their balances aren't known (an API session's load). */
export function leaveBalanceSummary(staffId: string): string {
  const balance = getLeaveBalance(staffId).slice(0, 3)
  return balance.every((b) => b.known) ? balance.map((b) => `${b.type} ${b.left}`).join(' · ') : '—'
}

/** Days left of the casual leave, for sorting a list by it (-1 while unknown, so unknown sorts first). */
export function casualLeaveLeft(staffId: string): number {
  const cl = getLeaveBalance(staffId)[0]
  return cl?.known ? cl.left : -1
}

/** The leave types a request can be for: the balance types, plus leave without pay in an API session. */
export function getLeaveTypeOptions(staffId: string): { type: LeaveType; name: string; left: number | null }[] {
  // A balance that hasn't loaded offers no type: the panel can't say what is left.
  const withBalance = getLeaveBalance(staffId)
    .filter((b) => b.known)
    .map((b) => ({ type: b.type, name: b.name, left: b.left as number | null }))
  if (!api()) return withBalance
  const listed = new Set<string>(withBalance.map((b) => b.type))
  const unpaid = cachedLeaveTypes()
    .filter((t) => t.quotaHalfDays === null && !listed.has(t.code))
    .map((t) => ({ type: t.code as LeaveType, name: t.name, left: null }))
  return [...withBalance, ...unpaid]
}

/** A staff member's approved leave that starts today or later (Teacher Today's reminder). */
export function getUpcomingApprovedLeave(staffId: string): LeaveRequest[] {
  const today = hrToday()
  return getStaffLeaveRequests(staffId).filter((l) => l.status === 'approved' && l.from >= today)
}

/** Payslips, newest first, from the payslips fixture (July and August; HR's processed payroll months). */
export function getPayslipsFor(staffId: string): PayslipView[] {
  // Prompt 29: a real session reads the API's payslips (a person's own once published; the office's view of a staff
  // member's locked ones). Never the mock's, the demo school included: its payroll is seeded on the server.
  if (api()) return cachedPayslipsOf(staffId)
  return staffPayslips
    .filter((p) => p.staffId === staffId)
    .sort((a, b) => b.month.localeCompare(a.month))
    .map((p) => ({ ...p, id: `${p.staffId}-${p.month}`, gross: sum(p.earnings), totalDeductions: sum(p.deductions), paidOn: PAYSLIP_PAID_ON[p.month] ?? `${p.month}-28` }))
}

/** "stf-priya-2026-08" → that payslip. */
export function getPayslip(id: string): PayslipView | undefined {
  // A real session's payslip id is the API's own.
  if (api()) return cachedPayslip(id)
  return getPayslipsFor(id.slice(0, -8)).find((p) => p.id === id)
}

/** A staff member's reimbursement claims, newest first. */
export function getClaims(staffId: string): ReimbursementClaim[] {
  return (api() ? cachedClaimsOf(staffId) : live().claims.filter((c) => c.staffId === staffId)).sort(
    (a, b) => b.submittedOn.localeCompare(a.submittedOn) || b.id.localeCompare(a.id),
  )
}

/** A teacher's own week across every section they teach. */
export function getTeacherTimetable(teacherId: string): TimetableSlot[] {
  return tt().timetable.filter((t) => t.teacherId === teacherId)
}

// ── Principal Today (Prompt 14) ──
/** One card in the principal's "Waiting for you". */
export type PrincipalQueueItem =
  | { kind: 'leave'; id: string; leave: LeaveRequest }
  | { kind: 'claim'; id: string; claim: ReimbursementClaim }
  | { kind: 'marks'; id: string; submission: MarkSubmission }
  | { kind: 'exam'; id: string; examId: string; title: string; detail: string }

/**
 * Everything waiting for the principal. Leave requests and exams in moderation come from getPendingApprovals(), the
 * same list the rest of the app uses. Submitted reimbursement claims and teachers' marks submissions are added on top.
 */
export function getPrincipalQueue(): PrincipalQueueItem[] {
  const leaveRequests = staffLeave()
  const claims = staffClaims()
  // Prompt 26: in an API session the papers waiting for approval are the API's (submitted, not yet approved).
  const markSubmissions: MarkSubmission[] = api()
    ? cachedExams()
        .filter((e) => e.status === 'marks_entry' || e.status === 'moderation')
        .flatMap((e) => cachedPapersOf(e.id))
        .filter((p) => p.status === 'submitted')
        .sort((a, b) => (a.submittedAt ?? '').localeCompare(b.submittedAt ?? ''))
        .flatMap((p) => submissionOf(p) ?? [])
    : live().markSubmissions
  const approvals = getPendingApprovals()
  const leaves = approvals
    .filter((a) => a.kind === 'leave')
    .map((a) => leaveRequests.find((l) => l.id === a.refId))
    .filter((l): l is LeaveRequest => Boolean(l))
    .sort((a, b) => b.appliedOn.localeCompare(a.appliedOn) || a.from.localeCompare(b.from))
    .map((leave) => ({ kind: 'leave' as const, id: `leave-${leave.id}`, leave }))
  const pendingClaims = claims.filter((c) => c.status === 'submitted').map((claim) => ({ kind: 'claim' as const, id: `claim-${claim.id}`, claim }))
  const marks = markSubmissions
    .filter((m) => m.status !== 'approved')
    .map((submission) => ({ kind: 'marks' as const, id: `marks-${submission.examId}-${submission.sectionId}-${submission.subjectId}`, submission }))
  const exams = approvals.filter((a) => a.kind === 'marks').map((a) => ({ kind: 'exam' as const, id: a.id, examId: a.refId, title: a.title, detail: a.detail }))
  return [...leaves, ...pendingClaims, ...marks, ...exams]
}

// ── Principal drill-downs (Prompt 15) ──
/** Monday of this week. "Not updated this week" on the principal's Academics uses the same rule as the stale-progress alert. */
export const WEEK_START_ISO = addDays(TODAY_ISO, 1 - TODAY.getDay())

/** A syllabus row not updated since Monday (the teachers getAttentionAlerts counts as stale). */
export const isStaleSyllabus = (r: { lastUpdated?: string }) => (api() ? isStale(r.lastUpdated, learningToday()) : !r.lastUpdated || r.lastUpdated < WEEK_START_ISO)

/** Every exam, newest first (by its first paper). */
export function getAllExams(): Exam[] {
  return [...(examsFromApi() ? cachedExams() : live().exams)].sort((a, b) => (b.subjects[0]?.date ?? '').localeCompare(a.subjects[0]?.date ?? ''))
}

/** Marks entry progress: papers (class × subject) where every student has marks or is marked absent. */
export function getExamProgress(examId: string) {
  // Prompt 25: the API's papers carry their entered and total counts.
  if (api()) {
    const papers = cachedPapersOf(examId)
    return { done: papers.filter((p) => p.total > 0 && p.entered === p.total).length, total: papers.length }
  }
  const exam = findExam(examId)
  let done = 0
  let total = 0
  for (const sectionId of exam?.sectionIds ?? []) {
    for (const { subjectId } of exam?.subjects ?? []) {
      total += 1
      if (getMarks(examId, sectionId, subjectId).every((m) => m.marks != null || m.absent)) done += 1
    }
  }
  return { done, total }
}

export interface ExamClassResult {
  sectionId: string
  students: number
  /** Mean of each student's percentage across the papers they sat. Null when nobody has marks. */
  avgPct: number | null
  /** The best three students with every paper marked, highest first. */
  top: { studentId: string; name: string; pct: number }[]
}

/** An exam across the sample classes: each class's average and top three, and each subject's average (both 0–100). */
export function getExamAnalytics(examId: string): { exam: Exam; byClass: ExamClassResult[]; bySubject: { subjectId: string; avgPct: number | null }[] } | undefined {
  // Prompt 26: a published exam's analysis from the API (its frozen report cards), once loaded.
  if (api()) {
    const cached = cachedExam(examId)
    const analysis = cachedAnalysis(examId)
    if (!cached || !analysis) return undefined
    // The exam's own order of classes and subjects, as the mock's.
    const byClass = cached.sectionIds.flatMap((id) => analysis.byClass.find((c) => c.sectionId === id) ?? [])
    const bySubject = cached.subjects.flatMap((s) => analysis.bySubject.find((x) => x.subjectId === s.subjectId) ?? [])
    return { exam: cached, byClass, bySubject }
  }
  const exam = live().exams.find((e) => e.id === examId)
  if (!exam) return undefined
  const examMarks = live().marks.filter((m) => m.examId === examId)
  const byKey = new Map(examMarks.map((m) => [`${m.studentId}|${m.subjectId}`, m]))
  const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null)

  const byClass: ExamClassResult[] = exam.sectionIds.map((sectionId) => {
    const roster = getStudentsBySection(sectionId)
    const results = roster.map((s) => {
      const scored = exam.subjects.flatMap((sub) => {
        const m = byKey.get(`${s.id}|${sub.subjectId}`)
        return m?.marks != null ? [{ got: m.marks, max: sub.maxMarks }] : []
      })
      const max = scored.reduce((a, x) => a + x.max, 0)
      return { student: s, pct: max ? (scored.reduce((a, x) => a + x.got, 0) / max) * 100 : null, complete: scored.length === exam.subjects.length }
    })
    return {
      sectionId,
      students: roster.length,
      avgPct: mean(results.flatMap((r) => (r.pct == null ? [] : [r.pct]))),
      top: results
        .filter((r) => r.complete && r.pct != null)
        .sort((a, b) => (b.pct ?? 0) - (a.pct ?? 0))
        .slice(0, 3)
        .map((r) => ({ studentId: r.student.id, name: fullName(r.student), pct: r.pct ?? 0 })),
    }
  })

  const inExam = new Set(exam.sectionIds.flatMap((sec) => getStudentsBySection(sec).map((s) => s.id)))
  const bySubject = exam.subjects.map(({ subjectId, maxMarks }) => ({
    subjectId,
    avgPct: mean(examMarks.filter((m) => m.subjectId === subjectId && m.marks != null && inExam.has(m.studentId)).map((m) => ((m.marks ?? 0) / maxMarks) * 100)),
  }))
  return { exam, byClass, bySubject }
}

/** The n students with the lowest attendance in the classes on ZoCampus, lowest first. */
export function getLowestAttendance(n: number): Student[] {
  return [...live().students].sort((a, b) => a.attendancePct - b.attendancePct || a.sectionId.localeCompare(b.sectionId) || a.rollNo - b.rollNo).slice(0, n)
}

/** The attendance level the school flags ("below 75%"). */
export const ATTENDANCE_THRESHOLD = 75

/**
 * Students on ZoCampus with attendance records who are below 75% this term, lowest first: the one list behind the
 * dashboard and principal alert, the console's ?filter=below75, principal People, the Reports below-threshold report
 * and Ask AI. These are the sample sections' share (3 chronic absentees in 10-A) of the whole-school STUDENTS_BELOW_75.
 */
export function getStudentsBelow75(): Student[] {
  // Prompt 27: in an API session the list is made of the server's per-student figures (this year, the daily view), the
  // same figures the dashboard's alert counts. A student with no register day is never "below".
  if (api() && (studentFiguresLoaded() || !demoFallback())) {
    return cachedStudents()
      .filter((s) => (s.attendanceDays ?? 0) > 0 && s.attendancePct < ATTENDANCE_THRESHOLD)
      .sort((a, b) => a.attendancePct - b.attendancePct || a.sectionId.localeCompare(b.sectionId) || a.rollNo - b.rollNo)
  }
  const withRecords = new Set(live().attendance.map((r) => r.studentId))
  return live()
    .students.filter((s) => withRecords.has(s.id) && s.attendancePct < ATTENDANCE_THRESHOLD)
    .sort((a, b) => a.attendancePct - b.attendancePct || a.sectionId.localeCompare(b.sectionId) || a.rollNo - b.rollNo)
}

/** Every staff leave request: pending first, then newest. */
export function getAllLeaveRequests(): LeaveRequest[] {
  return [...staffLeave()].sort(
    (a, b) => Number(b.status === 'pending') - Number(a.status === 'pending') || b.appliedOn.localeCompare(a.appliedOn) || b.from.localeCompare(a.from),
  )
}

// ── Console Academics and Exams (Prompt 22) ──
/**
 * Where one exam paper (class × subject) stands for the exam cell: published with its exam; moderated once the
 * submission is approved; submitted when the teacher submitted it or every student has marks or is absent (so the
 * Mid-term shows 17 of 24, like getExamProgress); a draft when some marks are in; otherwise not started.
 */
export function getPaperStatus(examId: string, sectionId: string, subjectId: string): PaperCell {
  // Prompt 25: a paper from the API, by the shared rule (shared/exams.ts paperStage). An API session never falls back
  // to the mock: a paper the list didn't name hasn't started.
  if (api()) {
    const paper = cachedPaper(examId, sectionId, subjectId)
    const cachedExamOf = cachedExam(examId)
    if (!paper || !cachedExamOf) return { examId, sectionId, subjectId, status: 'not_started', entered: 0, total: 0 }
    const status = paperStage(cachedExamOf.status, paper.status, paper.entered, paper.total)
    return { examId, sectionId, subjectId, status, entered: paper.entered, total: paper.total, submission: submissionOf(paper) }
  }
  const exam = findExam(examId)
  const rows = getMarks(examId, sectionId, subjectId)
  const entered = rows.filter((m) => m.marks != null || m.absent).length
  const submission = getMarkSubmission(examId, sectionId, subjectId)
  const status: PaperStatus =
    exam?.status === 'published'
      ? 'published'
      : submission?.status === 'approved'
        ? 'moderated'
        : submission || (rows.length > 0 && entered === rows.length)
          ? 'submitted'
          : entered > 0
            ? 'draft'
            : 'not_started'
  return { examId, sectionId, subjectId, status, entered, total: rows.length, submission }
}

/** Every paper of an exam (subjects × sections) with counts by status. Ready to publish once every paper is moderated. */
export function getExamMatrix(examId: string) {
  const exam = findExam(examId)
  if (!exam) return undefined
  const cells = exam.subjects.flatMap(({ subjectId }) => exam.sectionIds.map((sectionId) => getPaperStatus(examId, sectionId, subjectId)))
  const counts: Record<PaperStatus, number> = { not_started: 0, draft: 0, submitted: 0, moderated: 0, published: 0 }
  for (const c of cells) counts[c.status] += 1
  return { exam, cells, counts, readyToPublish: exam.status !== 'published' && cells.length > 0 && counts.moderated === cells.length }
}

export interface ExamScore {
  studentId: string
  name: string
  sectionId: string
  rollNo: number
  /** Marks across the papers the student sat. */
  total: number
  max: number
  /** 0–100; null when nothing is marked. */
  pct: number | null
  /** Every paper has marks. */
  complete: boolean
}

/** Each student's overall result in an exam, across every class in it, in class and roll order. */
export function getExamScores(examId: string): ExamScore[] {
  // Prompt 26: from the API's analysis of the exam's frozen report cards.
  if (api()) {
    return (cachedScores(examId) ?? []).map((s) => ({ studentId: s.studentId, name: s.name, sectionId: s.sectionId, rollNo: s.rollNo, total: s.total, max: s.max, pct: s.pct, complete: s.complete }))
  }
  const exam = live().exams.find((e) => e.id === examId)
  if (!exam) return []
  const byKey = new Map(live().marks.filter((m) => m.examId === examId).map((m) => [`${m.studentId}|${m.subjectId}`, m]))
  return exam.sectionIds.flatMap((sectionId) =>
    getStudentsBySection(sectionId).map((s) => {
      const scored = exam.subjects.flatMap((sub) => {
        const m = byKey.get(`${s.id}|${sub.subjectId}`)
        return m?.marks != null ? [{ got: m.marks, max: sub.maxMarks }] : []
      })
      const total = scored.reduce((a, x) => a + x.got, 0)
      const max = scored.reduce((a, x) => a + x.max, 0)
      return { studentId: s.id, name: fullName(s), sectionId, rollNo: s.rollNo, total, max, pct: max ? (total / max) * 100 : null, complete: scored.length === exam.subjects.length }
    }),
  )
}

/** The published exam before this one that shares a class (Unit Test 1 for the Mid-term). */
export function getPreviousPublishedExam(examId: string): Exam | undefined {
  const exams = getAllExams()
  const i = exams.findIndex((e) => e.id === examId)
  if (i < 0) return undefined
  const exam = exams[i]
  return exams.slice(i + 1).find((e) => e.status === 'published' && e.sectionIds.some((s) => exam.sectionIds.includes(s)))
}

/**
 * Everything on a student's CBSE-style report card for an exam: marks and grades (getExamResult), guardians, the class
 * teacher and principal, attendance so far this year (daily view), co-scholastic grades and the class teacher's
 * term remark (termRemarks; the monthly reports keep their "this month" remarks).
 */
export function getReportCard(studentId: string, examId: string): ReportCardView | undefined {
  // Prompt 26: the frozen card from the API (or, before publishing, the exam cell's preview), as it was issued.
  if (api()) {
    const found = cachedCard(studentId, examId)
    return found ? reportCardViewOf(found.card, examOfCard(found.card, examId), found.published) : undefined
  }
  const student = getStudent(studentId)
  const result = getExamResult(examId, studentId)
  if (!student || !result) return undefined
  const section = getSection(student.sectionId)
  const guardians = getGuardiansOf(studentId)
  const records = getDailyAttendance(studentId, '').filter((r) => r.status !== 'holiday')
  const attended = records.reduce((a, r) => a + (r.status === 'present' || r.status === 'late' ? 1 : r.status === 'halfday' ? 0.5 : 0), 0)
  const grades = coScholasticGrades[studentId]
  return {
    student,
    result,
    classTeacher: section ? getStaff(section.classTeacherId)?.name : undefined,
    principal: staff.find((s) => s.designation === 'Principal')?.name,
    father: guardians.find((g) => g.relation === 'father')?.name,
    mother: guardians.find((g) => g.relation === 'mother')?.name,
    attendance: { attended, working: records.length, pct: attendancePctOf(records), from: records[0]?.date, to: records[records.length - 1]?.date },
    coScholastic: CO_SCHOLASTIC_AREAS.map((area, i) => ({ area, grade: grades?.[i] ?? 'B' })),
    remark: termRemarks[studentId] ?? `${student.firstName} has made steady progress this term.`,
    published: result.exam.status === 'published',
  }
}

/**
 * The students a class's report cards are for, in roll order: in an API session the students of the loaded cards (the
 * class as the exam froze it, or as the preview sees it now); in a mock session the class.
 */
export function getReportCardRoster(examId: string, sectionId: string): Student[] {
  if (api()) return (cachedSectionCards(examId, sectionId)?.cards ?? []).map(studentOfCard)
  return getStudentsBySection(sectionId)
}

// ── Console Communication (Prompt 23) ──
/**
 * The school calendar: the fixture events plus events added in the console (Add event, Karnataka holidays, PTMs), in
 * date order. getEventsOn, getUpcomingEvents and getHoliday read it, so parents and staff see console events too.
 */
export function getCalendarEvents(): CalendarEvent[] {
  // Prompt 22: the API's events plus the school's holidays (one list), in date order.
  if (api() && (commsLoaded().calendar || !demoFallback())) return [...cachedEvents()].sort((a, b) => a.date.localeCompare(b.date))
  return [...calendarEvents, ...live().extraEvents].sort((a, b) => a.date.localeCompare(b.date))
}

/** Who an event is for. Console events keep the audience chosen when they were added; fixture events are for the whole school. */
export const getEventAudience = (eventId: string) =>
  (api() ? cachedEventMeta(eventId)?.audience : undefined) ?? live().eventAudiences[eventId] ?? 'Whole school'

/** Added in the console this session. */
export const isConsoleEvent = (eventId: string) =>
  api() ? Boolean(cachedEventMeta(eventId)?.addedHere) : live().extraEvents.some((e) => e.id === eventId)

/** 2026-27 holidays on HR's list (Karnataka), June to March, that aren't on the school calendar yet. */
export function getHolidaysToImport() {
  // Prompt 22: the API's calendar reads the holiday list itself, so there is nothing to import.
  if (api()) return []
  const events = getCalendarEvents()
  return getHolidays().filter(
    (h) => h.date >= '2026-06-01' && h.date <= '2027-03-31' && !holidayNames[h.date] && !events.some((e) => e.type === 'holiday' && e.date <= h.date && h.date <= (e.endDate ?? e.date)),
  )
}

export interface AudienceReach {
  recipients: number
  whatsapp: number
  /** Not on WhatsApp: reached by SMS when the fallback is on. */
  sms: number
  unit: 'parents' | 'staff' | 'numbers'
}

/** Parents (every guardian) of a set of students, and how many of them are on WhatsApp. */
function familiesOf(list: Student[]) {
  const people = [...new Set(list.flatMap((s) => s.guardianIds))].map((id) => getGuardian(id)).filter((g): g is Guardian => Boolean(g))
  return { parents: people.length, whatsapp: people.filter((g) => g.hasWhatsApp).length }
}

/**
 * How many people a circular's audience reaches. Sample sections count their real guardians; other sections are sized
 * from their strength at the sample's parents per student and WhatsApp share. Routes count the sample families.
 */
export function getAudienceReach(audience: string): AudienceReach {
  const all = live().students
  const sample = familiesOf(all)
  const waShare = sample.parents ? sample.whatsapp / sample.parents : 0.8
  const custom = audience.match(/^Custom list · (\d+)/)
  if (custom) {
    const n = Number(custom[1])
    const wa = Math.round(n * waShare)
    return { recipients: n, whatsapp: wa, sms: n - wa, unit: 'numbers' }
  }
  if (audience === 'All staff') {
    const n = consoleStats.teachers + staff.filter((s) => s.type === 'non-teaching').length
    return { recipients: n, whatsapp: n, sms: 0, unit: 'staff' }
  }
  const route = routes.find((r) => audience === `${r.name} parents`)
  if (route) {
    const f = familiesOf(all.filter((s) => s.routeId === route.id))
    return { recipients: f.parents, whatsapp: f.whatsapp, sms: f.parents - f.whatsapp, unit: 'parents' }
  }
  const perStudent = all.length ? sample.parents / all.length : 1.8
  const range = audience.match(/^Classes (\d+)[–-](\d+) parents$/)
  let recipients = 0
  let whatsapp = 0
  for (const sec of schoolSections) {
    const cls = Number(sec.className)
    const match =
      audience === 'All parents' ||
      audience === `Class ${sec.className} parents` ||
      audience === `Class ${sec.className}-${sec.sectionName} parents` ||
      Boolean(range && cls >= Number(range[1]) && cls <= Number(range[2]))
    if (!match) continue
    if (sec.sample) {
      const f = familiesOf(all.filter((s) => s.sectionId === sec.id))
      recipients += f.parents
      whatsapp += f.whatsapp
    } else {
      const p = Math.round(sec.strength * perStudent)
      recipients += p
      whatsapp += Math.round(p * waShare)
    }
  }
  return { recipients, whatsapp, sms: recipients - whatsapp, unit: 'parents' }
}

export interface CircularStatsView {
  recipients: number
  delivered: number
  read: number
  /** Still not reached. */
  failed: number
  /** Not reached when it first went out (before any resend). */
  failedAtSend: number
  resent: boolean
  whatsapp: number
  sms: number
  cost?: number
  /** Prompt 22: messages (or a resend) still on their way: the figures are moving and a resend waits. */
  settling?: boolean
  /** Prompt 22: nothing could reach them (no app; WhatsApp and SMS off for them). Not counted as failed. */
  unreachable?: number
}

/** A circular's figures. Delivered and read come from the announcement; circulars sent before the console are sized from their audience. */
export function getCircularStats(announcementId: string): CircularStatsView | undefined {
  // Prompt 22: the API's figures (delivered from message_log and the app, read when opened).
  if (api() && (commsLoaded().console || !demoFallback())) return cachedStats(announcementId)
  const a = live().announcements.find((x) => x.id === announcementId)
  if (!a) return undefined
  const meta = live().circularStats[announcementId]
  const reach = getAudienceReach(a.audience)
  const recipients = meta?.recipients ?? Math.max(reach.recipients, a.delivered)
  // A circular with nothing delivered yet (e.g. just sent from the principal's panel) is still going out, not failed.
  const failed = meta || a.delivered > 0 ? Math.max(0, recipients - a.delivered) : 0
  return {
    recipients,
    delivered: a.delivered,
    read: a.read,
    failed,
    failedAtSend: meta?.failed ?? failed,
    resent: Boolean(meta?.resent),
    whatsapp: meta?.whatsapp ?? (a.channels.includes('whatsapp') ? reach.whatsapp : 0),
    sms: meta?.sms ?? (a.channels.includes('sms') ? reach.sms : 0),
    cost: meta?.cost,
  }
}

/** unreachable (Prompt 22): no app account and no WhatsApp or SMS for them; not a delivery failure. */
export type RecipientStatus = 'read' | 'delivered' | 'failed' | 'resent' | 'unreachable'

export interface CircularRecipient {
  id: string
  name: string
  detail: string
  channel: 'WhatsApp' | 'SMS' | 'App'
  status: RecipientStatus
}

/** A stable 0–1 number for a string (FNV-1a with a final mix), used to order recipients without a random stream. */
function unitHash(s: string) {
  let h = 2166136261
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  h ^= h >>> 16
  h = Math.imul(h, 0x85ebca6b)
  h ^= h >>> 13
  h = Math.imul(h, 0xc2b2ae35)
  h ^= h >>> 16
  return (h >>> 0) / 4294967296
}

/**
 * Who a circular went to, with each person's status. Statuses are dealt out in the circular's proportions (exactly
 * when the list is the whole audience), in a stable order per circular. Parents are listed for the sample sections
 * (lists show sample sections; totals show the whole audience). Custom lists aren't kept.
 */
export function getCircularRecipients(announcementId: string): CircularRecipient[] {
  if (api() && (commsLoaded().console || !demoFallback())) return cachedRecipients(announcementId) ?? []
  const a = live().announcements.find((x) => x.id === announcementId)
  const st = getCircularStats(announcementId)
  if (!a || !st || !st.recipients || /^Custom list/.test(a.audience)) return []
  let people: Omit<CircularRecipient, 'status'>[]
  if (a.audience === 'All staff') {
    const channel: CircularRecipient['channel'] = a.channels.includes('whatsapp') ? 'WhatsApp' : 'App'
    people = staff.map((s) => ({ id: s.id, name: s.name, detail: s.designation, channel }))
  } else {
    const out = new Map<string, Omit<CircularRecipient, 'status'>>()
    for (const s of live().students) {
      if (!isForStudent(a, s)) continue
      for (const gid of s.guardianIds) {
        const g = getGuardian(gid)
        if (!g || out.has(gid)) continue
        const channel: CircularRecipient['channel'] = g.hasWhatsApp && a.channels.includes('whatsapp') ? 'WhatsApp' : a.channels.includes('sms') ? 'SMS' : 'App'
        out.set(gid, { id: gid, name: g.name, detail: `Parent of ${fullName(s)} · ${sectionLabel(s.sectionId)}`, channel })
      }
    }
    people = [...out.values()]
  }
  const n = people.length
  const failN = Math.round((n * st.failedAtSend) / st.recipients)
  const readN = Math.round((n * st.read) / st.recipients)
  const key = (id: string) => unitHash(`${announcementId}|${id}`)
  const rank = new Map([...people].sort((x, y) => key(x.id) - key(y.id)).map((p, i) => [p.id, i]))
  return people.map((p) => {
    const r = rank.get(p.id) ?? 0
    const status: RecipientStatus = r < failN ? (st.resent ? 'resent' : 'failed') : r < failN + readN ? 'read' : 'delivered'
    return { ...p, status }
  })
}

/** Message templates with this session's edits applied. */
/** The console's sent circulars, newest first (the Sent tab). */
export function getSentCirculars(): Announcement[] {
  if (api() && (commsLoaded().console || !demoFallback())) return cachedSent()
  return [...live().announcements].sort((a, b) => b.sentAt.localeCompare(a.sentAt))
}

/** Circulars waiting for their time (the Sent tab's first rows). */
export function getScheduledCirculars(): ScheduledCircular[] {
  if (api() && (commsLoaded().console || !demoFallback())) return cachedScheduled()
  return live().scheduledCirculars
}

/** Whether a circular's attachment is a stored file the reader can download (API sessions; the mock previews it). */
export function circularHasFile(id: string): boolean {
  if (!api()) return false
  return Boolean(cachedInboxItem(id)?.hasFile ?? cachedSent().find((a) => a.id === id)?.hasFile)
}

/** The sections a circular can go to (Compose, Send circular): this year's, highest class first. */
export function getCircularSections(): { id: string; className: string; sectionName: string }[] {
  const byClass = (a: { className: string; sectionName: string }, b: { className: string; sectionName: string }) =>
    (Number(b.className) || 0) - (Number(a.className) || 0) || a.sectionName.localeCompare(b.sectionName)
  if (api()) {
    const people = usePeopleCache.getState()
    if (people.loaded.sections || !demoFallback()) {
      return Object.values(people.sections)
        .map((s) => ({ id: s.id, className: s.className, sectionName: s.sectionName }))
        .sort(byClass)
    }
  }
  return schoolSections.map((s) => ({ id: s.id, className: s.className, sectionName: s.sectionName })).sort(byClass)
}

/** The classes a circular can go to, highest first. */
export function getCircularClasses(): string[] {
  return [...new Set(getCircularSections().map((s) => s.className))]
}

export function getTemplates(): MessageTemplate[] {
  // Prompt 22: the school's own templates from the API.
  if (api() && (commsLoaded().templates || !demoFallback())) return cachedTemplates()
  const edits = live().templateEdits
  return COMM_TEMPLATES.map((t) => (edits[t.id] ? { ...t, ...edits[t.id] } : t))
}

export interface PtmSetup extends ConsolePtm {
  /** The Saturday 12 Sep PTM parents book in the app. */
  fixture: boolean
  invitedAt?: string
}

/** The fixture PTM (with the four sample class teachers) and PTMs set up in the console. */
export function getPtmSetups(): PtmSetup[] {
  // Prompt 23: the school's PTMs from the API (a parent's: their children's; the console's: every one).
  if (threadsFromApi('ptms')) {
    return threadsCache().ptms.map((p) => ({
      eventId: p.eventId,
      date: p.date,
      start: p.start,
      end: p.end,
      slotMinutes: p.slotMinutes,
      teacherIds: p.teacherIds,
      sectionIds: p.sectionIds,
      fixture: false,
      ...(p.invitedAt ? { invitedAt: p.invitedAt } : {}),
    }))
  }
  const invited = live().ptmInvitedAt
  const fixture: PtmSetup = {
    eventId: PTM.eventId,
    date: PTM.date,
    start: PTM.start,
    end: PTM.end,
    slotMinutes: PTM.slotMinutes,
    teacherIds: sections.map((s) => s.classTeacherId),
    sectionIds: sections.map((s) => s.id),
    fixture: true,
    invitedAt: invited[PTM.eventId] ?? live().announcements.find((a) => a.id === 'an-1')?.sentAt,
  }
  return [fixture, ...live().consolePtms.map((p) => ({ ...p, fixture: false, invitedAt: invited[p.eventId] }))]
}

const minutesOf = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3))
const timeOf = (m: number) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`

/**
 * A PTM's teachers × slots. A slot is booked by a parent in the app (store ptmBookings: this session's parents, e.g.
 * the Sharmas' booking from the parent Calendar) or, for the fixture PTM, by another family (ptmTakenSlots).
 */
export function getPtmGrid(eventId: string) {
  const setup = getPtmSetups().find((p) => p.eventId === eventId)
  if (!setup) return undefined
  if (threadsFromApi('ptms')) {
    // The API's grid: each teacher's slots with the family that booked it (in the app, or before ZoCampus).
    const ptm = threadsCache().ptms.find((p) => p.eventId === eventId)!
    const times = ptmSlotTimes(ptm.start, ptm.end, ptm.slotMinutes)
    const rows = ptm.teachers.map((t) => ({
      staffId: t.id,
      name: t.name,
      classLabel: t.classLabel,
      designation: t.designation,
      slots: times.map((time) => {
        const b = ptm.grid.find((x) => x.staffId === t.id && x.time === time)
        return b ? { time, booked: true, inApp: b.inApp, parent: b.parent, student: b.student } : { time, booked: false, inApp: false, parent: undefined, student: undefined }
      }),
    }))
    const booked = rows.reduce((n, r) => n + r.slots.filter((x) => x.booked).length, 0)
    const inApp = rows.reduce((n, r) => n + r.slots.filter((x) => x.inApp).length, 0)
    return { setup, times, rows, booked, inApp, total: rows.length * times.length, sectionLabels: ptm.sectionLabels }
  }
  const times: string[] = []
  for (let m = minutesOf(setup.start); m + setup.slotMinutes <= minutesOf(setup.end); m += setup.slotMinutes) times.push(timeOf(m))
  const bookings = live().ptmBookings.filter((b) => b.eventId === eventId)
  const rows = setup.teacherIds.map((staffId) => {
    const own = sections.find((s) => s.classTeacherId === staffId)
    return {
      staffId,
      name: getStaff(staffId)?.name ?? staffId,
      classLabel: own ? sectionLabel(own.id) : undefined,
      designation: getStaff(staffId)?.designation,
      slots: times.map((time) => {
        const b = bookings.find((x) => x.staffId === staffId && x.time === time)
        if (b) {
          const st = getStudent(b.studentId)
          const g = st ? getGuardian(st.guardianIds[0]) : undefined
          return { time, booked: true, inApp: true, parent: g?.name ?? 'Parent', student: st ? fullName(st) : b.studentId }
        }
        const taken = setup.fixture && (ptmTakenSlots[staffId] ?? []).includes(time) ? ptmTakenBy[`${staffId}|${time}`] : undefined
        return taken ? { time, booked: true, inApp: false, parent: taken.guardianName, student: taken.studentName } : { time, booked: false, inApp: false, parent: undefined, student: undefined }
      }),
    }
  })
  const booked = rows.reduce((n, r) => n + r.slots.filter((s) => s.booked).length, 0)
  const inApp = rows.reduce((n, r) => n + r.slots.filter((s) => s.inApp).length, 0)
  return { setup, times, rows, booked, inApp, total: rows.length * times.length }
}

type QueryRow = ReturnType<typeof live>['queries'][number]

/** Who a query is with: the console's assignment, else the category's team (Academics → the class teacher). */
export function getQueryAssignee(q: QueryRow): string | undefined {
  if (threadsFromApi('queries')) return threadsCache().queries.find((x) => x.id === q.id)?.assigneeId
  const assigned = live().queryAssignees[q.id]
  if (assigned) return assigned
  if (q.category === 'Academics') {
    const s = getStudent(q.studentId)
    return s ? getSection(s.sectionId)?.classTeacherId : undefined
  }
  return QUERY_TEAM[q.category].staffId
}

/** Hours between two "YYYY-MM-DDTHH:MM" times (fixed dates, not the clock). */
function hoursBetween(from: string, to: string) {
  const at = (s: string) => {
    const [d, t = '00:00'] = s.split('T')
    const [y, m, day] = d.split('-').map(Number)
    const [hh, mm] = t.split(':').map(Number)
    return new Date(y, m - 1, day, hh, mm).getTime()
  }
  return (at(to) - at(from)) / 3_600_000
}

/** Parents' queries for the console, most recently updated first, with the assignee and age (open time so far, or time to resolve). */
export function getQueryTickets(): QueryTicket[] {
  // Prompt 23: the API's queries, with the age and pill from the server's timestamps and clock.
  if (threadsFromApi('queries')) {
    return [...threadsCache().queries]
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .map((q) => ({
        query: q,
        studentName: q.studentName,
        classLabel: q.classLabel,
        guardianName: q.guardianName,
        guardianPhone: q.guardianPhone,
        assigneeId: q.assigneeId,
        assigneeName: q.assigneeName,
        ageHours: q.ageHours,
        pill: q.pill,
      }))
  }
  const now = `${TODAY_ISO}T${NOW_TIME}`
  return [...live().queries]
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .map((q) => {
      const student = getStudent(q.studentId)
      const guardian = getGuardian(q.guardianId)
      const assigneeId = getQueryAssignee(q)
      const ageHours = hoursBetween(q.createdAt, q.status === 'resolved' ? q.updatedAt : now)
      return {
        query: q,
        studentName: student ? fullName(student) : q.studentId,
        classLabel: student ? sectionLabel(student.sectionId) : '',
        guardianName: guardian?.name,
        guardianPhone: guardian?.phone,
        assigneeId,
        assigneeName: assigneeId ? getStaff(assigneeId)?.name : undefined,
        ageHours,
        pill: responsePill(ageHours),
      }
    })
}

/** A parent query as the console's Queries tab lists it. */
export interface QueryTicket {
  query: ParentQuery
  studentName: string
  /** "10-A" */
  classLabel: string
  guardianName?: string
  guardianPhone?: string
  assigneeId?: string
  assigneeName?: string
  ageHours: number
  pill: 'good' | 'warn' | 'bad'
}

/** Options for the console's Create PTM panel: this year's classes and the teachers (class teachers first). */
export function getPtmPlanningOptions(): {
  sections: { id: string; label: string }[]
  teachers: { id: string; name: string; detail: string }[]
  classTeacherIds: string[]
} {
  if (api() && (usePeopleCache.getState().loaded.sections || !demoFallback())) {
    const list = Object.values(usePeopleCache.getState().sections).sort(
      (a, b) => (Number(b.className) || 0) - (Number(a.className) || 0) || a.sectionName.localeCompare(b.sectionName),
    )
    const classTeacherIds = [...new Set(list.map((s) => s.classTeacherId).filter((id): id is string => Boolean(id)))]
    const teaching = getAllStaff().filter((s) => s.type === 'teaching')
    const ordered = [
      ...classTeacherIds.flatMap((id) => teaching.filter((s) => s.id === id)),
      ...teaching.filter((s) => !classTeacherIds.includes(s.id)),
    ]
    return {
      sections: list.map((s) => ({ id: s.id, label: `${s.className}-${s.sectionName}` })),
      teachers: ordered.map((s) => {
        const own = list.find((x) => x.classTeacherId === s.id)
        return { id: s.id, name: s.name, detail: own ? `Class teacher, ${own.className}-${own.sectionName}` : (s.designation ?? '') }
      }),
      classTeacherIds,
    }
  }
  const classTeacherIds = sections.map((s) => s.classTeacherId)
  // Class teachers first, then everyone else who teaches the sample classes.
  const ids = [...new Set([...classTeacherIds, ...Object.values(TEACHING).flatMap((m) => Object.values(m))])]
  return {
    sections: sections.map((s) => ({ id: s.id, label: sectionLabel(s.id) })),
    teachers: ids.map((id) => {
      const own = sections.find((s) => s.classTeacherId === id)
      return { id, name: getStaff(id)?.name ?? id, detail: own ? `Class teacher, ${sectionLabel(own.id)}` : (getStaff(id)?.designation ?? '') }
    }),
    classTeacherIds,
  }
}
// #endregion track-staff selectors

// #region track-console selectors
export interface SchoolRegisterRow {
  sectionId: string
  /** "7-C" */
  label: string
  classTeacher: string
  classTeacherId?: string
  total: number
  /** Undefined until the morning register is submitted. */
  present?: number
  markedAt?: string
  /** Display name of whoever submitted it. */
  markedBy?: string
  /** The section's students are on ZoCampus (marked by name); otherwise it takes a head count. */
  onSchoolOs?: boolean
}

/** Sections on the console's Today from the API (Prompt 14): the morning register, else the head count. */
function apiSchoolRegisters(): SchoolRegisterRow[] | undefined {
  const overview = cachedOverview(attendanceToday())
  if (overview === undefined) return demoFallback() ? undefined : []
  return (overview?.sections ?? []).map((s) => {
    const base = { sectionId: s.sectionId, label: s.label, classTeacher: s.classTeacher, classTeacherId: s.classTeacherId, onSchoolOs: s.enrolled > 0 }
    const day = s.morning ?? s.headcount
    return day ? { ...base, total: day.total, present: day.present, markedAt: day.markedAt, markedBy: day.markedBy } : { ...base, total: s.enrolled }
  })
}

/** The strength of a section still on paper (a head count's class size): its last count, or the demo's fixture. */
export function getSectionStrength(sectionId: string): number | undefined {
  if (api()) {
    const section = cachedOverview(attendanceToday())?.sections.find((s) => s.sectionId === sectionId)
    const known = section?.headcount?.total ?? section?.lastTotal
    if (known || !demoFallback()) return known
  }
  return schoolSections.find((s) => s.id === sectionId)?.strength
}

/** Sections whose students are on ZoCampus (the monthly register's choice), highest class first. */
export function getRegisterSections(): { id: string; label: string }[] {
  const byClass = (a: { className: string; sectionName: string }, b: { className: string; sectionName: string }) =>
    Number(b.className) - Number(a.className) || a.sectionName.localeCompare(b.sectionName)
  if (api()) {
    const overview = cachedOverview(attendanceToday())
    if (overview !== undefined || !demoFallback()) {
      return (overview?.sections ?? []).filter((s) => s.enrolled > 0).sort(byClass).map((s) => ({ id: s.sectionId, label: s.label }))
    }
  }
  return schoolSections
    .filter((s) => getStudentsBySection(s.id).length > 0)
    .sort(byClass)
    .map((s) => ({ id: s.id, label: `${s.className}-${s.sectionName}` }))
}

/** A student the API listed but the people cache doesn't hold (a roster or an absentee): enough to show a name. */
function listedStudent(r: { id: string; admissionNo?: string; firstName: string; lastName: string; rollNo: number }, sectionId: string): Student {
  return {
    id: r.id,
    admissionNo: r.admissionNo ?? '',
    firstName: r.firstName,
    lastName: r.lastName,
    sectionId,
    rollNo: r.rollNo,
    dob: '',
    gender: 'O' as Student['gender'],
    house: '',
    guardianIds: [],
    siblingIds: [],
    apaarId: '',
    attendancePct: 0,
    feeStatus: 'due' as const,
  }
}

/** The monthly register's students, in roll order: the API's roster for that month, else the section's students. */
export function getMonthRoster(sectionId: string, month: string): Student[] {
  const roster = api() ? cachedMonthRoster(sectionId, month) : undefined
  if (!roster) return api() && !demoFallback() ? [] : getStudentsBySection(sectionId)
  return roster.map((r) => getStudent(r.id) ?? listedStudent(r, sectionId))
}

/** Today's morning register for every section in the school, in class order. The sample sections read the live store. */
export function getSchoolRegisters(): SchoolRegisterRow[] {
  if (api()) {
    const rows = apiSchoolRegisters()
    if (rows) return rows
  }
  const headcounts = live().sectionHeadcounts.filter((h) => h.date === TODAY_ISO)
  return schoolSections.map((s) => {
    const base = { sectionId: s.id, label: `${s.className}-${s.sectionName}`, classTeacher: s.classTeacher, classTeacherId: s.classTeacherId, onSchoolOs: s.sample || getStudentsBySection(s.id).length > 0 }
    // A register marked on ZoCampus (sample sections, or students imported / admitted this session).
    const reg = getPeriodRegister(s.id)
    if (reg) {
      // Registers without a recorded marker were taken by the class teacher.
      return { ...base, total: reg.total, present: reg.present, markedAt: reg.markedAt, markedBy: reg.markedBy ? (getStaff(reg.markedBy)?.name ?? reg.markedBy) : s.classTeacher }
    }
    // A head count recorded in the console for a section still on paper.
    const hc = headcounts.find((h) => h.sectionId === s.id)
    if (hc) return { ...base, total: hc.total, present: hc.present, markedAt: hc.markedAt, markedBy: getStaff(hc.markedBy)?.name ?? hc.markedBy }
    if (s.sample) return { ...base, total: getStudentsBySection(s.id).length }
    return { ...base, total: s.strength, present: s.register?.present, markedAt: s.register?.markedAt, markedBy: s.register ? s.classTeacher : undefined }
  })
}

/** Students absent today in the daily view (their latest register today), in section and roll order. */
export function getTodayAbsentees(): { student: Student; period?: number }[] {
  if (api()) {
    const overview = cachedOverview(attendanceToday())
    if (overview !== undefined || !demoFallback()) {
      return (overview?.absentees ?? []).map((a) => ({
        student: getStudent(a.studentId) ?? listedStudent({ ...a, id: a.studentId }, a.sectionId),
        period: a.period,
      }))
    }
  }
  const latest = new Map<string, AttendanceRecord>()
  for (const r of live().attendance) {
    if (r.date !== TODAY_ISO) continue
    const prev = latest.get(r.studentId)
    if (!prev || (r.period ?? 0) >= (prev.period ?? 0)) latest.set(r.studentId, r)
  }
  return live()
    .students.filter((s) => latest.get(s.id)?.status === 'absent')
    .sort((a, b) => a.sectionId.localeCompare(b.sectionId) || a.rollNo - b.rollNo)
    .map((student) => ({ student, period: latest.get(student.id)?.period }))
}

/** One row of the corrections audit: a student's change, or a teacher's register correction (count only). */
export interface CorrectionRow {
  id: string
  date: string
  sectionId: string
  period?: number
  studentId?: string
  from?: ConsoleAttendanceStatus
  to?: ConsoleAttendanceStatus
  /** Register-level corrections: how many students changed. */
  changes?: number
  reason: string
  /** Display name */
  by: string
  at: string
  /** The student's name as the API recorded it (they may not be among the caller's people). */
  studentName?: string
}

/**
 * Every attendance correction: per-student notes (student profile and console registers) plus teachers' register
 * corrections from the Mark attendance screen that have no per-student detail. Newest first.
 */
export function getAllAttendanceCorrections(): CorrectionRow[] {
  // Prompt 14: the API's corrections, one row per student changed; the demo falls back to the mock until they load.
  if (api()) {
    const rows = cachedOfficeCorrections()
    if (rows || !demoFallback()) return rows ?? []
  }
  const { attendanceAudit, attendanceCorrections, students } = live()
  const sectionOf = new Map(students.map((s) => [s.id, s.sectionId]))
  const perStudent: CorrectionRow[] = attendanceAudit.map((a) => ({ ...a, sectionId: sectionOf.get(a.studentId) ?? '' }))
  const covered = new Set(perStudent.map((r) => `${r.sectionId}|${r.date}|${r.period ?? ''}|${r.reason}`))
  const registers: CorrectionRow[] = attendanceCorrections
    .filter((c) => !covered.has(`${c.sectionId}|${c.date}|${c.period ?? ''}|${c.reason}`))
    .map((c) => ({ id: c.id, date: c.date, sectionId: c.sectionId, period: c.period, changes: c.changes, reason: c.reason, by: getStaff(c.by)?.name ?? c.by, at: c.at }))
  return [...perStudent, ...registers].sort((a, b) => b.date.localeCompare(a.date) || b.at.localeCompare(a.at))
}

export interface SyllabusGapRow {
  id: string
  sectionId: string
  subjectId: string
  teacherId: string
  expectedPct: number
  actualPct: number
  /** expected − actual, in percentage points (negative = ahead). */
  gap: number
  lastUpdated?: string
}

/** Tracked class-subject plans across the school with their gap to schedule, largest gap first. The sample plans are live. */
export function getSchoolSyllabus(): SyllabusGapRow[] {
  // Prompt 24: the API's plans with the server's figures (tracked rows included), so every screen agrees with it.
  if (learningPlans()) {
    return cachedPlans()
      .map((p) => {
        const meta = cachedPlanMeta(p.id)
        const figures = meta ?? { ...getSyllabusProgress(p), gap: 0 }
        const gap = meta ? meta.gap : figures.expectedPct - figures.actualPct
        return { id: p.id, sectionId: p.sectionId, subjectId: p.subjectId, teacherId: p.teacherId, expectedPct: figures.expectedPct, actualPct: figures.actualPct, gap, lastUpdated: p.lastUpdated }
      })
      .sort((a, b) => b.gap - a.gap)
  }
  const plans = live().syllabus.map((p) => {
    const { actualPct, expectedPct } = getSyllabusProgress(p)
    return { id: p.id, sectionId: p.sectionId, subjectId: p.subjectId, teacherId: p.teacherId, expectedPct, actualPct, gap: expectedPct - actualPct, lastUpdated: p.lastUpdated }
  })
  const rest = syllabusSnapshots.map((s) => ({ ...s, id: `snap-${s.sectionId}-${s.subjectId}`, gap: s.expectedPct - s.actualPct }))
  return [...plans, ...rest].sort((a, b) => b.gap - a.gap)
}

export type AttentionKind = 'syllabus-behind' | 'low-attendance' | 'stale-progress' | 'fees-pending' | 'unmarked-registers'

export interface AttentionAlert {
  kind: AttentionKind
  status: ConsoleStatusKey
  title: string
  meta: string
  count: number
  /** API sessions (Prompt 27): the server's alert, so a translated screen words it from the same numbers. */
  api?: ApiAttentionAlert
}

const alertPlural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`

/** The server's alert in the console's English (the principal's screens re-word it from `api`). */
function alertFromApi(a: ApiAttentionAlert): AttentionAlert {
  const base = { kind: a.kind, status: a.status, count: a.count, api: a }
  switch (a.kind) {
    case 'syllabus-behind':
      return {
        ...base,
        title: `${alertPlural(a.count, 'class', 'classes')} more than ${BEHIND_GAP}% behind syllabus`,
        meta: a.items.map((i) => `${i.classLabel} ${i.subject} (${i.gap}% behind)`).join(', '),
      }
    case 'low-attendance':
      return { ...base, title: `${alertPlural(a.count, 'student', 'students')} below ${a.threshold}% attendance`, meta: 'This year, across the school' }
    case 'stale-progress':
      return {
        ...base,
        title: `${alertPlural(a.count, 'teacher', 'teachers')} ${a.count === 1 ? "hasn't" : "haven't"} updated progress this week`,
        meta: a.teachers.join(', '),
      }
    case 'fees-pending':
      return {
        ...base,
        title: `${alertPlural(a.count, 'student', 'students')} with pending fees · ${consoleINRShort(a.outstandingPaise / 100)}`,
        meta: a.feeDue ? `${a.feeDue.title} · ${formatDate(parseISODate(a.feeDue.date))}` : 'Past the due date',
      }
    case 'unmarked-registers':
      return {
        ...base,
        title: `${alertPlural(a.count, 'class', 'classes')} not marked by 10:30`,
        meta: [
          a.unmarked.map((r) => (r.classTeacher ? `${r.label} (${r.classTeacher})` : r.label)).join(', '),
          a.late.length ? `marked late: ${a.late.map((r) => `${r.label} at ${formatTime(r.markedAt)}`).join(', ')}` : '',
        ]
          .filter(Boolean)
          .join(' · '),
      }
  }
}

/**
 * The whole-school figures on the dashboards' tiles (Prompt 27). In an API session they are the server's, worked out
 * from the registers, staff days and syllabus plans (GET /v1/dashboard/school); a figure this role may not see is
 * 'hidden', one not answered yet 'loading', and a screen prints a number only for 'ready'. A dev-switcher session reads
 * the mock's constants. The demo school falls back to them until its dashboard loads; any other school never does.
 */
export function getSchoolFigures(): SchoolFigures {
  if (api() && (schoolDashboardLoaded() || !demoFallback())) return cachedSchoolFigures()
  const { staffAttendance, academicProgress } = consoleStats
  const registers = getSchoolRegisters()
  const marked = registers.filter((r) => r.present != null)
  return {
    today: TODAY_ISO,
    students: ready({ count: consoleStats.students, sections: schoolSections.length }),
    attendance: ready({
      rate: consoleStats.studentAttendance,
      present: marked.reduce((s, r) => s + (r.present ?? 0), 0),
      total: marked.reduce((s, r) => s + r.total, 0),
      sections: registers.length,
      sectionsMarked: marked.length,
      absentToday: getTodayAbsentees().length,
      belowThreshold: STUDENTS_BELOW_75,
      threshold: ATTENDANCE_THRESHOLD,
      studentsCounted: consoleStats.students,
    }),
    staff: ready({ present: staffAttendance.present, total: staffAttendance.total, teaching: consoleStats.teachers, rate: staffAttendance.rate }),
    syllabus: ready({
      actualPct: Math.round(academicProgress.actual * 100),
      expectedPct: Math.round(academicProgress.expected * 100),
      plans: getSchoolSyllabus().length,
    }),
  }
}

/**
 * The school-wide "Needs attention" list (the principal's five alerts). Each screen maps `kind` to its own route.
 * Alerts with nothing to report are left out.
 */
export function getAttentionAlerts(): AttentionAlert[] {
  // Prompt 27: in an API session the alerts are the server's (one list for the admin dashboard and the principal's
  // Today), built from the registers, the plans and the ledger. The demo school falls back to the mock until its
  // dashboard loads; any other school never does.
  if (api() && (schoolDashboardLoaded() || !demoFallback())) return cachedAlerts().map(alertFromApi)
  const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`
  const syllabus = getSchoolSyllabus()
  const behindRows = syllabus.filter((r) => r.gap > BEHIND_GAP)
  const behind = new Set(behindRows.map((r) => r.sectionId))
  const stale = [...new Set(syllabus.filter(isStaleSyllabus).map((r) => r.teacherId))]
  // Registers still open drive the count; sections marked after 10:30 drop out of it and are named as "marked late".
  const registers = getSchoolRegisters()
  const unmarked = registers.filter((r) => r.present == null)
  const late = registers.filter((r) => r.present != null && (r.markedAt ?? '') > '10:30')
  const feeDue = calendarEvents.find((e) => e.type === 'fee_due' && e.date >= TODAY_ISO)
  const fees = getSchoolFeeStats()
  const belowHere = getStudentsBelow75().length

  const alerts: AttentionAlert[] = [
    {
      kind: 'syllabus-behind',
      status: 'bad',
      count: behind.size,
      title: `${plural(behind.size, 'class', 'classes')} more than 10% behind syllabus`,
      meta: behindRows.map((r) => `${sectionLabel(r.sectionId)} ${subjectShort(r.subjectId)} (${r.gap}% behind)`).join(', '),
    },
    {
      kind: 'low-attendance',
      status: 'warn',
      count: STUDENTS_BELOW_75,
      title: `${STUDENTS_BELOW_75} students below ${ATTENDANCE_THRESHOLD}% attendance`,
      meta: `This term, across the school · ${belowHere} of them in the sample sections`,
    },
    {
      kind: 'stale-progress',
      status: 'warn',
      count: stale.length,
      title: `${plural(stale.length, 'teacher', 'teachers')} ${stale.length === 1 ? "hasn't" : "haven't"} updated progress this week`,
      meta: stale.map((id) => getStaff(id)?.name ?? id).join(', '),
    },
    {
      kind: 'fees-pending',
      status: 'warn',
      count: fees.outstandingStudents,
      title: `${fees.outstandingStudents} students with pending fees · ${consoleINRShort(fees.outstanding)}`,
      meta: feeDue ? `${feeDue.title} · ${formatDate(parseISODate(feeDue.date))}` : 'Outstanding this year',
    },
    {
      kind: 'unmarked-registers',
      status: 'neutral',
      count: unmarked.length,
      title: `${plural(unmarked.length, 'class', 'classes')} not marked by 10:30`,
      meta: [
        unmarked.map((r) => `${r.label} (${r.classTeacher})`).join(', '),
        late.length ? `marked late: ${late.map((r) => `${r.label} at ${formatTime(r.markedAt ?? '')}`).join(', ')}` : '',
      ]
        .filter(Boolean)
        .join(' · '),
    },
  ]
  return alerts.filter((a) => a.count > 0)
}

// ── Whole-school fee figures with this session's collections ──
const fixturePaymentIds = new Set(fixturePayments.map((p) => p.id))
const overdueOf = (a: FeeAccount) => a.instalments.filter((i) => i.dueDate < TODAY_ISO).reduce((t, i) => t + instalmentRemaining(i), 0)
const fixtureOverdue = new Map(fixtureFeeAccounts.map((a) => [a.studentId, overdueOf(a)]))

/** Payments made in this session (the fees counter, parents paying online), which the whole-school fixtures don't know about. */
function sessionPayments(): Payment[] {
  return live().payments.filter((p) => p.status === 'success' && !fixturePaymentIds.has(p.id))
}

/**
 * The whole-school fee tiles (dashboard, Fees reports, Principal Today and Money, Ask AI, the fees alert): the schoolStats
 * figures plus this session's collections. Outstanding means past the due date, so it falls by the overdue part a
 * payment or concession cleared; the collection rate is worked out against the same fees billed so far.
 */
export function getSchoolFeeStats(): SchoolStats['fees'] {
  // Prompt 20: in an API session the figures are the server's, worked out from the ledger on its own day. The demo
  // school falls back to the mock until they load; any other school shows nothing until then.
  if (api() && (feeSummaryLoaded() || !demoFallback())) return cachedSchoolFeeStats() ?? NO_FEE_STATS
  const base = consoleStats.fees
  const session = sessionPayments()
  const month = TODAY_ISO.slice(0, 7)
  let cleared = 0
  let clearedStudents = 0
  for (const a of live().feeAccounts) {
    const now = overdueOf(a)
    const before = fixtureOverdue.get(a.studentId)
    if (before === undefined) {
      cleared -= now
      if (now > 0) clearedStudents -= 1
      continue
    }
    cleared += before - now
    if (before > 0 && now === 0) clearedStudents += 1
    if (before === 0 && now > 0) clearedStudents -= 1
  }
  const billedSoFar = base.outstanding / (1 - base.collectionRate)
  const outstanding = Math.max(0, base.outstanding - cleared)
  return {
    collectedToday: base.collectedToday + sumAmount(session.filter((p) => p.date === TODAY_ISO)),
    collectedThisMonth: base.collectedThisMonth + sumAmount(session.filter((p) => p.date.startsWith(month))),
    outstanding,
    outstandingStudents: Math.max(0, base.outstandingStudents - clearedStudents),
    collectionRate: Math.min(1, 1 - outstanding / billedSoFar),
  }
}

/**
 * Whether the whole-school fee figures may be shown as numbers (Prompt 20). A dev-switcher session, and the demo
 * school until the API answers, show the mock's ('ready'). In an API session: 'ready', 'no-dues' (collections only),
 * 'hidden' (this role may not read them) or 'loading'. Screens show "—" for a figure that isn't known.
 */
export function getFeeFiguresState(): FeeFiguresState {
  if (!api()) return 'ready'
  if (!feeSummaryLoaded() && demoFallback()) return 'ready'
  return cachedFeeFiguresState()
}
export type { FeeFiguresState }

const NO_FEE_STATS: SchoolStats['fees'] = { collectedToday: 0, collectedThisMonth: 0, outstanding: 0, outstandingStudents: 0, collectionRate: 1 }

/** The whole-school daily collections (feeCollections) with this session's payments added on their dates. */
function dailyCollections(): DailyCollection[] {
  if (api() && (feeSummaryLoaded() || !demoFallback())) return cachedDailyCollections() ?? []
  const extra = new Map<string, number>()
  for (const p of sessionPayments()) extra.set(p.date, (extra.get(p.date) ?? 0) + p.amount)
  return extra.size ? feeCollections.map((d) => ({ ...d, amount: d.amount + (extra.get(d.date) ?? 0) })) : feeCollections
}

/** Whole-school fee collections: the last `days` days (ending today) and the `days` before them. Includes this session's payments. */
export function getFeeCollection(days = 30) {
  const all = dailyCollections()
  const current = all.slice(-days)
  const previous = all.slice(-2 * days, -days)
  const total = current.reduce((s, d) => s + d.amount, 0)
  const previousTotal = previous.reduce((s, d) => s + d.amount, 0)
  return { current, previous, total, previousTotal, changePct: previousTotal ? ((total - previousTotal) / previousTotal) * 100 : null }
}

// Students console (Prompt 18)
/** Added with "Add student" in this session (shows a "New" pill). */
export const isNewStudent = (id: string) => getNewStudentIds().includes(id)

/** Teacher remark categories (the staff track's Students → Remarks), with display labels. */
export const TEACHER_REMARK_CATEGORIES = [
  { value: 'positive', label: 'Positive' },
  { value: 'attention', label: 'Needs attention' },
  { value: 'academic', label: 'Academic' },
  { value: 'behaviour', label: 'Behaviour' },
] as const

/** One entry on a student's file: a teacher's remark or an office note / incident. */
export interface TimelineEntry {
  id: string
  date: string
  kind: 'remark' | 'incident'
  /** Display label, e.g. "Positive" or "Discipline" */
  category: string
  text: string
  /** Display name */
  by: string
  /** Teacher remarks only. */
  sharedWithParent?: boolean
}

/** Teachers' remarks (studentRemarks, staff track) and the office's notes and incidents (studentNotes), newest first. */
export function getStudentTimeline(studentId: string): TimelineEntry[] {
  const label = (c: string) => TEACHER_REMARK_CATEGORIES.find((x) => x.value === c)?.label ?? c
  const remarks: TimelineEntry[] = live()
    .studentRemarks.filter((r) => r.studentId === studentId)
    .map((r) => ({ id: r.id, date: r.date, kind: 'remark', category: label(r.category), text: r.text, by: getStaff(r.by)?.name ?? r.by, sharedWithParent: r.sharedWithParent }))
  const notes: TimelineEntry[] = api() ? (usePeopleCache.getState().notes[studentId] ?? []) : live().studentNotes.filter((n: StudentNote) => n.studentId === studentId)
  return [...remarks, ...notes].sort((a, b) => b.date.localeCompare(a.date))
}

/** Latest remark or note date per student, for the students list. */
export function getLastRemarkDates(): Map<string, string> {
  const out = new Map<string, string>()
  const notes = api() ? [...cachedLastNoteDates()].map(([studentId, date]) => ({ studentId, date })) : live().studentNotes
  for (const r of [...live().studentRemarks, ...notes]) {
    const prev = out.get(r.studentId)
    if (!prev || r.date > prev) out.set(r.studentId, r.date)
  }
  return out
}

export function getStudentHealth(studentId: string): StudentHealth {
  if (api()) return usePeopleCache.getState().health[studentId] ?? blankHealth(studentId)
  return live().studentHealth.find((h) => h.studentId === studentId) ?? blankHealth(studentId)
}

export function getStudentDocuments(studentId: string) {
  if (api()) return usePeopleCache.getState().documents[studentId] ?? []
  return live().studentDocuments.filter((d) => d.studentId === studentId)
}

/** Attendance corrections made in the console, newest first. */
export function getAttendanceAudit(studentId: string) {
  return live().attendanceAudit.filter((a) => a.studentId === studentId)
}

export function getIssuedCertificates(studentId: string) {
  return live().certificatesIssued.filter((c) => c.studentId === studentId)
}

/** The serial the next certificate of this type will get. */
export function nextCertificateSerial(type: CertificateType) {
  return certificateSerial(type, CERTIFICATE_TYPES[type].issuedBefore + 1 + live().certificatesIssued.filter((c) => c.type === type).length)
}

/** Percentage in the student's latest published exam (papers with marks only). */
export function getLatestExamPct(studentId: string) {
  const latest = getLatestExamMarks(studentId)
  if (!latest) return undefined
  const scored = latest.rows.filter((r) => r.marks != null)
  const max = scored.reduce((s, r) => s + r.maxMarks, 0)
  return max ? { exam: latest.exam, pct: (scored.reduce((s, r) => s + (r.marks ?? 0), 0) / max) * 100 } : undefined
}

export interface LedgerRow {
  id: string
  date: string
  particulars: string
  debit?: number
  credit?: number
  balance: number
}

/** Fee ledger: the annual demand and concessions, then every payment, with a running balance that ends at the amount due. */
export function getFeeLedger(studentId: string): LedgerRow[] {
  // Prompt 18: in an API session, the account's own ledger (the demo school falls back to the mock until it loads).
  if (api() && (feeAccountLoaded(studentId) || !demoFallback())) return cachedFeeLedger(studentId) ?? []
  const acc = getFeeAccount(studentId)
  if (!acc) return []
  const raised = isNewStudent(studentId) ? TODAY_ISO : '2026-06-01'
  const entries: Omit<LedgerRow, 'balance'>[] = [
    { id: 'demand', date: raised, particulars: `Annual fee 2026-27 (${acc.heads.map((h) => h.name).join(', ')})`, debit: acc.heads.reduce((s, h) => s + h.amount, 0) },
    ...acc.concessions.map((c, i) => ({ id: `conc-${i}`, date: raised, particulars: c.name, credit: c.amount })),
  ]
  const pays = getPayments(studentId)
    .filter((p) => p.status === 'success' && !p.cancelled)
    .reverse()
  const viaReceipts = pays.reduce((s, p) => s + p.amount, 0)
  if (acc.paid > viaReceipts) {
    const on = acc.instalments.filter((i) => i.status === 'paid' && !i.receiptNo).map((i) => i.paidOn ?? i.dueDate).sort().pop() ?? '2026-07-10'
    entries.push({ id: 'brought-forward', date: on, particulars: 'Paid before ZoCampus (brought forward)', credit: acc.paid - viaReceipts })
  }
  entries.push(...pays.map((p) => ({ id: p.id, date: p.date, particulars: `Receipt ${p.receiptNo} · ${consoleModeLabel[p.mode]} · ${p.head}`, credit: p.amount })))
  entries.sort((a, b) => a.date.localeCompare(b.date))
  let balance = 0
  return entries.map((e) => {
    balance += (e.debit ?? 0) - (e.credit ?? 0)
    return { ...e, balance }
  })
}

// Staff console (Prompt 19)
/** Everyone on the staff: added this session first, then the fixture. */
export function getAllStaff(): ConsoleStaff[] {
  if (api() && (staffLoaded() || !demoFallback())) return cachedStaffList()
  return [...live().extraStaff, ...staff]
}

export const isNewStaff = (id: string) => (api() ? usePeopleCache.getState().newStaffIds : live().newStaffIds).includes(id)

export function getStaffProfile(staffId: string) {
  return (api() ? cachedStaffProfile(staffId) : undefined) ?? live().staffProfiles.find((p) => p.staffId === staffId)
}

export function getStaffDocumentFiles(staffId: string) {
  if (api()) return usePeopleCache.getState().staffDocuments[staffId] ?? []
  return live().staffDocumentFiles.filter((d) => d.staffId === staffId)
}

/** Observations, newest first. */
export function getStaffObservations(staffId: string) {
  return live()
    .staffObservations.filter((o) => o.staffId === staffId)
    .sort((a, b) => b.date.localeCompare(a.date))
}

/** Manual attendance entries for a staff member, newest first. */
export function getStaffAttendanceEntries(staffId: string): StaffAttendanceEntry[] {
  if (api() && (staffDaysKnown(staffId) || staffDayKnown(staffId, attendanceToday()) || !demoFallback())) {
    return cachedStaffDays(staffId, '')
      .flatMap((d) => (d.manual ? [d.manual] : []))
      .sort((a, b) => b.date.localeCompare(a.date))
  }
  return live()
    .staffAttendanceEntries.filter((e) => e.staffId === staffId)
    .sort((a, b) => b.date.localeCompare(a.date))
}

/**
 * A staff member's days: the biometric history (fixture), today's live check-in (store), and manual entries on top.
 * month = "2026-09", or "" for all. Oldest first.
 */
export function getStaffAttendanceDays(staffId: string, month = ''): (ConsoleStaffAttendance & { manual?: StaffAttendanceEntry })[] {
  if (api() && (staffDaysKnown(staffId) || !demoFallback())) return cachedStaffDays(staffId, month)
  const byDate = new Map<string, ConsoleStaffAttendance & { manual?: StaffAttendanceEntry }>()
  for (const r of consoleStaffDays) if (r.staffId === staffId && r.date !== TODAY_ISO && r.date.startsWith(month)) byDate.set(r.date, r)
  const today = getStaffToday(staffId)
  if (today && TODAY_ISO.startsWith(month)) byDate.set(TODAY_ISO, today)
  for (const e of live().staffAttendanceEntries) if (e.staffId === staffId && e.date.startsWith(month)) byDate.set(e.date, { ...e, manual: e })
  return [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date))
}

// Timetable builder and substitutions (Prompt 21)
function isoOfDate(d: Date) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

/** A date's slots with that day's substitutes in place of the teacher who is away (their id starts with "sub-"). */
function withSubstitutions(slots: TimetableSlot[], date: Date): TimetableSlot[] {
  const subs = getSubstitutions(isoOfDate(date))
  if (!subs.length) return slots
  return slots.map((t) => {
    const sub = subs.find((s) => s.sectionId === t.sectionId && s.period === t.period)
    return sub ? { ...t, id: `sub-${sub.id}`, teacherId: sub.substituteId } : t
  })
}

/**
 * The live timetable's slot for a section's period on a date, with that day's substitute in place (id "sub-…",
 * teacherId = the substitute). The registers' headers and history labels read it, so timetable edits reach them.
 */
export function getPeriodSlot(sectionId: string, iso: string, period: number): TimetableSlot | undefined {
  const date = parseISODate(iso)
  return withSubstitutions(
    tt().timetable.filter((t) => t.sectionId === sectionId && t.day === date.getDay() && t.period === period),
    date,
  )[0]
}

/** Substitutions on a date, in period order. */
export function getSubstitutions(iso: string): ConsoleSubstitution[] {
  return tt()
    .substitutions.filter((s) => s.date === iso)
    .sort((a, b) => a.period - b.period || sectionLabel(a.sectionId).localeCompare(sectionLabel(b.sectionId)))
}

export function getSubstitution(iso: string, sectionId: string, period: number): ConsoleSubstitution | undefined {
  return tt().substitutions.find((s) => s.date === iso && s.sectionId === sectionId && s.period === period)
}

/** The builder's settings: periods per day, timings, lunch and working days. */
export const getTimetableSettings = () => tt().timetableSettings

/** The whole week the selectors read (the builder's clash checks, workloads and counts). */
export const getTimetable = (): TimetableSlot[] => tt().timetable

/** Sections the builder offers: sample sections first, then by class (highest first) and name. */
export function getTimetableSections(): Pick<SchoolSection, 'id' | 'className' | 'sectionName' | 'sample' | 'classTeacherId'>[] {
  const list =
    api() && (schoolTimetableLoaded() || !demoFallback())
      ? cachedTimetableSections().map((s) => ({ id: s.id, className: s.className, sectionName: s.sectionName, sample: true, classTeacherId: s.classTeacherId || undefined }))
      : schoolSections
  return [...list].sort(
    (a, b) => Number(b.sample) - Number(a.sample) || Number(b.className) - Number(a.className) || a.className.localeCompare(b.className) || a.sectionName.localeCompare(b.sectionName),
  )
}

/** The subjects a section is taught and periods a week for each (its class's plan). */
export function getSectionSubjects(sectionId: string): { subjectId: string; perWeek: number }[] {
  const s = getSection(sectionId) ?? schoolSections.find((x) => x.id === sectionId)
  if (!s) return []
  const plan = weeklyPlanFor(s.className)
  if (api() && !demoFallback()) {
    // A real school's own subjects; the periods a week follow the class's plan by subject code (0 when it has none).
    const byCode = new Map(subjects.map((x) => [x.code, plan[x.id]] as const))
    return cachedTimetableSubjects().map((x) => ({ subjectId: x.id, perWeek: byCode.get(x.code) ?? 0 }))
  }
  return Object.entries(plan).map(([subjectId, perWeek]) => ({ subjectId, perWeek }))
}

/** The school's subjects: a real school's from the API (the timetable's), the demo's and the mock's fixture list. */
export function getSchoolSubjects(): Subject[] {
  return api() && !demoFallback() ? cachedTimetableSubjects() : [...subjects, ...live().extraSubjects]
}

/** Who takes a subject in a section (Timetable → Settings). */
export const getSubjectTeacher = (sectionId: string, subjectId: string): string | undefined => tt().subjectTeachers[sectionId]?.[subjectId]

/** Teaching staff who can take a subject (their subjectIds include it), by name. */
export function getTeachersForSubject(subjectId: string): ConsoleStaff[] {
  if (api() && !demoFallback()) {
    // A real school records no "subjects a teacher can take": every teacher is offered, those who teach it first.
    return [...getTimetableTeachers()].sort((a, b) => Number(b.subjectIds.includes(subjectId)) - Number(a.subjectIds.includes(subjectId)) || a.name.localeCompare(b.name))
  }
  return getTimetableTeachers()
    .filter((s) => s.subjectIds.includes(subjectId))
    .sort((a, b) => a.name.localeCompare(b.name))
}

/** Everyone who takes periods (teaching staff with a subject), by name. */
export function getTimetableTeachers(): ConsoleStaff[] {
  if (api() && (schoolTimetableLoaded() || !demoFallback())) {
    // The API's teaching staff, with what the people cache (or, for the demo, the mock) knows about them; their
    // subjects are the mock's plus what they teach on the timetable.
    return cachedTimetableTeachers()
      .map((ref) => {
        const base = getStaff(ref.id) ?? staffFromTimetable(ref)
        return { ...base, subjectIds: [...new Set([...base.subjectIds, ...ref.subjectIds])] }
      })
      .sort((a, b) => a.name.localeCompare(b.name))
  }
  return getAllStaff()
    .filter((s) => s.type === 'teaching' && s.subjectIds.length > 0)
    .sort((a, b) => a.name.localeCompare(b.name))
}

/** Where a teacher already is in a day and period, outside `exceptSectionId`. A teacher can't be in two sections at once. */
export function getTimetableClash(teacherId: string, day: number, period: number, exceptSectionId?: string): TimetableSlot | undefined {
  return tt().timetable.find((t) => t.teacherId === teacherId && t.day === day && t.period === period && t.sectionId !== exceptSectionId)
}

/** Periods a week in the timetable (the norm is PERIOD_NORM). */
export const getTeacherLoad = (teacherId: string) => tt().timetable.filter((t) => t.teacherId === teacherId).length

/** Cells where a teacher is in two sections at once. The builder keeps this at 0. */
export function countTimetableClashes(): number {
  const keys = tt().timetable.map((t) => `${t.teacherId}|${t.day}|${t.period}`)
  return keys.length - new Set(keys).size
}

/** The timetable's "today": the demo's fixed day, or a real school's real date (Substitutions works from it). */
export const getTimetableToday = (): string => timetableTodayIso()

/**
 * Staff leave the Substitutions tab covers. A mock session: the mock's requests. An API session (Prompt 28): who is on
 * approved leave for a whole day, from GET /hr/leave/away, one entry per day; the note is the leave type's name, never
 * the reason (which may be about someone's health).
 */
export function getStaffLeaveForCover(): LeaveRequest[] {
  if (!api()) return live().leaveRequests
  const types = cachedLeaveTypes()
  return cachedAway()
    .filter((a) => !a.halfDay)
    .map((a) => ({
      id: `${a.requestId}:${a.date}`,
      staffId: a.staffId,
      type: a.type as LeaveType,
      from: a.date,
      to: a.date,
      reason: types.find((t) => t.code === a.type)?.name ?? LEAVE_TYPE_NAME[a.type as LeaveType] ?? 'Approved leave',
      status: 'approved' as const,
      appliedOn: a.date,
    }))
}

export interface TeacherAway {
  teacher: ConsoleStaff
  kind: 'leave' | 'absent'
  note: string
  /** Their periods that weekday, in order. */
  periods: TimetableSlot[]
}

/** Teachers away on a date: approved leave, and today also anyone whose check-in shows absent or on leave. */
export function getTeachersAway(iso: string): TeacherAway[] {
  const day = parseISODate(iso).getDay()
  if (day === 0 || getHoliday(iso)) return []
  const out = new Map<string, TeacherAway>()
  const add = (staffId: string, kind: TeacherAway['kind'], note: string) => {
    const teacher = (api() ? getTimetableTeachers() : getAllStaff()).find((s) => s.id === staffId)
    if (!teacher || teacher.type !== 'teaching' || !teacher.subjectIds.length || out.has(staffId)) return
    const periods = tt().timetable.filter((t) => t.teacherId === staffId && t.day === day).sort((a, b) => a.period - b.period)
    out.set(staffId, { teacher, kind, note, periods })
  }
  for (const l of getStaffLeaveForCover()) if (l.status === 'approved' && l.from <= iso && iso <= l.to) add(l.staffId, 'leave', `${l.type} · ${l.reason}`)
  if (iso === getTimetableToday()) {
    for (const r of live().staffToday) {
      if (r.status !== 'absent' && r.status !== 'leave') continue
      const entry = live().staffAttendanceEntries.find((e) => e.staffId === r.staffId && e.date === iso)
      add(r.staffId, r.status === 'leave' ? 'leave' : 'absent', entry?.reason || (r.status === 'leave' ? 'On leave today' : 'Absent today · no leave applied'))
    }
  }
  // In an API session, cover already assigned on ZoCampus keeps its teacher on the list after a reload (leave and
  // check-ins are still session-only until they move to the API).
  if (api()) for (const s of getSubstitutions(iso)) add(s.absentTeacherId, 'absent', 'Cover assigned on ZoCampus')
  return [...out.values()].sort((a, b) => b.periods.length - a.periods.length || a.teacher.name.localeCompare(b.teacher.name))
}

export interface FreeTeacher {
  teacher: ConsoleStaff
  /** Periods a week plus cover already taken that day */
  load: number
  sameSubject: boolean
}

/** Teachers free in a period on a date (not away, not teaching, not already covering): same subject first, then lowest load. */
export function getFreeTeachers(iso: string, period: number, subjectId: string): FreeTeacher[] {
  const day = parseISODate(iso).getDay()
  const away = new Set(getTeachersAway(iso).map((a) => a.teacher.id))
  if (api()) {
    // The API ranks them (same subject first, then the lowest load); leave and absences it doesn't know yet are
    // taken out here. Empty until the Substitutions tab's loader has answered.
    const teachers = new Map(getTimetableTeachers().map((t) => [t.id, t] as const))
    return (cachedFreeTeachers(iso, period, subjectId) ?? [])
      .filter((r) => !away.has(r.teacherId) && teachers.has(r.teacherId))
      .map((r) => ({ teacher: teachers.get(r.teacherId)!, load: r.load, sameSubject: r.sameSubject }))
  }
  const subs = getSubstitutions(iso)
  const busy = new Set(tt().timetable.filter((t) => t.day === day && t.period === period).map((t) => t.teacherId))
  for (const s of subs) if (s.period === period) busy.add(s.substituteId)
  return getTimetableTeachers()
    .filter((s) => !away.has(s.id) && !busy.has(s.id))
    .map((teacher) => ({
      teacher,
      load: getTeacherLoad(teacher.id) + subs.filter((x) => x.substituteId === teacher.id).length,
      sameSubject: teacher.subjectIds.includes(subjectId),
    }))
    .sort((a, b) => Number(b.sameSubject) - Number(a.sameSubject) || a.load - b.load || a.teacher.name.localeCompare(b.teacher.name))
}
// #endregion track-console selectors

// #region track-ops selectors
// ── Fees console ──────────────────────────────────────────────────────────────
const sumAmount = (list: { amount: number }[]) => list.reduce((s, x) => s + x.amount, 0)
const successfulPayments = () => live().payments.filter((p) => p.status === 'success')

/** Counter (cash, cheque, DD, or anything a cashier recorded) or online (parent app). */
export function paymentChannel(p: Payment): 'counter' | 'online' {
  return p.channel ?? (p.mode === 'cash' || p.mode === 'cheque' || p.mode === 'dd' ? 'counter' : 'online')
}

/**
 * Successful payments on a date (default today), newest first. In an API session: the counter's day from the API
 * (the server's today), cancelled receipts included and marked (`cancelled`).
 */
export function getCollections(date?: string): Payment[] {
  if (api()) {
    const day = cachedDayEnd()
    if (day && (date === undefined || date === day.date)) return cachedCollections() ?? []
    if (day || !demoFallback()) return []
  }
  date ??= TODAY_ISO
  return successfulPayments()
    .filter((p) => p.date === date)
    .sort((a, b) => (b.time ?? '').localeCompare(a.time ?? '') || b.receiptNo.localeCompare(a.receiptNo))
}

/** Count and amount per payment mode, cash first. */
export function totalsByMode(list: Payment[]): { mode: PaymentMode; count: number; amount: number }[] {
  const modes: PaymentMode[] = ['cash', 'cheque', 'dd', 'upi', 'card', 'netbanking']
  return modes.map((mode) => {
    const ps = list.filter((p) => p.mode === mode)
    return { mode, count: ps.length, amount: sumAmount(ps) }
  })
}

export function getDayClosing(date?: string): DayClosing | undefined {
  if (api()) {
    const day = cachedDayEnd()
    if (day) return date === undefined || date === day.date ? cachedDayClosing() : undefined
    if (!demoFallback()) return undefined
  }
  return live().dayClosings.find((c) => c.date === (date ?? TODAY_ISO))
}

/**
 * Counter closings, newest first, with the totals of the payments each one covered. In an API session: the closings'
 * frozen totals and what was deposited against them.
 */
export function getDayClosings() {
  if (api()) {
    const closings = cachedDayClosings()
    if (closings || !demoFallback()) return closings ?? []
  }
  const all = successfulPayments()
  return [...live().dayClosings]
    .sort((a, b) => b.date.localeCompare(a.date))
    .map((c) => {
      const list = all.filter((p) => (c.paymentIds ? c.paymentIds.includes(p.id) : p.date === c.date))
      const instruments = list.filter((p) => p.mode === 'cheque' || p.mode === 'dd')
      return {
        ...c,
        count: list.length,
        total: sumAmount(list),
        cash: sumAmount(list.filter((p) => p.mode === 'cash')),
        instruments: sumAmount(instruments),
        instrumentCount: instruments.length,
      }
    })
}

export interface FeeDefaulter {
  student: Student
  /** The mock's account; an API session's row carries its figures instead (Prompt 20). */
  account?: FeeAccount
  /** API sessions: the student's class as the server names it ("10-A"), and the API's id of that section. */
  classLabel?: string
  apiSectionId?: string
  /** API sessions: the API's id of the student (what a reminder names), whether or not this role's people list holds them. */
  apiStudentId?: string
  /** API sessions: false when a reminder could reach nobody in the family now (no app, and no WhatsApp or SMS). */
  reachable?: boolean
  /** Past its due date and still unpaid. */
  overdue: number
  /** Everything still due, including instalments not yet due. */
  due: number
  /** Oldest missed due date. */
  since: string
  daysOverdue: number
  guardian?: Guardian
  lastReminder?: FeeReminder
}

/** Students with an instalment past its due date, longest overdue first. */
export function getFeeDefaulters(): FeeDefaulter[] {
  // Prompt 20: the server's list, read from the ledger on its own day (longest overdue first). The demo school falls
  // back to the mock until it loads; any other school sees only the API's.
  if (api() && (defaultersLoaded() || !demoFallback())) {
    return (cachedDefaulters() ?? []).map((d) => {
      const [firstName = '', ...rest] = d.api.student.name.split(' ')
      return {
        student: getStudent(d.studentId) ?? {
          // A student this role's list doesn't hold (the principal's): as the server names them.
          id: d.studentId,
          admissionNo: d.api.student.admissionNo,
          firstName,
          lastName: rest.join(' '),
          sectionId: '',
          rollNo: d.api.student.rollNo ?? 0,
          dob: '',
          gender: 'M',
          house: '',
          guardianIds: [],
          siblingIds: [],
          apaarId: '',
          attendancePct: 0,
          feeStatus: 'overdue',
        },
        classLabel: d.classLabel,
        apiSectionId: d.api.sectionId ?? undefined,
        apiStudentId: d.api.student.id,
        reachable: d.api.reachable,
        overdue: d.overdue,
        due: d.due,
        since: d.since,
        daysOverdue: d.daysOverdue,
        guardian: d.api.guardianName
          ? { id: '', name: d.api.guardianName, relation: 'guardian', phone: d.api.guardianPhone ?? '', language: 'en', hasWhatsApp: true }
          : undefined,
        lastReminder: d.api.lastReminder ? { studentId: d.studentId, sentOn: d.api.lastReminder.sentOn, channel: d.api.lastReminder.channel } : undefined,
      }
    })
  }
  const { students, feeAccounts, feeReminders } = live()
  const today = parseISODate(TODAY_ISO).getTime()
  return students
    .flatMap((student): FeeDefaulter[] => {
      const account = feeAccounts.find((a) => a.studentId === student.id)
      const late = account?.instalments.filter((i) => instalmentRemaining(i) > 0 && i.dueDate < TODAY_ISO) ?? []
      if (!account || !late.length) return []
      const since = late.reduce((d, i) => (i.dueDate < d ? i.dueDate : d), late[0].dueDate)
      return [
        {
          student,
          account,
          overdue: late.reduce((s, i) => s + instalmentRemaining(i), 0),
          due: account.due,
          since,
          daysOverdue: Math.round((today - parseISODate(since).getTime()) / 86_400_000),
          guardian: getGuardiansOf(student.id)[0],
          lastReminder: feeReminders.find((r) => r.studentId === student.id),
        },
      ]
    })
    .sort((a, b) => b.daysOverdue - a.daysOverdue || b.overdue - a.overdue)
}

/**
 * Fee setup (Prompt 16): the mock store in a dev-switcher session; in an API session the fees cache once the setup has
 * loaded; before that the mock for the demo school only, and nothing at all for any other school.
 */
function feeView(): FeeSetupView | null {
  if (!api()) return null
  return cachedFeeSetupView() ?? (demoFallback() ? null : EMPTY_FEE_SETUP)
}

export function getFeeSetup(className: string) {
  const view = feeView()
  if (view) return view.classes.find((f) => f.className === className)
  return live().feeSetup.find((f) => f.className === className)
}

/** The classes on the Structure tab, in class order. */
export function getFeeSetupClasses(): string[] {
  return (feeView()?.classes ?? live().feeSetup).map((f) => f.className)
}

/** A class's instalments (term and due date). Every class shares the mock's term dates. */
export function getFeeInstalmentPlan(className: string): { name: string; dueDate: string }[] {
  const view = feeView()
  if (view) return view.plans[className]?.length ? view.plans[className]! : cachedDraftPlan(className)
  return opsFeeStructures[0]!.instalments.map((i) => ({ name: i.name, dueDate: i.dueDate }))
}

/** Heads charged once to new admissions. */
export function getOneTimeFees(): OneTimeFee[] {
  return feeView()?.oneTimeFees ?? opsOneTimeFees
}

/** Last year's heads for a class ("Copy from previous year"). */
export function getPreviousYearHeads(className: string): FeeLineItem[] {
  const view = feeView()
  return (view ? view.previous[className] : opsPreviousYearHeads[className]) ?? []
}

/** The academic year before this one ("2025-26"), or null when the school has none. */
export function getPreviousFeeYear(): string | null {
  const view = feeView()
  if (view) return view.previousYear
  return opsAcademicYears[opsAcademicYears.indexOf(opsSchool.academicYear) + 1] ?? opsAcademicYears[opsAcademicYears.length - 1] ?? null
}

/** Every bus route with its annual fee and how many students (sample sections) ride it. */
export function getRouteFees(): RouteFeeRow[] {
  const view = feeView()
  if (view) return view.routeFees
  const { routeFees, students } = live()
  return routes.map((route) => ({
    route,
    amount: routeFees.find((f) => f.routeId === route.id)?.amount ?? 0,
    students: students.filter((s) => s.routeId === route.id).length,
  }))
}

/** Concessions from the API once loaded (Prompt 18); the demo school falls back to the mock until then. */
const concessionsFromApi = () => api() && (concessionsLoaded() || !demoFallback())

/** The concession rules (Fees → Concessions): in an API session their ids are the rules' keys. */
export function getConcessionRules(): ConcessionRule[] {
  if (concessionsFromApi()) return cachedConcessionRules() ?? []
  return live().concessionRules
}

/** Pending first, then the most recently decided. */
export function getConcessionRequests(): ConcessionRequest[] {
  if (concessionsFromApi()) return cachedConcessionRequests() ?? []
  return [...live().concessionRequests].sort(
    (a, b) => Number(b.status === 'pending') - Number(a.status === 'pending') || (b.decidedOn ?? b.requestedOn).localeCompare(a.decidedOn ?? a.requestedOn),
  )
}

export interface ConcessionRegisterRow {
  id: string
  student: Student
  name: string
  amount: number
  /** Staff id */
  approvedBy: string
  approvedOn: string
}

/** Every concession on a fee account, newest approval first. Those set up at the start of the year are dated 1 Apr. */
export function getConcessionRegister(): ConcessionRegisterRow[] {
  if (concessionsFromApi()) return cachedConcessionRegister() ?? []
  const { feeAccounts, concessionRequests, concessionRules } = live()
  return feeAccounts
    .flatMap((a) => {
      const student = getStudent(a.studentId)
      if (!student) return []
      return a.concessions.map((c, i) => {
        const rule = concessionRules.find((r) => r.name === c.name)
        const req = concessionRequests.find((r) => r.studentId === a.studentId && r.status === 'approved' && r.ruleId === rule?.id)
        return {
          id: `${a.studentId}-${i}`,
          student,
          name: c.name,
          amount: c.amount,
          approvedBy: req?.decidedBy ?? CONCESSION_APPROVERS[rule?.approver ?? 'Principal'],
          approvedOn: req?.decidedOn ?? AY_START,
        }
      })
    })
    .sort((a, b) => b.approvedOn.localeCompare(a.approvedOn) || a.student.sectionId.localeCompare(b.student.sectionId))
}

/** Cheques and DDs, latest first. */
export function getCheques(): ChequeEntry[] {
  // Prompt 20: the API's register (cheque and DD receipts), newest first.
  if (api() && (chequesLoaded() || !demoFallback())) return cachedCheques() ?? []
  return [...live().cheques].sort((a, b) => b.receivedOn.localeCompare(a.receivedOn) || b.id.localeCompare(a.id))
}

/**
 * Whole-school collections from the console fixture (`feeCollections`, the dashboard's series, so the numbers agree):
 * per day for the last 30 days, or per month. key = "2026-09-10" or "2026-09". The history starts mid-July, so that
 * month carries `startsOn`; the current month carries `toDate`.
 */
export function getCollectionSeries(by: 'day' | 'month'): { key: string; amount: number; startsOn?: string; toDate?: boolean }[] {
  if (api() && (feeSummaryLoaded() || !demoFallback())) return cachedCollectionSeries(by) ?? []
  const all = dailyCollections()
  if (by === 'day') return all.slice(-30).map((d) => ({ key: d.date, amount: d.amount }))
  const first = all[0]?.date ?? TODAY_ISO
  const months = [...new Set(all.map((d) => d.date.slice(0, 7)))]
  return months.map((key) => ({
    key,
    amount: sumAmount(all.filter((d) => d.date.startsWith(key))),
    startsOn: key === first.slice(0, 7) && !first.endsWith('-01') ? first : undefined,
    toDate: key === TODAY_ISO.slice(0, 7) || undefined,
  }))
}

/** Collections split across fee heads in proportion to each student's heads, largest first. */
export function getCollectionByHead(): { name: string; amount: number }[] {
  if (api() && (collectionsLoaded() || !demoFallback())) return cachedCollectionByHead() ?? []
  const accounts = new Map(live().feeAccounts.map((a) => [a.studentId, a]))
  const byHead = new Map<string, number>()
  for (const p of successfulPayments()) {
    const heads = accounts.get(p.studentId)?.heads ?? []
    const gross = sumAmount(heads)
    for (const h of heads) byHead.set(h.name, (byHead.get(h.name) ?? 0) + (gross ? (p.amount * h.amount) / gross : 0))
  }
  return [...byHead].map(([name, amount]) => ({ name, amount: Math.round(amount) })).sort((a, b) => b.amount - a.amount)
}

/** Collections by payment mode (Fees → Reports), cash first; modes that took nothing are left out by the screen. */
export function getCollectionByMode(): { mode: PaymentMode; count: number; amount: number }[] {
  if (api() && (collectionsLoaded() || !demoFallback())) return cachedCollectionByMode() ?? []
  return totalsByMode(successfulPayments())
}

/** Collections per section. An API session's rows carry the section's label (the API's sections). */
export function getCollectionByClass(): { sectionId: string; amount: number; count: number; label?: string }[] {
  if (api() && (collectionsLoaded() || !demoFallback())) return cachedCollectionByClass() ?? []
  const sectionOf = new Map(live().students.map((s) => [s.id, s.sectionId]))
  const all = successfulPayments()
  return sections.map((sec) => {
    const ps = all.filter((p) => sectionOf.get(p.studentId) === sec.id)
    return { sectionId: sec.id, amount: sumAmount(ps), count: ps.length }
  })
}

/** Still due per section, the overdue part, and how many students owe anything. */
export function getOutstandingByClass(): { sectionId: string; due: number; overdue: number; students: number; label?: string }[] {
  if (api() && (outstandingLoaded() || !demoFallback())) return cachedOutstandingByClass() ?? []
  const sectionOf = new Map(live().students.map((s) => [s.id, s.sectionId]))
  const accounts = live().feeAccounts
  return sections.map((sec) => {
    const mine = accounts.filter((a) => sectionOf.get(a.studentId) === sec.id)
    const overdue = mine.reduce((s, a) => s + a.instalments.filter((i) => i.dueDate < TODAY_ISO).reduce((t, i) => t + instalmentRemaining(i), 0), 0)
    return { sectionId: sec.id, due: sumAmount(mine.map((a) => ({ amount: a.due }))), overdue, students: mine.filter((a) => a.due > 0).length }
  })
}

// ── Admissions ────────────────────────────────────────────────────────────────
const BOARD_ORDER: EnquiryStage[] = ['new', 'contacted', 'visit', 'applied', 'test', 'offered', 'admitted']

/** An enquiry with the fixture details filled in (child's date of birth, follow-up time, assessment…). Store values win. */
function withExtras(e: Enquiry): Enquiry {
  return { ...ENQUIRY_EXTRAS[e.id], ...e }
}

/** Every enquiry in the store, with fixture details. */
export function getEnquiries(): Enquiry[] {
  return live().enquiries.map(withExtras)
}

export function getEnquiry(id: string): Enquiry | undefined {
  const e = live().enquiries.find((x) => x.id === id)
  return e && withExtras(e)
}

/** When the enquiry came in (its first note). */
export const enquiryReceivedOn = (e: Enquiry) => e.notes[0]?.at.slice(0, 10) ?? TODAY_ISO

/** An open enquiry whose follow-up date has passed. */
export const isFollowUpOverdue = (e: Enquiry) => e.stage !== 'admitted' && e.stage !== 'lost' && e.nextFollowUp < TODAY_ISO

/** A class's sections across the school, with current strength and seats left (students admitted this session included). */
export function getClassSections(className: string) {
  const students = live().students
  return schoolSections
    .filter((s) => s.className === className)
    .map((s) => {
      const inStore = students.filter((st) => st.sectionId === s.id).length
      const strength = s.sample ? inStore : s.strength + inStore
      return { id: s.id, label: `${s.className}-${s.sectionName}`, strength, seats: SEATS_PER_SECTION, left: Math.max(0, SEATS_PER_SECTION - strength) }
    })
}

export interface SeatRow {
  className: string
  /** Section letters */
  sections: string[]
  seats: number
  admitted: number
  offered: number
  waitlist: number
  available: number
  rteSeats: number
  rteFilled: number
}

/** Seats per class (Classes 1–10, whole school). Available = seats − admitted − offered. RTE seats are 25% of the seats in Classes 1–8. */
export function getSeatMatrix(): SeatRow[] {
  const enquiries = getEnquiries()
  const classes = [...new Set(schoolSections.map((s) => s.className))].sort((a, b) => Number(a) - Number(b))
  return classes.map((className) => {
    const secs = getClassSections(className)
    const seats = secs.length * SEATS_PER_SECTION
    const admitted = secs.reduce((s, x) => s + x.strength, 0)
    const offered = enquiries.filter((e) => e.stage === 'offered' && e.classApplying === className).length
    const rteSeats = Number(className) <= 8 ? Math.round(seats * 0.25) : 0
    return {
      className,
      sections: secs.map((s) => s.label.split('-')[1]),
      seats,
      admitted,
      offered,
      waitlist: WAITLIST[className] ?? 0,
      available: Math.max(0, seats - admitted - offered),
      rteSeats,
      rteFilled: Math.min(rteSeats, RTE_FILLED[className] ?? 0),
    }
  })
}

interface SeasonEntry {
  /** Index in the board order of the furthest stage reached */
  reached: number
  source: EnquirySource
  counsellorId: string
  createdOn: string
  outcome: 'open' | 'admitted' | 'lost'
  lostReason?: string
}

/** The season so far: every enquiry on the board plus the closed ones from earlier in the season. */
function seasonEntries(): SeasonEntry[] {
  const board = getEnquiries().map(
    (e): SeasonEntry => ({
      reached: BOARD_ORDER.indexOf(e.stage === 'lost' ? (e.lostFromStage ?? 'new') : e.stage),
      source: e.source,
      counsellorId: e.counsellorId,
      createdOn: enquiryReceivedOn(e),
      outcome: e.stage === 'admitted' ? 'admitted' : e.stage === 'lost' ? 'lost' : 'open',
      lostReason: e.lostReason,
    }),
  )
  const earlier = admissionsArchive.map(
    (a): SeasonEntry => ({ reached: BOARD_ORDER.indexOf(a.reached), source: a.source, counsellorId: a.counsellorId, createdOn: a.createdOn, outcome: a.outcome, lostReason: a.lostReason }),
  )
  return [...board, ...earlier]
}

/** Season totals: every enquiry, admitted, lost and still open. */
export function getSeasonTotals() {
  const all = seasonEntries()
  return {
    total: all.length,
    admitted: all.filter((e) => e.outcome === 'admitted').length,
    lost: all.filter((e) => e.outcome === 'lost').length,
    open: all.filter((e) => e.outcome === 'open').length,
  }
}

/** How many of the season's enquiries reached each stage, New → Admitted. */
export function getAdmissionFunnel(): { stage: EnquiryStage; count: number }[] {
  const all = seasonEntries()
  return BOARD_ORDER.map((stage, i) => ({ stage, count: all.filter((e) => e.reached >= i).length }))
}

/** Season enquiries and admissions per source, most enquiries first. */
export function getEnquiriesBySource(): { source: EnquirySource; count: number; admitted: number }[] {
  const all = seasonEntries()
  const sources: EnquirySource[] = ['website', 'walk-in', 'referral', 'phone', 'whatsapp']
  return sources
    .map((source) => {
      const mine = all.filter((e) => e.source === source)
      return { source, count: mine.length, admitted: mine.filter((e) => e.outcome === 'admitted').length }
    })
    .sort((a, b) => b.count - a.count)
}

/** Season enquiries per counsellor, with open, admitted and lost counts. */
export function getCounsellorStats() {
  const all = seasonEntries()
  return [...new Set(all.map((e) => e.counsellorId))]
    .map((counsellorId) => {
      const mine = all.filter((e) => e.counsellorId === counsellorId)
      return {
        counsellorId,
        enquiries: mine.length,
        open: mine.filter((e) => e.outcome === 'open').length,
        admitted: mine.filter((e) => e.outcome === 'admitted').length,
        lost: mine.filter((e) => e.outcome === 'lost').length,
      }
    })
    .sort((a, b) => b.enquiries - a.enquiries)
}

/** Why the season's enquiries were lost, most common first. */
export function getLostReasons(): { reason: string; count: number }[] {
  const counts = new Map<string, number>()
  for (const e of seasonEntries()) {
    if (e.outcome !== 'lost') continue
    const reason = e.lostReason ?? 'No reason given'
    counts.set(reason, (counts.get(reason) ?? 0) + 1)
  }
  return [...counts].map(([reason, count]) => ({ reason, count })).sort((a, b) => b.count - a.count)
}

/** Enquiries received per week (weeks start on Monday) for the last `weeks` weeks, ending with this week. */
export function getEnquiryTrend(weeks = 14): { weekStart: string; count: number }[] {
  const monday = (iso: string) => addDays(iso, -((parseISODate(iso).getDay() + 6) % 7))
  const thisWeek = monday(TODAY_ISO)
  const all = seasonEntries()
  return Array.from({ length: weeks }, (_, i) => addDays(thisWeek, (i - weeks + 1) * 7)).map((weekStart) => ({
    weekStart,
    count: all.filter((e) => monday(e.createdOn) === weekStart).length,
  }))
}

// ── HR and payroll ────────────────────────────────────────────────────────────
/** "2026-09" → 30. */
export function daysInMonth(month: string): number {
  const [y, m] = month.split('-').map(Number)
  return new Date(y, m, 0).getDate()
}

/** HR's holiday list (store), in date order. */
export function getHolidays(): Holiday[] {
  // Prompt 28: the school's one holiday list from the API (never the mock's in an API session).
  return [...(api() ? cachedHrHolidays() : live().holidays)].sort((a, b) => a.date.localeCompare(b.date))
}

/** The holiday on a date, if any (multi-day holidays included). */
export function findHoliday(iso: string): Holiday | undefined {
  return (api() ? cachedHrHolidays() : live().holidays).find((h) => h.date <= iso && iso <= (h.endDate ?? h.date))
}

/** Working days in a month: Monday to Saturday, minus HR's holidays (an API session: the school's own working weekdays). */
export function getWorkingDays(month: string): number {
  if (api()) return cachedWorkingDays(month)
  let n = 0
  for (let d = 1; d <= daysInMonth(month); d++) {
    const iso = `${month}-${String(d).padStart(2, '0')}`
    if (parseISODate(iso).getDay() !== 0 && !findHoliday(iso)) n++
  }
  return n
}

/** Working days a leave request covers (Sundays and holidays left out; a half day is 0.5). */
export function leaveDaysOf(l: Pick<LeaveRequest, 'from' | 'to' | 'halfDay' | 'days'>): number {
  // Prompt 28: the server's count for a request it holds; the shared rule on the school's calendar for a preview.
  if (l.days !== undefined) return l.days
  if (api()) return previewLeaveDays(l)
  if (l.halfDay) return 0.5
  let n = 0
  for (let d = l.from; d <= l.to; d = addDays(d, 1)) if (parseISODate(d).getDay() !== 0 && !findHoliday(d)) n++
  return n
}

/** Staff leave waiting for approval, oldest request first. It's the same collection the principal approves from. */
export function getPendingStaffLeave(): LeaveRequest[] {
  return staffLeave()
    .filter((l) => l.status === 'pending')
    .sort((a, b) => a.appliedOn.localeCompare(b.appliedOn) || a.from.localeCompare(b.from))
}

/** Staff leave HR decided today. */
export function getStaffLeaveDecided(): LeaveRequest[] {
  const today = hrToday()
  return staffLeave().filter((l) => l.decidedOn === today && (l.status === 'approved' || l.status === 'rejected'))
}

/** Staff on leave (approved or waiting for approval) on a date. */
export function getStaffOnLeave(iso: string): LeaveRequest[] {
  return staffLeave().filter((l) => (l.status === 'pending' || l.status === 'approved') && l.from <= iso && iso <= l.to)
}

/** Every staff member's balance (from the staff record) and the days waiting for approval. */
export function getStaffLeaveBalances() {
  const pending = staffLeave().filter((l) => l.status === 'pending')
  // Prompt 28: the current staff as HR's balances list names them (people the directory hasn't loaded included).
  const everyone = api() ? cachedHrStaffList().map((ref) => getStaff(ref.id) ?? staffFromHr(ref)) : getAllStaff()
  return everyone.map((s) => ({
    staff: s,
    balance: getLeaveBalance(s.id),
    pendingDays: pending.filter((l) => l.staffId === s.id).reduce((t, l) => t + leaveDaysOf(l), 0),
  }))
}

/** Every staff claim: waiting first, then approved (to pay), then paid and rejected; newest first within each. */
export function getAllClaims(): ReimbursementClaim[] {
  const rank = { submitted: 0, approved: 1, paid: 2, rejected: 3 } as const
  return [...staffClaims()].sort((a, b) => rank[a.status] - rank[b.status] || b.submittedOn.localeCompare(a.submittedOn))
}

/** HR's leave policy table: the mock's six rows, or the school's own leave types from the API (Prompt 28). */
export function getLeavePolicies(): LeavePolicy[] {
  return api() ? cachedLeaveTypes().map(policyFrom) : opsLeavePolicies
}

/** A staff member's salary structure today and any change scheduled for later. */
export function getSalaryAssignment(staffId: string): { current?: SalaryAssignment; upcoming?: SalaryAssignment } {
  // Prompt 29: the person's structure in force this month and the next change on record, from the API.
  if (api()) return cachedAssignment(staffId)
  const mine = live()
    .salaryAssignments.filter((a) => a.staffId === staffId)
    .sort((a, b) => a.effectiveFrom.localeCompare(b.effectiveFrom))
  return { current: mine.filter((a) => a.effectiveFrom <= TODAY_ISO).pop(), upcoming: mine.filter((a) => a.effectiveFrom > TODAY_ISO).pop() }
}

export function getPayrollRun(month: string): PayrollRun | undefined {
  // Prompt 29: the API's run (draft and calculated read as open; locked and published as processed).
  if (api()) return cachedPayrollRun(month)
  return live().payrollRuns.find((r) => r.month === month)
}

/** Loss-of-pay days: absences and leave without an approved request, on days that aren't holidays. Today's record is the store's. */
function lopDaysFor(staffId: string, month: string): number {
  const { leaveRequests, staffToday } = live()
  const approved = leaveRequests.filter((l) => l.staffId === staffId && l.status === 'approved')
  const records = [
    ...staffAttendanceFixture.filter((r) => r.staffId === staffId && r.date.startsWith(month) && r.date !== TODAY_ISO),
    ...(TODAY_ISO.startsWith(month) ? staffToday.filter((r) => r.staffId === staffId) : []),
  ]
  return records.filter(
    (r) => (r.status === 'absent' || r.status === 'leave') && !findHoliday(r.date) && !approved.some((l) => l.from <= r.date && r.date <= l.to),
  ).length
}

/** A processed month's row, straight from the payslips fixture. */
function rowFromPayslip(p: Payslip, month: string): PayrollRow {
  const basic = p.earnings.find((e) => e.name === 'Basic')?.amount ?? 0
  const pick = (name: string) => p.deductions.find((d) => d.name === name)?.amount ?? 0
  return {
    staffId: p.staffId,
    daysPaid: daysInMonth(month),
    lopDays: 0,
    basic,
    allowances: sum(p.earnings) - basic,
    reimbursements: 0,
    gross: sum(p.earnings),
    pf: pick('Provident fund'),
    esi: 0,
    pt: pick('Professional tax'),
    tds: pick('TDS'),
    other: 0,
    net: p.net,
    exceptions: [],
  }
}

/**
 * The open month's row from the staff record's salary, by the same rules as the payslips: basic and allowances pro-rated
 * for LOP, PF 12% of basic up to ₹1,800, ESI 0.75% when gross is ₹21,000 or less, PT ₹200 from ₹25,000, TDS 10% above
 * ₹60,000. Claims HR chose to pay with this month's salary are added as reimbursements.
 */
function computePayrollRow(s: Staff, month: string): PayrollRow {
  const days = daysInMonth(month)
  const lopDays = lopDaysFor(s.id, month)
  const share = (days - lopDays) / days
  const basic = Math.round(s.salary.basic * share)
  const allowances = Math.round(sum(s.salary.allowances) * share)
  const reimbursements = sum(live().claims.filter((c) => c.staffId === s.id && c.status === 'approved' && c.payout === 'payroll' && c.payrollMonth === month))
  const regular = basic + allowances
  const pf = Math.min(Math.round(basic * 0.12), 1_800)
  const esi = regular <= ESI_WAGE_LIMIT ? Math.ceil(regular * 0.0075) : 0
  const pt = regular >= 25_000 ? PT_MONTHLY : 0
  const tds = regular > 60_000 ? Math.round(((regular - 60_000) * 0.1) / 100) * 100 : 0
  const other = sum(OTHER_DEDUCTIONS[s.id] ?? [])
  const gross = regular + reimbursements
  const pendingLeave = live().leaveRequests.some((l) => l.staffId === s.id && l.status === 'pending' && (l.from.startsWith(month) || l.to.startsWith(month)))
  const exceptions = [
    !STAFF_BANK[s.id] && 'Bank details missing',
    ATTENDANCE_NOT_LOCKED.includes(s.department) && 'Attendance not locked',
    pendingLeave && 'Leave request pending',
  ].filter((x): x is string => Boolean(x))
  return { staffId: s.id, daysPaid: days - lopDays, lopDays, basic, allowances, reimbursements, gross, pf, esi, pt, tds, other, net: gross - pf - esi - pt - tds - other, exceptions }
}

/** A payroll month's rows: as locked (runs locked in the app), from the payslips fixture (July, August), or calculated live (the open month). */
export function getPayrollRows(month: string): PayrollRow[] {
  // Prompt 29: the month's register as the API worked it out (a stored run, or the preview of a month not run yet).
  // What hasn't loaded, or what the role may not see, is no rows: never the mock's, the demo school included.
  if (api()) return cachedPayrollRows(month)
  const run = getPayrollRun(month)
  if (run?.rows) return run.rows
  const slips = staffPayslips.filter((p) => p.month === month)
  if (slips.length) return slips.map((p) => rowFromPayslip(p, month))
  // Everyone on the staff by the end of the month, including people added with Add staff this session.
  return getAllStaff()
    .filter((s) => s.joiningDate <= `${month}-${String(daysInMonth(month)).padStart(2, '0')}`)
    .map((s) => computePayrollRow(s, month))
}

/** Every payroll month on record, oldest first, ending with the month to run (HR → Payroll run's month list). */
export function getPayrollRuns(): PayrollRun[] {
  return api() ? cachedPayrollRuns() : live().payrollRuns
}

/** The payroll month the office is working on: September in the mock; the API's open (or next) month otherwise. */
export function payrollOpenMonth(): string {
  if (api()) return cachedOpenMonth() ?? hrToday().slice(0, 7)
  const runs = live().payrollRuns
  return (runs.find((r) => r.status === 'open') ?? runs[runs.length - 1])?.month ?? TODAY_ISO.slice(0, 7)
}

/** The earliest date a salary change can take effect: 1 October in the mock; after the latest locked run on the API. */
export function payrollNextEffective(): string {
  if (api()) return cachedNextEffective() ?? `${hrToday().slice(0, 7)}-01`
  const [y, m] = payrollOpenMonth().split('-').map(Number) as [number, number]
  return m === 12 ? `${y + 1}-01-01` : `${y}-${String(m + 1).padStart(2, '0')}-01`
}

/** HR's salary templates (Payroll → Structures): the mock's five, or the school's own from the API. */
export function getSalaryTemplates(): SalaryTemplate[] {
  return api() ? cachedSalaryTemplates() : live().salaryTemplates
}

/** How many structure assignments are on record (the Structures tab's count). */
export function getSalaryAssignmentCount(): number {
  return api() ? cachedAssignmentCount() : live().salaryAssignments.length
}

/**
 * A person's monthly pay by their salary structure: the staff record's in the mock; the API's structure in a real
 * session (in force this month, or `upcoming`: the next change on record). Nothing loaded: an empty salary.
 */
export function getStaffSalary(staffId: string, which: 'current' | 'upcoming' = 'current'): Staff['salary'] {
  if (api()) return cachedSalary(staffId, which)
  return getStaff(staffId)?.salary ?? { basic: 0, allowances: [], deductions: [] }
}

/** What a template pays on a basic: the mock's rule, or the server's own (shared/payroll.ts) in a real session. */
export function previewSalaryFor(templateId: string, basic: number, staffId?: string): Staff['salary'] | undefined {
  if (api()) return cachedSalaryPreview(templateId, basic, staffId)
  const template = live().salaryTemplates.find((t) => t.id === templateId)
  return template ? salaryFromTemplate(template, basic) : undefined
}

/** Whether a salary bank account is on file for the person (the bank sheet's count, the "missing" exception). */
export function staffHasBank(staffId: string, row?: PayrollRow): boolean {
  if (!api()) return Boolean(STAFF_BANK[staffId])
  // The register's own flag is the account the run would pay (a locked run's never changes).
  const cached = row ? asCachedRow(row) : undefined
  return cached ? cached.hasBank : Boolean(cachedBank(staffId))
}

type PayrollAmount = 'basic' | 'allowances' | 'reimbursements' | 'gross' | 'pf' | 'esi' | 'pt' | 'tds' | 'other' | 'net'

/** Column totals for a set of payroll rows. deductions = PF + ESI + PT + TDS + other. */
export function payrollTotals(rows: PayrollRow[]) {
  const total = (k: PayrollAmount) => rows.reduce((s, r) => s + r[k], 0)
  const deductions = total('pf') + total('esi') + total('pt') + total('tds') + total('other')
  return {
    headcount: rows.length,
    basic: total('basic'),
    allowances: total('allowances'),
    reimbursements: total('reimbursements'),
    gross: total('gross'),
    pf: total('pf'),
    esi: total('esi'),
    pt: total('pt'),
    tds: total('tds'),
    other: total('other'),
    deductions,
    net: total('net'),
  }
}

/** Statutory totals for a payroll month. The employer's PF matches the employee's. */
export function getStatutory(month: string) {
  const rows = getPayrollRows(month)
  const t = payrollTotals(rows)
  const count = (k: 'pf' | 'esi' | 'pt' | 'tds') => rows.filter((r) => r[k] > 0).length
  return {
    epfEmployee: t.pf,
    epfEmployer: t.pf,
    epfMembers: count('pf'),
    esi: t.esi,
    esiMembers: count('esi'),
    pt: t.pt,
    ptMembers: count('pt'),
    tds: t.tds,
    tdsMembers: count('tds'),
  }
}

// ── Transport, library and gate ───────────────────────────────────────────────
/** Students on a route (live store), in stop order, then by name. */
export function getRouteRiders(routeId: string): Student[] {
  const route = getRoute(routeId)
  const order = (s: Student) => route?.stops.findIndex((x) => x.name === s.stopName) ?? 0
  return live()
    .students.filter((s) => s.routeId === routeId)
    .sort((a, b) => order(a) - order(b) || fullName(a).localeCompare(fullName(b)))
}

export function getVehicleForRoute(routeId: string): BusVehicle | undefined {
  return VEHICLES.find((v) => v.routeId === routeId)
}

/** A vehicle document against today: expired (bad), due within 30 days (warn), or valid (good). */
export function documentStatus(iso: string): { variant: 'good' | 'warn' | 'bad'; label: string } {
  const days = Math.round((parseISODate(iso).getTime() - parseISODate(TODAY_ISO).getTime()) / 86_400_000)
  if (days < 0) return { variant: 'bad', label: `Expired ${-days} ${days === -1 ? 'day' : 'days'} ago` }
  if (days <= 30) return { variant: 'warn', label: days === 0 ? 'Expires today' : `Due in ${days} ${days === 1 ? 'day' : 'days'}` }
  return { variant: 'good', label: 'Valid' }
}

export function getTransportAlertSettings(): TransportAlertSettings {
  return live().transportAlerts
}

export function getLibraryBook(id: string): LibraryBook | undefined {
  return LIBRARY_BOOKS.find((b) => b.id === id)
}

/** Library loans not yet returned, soonest due first. */
export function getActiveLoans(): LibraryLoan[] {
  return live()
    .libraryLoans.filter((l) => !l.returnedOn)
    .sort((a, b) => a.dueDate.localeCompare(b.dueDate))
}

/** Every title with the copies out on loan and on the shelf. */
export function getLibraryBooks() {
  const active = getActiveLoans()
  return LIBRARY_BOOKS.map((b) => {
    const onLoan = active.filter((l) => l.bookId === b.id).length
    return { ...b, onLoan, available: Math.max(0, b.copies - onLoan) }
  })
}

/** Days past the due date on a date (default today); 0 when not late. */
export function loanOverdueDays(loan: LibraryLoan, on: string = TODAY_ISO): number {
  return Math.max(0, Math.round((parseISODate(on).getTime() - parseISODate(loan.dueDate).getTime()) / 86_400_000))
}

/** The fine so far: ₹2 for each day late. */
export function loanFine(loan: LibraryLoan, on: string = TODAY_ISO): number {
  return loanOverdueDays(loan, on) * FINE_PER_DAY
}

/** Books out past their due date, longest overdue first. */
export function getOverdueLoans(): LibraryLoan[] {
  return getActiveLoans()
    .filter((l) => loanOverdueDays(l) > 0)
    .sort((a, b) => loanOverdueDays(b) - loanOverdueDays(a))
}

/** Who borrowed a book, with a link to their profile. */
export function getLoanBorrower(loan: LibraryLoan): { name: string; detail: string; to: string } {
  if (loan.borrowerKind === 'staff') {
    const s = getStaff(loan.borrowerId)
    return { name: s?.name ?? loan.borrowerId, detail: s?.designation ?? 'Staff', to: `/admin/staff/${loan.borrowerId}` }
  }
  const st = getStudent(loan.borrowerId)
  return { name: st ? fullName(st) : loan.borrowerId, detail: st ? `${sectionLabel(st.sectionId)} · Roll ${st.rollNo}` : 'Student', to: `/admin/students/${loan.borrowerId}` }
}

/** "APS-2017-0412" (any case) → the student. */
export function findStudentByAdmissionNo(query: string): Student | undefined {
  const q = query.trim().toUpperCase()
  return q ? live().students.find((s) => s.admissionNo.toUpperCase() === q) : undefined
}

export function getPickupPersons(studentId: string): PickupPerson[] {
  return live().pickupPersons.filter((p) => p.studentId === studentId)
}

/** Today's early-exit passes: waiting first, then issued, then the rest; by pickup time within each. */
export function getEarlyExits(): EarlyExitPass[] {
  const rank = { requested: 0, approved: 1, exited: 2, rejected: 3 } as const
  return [...live().earlyExits].sort((a, b) => rank[a.status] - rank[b.status] || a.pickupTime.localeCompare(b.pickupTime))
}

/** Today's visitors, latest first. */
export function getVisitors(): VisitorEntry[] {
  return [...live().visitors].sort((a, b) => b.inAt.localeCompare(a.inAt))
}

/** The class teacher of the student's section. */
export function classTeacherOf(studentId: string) {
  const s = getStudent(studentId)
  const section = s ? getSection(s.sectionId) : undefined
  return section ? getStaff(section.classTeacherId) : undefined
}

/** Staff who checked in today (the store's staffToday) out of everyone on the staff list. */
export function getStaffCheckInCount() {
  return { checkedIn: live().staffToday.filter((r) => r.checkIn).length, total: staff.length }
}

// ── Reports and compliance ────────────────────────────────────────────────────
/** The email schedule for a report, if one has been set up (Reports → Schedule email). */
export function getReportSchedule(reportId: string): ReportSchedule | undefined {
  return live().reportSchedules.find((r) => r.reportId === reportId)
}

const opsClassOf = (sectionId: string) => schoolSections.find((s) => s.id === sectionId)?.className
const opsCount = (n: number, one: string, many = `${one}s`) => `${opsFormatNumber(n)} ${n === 1 ? one : many}`

/** Students (live store) still without an APAAR ID, optionally for one class ("10"): highest class first, then by roll. */
export function getMissingApaarStudents(className?: string): Student[] {
  return live()
    .students.filter((s) => !s.apaarId?.trim() && (!className || opsClassOf(s.sectionId) === className))
    .sort((a, b) => Number(opsClassOf(b.sectionId)) - Number(opsClassOf(a.sectionId)) || a.sectionId.localeCompare(b.sectionId) || a.rollNo - b.rollNo)
}

function opsCheck(id: string, label: string, status: ComplianceCheck['status'], detail: string, fix?: ComplianceCheck['fix']): ComplianceCheck {
  return fix ? { id, label, status, detail, fix } : { id, label, status, detail }
}

/**
 * Readiness checks for a compliance file, worked out from the live data and the compliance fixture. Counts agree with the
 * rest of the app: enrolment and RTE seats from getSeatMatrix, 32 sections, 75 teachers, payroll from getStatutory.
 */
export function getComplianceChecks(id: ComplianceReportId): ComplianceCheck[] {
  const seats = getSeatMatrix()
  const enrolled = seats.reduce((s, r) => s + r.admitted, 0)
  const rteSeats = seats.reduce((s, r) => s + r.rteSeats, 0)
  const rteFilled = seats.reduce((s, r) => s + r.rteFilled, 0)
  const { payrollRuns, feeSetup, exams } = live()

  if (id === 'udise') {
    const apaar = getMissingApaarStudents()
    return [
      opsCheck('profile', 'School profile', 'complete', `UDISE code ${SCHOOL_CODES.udise} · ${SCHOOL_CODES.district}, ${SCHOOL_CODES.state} · updated ${formatDate(parseISODate(UDISE_PROFILE_UPDATED), { year: true })}`),
      opsCheck('enrolment', 'Enrolment by class', 'complete', `${opsCount(enrolled, 'student')} in ${schoolSections.length} sections, Classes 1–10`),
      opsCheck('teachers', 'Teachers', 'complete', `${opsSchoolStats.teachers} teachers on the staff register`),
      opsCheck('rte', 'RTE admissions', 'complete', `${rteFilled} of ${rteSeats} RTE seats filled in Classes 1–8`),
      apaar.length
        ? opsCheck('apaar', 'APAAR ID for every student', 'missing', `APAAR ID missing for ${opsCount(apaar.length, 'student')}`, { label: 'Fix', to: '/admin/reports/data-gaps' })
        : opsCheck('apaar', 'APAAR ID for every student', 'complete', 'Every student has an APAAR ID'),
    ]
  }

  if (id === 'cbse-loc') {
    const c10 = seats.find((r) => r.className === '10')
    const apaar = getMissingApaarStudents('10')
    return [
      opsCheck('codes', 'Affiliation and school number', 'complete', `Affiliation ${SCHOOL_CODES.cbseAffiliation} · school no. ${SCHOOL_CODES.cbseSchoolNo}`),
      opsCheck('candidates', 'Class 10 candidates', 'complete', `${opsCount(c10?.admitted ?? 0, 'student')} in ${(c10?.sections ?? []).map((x) => `10-${x}`).join(', ')}`),
      opsCheck('subjects', 'Subject choices', 'complete', 'Five-subject scheme recorded for every candidate'),
      apaar.length
        ? opsCheck('apaar', 'APAAR ID for every candidate', 'missing', `APAAR ID missing for ${opsCount(apaar.length, 'Class 10 student')}`, { label: 'Fix', to: '/admin/reports/data-gaps?class=10' })
        : opsCheck('apaar', 'APAAR ID for every candidate', 'complete', 'Every candidate has an APAAR ID'),
    ]
  }

  if (id === 'rte') {
    return [
      opsCheck('seats', 'RTE seats', 'complete', `${rteSeats} seats: 25% of the seats in Classes 1–8`),
      opsCheck('filled', 'Admitted under RTE', 'complete', `${rteFilled} of ${rteSeats} filled · ${rteSeats - rteFilled} still open`),
      opsCheck('claim', 'Reimbursement claim', 'complete', `${rteFilled} children × ${formatINR(RTE_REIMBURSEMENT_PER_CHILD)} = ${formatINR(rteFilled * RTE_REIMBURSEMENT_PER_CHILD)} for 2026-27`),
      RTE_INCOME_CERTIFICATES_PENDING
        ? opsCheck('income', 'Income certificates', 'missing', `${opsCount(RTE_INCOME_CERTIFICATES_PENDING, 'family', 'families')} still to give this year's income certificate`, { label: 'Fix', to: '/admin/admissions?tab=seats' })
        : opsCheck('income', 'Income certificates', 'complete', 'Every RTE family has given this year’s certificate'),
    ]
  }

  if (id === 'payroll-filings') {
    const open = payrollRuns.find((r) => r.status === 'open')
    const done = payrollRuns.filter((r) => r.status !== 'open').sort((a, b) => a.month.localeCompare(b.month))
    const month = done[done.length - 1]?.month ?? open?.month ?? TODAY_ISO.slice(0, 7)
    const st = getStatutory(month)
    const noBank = staff.filter((s) => !STAFF_BANK[s.id])
    const form16 = opsForm16.filter((f) => f.status === 'pending')
    return [
      open
        ? opsCheck('run', `${opsFormatMonthYear(open.month)} payroll`, 'attention', `Not locked yet, so these filings use ${opsFormatMonthYear(month)}`, { label: 'Open payroll', to: '/admin/hr?tab=payroll' })
        : opsCheck('run', `${opsFormatMonthYear(month)} payroll`, 'complete', 'Locked'),
      opsCheck('epf', 'EPF return (ECR)', 'complete', `${formatINR(st.epfEmployee + st.epfEmployer)} for ${st.epfMembers} members, employee and employer share`),
      opsCheck('esi', 'ESI', 'complete', st.esiMembers ? `${formatINR(st.esi)} for ${st.esiMembers} members` : 'Nothing deducted this month'),
      opsCheck('pt', 'Professional Tax', 'complete', `${formatINR(st.pt)} for ${st.ptMembers} staff`),
      opsCheck('tds', 'TDS (Form 24Q)', 'complete', `${formatINR(st.tds)} for ${st.tdsMembers} staff`),
      noBank.length
        ? opsCheck('bank', 'Bank details', 'missing', `Bank details missing for ${noBank.map((s) => s.name).join(' and ')}`, { label: 'Fix', to: '/admin/hr?tab=payroll' })
        : opsCheck('bank', 'Bank details', 'complete', 'Every salary account is on file'),
      ...form16.map((f) =>
        opsCheck(`form16-${f.staffId}`, `Form 16 (${f.fy})`, 'attention', `Waiting for ${getStaff(f.staffId)?.name ?? f.staffId}: ${f.note ?? 'not issued yet'}`, { label: 'Open profile', to: `/admin/staff/${f.staffId}` }),
      ),
    ]
  }

  if (id === 'fee-return') {
    const annual = (heads: { amount: number }[]) => heads.reduce((s, h) => s + h.amount, 0)
    const now = feeSetup.reduce((s, f) => s + annual(f.heads), 0)
    const before = feeSetup.reduce((s, f) => s + annual(opsPreviousYearHeads[f.className] ?? []), 0)
    const rise = before ? now / before - 1 : 0
    const concessions = getConcessionRegister()
    return [
      opsCheck('structure', 'Fee structure', feeSetup.length >= 10 ? 'complete' : 'missing', `Classes 1–10, every head, three terms (10 Jun, 10 Jul, 15 Sep)`),
      opsCheck(
        'increase',
        'Increase over 2025-26',
        rise <= FEE_INCREASE_CAP ? 'complete' : 'missing',
        `${(rise * 100).toFixed(1)}% on average, ${rise <= FEE_INCREASE_CAP ? 'within' : 'above'} the ${Math.round(FEE_INCREASE_CAP * 100)}% cap`,
        rise <= FEE_INCREASE_CAP ? undefined : { label: 'Fix', to: '/admin/fees?tab=structure' },
      ),
      opsCheck('concessions', 'Concession register', 'complete', `${concessions.length} concessions, ${formatINR(concessions.reduce((s, c) => s + c.amount, 0))} in all`),
      AUDITED_ACCOUNTS.uploaded
        ? opsCheck('audit', `Audited accounts ${AUDITED_ACCOUNTS.fy}`, 'complete', 'Uploaded')
        : opsCheck('audit', `Audited accounts ${AUDITED_ACCOUNTS.fy}`, 'missing', `Not uploaded yet · due ${formatDate(parseISODate(AUDITED_ACCOUNTS.dueOn), { year: true })}`, {
            label: 'Open fee reports',
            to: '/admin/fees?tab=reports',
          }),
    ]
  }

  // Inspection pack: the registers an inspector asks for, as they stand today.
  const registers = getSchoolRegisters()
  const unmarked = registers.filter((r) => r.present == null)
  const closed = getDayClosing()
  const overdue = getOverdueLoans()
  const season = getSeasonTotals()
  const published = exams.filter((e) => e.status === 'published')
  return [
    unmarked.length
      ? opsCheck('attendance', 'Attendance registers', 'missing', `Today's register not marked in ${unmarked.map((r) => r.label).join(' and ')}`, { label: 'Fix', to: '/admin/attendance?filter=unmarked' })
      : registers.length
        ? opsCheck('attendance', 'Attendance registers', 'complete', `All ${registers.length} registers marked today`)
        : opsCheck('attendance', 'Attendance registers', 'attention', "Today's registers haven't loaded. Open Attendance to check them.", { label: 'Open', to: '/admin/attendance' }),
    closed
      ? opsCheck('daybook', 'Fee receipts and day book', 'complete', "Today's counter is closed")
      : opsCheck('daybook', 'Fee receipts and day book', 'attention', "Today's counter isn't closed yet, so the day book ends yesterday", { label: 'Close the day', to: '/admin/fees?tab=day-end' }),
    opsCheck('staff', 'Teacher attendance', 'complete', `${opsSchoolStats.staffAttendance.present} of ${opsSchoolStats.staffAttendance.total} present today`),
    opsCheck('admissions', 'Admission register', 'complete', `${season.total} enquiries and ${season.admitted} admissions this season`),
    opsCheck('exams', 'Exam results', 'complete', `${published.length} published: ${published.map((e) => e.name).join(', ')}`),
    overdue.length
      ? opsCheck('library', 'Library register', 'attention', `${opsCount(overdue.length, 'book')} overdue`, { label: 'See overdue', to: '/admin/library?tab=overdue' })
      : opsCheck('library', 'Library register', 'complete', 'Nothing overdue'),
  ]
}

// ── Settings and the setup wizard ─────────────────────────────────────────────
/**
 * Whether a role sees fee details on a student's profile, from Settings → Roles & permissions (the one permission table;
 * canViewFees delegates here). Teachers need the "Teachers can see fee status" flag; other roles need View on Finance.
 */
export function roleCanViewFees(role: string | null | undefined): boolean {
  if (!role) return false
  const { permissions, fieldPermissions } = live()
  if (role === 'teacher') return fieldPermissions.teachersSeeFeeStatus
  const row = APP_ROLE_PERMISSION[role]
  return Boolean(row && permissions[row].fin?.includes('view'))
}

/**
 * Settings → Roles & permissions → "HM can see salaries": the accountant always sees pay figures; the admin / HM and the
 * principal see them while the flag is on (HR payroll and salary structures, a staff profile's Payroll tab).
 */
export function canSeeSalaries(role: string | null | undefined): boolean {
  // A real session follows the school's salaries field rule from /api/v1/me (the API strips pay without it).
  if (api()) return useSession.getState().permissions?.fields.salaries === true
  if (role === 'accountant') return true
  if (role === 'admin' || role === 'principal') return live().fieldPermissions.hmSeesSalaries
  return false
}

/** Settings → Audit log, newest first (the later entry first within the same minute). */
export function getAuditLog(): AuditEntry[] {
  return [...live().auditLog].reverse().sort((a, b) => b.at.localeCompare(a.at))
}

export interface AppUserRow {
  id: string
  loginId?: string
  staffId?: string
  name: string
  email: string
  role?: LoginRole
  status: UserLogin['status'] | 'none'
  designation?: string
  department?: string
  lastActive?: string
  invitedOn?: string
}

/** Everyone on the staff list with their login (or "none"), then invited people who aren't on the staff list. */
export function getAppUsers(): AppUserRow[] {
  const logins = live().userLogins
  const fromStaff = getAllStaff().map((s): AppUserRow => {
    const l = logins.find((x) => x.staffId === s.id)
    return {
      id: l?.id ?? `staff-${s.id}`,
      loginId: l?.id,
      staffId: s.id,
      name: s.name,
      email: l?.email ?? opsEmailFor(s.name),
      role: l?.role,
      status: l?.status ?? 'none',
      designation: s.designation,
      department: s.department,
      lastActive: l?.lastActive,
      invitedOn: l?.invitedOn,
    }
  })
  const others = logins
    .filter((l) => !l.staffId)
    .map((l): AppUserRow => ({ id: l.id, loginId: l.id, name: l.name, email: l.email, role: l.role, status: l.status, lastActive: l.lastActive, invitedOn: l.invitedOn }))
  return [...fromStaff, ...others]
}

const OPS_CHANNEL_LABEL: Record<string, string> = { app: 'Parent app', sms: 'SMS', whatsapp: 'WhatsApp' }

/** The go-live checklist: the wizard's steps plus what the school needs before parents are invited. */
export function getSetupChecklist(activeModules: Partial<Record<ModuleKey, boolean>>): ComplianceCheck[] {
  const { schoolProfile: p, setupDraft: d, setupStepsDone: done, integrations, userLogins } = live()
  const feesOn = activeModules.fin !== false
  const step = (n: number) => ({ label: 'Fix', to: `/admin/setup?step=${n}` })
  const settings = (section: string) => ({ label: 'Fix', to: `/admin/settings?section=${section}` })
  const profileGaps = [!p.name.trim() && 'name', !p.address.trim() && 'address', !p.phone.trim() && 'phone', !p.email.trim() && 'email'].filter(Boolean)
  const classes = [...new Set(schoolSections.map((s) => s.className))].sort((a, b) => Number(a) - Number(b))
  const noSubjects = classes.filter((c) => !d.classSubjects[c]?.length)
  const payment = integrations.find((i) => i.id === 'payment')
  const pendingDlt = opsDltTemplates.filter((t) => t.status === 'pending').length
  const apaar = getMissingApaarStudents().length
  const keyLogins = (['principal', 'accountant'] as const).every((r) => userLogins.some((l) => l.role === r && l.status === 'active'))
  const checks: (ComplianceCheck | false)[] = [
    profileGaps.length
      ? opsCheck('profile', 'School profile', 'missing', `Add the school's ${profileGaps.join(', ')}`, step(1))
      : opsCheck('profile', 'School profile', 'complete', `${p.name} · ${p.board} · ${p.academicYear}`),
    d.terms.length
      ? opsCheck('year', 'Academic year and terms', 'complete', `${formatDate(parseISODate(d.yearStart), { year: true })} to ${formatDate(parseISODate(d.yearEnd), { year: true })} · ${d.terms.length} terms`)
      : opsCheck('year', 'Academic year and terms', 'missing', 'Add at least one term', step(2)),
    noSubjects.length
      ? opsCheck('classes', 'Classes, sections and subjects', 'missing', `No subjects yet for Class ${noSubjects.join(', ')}`, step(3))
      : opsCheck('classes', 'Classes, sections and subjects', 'complete', `${schoolSections.length} sections in Classes 1–10, subjects set for every class`),
    opsCheck('staff', 'Staff', 'complete', `${getAllStaff().length} staff on the list · ${userLogins.filter((l) => l.status === 'active').length} logins active`),
    opsCheck('students', 'Students', 'complete', `${opsFormatNumber(d.studentImport.rows)} students in ${schoolSections.length} sections`),
    apaar > 0 && opsCheck('apaar', 'APAAR IDs', 'attention', `Missing for ${opsCount(apaar, 'student')}. You can go live and add them later.`, { label: 'Fix', to: '/admin/reports/data-gaps' }),
    !feesOn
      ? opsCheck('fees', 'Fee structure', 'complete', 'Skipped: the Fees module is switched off')
      : done < 6
        ? opsCheck('fees', 'Fee structure', 'missing', 'Confirm the fee structure for Classes 1–10', step(6))
        : d.feeSkipped
          ? opsCheck('fees', 'Fee structure', 'missing', 'Skipped while Fees was off. Confirm it now that Fees is on.', step(6))
          : opsCheck('fees', 'Fee structure', 'complete', 'Classes 1–10, three instalments (10 Jun, 10 Jul, 15 Sep)'),
    done < 7
      ? opsCheck('messages', 'Messages and languages', 'missing', 'Choose how parents hear from the school', step(7))
      : opsCheck('messages', 'Messages and languages', 'complete', `${d.channels.map((c) => OPS_CHANNEL_LABEL[c] ?? c).join(', ')} · parents' language ${d.parentLanguage}`),
    feesOn &&
      (payment?.connected
        ? opsCheck('payment', 'Payment gateway', 'complete', `${payment.config.provider || 'Gateway'} connected, so parents can pay online`)
        : opsCheck('payment', 'Payment gateway', 'missing', "Not connected, so parents can't pay fees online", settings('integrations'))),
    pendingDlt
      ? opsCheck('dlt', 'SMS templates', 'attention', `${pendingDlt} of ${opsDltTemplates.length} DLT templates still waiting for approval`, settings('integrations'))
      : opsCheck('dlt', 'SMS templates', 'complete', 'Every DLT template is approved'),
    keyLogins
      ? opsCheck('logins', 'Principal and accountant logins', 'complete', 'Both are active')
      : opsCheck('logins', 'Principal and accountant logins', 'missing', 'The principal or the accountant has no active login', settings('users')),
  ]
  return checks.filter((c): c is ComplianceCheck => Boolean(c))
}
// #endregion track-ops selectors
