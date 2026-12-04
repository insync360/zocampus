import { create } from 'zustand'
import { usePeopleCache } from './peopleCache'
import { useAttendanceCache } from './attendanceCache'
import { useAttendanceOfficeCache } from './attendanceOfficeCache'
import { useCommsCache } from './commsCache'
import { useLearningCache } from './learningCache'
import { useThreadsCache } from './threadsCache'
import { useTimetableCache } from './timetableCache'
import { useFeesCache } from './feesCache'
import { useExamsCache } from './examsCache'
import { useDashboardsCache } from './dashboardsCache'
import { useResultsCache } from './resultsCache'
import { useHrCache } from './hrCache'
import { usePayrollCache } from './payrollCache'
import type {
  Announcement,
  AttendanceCorrection,
  AttendanceRecord,
  Chapter,
  ChatMessage,
  MessageThread,
  ParentQuery,
  PtmBooking,
  QueryCategory,
  StaffAttendance,
  Enquiry,
  Exam,
  ExamStatus,
  FeeAccount,
  Homework,
  LeaveRequest,
  Mark,
  Payment,
  PaymentMode,
  Student,
  StudentLeaveRequest,
  Subject,
  SyllabusPlan,
} from '@/mock/types'
import { NOW_TIME, subjects as subjectsFixture, TODAY_ISO } from '@/mock/data/school'
import { cleanSubjectName, subjectCodeFor, subjectNameKey } from '@shared/exam-subjects'
import { instalmentRemaining, nextReceiptNo, PAYMENT_MODE_LABEL } from '@/lib/fees'
import { formatDate, formatINR, formatMonthYear, parseISODate } from '@/lib/format'
import { attendanceRecords, feeAccounts, payments, studentLeaveRequests, students } from '@/mock/data/students'
import { exams, homework, marks, syllabusPlans } from '@/mock/data/academics'
import { leaveRequests, staffAttendance } from '@/mock/data/staff'
import { announcements, enquiries, messageThreads, parentQueries, PTM, ptmTakenSlots } from '@/mock/data/comms'
// Parallel tracks: each track adds its imports, collections and actions only inside its own regions.
// #region track-staff imports
import type { MarkSubmission, ReimbursementClaim, StudentRemark } from '@/mock/types'
import { reimbursementClaims, studentRemarks } from '@/mock/data/staffMe'
import type { CalendarEvent, Channel, CircularStats, ConsolePtm, MessageTemplate, QueryStatus, ScheduledCircular } from '@/mock/types'
import { MESSAGE_RATES } from '@/mock/data/communication'
// #endregion track-staff imports
// #region track-console imports
import { SETUP_STEPS } from '@/mock/data/console'
import { attendancePctOf } from '@/mock/data/students'
import { blankHealth, buildAdmission, CERTIFICATE_TYPES, certificateSerial, importRowToInput, studentDocuments, studentHealth, studentNotes } from '@/mock/data/studentRecords'
import type {
  AttendanceAuditNote,
  AttendanceStatus,
  CertificateType,
  Guardian as ConsoleGuardian,
  ImportRow,
  IssuedCertificate,
  NewStudentInput,
  StudentDocument,
  StudentHealth,
  StudentNote,
} from '@/mock/types'
import { profileForNewStaff, staffDocumentFiles, staffObservations, staffProfiles } from '@/mock/data/staffRecords'
import { staff as staffFixture } from '@/mock/data/staff'
import { seededAttendanceAudit } from '@/mock/data/attendanceConsole'
import type { SectionHeadcount } from '@/mock/types'
import type { NewStaffInput, Staff as ConsoleStaffRecord, StaffAttendanceEntry, StaffDocumentFile, StaffObservation, StaffProfile } from '@/mock/types'
import { timetableSlots as timetableFixture } from '@/mock/data/timetable'
import { defaultTimetableSettings, initialSubjectTeachers } from '@/mock/data/timetableConsole'
import type { Substitution, TimetableSettings, TimetableSlot as ConsoleTimetableSlot } from '@/mock/types'
// #endregion track-console imports
// #region track-ops imports
import type { ChequeEntry, ClassFeeSetup, ConcessionRequest, ConcessionRule, DayClosing, FeeHeadSetting, FeeReminder, Gender, Guardian, RouteFee } from '@/mock/types'
import { chequeEntries, concessionRequests, concessionRules, dayClosings, feeReminders, feeSetup, routeFees } from '@/mock/data/fees'
import { schoolSections } from '@/mock/data/console'
import { admissionFees, buildAdmissionAccount, HOUSES } from '@/lib/admissions'
import type { Holiday, PayrollRow, PayrollRun, SalaryAssignment, SalaryTemplate, SalaryTemplateChange, SalaryTemplateId } from '@/mock/types'
import { HOLIDAYS, PAYROLL_RUNS, SALARY_TEMPLATES, salaryAssignments } from '@/mock/data/hr'
import type { EarlyExitPass, LibraryLoan, PickupPerson, TransportAlertSettings, VisitorEntry } from '@/mock/types'
import { TRANSPORT_ALERT_DEFAULTS } from '@/mock/data/transport'
import { FINE_PER_DAY, libraryLoans } from '@/mock/data/library'
import { earlyExits, pickupPersons, visitors } from '@/mock/data/gate'
import { applyTransportChange, feeStatusOf } from '@/lib/transport'
import type { ComplianceReportId, ReportSchedule } from '@/mock/types'
import type {
  AuditEntry,
  FieldPermissions,
  IntegrationId,
  IntegrationState,
  LoginRole,
  PermissionLevel,
  PermissionMatrix,
  PermissionRole,
  RetentionSettings,
  SchoolProfile,
  SetupDraft,
  UserLogin,
} from '@/mock/types'
import {
  applySchoolProfile,
  AUDIT_SEED,
  DEFAULT_FIELD_PERMISSIONS,
  DEFAULT_INTEGRATIONS,
  DEFAULT_PERMISSIONS,
  DEFAULT_RETENTION,
  DEFAULT_SETUP_DRAFT,
  defaultSchoolProfile,
  FIELD_PERMISSION_LABEL,
  INTEGRATION_NAME,
  LOGIN_ROLE_LABEL,
  PERMISSION_LEVELS,
  PERMISSION_ROLE_LABEL,
  RETENTION_LABEL,
  RETENTION_OPTIONS,
  userLogins,
} from '@/mock/data/settings'
import { MODULES, type ModuleKey } from '@/lib/design'
import { useSession } from './session'
// #endregion track-ops imports

/**
 * Session-scoped, mutable copies of the data screens can change. Every screen reads through the
 * selectors in '@/mock' (which read this store), so a write here shows up everywhere.
 * Resets on page reload.
 */
interface DataCollections {
  students: Student[]
  attendance: AttendanceRecord[]
  homework: Homework[]
  syllabus: SyllabusPlan[]
  exams: Exam[]
  marks: Mark[]
  leaveRequests: LeaveRequest[]
  enquiries: Enquiry[]
  announcements: Announcement[]
  payments: Payment[]
  feeAccounts: FeeAccount[]
  /** Leave requests parents raise for their children. The class teacher approves them. */
  studentLeaves: StudentLeaveRequest[]
  /** Homework a parent ticked as done, as "studentId:homeworkId" keys. */
  homeworkDone: string[]
  messageThreads: MessageThread[]
  /** Slots this session's parents booked (other parents' slots are in ptmTakenSlots). */
  ptmBookings: PtmBooking[]
  queries: ParentQuery[]
  /** Today's staff check-ins (history stays in the static staffAttendance fixture). */
  staffToday: StaffAttendance[]
  /** Corrections to submitted registers ("Corrected by … at …"). */
  attendanceCorrections: AttendanceCorrection[]
  // #region track-staff collections
  /** Exam marks a teacher submitted for moderation, per class and subject (locked until the HOD acts). */
  markSubmissions: MarkSubmission[]
  /** Teachers' remarks on students (Students → Remarks). */
  studentRemarks: StudentRemark[]
  /** Staff reimbursement claims (Me → Claims). */
  claims: ReimbursementClaim[]
  /** Questions asked on Ask AI this session, oldest first. The answers are worked out from live data when shown. */
  copilotQuestions: { id: string; text: string; at: string }[]
  /** Exams the exam cell published this session: examId → ISO date. Fixture exams keep their dates in staffMarks. */
  examPublications: Record<string, string>
  /** Delivery figures for circulars sent from Communication (and resends), by announcement id. */
  circularStats: Record<string, CircularStats>
  /** Circulars scheduled for later from Communication → Compose. */
  scheduledCirculars: ScheduledCircular[]
  /** Edits to message templates, by template id. */
  templateEdits: Record<string, Pick<MessageTemplate, 'title' | 'bodies'>>
  /** Calendar events added in the console (Add event, Karnataka holidays, new PTMs). Read them with getCalendarEvents(). */
  extraEvents: CalendarEvent[]
  /** Who a console event is for, by event id ("Whole school", "Class 10 parents"). */
  eventAudiences: Record<string, string>
  /** PTMs set up in Communication → PTM. */
  consolePtms: ConsolePtm[]
  /** When PTM invites went out, by PTM event id. */
  ptmInvitedAt: Record<string, string>
  /** Who a parent query is assigned to, by ticket id. Defaults come from QUERY_TEAM. */
  queryAssignees: Record<string, string>
  // #endregion track-staff collections
  // #region track-console collections
  /** Setup wizard steps completed (of SETUP_STEPS.total). The dashboard banner shows until all are done. */
  setupStepsDone: number
  /** Students added with "Add student" this session, newest first (they show a "New" pill). */
  newStudentIds: string[]
  /** Guardians created in the console (Add student, import). */
  extraGuardians: ConsoleGuardian[]
  /** Console edits to fixture and admitted guardians, by guardian id. */
  guardianEdits: Record<string, Partial<ConsoleGuardian>>
  /** Notes and incidents on students' files (teachers' remarks are studentRemarks, staff track). */
  studentNotes: StudentNote[]
  studentHealth: StudentHealth[]
  studentDocuments: StudentDocument[]
  /** Per-student attendance corrections made in the console, newest first. */
  attendanceAudit: AttendanceAuditNote[]
  certificatesIssued: IssuedCertificate[]
  /** Staff added with "Add staff" this session (getStaff and getAllStaff include them). */
  extraStaff: ConsoleStaffRecord[]
  /** Subjects typed in Create exam's "Add subject" this session (getSubject and getSchoolSubjects include them). */
  extraSubjects: Subject[]
  /** Added this session, newest first ("New" pill). */
  newStaffIds: string[]
  staffProfiles: StaffProfile[]
  staffDocumentFiles: StaffDocumentFile[]
  staffObservations: StaffObservation[]
  /** Manual attendance entries made in the console (override the biometric record for that day). */
  staffAttendanceEntries: StaffAttendanceEntry[]
  /** Head counts for sections whose students aren't on ZoCampus (paper registers). */
  sectionHeadcounts: SectionHeadcount[]
  /** The weekly timetable. Starts as the timetableSlots fixture; getSectionTimetable, getTodayPeriods and getTeacherTimetable read it. */
  timetable: ConsoleTimetableSlot[]
  /** Section → subject → teacher (Timetable → Settings). New cells and Auto-fill use it. */
  subjectTeachers: Record<string, Record<string, string>>
  timetableSettings: TimetableSettings
  /** Cover for teachers who are away on a date. getTodayPeriods gives the period to the substitute. */
  substitutions: Substitution[]
  // #endregion track-console collections
  // #region track-ops collections
  /** Fee heads per class as set up on the Structure tab. Existing fee accounts don't change when these do. */
  feeSetup: ClassFeeSetup[]
  routeFees: RouteFee[]
  concessionRules: ConcessionRule[]
  concessionRequests: ConcessionRequest[]
  /** Cheques and DDs: received at the counter → in clearing (after day close) → cleared or bounced. */
  cheques: ChequeEntry[]
  /** Latest fee reminder per student. */
  feeReminders: FeeReminder[]
  /** Counter closings; today's lists the payments it locked. */
  dayClosings: DayClosing[]
  /** Guardians created when an enquiry is admitted (getGuardian looks here after the fixture). */
  admittedGuardians: Guardian[]
  /** Payroll months: July and August processed (payslips fixture), September open until HR locks it. */
  payrollRuns: PayrollRun[]
  salaryTemplates: SalaryTemplate[]
  /** Which template each staff member is on, from a date (the latest one in effect wins). */
  salaryAssignments: SalaryAssignment[]
  /** HR's 2026-27 holiday list. Working days and LOP leave these days out. */
  holidays: Holiday[]
  /** Parent alert settings for the school bus (Transport → Alerts). */
  transportAlerts: TransportAlertSettings
  /** Library loans. Returned ones keep returnedOn and the fine paid. */
  libraryLoans: LibraryLoan[]
  /** People allowed to collect each student from the gate. */
  pickupPersons: PickupPerson[]
  /** Today's early-exit passes. */
  earlyExits: EarlyExitPass[]
  /** Today's visitor log. */
  visitors: VisitorEntry[]
  /** Reports → Schedule email (one schedule per report) */
  reportSchedules: ReportSchedule[]
  /** Compliance files generated this session: id → date */
  complianceGenerated: Partial<Record<ComplianceReportId, string>>
  /** Settings → School profile. Saving also updates the shared `school` object the shell reads. */
  schoolProfile: SchoolProfile
  /** Settings → Roles & permissions: the one permission table (canViewFees reads it). */
  permissions: PermissionMatrix
  fieldPermissions: FieldPermissions
  /** Staff logins (Settings → Users). Staff without one show as "No login". */
  userLogins: UserLogin[]
  integrations: IntegrationState[]
  /** Settings → Audit log, in the order recorded (getAuditLog sorts newest first). */
  auditLog: AuditEntry[]
  retention: RetentionSettings
  /** The setup wizard's answers. Steps done = setupStepsDone. */
  setupDraft: SetupDraft
  // #endregion track-ops collections
}

interface DataActions {
  /** Upserts by student + date (+ period). */
  saveAttendance: (records: Omit<AttendanceRecord, 'id'>[]) => void
  addHomework: (hw: Omit<Homework, 'id' | 'postedAt'>) => Homework
  updateHomework: (id: string, patch: Partial<Homework>) => void
  deleteHomework: (id: string) => void
  updateChapter: (planId: string, chapterId: string, patch: Partial<Chapter>) => void
  /** Upserts by exam + student + subject. */
  saveMarks: (marks: Mark[]) => void
  setExamStatus: (examId: string, status: ExamStatus) => void
  addLeaveRequest: (req: Omit<LeaveRequest, 'id' | 'status' | 'appliedOn'>) => LeaveRequest
  setLeaveStatus: (id: string, status: LeaveRequest['status']) => void
  /** The applicant withdraws a request (pending, or approved and not started). */
  cancelLeaveRequest: (id: string) => void
  addEnquiry: (e: Omit<Enquiry, 'id'>) => Enquiry
  updateEnquiry: (id: string, patch: Partial<Enquiry>) => void
  addEnquiryNote: (id: string, text: string) => void
  addAnnouncement: (a: Omit<Announcement, 'id' | 'sentAt' | 'delivered' | 'read' | 'unread'>) => Announcement
  markAnnouncementRead: (id: string) => void
  /** Pays the named instalments in full. Returns the payment (one receipt per transaction). */
  recordPayment: (input: { studentId: string; instalmentNames: string[]; mode: PaymentMode; date?: string }) => Payment | undefined
  /**
   * Pays any amount up to the total due. Settles the oldest instalments first; a part-paid instalment
   * keeps its status until covered. One receipt per payment.
   */
  payFees: (input: { studentId: string; amount: number; mode: PaymentMode; date?: string; time?: string }) => Payment | undefined
  applyStudentLeave: (req: Omit<StudentLeaveRequest, 'id' | 'status' | 'appliedOn'>) => StudentLeaveRequest
  /** For the class teacher's Requests tab. */
  setStudentLeaveStatus: (id: string, status: StudentLeaveRequest['status']) => void
  toggleHomeworkDone: (studentId: string, homeworkId: string) => void
  /** Adds a parent's message to a thread. */
  sendMessage: (threadId: string, text: string, authorId: string) => ChatMessage | undefined
  /** Prompt 23: the teacher's reply in a thread (Teacher Today's waiting messages). */
  replyToThread: (threadId: string, text: string, staffId: string) => ChatMessage | undefined
  /** Books a PTM slot once per student and event. Returns false if already booked or the slot is taken. */
  bookPtmSlot: (booking: Omit<PtmBooking, 'bookedAt'>) => boolean
  raiseQuery: (q: { studentId: string; guardianId: string; category: QueryCategory; text: string; author: string }) => ParentQuery
  /** Staff check-in / check-out for today at NOW_TIME (mock geofence: inside school). */
  checkIn: (staffId: string) => void
  checkOut: (staffId: string) => void
  recordAttendanceCorrection: (c: Omit<AttendanceCorrection, 'id' | 'at'>) => void
  replyToQuery: (id: string, text: string, author: string) => void
  // #region track-staff action types
  /** Saves the marks and locks the exam-subject for the class ("Submitted · awaiting HOD"). */
  submitMarks: (input: { examId: string; sectionId: string; subjectId: string; by: string; marks: Mark[] }) => void
  /** Adds a remark dated today. */
  addStudentRemark: (r: Omit<StudentRemark, 'id' | 'date'>) => StudentRemark
  /** Adds a claim as "submitted", numbered after the latest (CLM-0037 onwards). */
  submitClaim: (c: Omit<ReimbursementClaim, 'id' | 'status' | 'submittedOn'>) => ReimbursementClaim
  /** Approve or reject a reimbursement claim (the principal's "Waiting for you"). */
  setClaimStatus: (id: string, status: ReimbursementClaim['status']) => void
  /** The principal approves a class's submitted marks, or sends them back: the submission is removed and the teacher can edit again. */
  decideMarkSubmission: (input: { examId: string; sectionId: string; subjectId: string; decision: 'approved' | 'returned'; by: string }) => void
  /** Adds a question to the Ask AI chat, stamped TODAY_ISO + NOW_TIME. */
  askCopilotQuestion: (text: string) => { id: string; text: string; at: string }
  /** "New chat" on Ask AI. */
  clearCopilotQuestions: () => void
  /** Console Academics: a new chapter plan ("syl-10a-sci"). Counts as updated today, so it isn't flagged as stale. */
  addSyllabusPlan: (plan: Omit<SyllabusPlan, 'id' | 'lastUpdated'>) => SyllabusPlan
  /** The exam cell edits a plan's chapters (dates, progress). Unlike updateChapter, the teacher's "last update" stays. */
  setPlanChapters: (planId: string, chapters: Chapter[]) => void
  /** Console Exams: a new exam in "draft" (teachers can't enter marks yet). */
  addExam: (exam: Omit<Exam, 'id' | 'status'>) => Exam
  /** The subject with this name (ignoring case and extra spaces), or a new one with a code the school doesn't use. */
  addExamSubject: (name: string) => Subject
  /** The exam cell saves a paper's marks and approves it. The submission is kept (or created) as approved, so teachers stay locked out. */
  moderatePaper: (input: { examId: string; sectionId: string; subjectId: string; marks: Mark[]; by: string }) => void
  /** Publishes an exam's results to parents, dated today. */
  publishExam: (examId: string) => void
  /**
   * Sends a circular through addAnnouncement (stamped NOW_TIME). It arrives unread, with delivered and read figures
   * worked out from the audience's reach (about 1.2% can't be reached; 38% have read it by the next look).
   */
  sendCircular: (input: {
    title: string
    body: string
    audience: string
    channels: Channel[]
    attachmentName?: string
    sentBy: string
    reach: { recipients: number; whatsapp: number; sms: number }
    /** Written from a message template: parents then get "Translate" on it (Prompt 33). */
    templateId?: string
    templateVars?: Record<string, string>
  }) => Announcement
  scheduleCircular: (c: Omit<ScheduledCircular, 'id'>) => ScheduledCircular
  /** Sends a scheduled circular straight away. */
  sendScheduledNow: (id: string) => Announcement | undefined
  cancelScheduled: (id: string) => void
  /** Sends a circular again, by SMS, to the recipients it didn't reach. */
  resendToFailed: (id: string, stats: { recipients: number; whatsapp: number; sms: number; failed: number }) => void
  saveTemplate: (id: string, edit: Pick<MessageTemplate, 'title' | 'bodies'>) => void
  /** Adds events to the school calendar. Parents see them in Inbox → Calendar and on Home's week strip. */
  addCalendarEvents: (events: Omit<CalendarEvent, 'id'>[], audience: string) => CalendarEvent[]
  /** Sets up a PTM and puts it on the calendar. */
  createPtm: (ptm: Omit<ConsolePtm, 'eventId'>, audience: string) => ConsolePtm
  markPtmInvited: (eventId: string) => void
  /** The school's reply on a parent query (from: 'school'), shown in the parent's My queries. An open ticket moves to in progress. */
  replyToQueryAsSchool: (id: string, text: string, author: string) => void
  setQueryStatus: (id: string, status: QueryStatus) => void
  assignQuery: (id: string, staffId: string) => void
  // #endregion track-staff action types
  // #region track-console action types
  /** For the setup wizard: how many of SETUP_STEPS.total steps are done. */
  setSetupStepsDone: (n: number) => void
  /** Admits a student: student, guardians and fee account. The student goes to the top of the list. */
  addStudent: (input: NewStudentInput) => Student
  /** Imports valid rows (skips rows with errors and admission numbers already on file). Returns how many were added. */
  importStudents: (rows: ImportRow[]) => number
  updateStudent: (id: string, patch: Partial<Student>) => void
  updateGuardian: (id: string, patch: Partial<ConsoleGuardian>) => void
  addStudentNote: (n: Omit<StudentNote, 'id'>) => void
  updateStudentHealth: (studentId: string, patch: Partial<Omit<StudentHealth, 'studentId'>>) => void
  /** Fills or replaces the document of the same name, otherwise adds it. */
  addStudentDocument: (d: Omit<StudentDocument, 'id'>) => void
  /** Changes the day's latest register entry, recomputes attendancePct and records an audit note (and a Settings → Audit log entry). */
  correctStudentAttendance: (c: { studentId: string; date: string; status: AttendanceStatus; reason: string; by: string }) => void
  /** The record change behind correctStudentAttendance, without the audit-log entry. */
  applyStudentAttendanceCorrection: (c: { studentId: string; date: string; status: AttendanceStatus; reason: string; by: string }) => void
  issueCertificate: (studentId: string, type: CertificateType, by: string) => IssuedCertificate
  /** Adds a staff member (record, HR profile, salary structure). */
  addStaff: (input: NewStaffInput) => ConsoleStaffRecord
  /** Fills or replaces the document of the same name, otherwise adds it. */
  addStaffDocumentFile: (d: Omit<StaffDocumentFile, 'id'>) => void
  addStaffObservation: (o: Omit<StaffObservation, 'id'>) => void
  /** Manual entry for one day (upsert). Today's entry also updates staffToday. */
  recordStaffAttendance: (e: Omit<StaffAttendanceEntry, 'at'>) => void
  /** Today's head count for a section without students on ZoCampus (upsert by section + date). */
  recordSectionHeadcount: (h: Omit<SectionHeadcount, 'markedAt'>) => void
  /** Per-student audit notes for a register correction made in the console (the records are saved separately). */
  logAttendanceAudit: (notes: Omit<AttendanceAuditNote, 'id' | 'at'>[]) => void
  /** Writes cells (one per section + day + period, replacing what was there) and empties the `clear` cells. */
  updateTimetable: (cells: ConsoleTimetableSlot[], clear?: { sectionId: string; day: number; period: number }[]) => void
  setSubjectTeacher: (sectionId: string, subjectId: string, teacherId: string) => void
  saveTimetableSettings: (settings: TimetableSettings) => void
  /** One substitute per date + section + period (replaces an earlier one). */
  assignSubstitute: (s: Omit<Substitution, 'id' | 'assignedAt' | 'notified'>) => void
  removeSubstitute: (id: string) => void
  /** Marks a date's substitutions as sent to the teachers. */
  notifySubstitutes: (date: string) => void
  // #endregion track-console action types
  // #region track-ops action types
  /** Collects at the fees counter through payFees, then records the cashier, reference and remarks. Cheques and DDs join the cheque register. */
  collectAtCounter: (input: {
    studentId: string
    amount: number
    mode: PaymentMode
    reference?: string
    bank?: string
    remarks?: string
    collectedBy: string
  }) => Payment | undefined
  updateFeeHead: (className: string, index: number, patch: Partial<FeeHeadSetting>) => void
  setFeeHeads: (className: string, heads: FeeHeadSetting[]) => void
  updateRouteFee: (routeId: string, amount: number) => void
  toggleConcessionRule: (id: string) => void
  /** Approving takes the amount off the student's unpaid instalments (latest first) and adds a concession line to the account. */
  decideConcession: (id: string, status: 'approved' | 'rejected', by: string) => void
  /** Records the latest reminder per student. */
  sendFeeReminders: (reminders: FeeReminder[]) => void
  /** Closes today's counter: locks today's payments into the closing and sends received cheques and DDs to clearing. */
  closeDay: (by: string) => DayClosing | undefined
  /**
   * Admits an enquiry: creates the student (with a guardian and a fee account for the rest of the year) and moves the
   * card to Admitted. Returns undefined if the enquiry or section is missing, or the enquiry is already admitted.
   */
  admitEnquiry: (input: {
    enquiryId: string
    sectionId: string
    dob: string
    gender: Gender
    routeId?: string
    stopName?: string
    concessionRuleIds: string[]
  }) => Student | undefined
  /** HR approves or rejects staff leave with an optional note. The principal's approvals and the teacher's Me tab read the same request. */
  decideLeave: (id: string, status: 'approved' | 'rejected', note: string, by: string) => void
  /** HR's changes to a claim: approve, reject with a note, or choose how to pay it. */
  updateClaim: (id: string, patch: Partial<ReimbursementClaim>) => void
  /** Approves and locks a payroll month with its rows. Claims paid with that month's salary are marked paid on payday. */
  lockPayroll: (month: string, rows: PayrollRow[], by: string) => void
  markPayslipsGenerated: (month: string) => void
  /** Moves a staff member to a salary template from a date. */
  assignSalaryTemplate: (staffId: string, templateId: SalaryTemplateId, effectiveFrom: string) => void
  /** Schedules a dated change to a template's components. */
  scheduleSalaryChange: (templateId: SalaryTemplateId, change: Omit<SalaryTemplateChange, 'id' | 'on'>) => void
  /** Adds a holiday, or updates it when the id is given. */
  saveHoliday: (h: Omit<Holiday, 'id'> & { id?: string }) => Holiday
  removeHoliday: (id: string) => void
  /** Puts a student on a route and stop (or takes them off the bus). The fee account changes for the terms still to come; returns that change in ₹. */
  assignTransport: (studentId: string, routeId?: string, stopName?: string) => number | undefined
  saveTransportAlerts: (settings: TransportAlertSettings) => void
  issueBook: (loan: Omit<LibraryLoan, 'id'>) => LibraryLoan
  /** Returns the book today and records the fine (₹2 a day late). Returns the fine. */
  returnBook: (loanId: string) => number
  sendLibraryReminders: (loanIds: string[]) => void
  addPickupPerson: (p: Omit<PickupPerson, 'id'>) => PickupPerson
  removePickupPerson: (id: string) => void
  requestEarlyExit: (p: Omit<EarlyExitPass, 'id' | 'status' | 'requestedAt'>) => EarlyExitPass
  /** The class teacher's approval (issues the pass), a rejection, or the child leaving at the gate. Times are NOW_TIME. */
  setEarlyExitStatus: (id: string, status: 'approved' | 'rejected' | 'exited', by: string) => EarlyExitPass | undefined
  /** Checks a visitor in at NOW_TIME with the next badge number. */
  checkInVisitor: (v: Omit<VisitorEntry, 'id' | 'inAt' | 'badgeNo'>) => VisitorEntry
  checkOutVisitor: (id: string) => void
  /** Replaces any existing schedule for the same report. */
  scheduleReport: (schedule: Omit<ReportSchedule, 'createdOn'>) => void
  markComplianceGenerated: (id: ComplianceReportId) => void
  /** Records a change in the audit log at TODAY_ISO + NOW_TIME, by the signed-in user. */
  logAudit: (entry: Omit<AuditEntry, 'id' | 'at' | 'user'>) => void
  /** Saves profile fields (one audit entry per changed field) and updates the shared `school` object. */
  updateSchoolProfile: (patch: Partial<SchoolProfile>) => void
  /** Edit or Approve also grant View; removing View removes everything. */
  setPermission: (role: PermissionRole, module: string, level: PermissionLevel, on: boolean) => void
  setFieldPermission: (key: keyof FieldPermissions, on: boolean) => void
  inviteUser: (u: { name: string; email: string; role: LoginRole; staffId?: string }) => UserLogin
  setUserRole: (loginId: string, role: LoginRole) => void
  resetUserPassword: (loginId: string) => void
  setIntegrationConnected: (id: IntegrationId, connected: boolean) => void
  saveIntegrationConfig: (id: IntegrationId, config: Record<string, string>) => void
  recordIntegrationTest: (id: IntegrationId) => void
  setRetention: (r: RetentionSettings) => void
  updateSetupDraft: (patch: Partial<SetupDraft>) => void
  /** Marks a wizard step done (setupStepsDone never goes down) and records it. */
  completeSetupStep: (step: number, label: string, detail?: string) => void
  /** Finishes the wizard: setSetupStepsDone(7), so the dashboard banner goes. */
  goLive: () => void
  // #endregion track-ops action types
  reset: () => void
}

export type DataState = DataCollections & DataActions

function initial(): DataCollections {
  return structuredClone({
    students,
    attendance: attendanceRecords,
    homework,
    syllabus: syllabusPlans,
    exams,
    marks,
    leaveRequests,
    enquiries,
    announcements,
    payments,
    feeAccounts,
    studentLeaves: studentLeaveRequests,
    homeworkDone: [] as string[],
    messageThreads,
    ptmBookings: [] as PtmBooking[],
    queries: parentQueries,
    staffToday: staffAttendance.filter((r) => r.date === TODAY_ISO),
    attendanceCorrections: [] as AttendanceCorrection[],
    // #region track-staff initial
    markSubmissions: [] as MarkSubmission[],
    studentRemarks,
    claims: reimbursementClaims,
    copilotQuestions: [] as { id: string; text: string; at: string }[],
    examPublications: {} as Record<string, string>,
    circularStats: {} as Record<string, CircularStats>,
    scheduledCirculars: [] as ScheduledCircular[],
    templateEdits: {} as Record<string, Pick<MessageTemplate, 'title' | 'bodies'>>,
    extraEvents: [] as CalendarEvent[],
    eventAudiences: {} as Record<string, string>,
    consolePtms: [] as ConsolePtm[],
    ptmInvitedAt: {} as Record<string, string>,
    queryAssignees: {} as Record<string, string>,
    // #endregion track-staff initial
    // #region track-console initial
    setupStepsDone: SETUP_STEPS.completed,
    newStudentIds: [] as string[],
    extraGuardians: [] as ConsoleGuardian[],
    guardianEdits: {} as Record<string, Partial<ConsoleGuardian>>,
    studentNotes,
    studentHealth,
    studentDocuments,
    attendanceAudit: seededAttendanceAudit,
    certificatesIssued: [] as IssuedCertificate[],
    extraStaff: [] as ConsoleStaffRecord[],
    extraSubjects: [] as Subject[],
    newStaffIds: [] as string[],
    staffProfiles,
    staffDocumentFiles,
    staffObservations,
    staffAttendanceEntries: [] as StaffAttendanceEntry[],
    sectionHeadcounts: [] as SectionHeadcount[],
    timetable: timetableFixture,
    subjectTeachers: initialSubjectTeachers,
    timetableSettings: defaultTimetableSettings,
    substitutions: [] as Substitution[],
    // #endregion track-console initial
    // #region track-ops initial
    feeSetup,
    routeFees,
    concessionRules,
    concessionRequests,
    cheques: chequeEntries,
    feeReminders,
    dayClosings,
    admittedGuardians: [] as Guardian[],
    payrollRuns: PAYROLL_RUNS,
    salaryTemplates: SALARY_TEMPLATES,
    salaryAssignments,
    holidays: HOLIDAYS,
    transportAlerts: TRANSPORT_ALERT_DEFAULTS,
    libraryLoans,
    pickupPersons,
    earlyExits,
    visitors,
    reportSchedules: [] as ReportSchedule[],
    complianceGenerated: {} as Partial<Record<ComplianceReportId, string>>,
    schoolProfile: defaultSchoolProfile(),
    permissions: DEFAULT_PERMISSIONS,
    fieldPermissions: DEFAULT_FIELD_PERMISSIONS,
    userLogins,
    integrations: DEFAULT_INTEGRATIONS,
    auditLog: AUDIT_SEED,
    retention: DEFAULT_RETENTION,
    setupDraft: DEFAULT_SETUP_DRAFT,
    // #endregion track-ops initial
  })
}

let seq = 0
const newId = (prefix: string) => `${prefix}-new-${++seq}`

// Labels for Settings → Audit log entries written by console actions.
const nameOf = (st?: Student) => (st ? `${st.firstName} ${st.lastName}`.trim() : 'Student')
const sectionName = (sectionId: string) => {
  const s = schoolSections.find((x) => x.id === sectionId)
  return s ? `${s.className}-${s.sectionName}` : sectionId
}
const dayLabel = (iso: string) => formatDate(parseISODate(iso))
const STATUS_WORD: Record<string, string> = { present: 'Present', absent: 'Absent', late: 'Late', halfday: 'Half day', leave: 'Leave', holiday: 'Holiday' }

export const useDataStore = create<DataState>()((set, get) => ({
  ...initial(),

  saveAttendance: (records) =>
    set((s) => {
      const key = (r: Omit<AttendanceRecord, 'id'>) => `${r.studentId}|${r.date}|${r.period ?? ''}`
      const incoming = new Map(records.map((r) => [key(r), r]))
      const kept = s.attendance.filter((r) => !incoming.has(key(r)))
      const added = records.map((r) => ({ ...r, id: `att-${r.studentId}-${r.date}${r.period ? `-p${r.period}` : ''}` }))
      return { attendance: [...kept, ...added] }
    }),

  addHomework: (hw) => {
    const created: Homework = { ...hw, id: newId('hw'), postedAt: `${TODAY_ISO}T${NOW_TIME}` }
    set((s) => ({ homework: [created, ...s.homework] }))
    return created
  },
  updateHomework: (id, patch) => set((s) => ({ homework: s.homework.map((h) => (h.id === id ? { ...h, ...patch } : h)) })),
  deleteHomework: (id) => set((s) => ({ homework: s.homework.filter((h) => h.id !== id) })),

  updateChapter: (planId, chapterId, patch) =>
    set((s) => ({
      syllabus: s.syllabus.map((p) =>
        p.id !== planId ? p : { ...p, lastUpdated: TODAY_ISO, chapters: p.chapters.map((c) => (c.id === chapterId ? { ...c, ...patch } : c)) },
      ),
    })),

  saveMarks: (incoming) =>
    set((s) => {
      const key = (m: Mark) => `${m.examId}|${m.studentId}|${m.subjectId}`
      const byKey = new Map(incoming.map((m) => [key(m), m]))
      const updated = s.marks.map((m) => byKey.get(key(m)) ?? m)
      const existing = new Set(s.marks.map(key))
      return { marks: [...updated, ...incoming.filter((m) => !existing.has(key(m)))] }
    }),
  setExamStatus: (examId, status) => set((s) => ({ exams: s.exams.map((e) => (e.id === examId ? { ...e, status } : e)) })),

  addLeaveRequest: (req) => {
    const created: LeaveRequest = { ...req, id: newId('lv'), status: 'pending', appliedOn: TODAY_ISO }
    set((s) => ({ leaveRequests: [created, ...s.leaveRequests] }))
    return created
  },
  setLeaveStatus: (id, status) => set((s) => ({ leaveRequests: s.leaveRequests.map((l) => (l.id === id ? { ...l, status } : l)) })),
  cancelLeaveRequest: (id) => set((s) => ({ leaveRequests: s.leaveRequests.map((l) => (l.id === id ? { ...l, status: 'cancelled' as const } : l)) })),

  addEnquiry: (e) => {
    const created: Enquiry = { ...e, id: newId('enq') }
    set((s) => ({ enquiries: [created, ...s.enquiries] }))
    return created
  },
  updateEnquiry: (id, patch) => set((s) => ({ enquiries: s.enquiries.map((e) => (e.id === id ? { ...e, ...patch } : e)) })),
  addEnquiryNote: (id, text) =>
    set((s) => ({
      // The app's fixed clock (NOW_TIME), so notes sort and read like the rest of the demo day.
      enquiries: s.enquiries.map((e) => (e.id === id ? { ...e, notes: [...e.notes, { at: `${TODAY_ISO}T${NOW_TIME}`, text }] } : e)),
    })),

  addAnnouncement: (a) => {
    const created: Announcement = { ...a, id: newId('an'), sentAt: `${TODAY_ISO}T${NOW_TIME}`, delivered: 0, read: 0, unread: false }
    set((s) => ({ announcements: [created, ...s.announcements] }))
    return created
  },
  markAnnouncementRead: (id) => set((s) => ({ announcements: s.announcements.map((a) => (a.id === id ? { ...a, unread: false } : a)) })),

  recordPayment: ({ studentId, instalmentNames, mode, date = TODAY_ISO }) => {
    const account = get().feeAccounts.find((a) => a.studentId === studentId)
    if (!account) return undefined
    const toPay = account.instalments.filter((i) => instalmentNames.includes(i.name) && i.status !== 'paid')
    if (!toPay.length) return undefined

    const amount = toPay.reduce((sum, i) => sum + i.amount, 0)
    const receiptNo = nextReceiptNo(get().payments)
    const payment: Payment = { id: newId('pay'), studentId, date, amount, mode, receiptNo, head: toPay.map((i) => i.name).join(', '), status: 'success' }

    set((s) => {
      const feeAccounts = s.feeAccounts.map((a) => {
        if (a.studentId !== studentId) return a
        const instalments = a.instalments.map((i) =>
          instalmentNames.includes(i.name) && i.status !== 'paid' ? { ...i, status: 'paid' as const, paidOn: date, receiptNo } : i,
        )
        return { ...a, instalments, paid: a.paid + amount, due: a.due - amount }
      })
      const updated = feeAccounts.find((a) => a.studentId === studentId)!
      const feeStatus = updated.instalments.some((i) => i.status === 'overdue') ? 'overdue' : updated.due === 0 ? 'paid' : 'due'
      return {
        feeAccounts,
        payments: [...s.payments, payment],
        students: s.students.map((st) => (st.id === studentId ? { ...st, feeStatus } : st)),
      }
    })
    return payment
  },

  payFees: ({ studentId, amount, mode, date = TODAY_ISO, time = NOW_TIME }) => {
    const account = get().feeAccounts.find((a) => a.studentId === studentId)
    if (!account) return undefined
    const outstanding = account.instalments.reduce((s, i) => s + instalmentRemaining(i), 0)
    const pay = Math.min(Math.round(amount), outstanding)
    if (pay <= 0) return undefined

    const receiptNo = nextReceiptNo(get().payments)
    const heads: string[] = []
    let left = pay
    const instalments = account.instalments.map((inst) => {
      const remaining = instalmentRemaining(inst)
      if (!remaining || !left) return inst
      const part = Math.min(remaining, left)
      left -= part
      const paidSoFar = (inst.paidAmount ?? 0) + part
      if (paidSoFar >= inst.amount) {
        heads.push(inst.name)
        return { ...inst, status: 'paid' as const, paidAmount: inst.amount, paidOn: date, receiptNo }
      }
      heads.push(`${inst.name} (part)`)
      return { ...inst, paidAmount: paidSoFar, receiptNo }
    })

    const payment: Payment = { id: newId('pay'), studentId, date, time, amount: pay, mode, receiptNo, head: heads.join(', '), status: 'success' }
    const due = account.due - pay
    const overdue = instalments.some((i) => instalmentRemaining(i) > 0 && i.dueDate < TODAY_ISO)
    const feeStatus = overdue ? ('overdue' as const) : due <= 0 ? ('paid' as const) : ('due' as const)

    set((s) => ({
      feeAccounts: s.feeAccounts.map((a) => (a.studentId === studentId ? { ...a, instalments, paid: a.paid + pay, due } : a)),
      payments: [...s.payments, payment],
      students: s.students.map((st) => (st.id === studentId ? { ...st, feeStatus } : st)),
    }))
    return payment
  },

  applyStudentLeave: (req) => {
    const created: StudentLeaveRequest = { ...req, id: newId('slv'), status: 'pending', appliedOn: TODAY_ISO }
    set((s) => ({ studentLeaves: [created, ...s.studentLeaves] }))
    return created
  },

  setStudentLeaveStatus: (id, status) =>
    set((s) => ({ studentLeaves: s.studentLeaves.map((l) => (l.id === id ? { ...l, status } : l)) })),

  toggleHomeworkDone: (studentId, homeworkId) =>
    set((s) => {
      const key = `${studentId}:${homeworkId}`
      return { homeworkDone: s.homeworkDone.includes(key) ? s.homeworkDone.filter((k) => k !== key) : [...s.homeworkDone, key] }
    }),

  sendMessage: (threadId, text, authorId) => {
    const body = text.trim()
    if (!body) return undefined
    const message: ChatMessage = { id: newId('msg'), from: 'parent', authorId, text: body, at: `${TODAY_ISO}T${NOW_TIME}` }
    set((s) => ({ messageThreads: s.messageThreads.map((t) => (t.id === threadId ? { ...t, messages: [...t.messages, message] } : t)) }))
    return message
  },

  replyToThread: (threadId, text, staffId) => {
    const body = text.trim()
    if (!body) return undefined
    const message: ChatMessage = { id: newId('msg'), from: 'staff', authorId: staffId, text: body, at: `${TODAY_ISO}T${NOW_TIME}` }
    set((s) => ({ messageThreads: s.messageThreads.map((t) => (t.id === threadId ? { ...t, messages: [...t.messages, message] } : t)) }))
    return message
  },

  bookPtmSlot: (booking) => {
    const { ptmBookings } = get()
    const already = ptmBookings.some((b) => b.eventId === booking.eventId && b.studentId === booking.studentId)
    // Other families' fixture bookings belong to the fixture PTM only; PTMs set up in the console start empty.
    const taken =
      (booking.eventId === PTM.eventId && (ptmTakenSlots[booking.staffId] ?? []).includes(booking.time)) ||
      ptmBookings.some((b) => b.eventId === booking.eventId && b.staffId === booking.staffId && b.time === booking.time)
    if (already || taken) return false
    set((s) => ({ ptmBookings: [...s.ptmBookings, { ...booking, bookedAt: `${TODAY_ISO}T${NOW_TIME}` }] }))
    return true
  },

  raiseQuery: ({ studentId, guardianId, category, text, author }) => {
    const nextNo = 1 + get().queries.reduce((m, q) => Math.max(m, Number(q.id.split('-')[1]) || 0), 1000)
    const at = `${TODAY_ISO}T${NOW_TIME}`
    const created: ParentQuery = {
      id: `Q-${nextNo}`,
      studentId,
      guardianId,
      category,
      status: 'open',
      createdAt: at,
      updatedAt: at,
      messages: [{ id: newId('qm'), from: 'parent', author, text: text.trim(), at }],
    }
    set((s) => ({ queries: [created, ...s.queries] }))
    return created
  },

  replyToQuery: (id, text, author) =>
    set((s) => ({
      queries: s.queries.map((q) =>
        q.id !== id
          ? q
          : {
              ...q,
              updatedAt: `${TODAY_ISO}T${NOW_TIME}`,
              messages: [...q.messages, { id: newId('qm'), from: 'parent' as const, author, text: text.trim(), at: `${TODAY_ISO}T${NOW_TIME}` }],
            },
      ),
    })),

  checkIn: (staffId) =>
    set((s) => {
      const existing = s.staffToday.find((r) => r.staffId === staffId)
      const record: StaffAttendance = { ...(existing ?? { staffId, date: TODAY_ISO }), status: 'present', checkIn: NOW_TIME, checkOut: undefined }
      return { staffToday: [...s.staffToday.filter((r) => r.staffId !== staffId), record] }
    }),
  checkOut: (staffId) =>
    set((s) => ({ staffToday: s.staffToday.map((r) => (r.staffId === staffId ? { ...r, checkOut: NOW_TIME } : r)) })),

  recordAttendanceCorrection: (c) => {
    set((s) => ({ attendanceCorrections: [...s.attendanceCorrections, { ...c, id: newId('corr'), at: NOW_TIME }] }))
    get().logAudit({
      area: 'Attendance',
      action: 'Register corrected',
      entity: `${sectionName(c.sectionId)} · ${c.period ? `Period ${c.period}` : 'Daily register'} · ${dayLabel(c.date)}`,
      after: `${c.changes} ${c.changes === 1 ? 'change' : 'changes'} · ${c.reason}`,
    })
  },

  // #region track-staff actions
  submitMarks: ({ examId, sectionId, subjectId, by, marks }) => {
    get().saveMarks(marks)
    const same = (m: MarkSubmission) => m.examId === examId && m.sectionId === sectionId && m.subjectId === subjectId
    set((s) => ({ markSubmissions: [...s.markSubmissions.filter((m) => !same(m)), { examId, sectionId, subjectId, by, at: `${TODAY_ISO}T${NOW_TIME}` }] }))
  },
  addStudentRemark: (r) => {
    const created: StudentRemark = { ...r, id: newId('rm'), date: TODAY_ISO }
    set((s) => ({ studentRemarks: [created, ...s.studentRemarks] }))
    return created
  },
  submitClaim: (c) => {
    const next = 1 + get().claims.reduce((m, x) => Math.max(m, Number(x.id.split('-')[1]) || 0), 0)
    const created: ReimbursementClaim = { ...c, id: `CLM-${String(next).padStart(4, '0')}`, status: 'submitted', submittedOn: TODAY_ISO }
    set((s) => ({ claims: [created, ...s.claims] }))
    return created
  },
  setClaimStatus: (id, status) => set((s) => ({ claims: s.claims.map((c) => (c.id === id ? { ...c, status } : c)) })),
  decideMarkSubmission: ({ examId, sectionId, subjectId, decision, by }) =>
    set((s) => {
      const same = (m: MarkSubmission) => m.examId === examId && m.sectionId === sectionId && m.subjectId === subjectId
      return {
        markSubmissions:
          decision === 'returned'
            ? s.markSubmissions.filter((m) => !same(m))
            : s.markSubmissions.map((m) => (same(m) ? { ...m, status: 'approved' as const, decidedBy: by } : m)),
      }
    }),
  askCopilotQuestion: (text) => {
    const created = { id: newId('ask'), text: text.trim(), at: `${TODAY_ISO}T${NOW_TIME}` }
    set((s) => ({ copilotQuestions: [...s.copilotQuestions, created] }))
    return created
  },
  clearCopilotQuestions: () => set({ copilotQuestions: [] }),
  addSyllabusPlan: (plan) => {
    const id = `syl-${plan.sectionId.replace(/^sec-/, '')}-${plan.subjectId.replace(/^sub-/, '')}`
    const created: SyllabusPlan = { ...plan, id, lastUpdated: TODAY_ISO, chapters: plan.chapters.map((c, i) => ({ ...c, id: `ch-${id.slice(4)}-${String(i + 1).padStart(2, '0')}` })) }
    set((s) => ({ syllabus: [...s.syllabus.filter((p) => p.id !== id), created] }))
    return created
  },
  setPlanChapters: (planId, chapters) => set((s) => ({ syllabus: s.syllabus.map((p) => (p.id === planId ? { ...p, chapters } : p)) })),
  addExam: (exam) => {
    const created: Exam = { ...exam, id: newId('ex'), status: 'draft' }
    set((s) => ({ exams: [...s.exams, created] }))
    return created
  },
  addExamSubject: (raw) => {
    const all = [...subjectsFixture, ...get().extraSubjects]
    const name = cleanSubjectName(raw)
    const found = all.find((x) => subjectNameKey(x.name) === subjectNameKey(name))
    if (found) return found
    const created: Subject = { id: newId('sub'), name, code: subjectCodeFor(name, all.map((x) => x.code)) }
    set((s) => ({ extraSubjects: [...s.extraSubjects, created] }))
    get().logAudit({ area: 'Exams', action: 'Subject added', entity: name, after: created.code })
    return created
  },
  moderatePaper: ({ examId, sectionId, subjectId, marks, by }) => {
    get().saveMarks(marks)
    const same = (m: MarkSubmission) => m.examId === examId && m.sectionId === sectionId && m.subjectId === subjectId
    set((s) => {
      const existing = s.markSubmissions.find(same)
      const approved: MarkSubmission = { examId, sectionId, subjectId, by: existing?.by ?? by, at: existing?.at ?? `${TODAY_ISO}T${NOW_TIME}`, status: 'approved', decidedBy: by }
      return { markSubmissions: [...s.markSubmissions.filter((m) => !same(m)), approved] }
    })
  },
  publishExam: (examId) => {
    get().setExamStatus(examId, 'published')
    set((s) => ({ examPublications: { ...s.examPublications, [examId]: TODAY_ISO } }))
    get().logAudit({ area: 'Exams', action: 'Results published', entity: get().exams.find((e) => e.id === examId)?.name ?? examId, before: 'Marks entry', after: 'Published to parents' })
  },
  sendCircular: ({ reach, ...a }) => {
    const created = get().addAnnouncement(a)
    const failed = reach.recipients >= 20 ? Math.max(1, Math.round(reach.recipients * 0.012)) : 0
    const delivered = reach.recipients - failed
    const whatsapp = a.channels.includes('whatsapp') ? reach.whatsapp : 0
    const sms = a.channels.includes('sms') ? reach.sms : 0
    const cost = Math.round((whatsapp * MESSAGE_RATES.whatsapp + sms * MESSAGE_RATES.sms) * 100) / 100
    const sent: Announcement = { ...created, delivered, read: Math.round(delivered * 0.38), unread: true }
    set((s) => ({
      announcements: s.announcements.map((x) => (x.id === created.id ? sent : x)),
      circularStats: { ...s.circularStats, [created.id]: { recipients: reach.recipients, whatsapp, sms, failed, cost } },
    }))
    get().logAudit({ area: 'Communication', action: 'Circular sent', entity: `${a.title} · ${a.audience}` })
    return sent
  },
  scheduleCircular: (c) => {
    const created: ScheduledCircular = { ...c, id: newId('sch') }
    set((s) => ({ scheduledCirculars: [...s.scheduledCirculars, created] }))
    return created
  },
  sendScheduledNow: (id) => {
    const c = get().scheduledCirculars.find((x) => x.id === id)
    if (!c) return undefined
    set((s) => ({ scheduledCirculars: s.scheduledCirculars.filter((x) => x.id !== id) }))
    return get().sendCircular({
      title: c.title, body: c.body, audience: c.audience, channels: c.channels, attachmentName: c.attachmentName,
      sentBy: c.sentBy, reach: c.reach, templateId: c.templateId, templateVars: c.templateVars,
    })
  },
  cancelScheduled: (id) => set((s) => ({ scheduledCirculars: s.scheduledCirculars.filter((x) => x.id !== id) })),
  resendToFailed: (id, { recipients, whatsapp, sms, failed }) =>
    set((s) => {
      const prev = s.circularStats[id]
      return {
        announcements: s.announcements.map((a) => (a.id === id ? { ...a, delivered: Math.min(recipients, a.delivered + failed) } : a)),
        circularStats: {
          ...s.circularStats,
          [id]: { recipients, whatsapp, sms: sms + failed, failed: prev?.failed ?? failed, resent: true, cost: prev?.cost != null ? Math.round((prev.cost + failed * MESSAGE_RATES.sms) * 100) / 100 : undefined },
        },
      }
    }),
  saveTemplate: (id, edit) => set((s) => ({ templateEdits: { ...s.templateEdits, [id]: edit } })),
  addCalendarEvents: (events, audience) => {
    const created: CalendarEvent[] = events.map((e) => ({ ...e, id: newId('ev') }))
    set((s) => ({ extraEvents: [...s.extraEvents, ...created], eventAudiences: { ...s.eventAudiences, ...Object.fromEntries(created.map((e) => [e.id, audience])) } }))
    return created
  },
  createPtm: (ptm, audience) => {
    const [event] = get().addCalendarEvents([{ title: 'Parent-teacher meeting', date: ptm.date, type: 'ptm' }], audience)
    const created: ConsolePtm = { ...ptm, eventId: event.id }
    set((s) => ({ consolePtms: [...s.consolePtms, created] }))
    return created
  },
  markPtmInvited: (eventId) => set((s) => ({ ptmInvitedAt: { ...s.ptmInvitedAt, [eventId]: `${TODAY_ISO}T${NOW_TIME}` } })),
  replyToQueryAsSchool: (id, text, author) =>
    set((s) => ({
      queries: s.queries.map((q) =>
        q.id !== id
          ? q
          : {
              ...q,
              status: q.status === 'open' ? ('in_progress' as const) : q.status,
              updatedAt: `${TODAY_ISO}T${NOW_TIME}`,
              messages: [...q.messages, { id: newId('qm'), from: 'school' as const, author, text: text.trim(), at: `${TODAY_ISO}T${NOW_TIME}` }],
            },
      ),
    })),
  setQueryStatus: (id, status) => set((s) => ({ queries: s.queries.map((q) => (q.id === id ? { ...q, status, updatedAt: `${TODAY_ISO}T${NOW_TIME}` } : q)) })),
  assignQuery: (id, staffId) => set((s) => ({ queryAssignees: { ...s.queryAssignees, [id]: staffId } })),
  // #endregion track-staff actions
  // #region track-console actions
  setSetupStepsDone: (n) => set({ setupStepsDone: Math.max(0, Math.min(SETUP_STEPS.total, n)) }),

  addStudent: (input) => {
    const seq = 1 + get().students.filter((s) => s.id.startsWith('stu-adm-')).length
    const { student, guardians: added, account } = buildAdmission(input, { students: get().students, seq })
    set((s) => ({
      students: [student, ...s.students],
      extraGuardians: [...s.extraGuardians, ...added],
      feeAccounts: account ? [...s.feeAccounts, account] : s.feeAccounts,
      newStudentIds: [student.id, ...s.newStudentIds],
    }))
    get().logAudit({ area: 'Students', action: 'Student added', entity: nameOf(student), after: `${sectionName(student.sectionId)} · ${student.admissionNo}` })
    return student
  },

  importStudents: (rows) => {
    const pool = [...get().students]
    const onFile = new Set(pool.map((s) => s.admissionNo))
    let seq = 1 + pool.filter((s) => s.id.startsWith('stu-adm-')).length
    const added: Student[] = []
    const addedGuardians: ConsoleGuardian[] = []
    const accounts: FeeAccount[] = []
    for (const row of rows) {
      const input = importRowToInput(row)
      if (!input || onFile.has(row.admissionNo)) continue
      const r = buildAdmission(input, { students: pool, seq: seq++ })
      pool.push(r.student)
      added.push(r.student)
      addedGuardians.push(...r.guardians)
      if (r.account) accounts.push(r.account)
      onFile.add(row.admissionNo)
    }
    set((s) => ({ students: [...s.students, ...added], extraGuardians: [...s.extraGuardians, ...addedGuardians], feeAccounts: [...s.feeAccounts, ...accounts] }))
    if (added.length) get().logAudit({ area: 'Students', action: 'Students imported', entity: 'Import from Excel', after: `${added.length} students` })
    return added.length
  },

  updateStudent: (id, patch) => set((s) => ({ students: s.students.map((st) => (st.id === id ? { ...st, ...patch } : st)) })),

  updateGuardian: (id, patch) =>
    set((s) =>
      s.extraGuardians.some((g) => g.id === id)
        ? { extraGuardians: s.extraGuardians.map((g) => (g.id === id ? { ...g, ...patch } : g)) }
        : { guardianEdits: { ...s.guardianEdits, [id]: { ...s.guardianEdits[id], ...patch } } },
    ),

  addStudentNote: (n) => set((s) => ({ studentNotes: [{ ...n, id: newId('note') }, ...s.studentNotes] })),

  updateStudentHealth: (studentId, patch) =>
    set((s) => {
      const current = s.studentHealth.find((h) => h.studentId === studentId) ?? blankHealth(studentId)
      return { studentHealth: [...s.studentHealth.filter((h) => h.studentId !== studentId), { ...current, ...patch }] }
    }),

  addStudentDocument: (d) =>
    set((s) => {
      const existing = s.studentDocuments.find((x) => x.studentId === d.studentId && x.name === d.name)
      return existing
        ? { studentDocuments: s.studentDocuments.map((x) => (x.id === existing.id ? { ...x, ...d } : x)) }
        : { studentDocuments: [...s.studentDocuments, { ...d, id: newId('doc') }] }
    }),

  correctStudentAttendance: (c) => {
    const before = get()
      .attendance.filter((r) => r.studentId === c.studentId && r.date === c.date)
      .sort((a, b) => (a.period ?? 0) - (b.period ?? 0))
      .pop()?.status
    get().applyStudentAttendanceCorrection(c)
    get().logAudit({
      area: 'Attendance',
      action: 'Attendance corrected',
      entity: `${nameOf(get().students.find((st) => st.id === c.studentId))} · ${dayLabel(c.date)}`,
      before: before ? STATUS_WORD[before] : 'No record',
      after: `${STATUS_WORD[c.status] ?? c.status} · ${c.reason}`,
    })
  },
  applyStudentAttendanceCorrection: ({ studentId, date, status, reason, by }) =>
    set((s) => {
      const latest = s.attendance
        .filter((r) => r.studentId === studentId && r.date === date)
        .sort((a, b) => (a.period ?? 0) - (b.period ?? 0))
        .pop()
      const attendance = latest
        ? s.attendance.map((r) => (r.id === latest.id ? { ...r, status } : r))
        : [...s.attendance, { id: `att-${studentId}-${date}`, studentId, date, status }]
      const byDate = new Map<string, AttendanceRecord>()
      for (const r of attendance) {
        if (r.studentId !== studentId) continue
        const prev = byDate.get(r.date)
        if (!prev || (r.period ?? 0) >= (prev.period ?? 0)) byDate.set(r.date, r)
      }
      const attendancePct = attendancePctOf([...byDate.values()])
      const note: AttendanceAuditNote = { id: newId('audit'), studentId, date, from: latest?.status ?? 'absent', to: status, reason, by, at: NOW_TIME }
      return {
        attendance,
        students: s.students.map((st) => (st.id === studentId ? { ...st, attendancePct } : st)),
        attendanceAudit: [note, ...s.attendanceAudit],
      }
    }),

  issueCertificate: (studentId, type, by) => {
    const n = CERTIFICATE_TYPES[type].issuedBefore + 1 + get().certificatesIssued.filter((c) => c.type === type).length
    const serial = certificateSerial(type, n)
    const cert: IssuedCertificate = { id: serial.split('/').join('-'), studentId, type, serial, issuedOn: TODAY_ISO, by }
    set((s) => ({ certificatesIssued: [cert, ...s.certificatesIssued] }))
    return cert
  },

  addStaff: (input) => {
    const all = [...staffFixture, ...get().extraStaff]
    const prefix = input.type === 'teaching' ? 'APS-T-' : 'APS-N-'
    const next = 1 + all.filter((x) => x.employeeId.startsWith(prefix)).reduce((m, x) => Math.max(m, Number(x.employeeId.slice(prefix.length)) || 0), 0)
    const id = `stf-add-${get().extraStaff.length + 1}`
    const member: ConsoleStaffRecord = {
      id,
      employeeId: `${prefix}${String(next).padStart(3, '0')}`,
      name: input.name.trim(),
      type: input.type,
      department: input.department,
      designation: input.designation.trim(),
      subjectIds: input.subjectIds,
      sectionIds: input.sectionIds,
      joiningDate: input.joiningDate,
      attendancePct: 0,
      // Joining mid-year: casual and sick leave pro rata, earned leave accrues from next year.
      leaveBalance: { CL: 7, SL: 6, EL: 0 },
      salary: input.salary,
    }
    set((s) => ({
      extraStaff: [member, ...s.extraStaff],
      newStaffIds: [id, ...s.newStaffIds],
      staffProfiles: [...s.staffProfiles, profileForNewStaff(id, input)],
    }))
    get().logAudit({ area: 'Staff', action: 'Staff added', entity: member.name, after: `${member.employeeId} · ${member.designation}` })
    return member
  },

  addStaffDocumentFile: (d) =>
    set((s) => {
      const existing = s.staffDocumentFiles.find((x) => x.staffId === d.staffId && x.name === d.name)
      return existing
        ? { staffDocumentFiles: s.staffDocumentFiles.map((x) => (x.id === existing.id ? { ...x, ...d } : x)) }
        : { staffDocumentFiles: [...s.staffDocumentFiles, { ...d, id: newId('sdoc') }] }
    }),

  addStaffObservation: (o) => set((s) => ({ staffObservations: [{ ...o, id: newId('obs') }, ...s.staffObservations] })),

  recordStaffAttendance: (e) =>
    set((s) => {
      const entry: StaffAttendanceEntry = { ...e, at: NOW_TIME }
      const entries = [entry, ...s.staffAttendanceEntries.filter((x) => !(x.staffId === e.staffId && x.date === e.date))]
      if (e.date !== TODAY_ISO) return { staffAttendanceEntries: entries }
      const today = { staffId: e.staffId, date: e.date, status: e.status, checkIn: e.checkIn, checkOut: e.checkOut }
      return { staffAttendanceEntries: entries, staffToday: [...s.staffToday.filter((r) => r.staffId !== e.staffId), today] }
    }),

  recordSectionHeadcount: (h) =>
    set((s) => ({ sectionHeadcounts: [...s.sectionHeadcounts.filter((x) => !(x.sectionId === h.sectionId && x.date === h.date)), { ...h, markedAt: NOW_TIME }] })),

  logAttendanceAudit: (notes) => set((s) => ({ attendanceAudit: [...notes.map((n) => ({ ...n, id: newId('audit'), at: NOW_TIME })), ...s.attendanceAudit] })),

  updateTimetable: (cells, clear = []) =>
    set((s) => {
      const key = (t: { sectionId: string; day: number; period: number }) => `${t.sectionId}|${t.day}|${t.period}`
      const drop = new Set([...cells, ...clear].map(key))
      return { timetable: [...s.timetable.filter((t) => !drop.has(key(t))), ...cells.map((t) => ({ ...t, id: `tt-${t.sectionId}-${t.day}-${t.period}` }))] }
    }),
  setSubjectTeacher: (sectionId, subjectId, teacherId) =>
    set((s) => ({ subjectTeachers: { ...s.subjectTeachers, [sectionId]: { ...s.subjectTeachers[sectionId], [subjectId]: teacherId } } })),
  saveTimetableSettings: (settings) => set({ timetableSettings: settings }),
  assignSubstitute: (sub) =>
    set((s) => ({
      substitutions: [
        ...s.substitutions.filter((x) => !(x.date === sub.date && x.sectionId === sub.sectionId && x.period === sub.period)),
        { ...sub, id: newId('sub'), assignedAt: NOW_TIME, notified: false },
      ],
    })),
  removeSubstitute: (id) => set((s) => ({ substitutions: s.substitutions.filter((x) => x.id !== id) })),
  notifySubstitutes: (date) => set((s) => ({ substitutions: s.substitutions.map((x) => (x.date === date ? { ...x, notified: true } : x)) })),
  // #endregion track-console actions
  // #region track-ops actions
  collectAtCounter: ({ studentId, amount, mode, reference, bank, remarks, collectedBy }) => {
    const paid = get().payFees({ studentId, amount, mode })
    if (!paid) return undefined
    const payment: Payment = { ...paid, channel: 'counter', collectedBy, reference: reference?.trim() || undefined, remarks: remarks?.trim() || undefined }
    const cheque: ChequeEntry | undefined =
      mode === 'cheque' || mode === 'dd'
        ? {
            id: newId('chq'),
            kind: mode,
            number: payment.reference ?? '',
            bank: bank?.trim() ?? '',
            studentId,
            amount: payment.amount,
            receivedOn: payment.date,
            status: 'received',
            paymentId: payment.id,
          }
        : undefined
    set((s) => ({
      payments: s.payments.map((p) => (p.id === payment.id ? payment : p)),
      cheques: cheque ? [cheque, ...s.cheques] : s.cheques,
    }))
    get().logAudit({
      area: 'Fees',
      action: 'Fee collected',
      entity: `${payment.receiptNo} · ${nameOf(get().students.find((st) => st.id === studentId))}`,
      after: `${formatINR(payment.amount)} · ${PAYMENT_MODE_LABEL[mode]}`,
    })
    return payment
  },

  updateFeeHead: (className, index, patch) =>
    set((s) => ({
      feeSetup: s.feeSetup.map((f) => (f.className !== className ? f : { ...f, heads: f.heads.map((h, i) => (i === index ? { ...h, ...patch } : h)) })),
    })),
  setFeeHeads: (className, heads) => set((s) => ({ feeSetup: s.feeSetup.map((f) => (f.className === className ? { ...f, heads } : f)) })),
  updateRouteFee: (routeId, amount) =>
    set((s) => ({
      routeFees: s.routeFees.some((r) => r.routeId === routeId)
        ? s.routeFees.map((r) => (r.routeId === routeId ? { ...r, amount } : r))
        : [...s.routeFees, { routeId, amount }],
    })),
  toggleConcessionRule: (id) => set((s) => ({ concessionRules: s.concessionRules.map((r) => (r.id === id ? { ...r, active: !r.active } : r)) })),

  decideConcession: (id, status, by) => {
    const { concessionRequests, concessionRules, feeAccounts } = get()
    const req = concessionRequests.find((r) => r.id === id)
    if (!req || req.status !== 'pending') return
    const decided = concessionRequests.map((r) => (r.id === id ? { ...r, status, decidedBy: by, decidedOn: TODAY_ISO } : r))
    const account = feeAccounts.find((a) => a.studentId === req.studentId)
    if (status !== 'approved' || !account) {
      set({ concessionRequests: decided })
      return
    }
    // Take the concession off the unpaid instalments, latest first (never more than is still unpaid).
    let left = Math.min(req.amount, account.instalments.reduce((t, i) => t + instalmentRemaining(i), 0))
    const applied = left
    const instalments = [...account.instalments]
      .reverse()
      .map((inst) => {
        const remaining = instalmentRemaining(inst)
        if (!remaining || !left) return inst
        const cut = Math.min(remaining, left)
        left -= cut
        const amount = inst.amount - cut
        return (inst.paidAmount ?? 0) >= amount
          ? { ...inst, amount, status: 'paid' as const, paidAmount: amount, paidOn: inst.paidOn ?? TODAY_ISO }
          : { ...inst, amount }
      })
      .reverse()
    const due = account.due - applied
    const overdue = instalments.some((i) => instalmentRemaining(i) > 0 && i.dueDate < TODAY_ISO)
    const feeStatus = overdue ? ('overdue' as const) : due <= 0 ? ('paid' as const) : ('due' as const)
    const name = concessionRules.find((r) => r.id === req.ruleId)?.name ?? 'Concession'
    set((s) => ({
      concessionRequests: decided,
      feeAccounts: s.feeAccounts.map((a) =>
        a.studentId === req.studentId ? { ...a, instalments, annualFee: a.annualFee - applied, due, concessions: [...a.concessions, { name, amount: applied }] } : a,
      ),
      students: s.students.map((st) => (st.id === req.studentId ? { ...st, feeStatus } : st)),
    }))
  },

  sendFeeReminders: (reminders) =>
    set((s) => {
      const ids = new Set(reminders.map((r) => r.studentId))
      return { feeReminders: [...s.feeReminders.filter((r) => !ids.has(r.studentId)), ...reminders] }
    }),

  closeDay: (by) => {
    if (get().dayClosings.some((c) => c.date === TODAY_ISO)) return undefined
    const paymentIds = get()
      .payments.filter((p) => p.date === TODAY_ISO && p.status === 'success')
      .map((p) => p.id)
    const closing: DayClosing = { date: TODAY_ISO, closedAt: NOW_TIME, closedBy: by, slipNo: `DS-${TODAY_ISO.slice(5, 7)}${TODAY_ISO.slice(8)}`, paymentIds }
    set((s) => ({
      dayClosings: [closing, ...s.dayClosings],
      cheques: s.cheques.map((c) => (c.status === 'received' ? { ...c, status: 'in_clearing' as const, depositedOn: TODAY_ISO } : c)),
    }))
    return closing
  },

  admitEnquiry: ({ enquiryId, sectionId, dob, gender, routeId, stopName, concessionRuleIds }) => {
    const s = get()
    const enquiry = s.enquiries.find((e) => e.id === enquiryId)
    const section = schoolSections.find((x) => x.id === sectionId)
    if (!enquiry || !section || enquiry.stage === 'admitted') return undefined

    const label = `${section.className}-${section.sectionName}`
    const inSection = s.students.filter((st) => st.sectionId === sectionId)
    // Sample sections hold their students in the store; other sections only have a strength in the console fixture.
    const rollNo = section.sample ? Math.max(0, ...inSection.map((st) => st.rollNo)) + 1 : section.strength + inSection.length + 1
    const lastNo = s.students.reduce((m, st) => Math.max(m, Number(st.admissionNo.split('-')[2]) || 0), 0)
    const admissionNo = `APS-2026-${lastNo + 1}`
    const guardian: Guardian = { id: newId('gdn'), name: enquiry.guardianName, relation: 'guardian', phone: enquiry.phone, language: 'en', hasWhatsApp: true }
    const [firstName, ...rest] = enquiry.childName.trim().split(/\s+/)
    const studentId = newId('stu')
    const heads = s.feeSetup.find((f) => f.className === section.className)?.heads ?? []
    const routeFee = routeId ? s.routeFees.find((r) => r.routeId === routeId)?.amount : undefined
    const rules = s.concessionRules.filter((r) => concessionRuleIds.includes(r.id))
    const account = buildAdmissionAccount(studentId, admissionFees(heads, { routeFee, rules }))
    const student: Student = {
      id: studentId,
      admissionNo,
      firstName,
      lastName: rest.join(' '),
      sectionId,
      rollNo,
      dob,
      gender,
      house: HOUSES[s.students.length % HOUSES.length],
      guardianIds: [guardian.id],
      siblingIds: [],
      routeId,
      stopName,
      apaarId: '',
      attendancePct: 100,
      feeStatus: account.due > 0 ? 'due' : 'paid',
    }
    const at = `${TODAY_ISO}T${NOW_TIME}`
    set((st) => ({
      students: [...st.students, student],
      feeAccounts: [...st.feeAccounts, account],
      admittedGuardians: [...st.admittedGuardians, guardian],
      enquiries: st.enquiries.map((e) =>
        e.id === enquiryId
          ? { ...e, stage: 'admitted' as const, admittedStudentId: studentId, notes: [...e.notes, { at, text: `Admitted to ${label} as roll ${rollNo} · ${admissionNo}.` }] }
          : e,
      ),
    }))
    get().logAudit({ area: 'Admissions', action: 'Student admitted', entity: nameOf(student), before: 'Enquiry', after: `${label} · roll ${rollNo} · ${admissionNo}` })
    return student
  },

  decideLeave: (id, status, note, by) =>
    set((s) => ({
      leaveRequests: s.leaveRequests.map((l) => (l.id === id ? { ...l, status, decisionNote: note || undefined, decidedBy: by, decidedOn: TODAY_ISO } : l)),
    })),

  updateClaim: (id, patch) => set((s) => ({ claims: s.claims.map((c) => (c.id === id ? { ...c, ...patch } : c)) })),

  lockPayroll: (month, rows, by) => {
    const [y, m] = month.split('-').map(Number)
    const payday = `${month}-${String(new Date(y, m, 0).getDate()).padStart(2, '0')}`
    set((s) => ({
      payrollRuns: s.payrollRuns.map((r) => (r.month === month ? { ...r, status: 'processed' as const, rows, lockedOn: TODAY_ISO, lockedBy: by, paidOn: payday } : r)),
      // Claims HR chose to pay with this month's salary are paid on payday.
      claims: s.claims.map((c) => (c.status === 'approved' && c.payout === 'payroll' && c.payrollMonth === month ? { ...c, status: 'paid' as const, paidOn: payday } : c)),
    }))
    const net = rows.reduce((t, r) => t + r.net, 0)
    get().logAudit({ area: 'Payroll', action: 'Payroll locked', entity: `${formatMonthYear(month)} payroll`, before: 'Open', after: `${rows.length} staff · net ${formatINR(net)}` })
  },

  markPayslipsGenerated: (month) => set((s) => ({ payrollRuns: s.payrollRuns.map((r) => (r.month === month ? { ...r, payslipsOn: TODAY_ISO } : r)) })),

  assignSalaryTemplate: (staffId, templateId, effectiveFrom) =>
    set((s) => ({
      salaryAssignments: [...s.salaryAssignments.filter((a) => !(a.staffId === staffId && a.effectiveFrom === effectiveFrom)), { staffId, templateId, effectiveFrom }],
    })),

  scheduleSalaryChange: (templateId, change) =>
    set((s) => ({
      salaryTemplates: s.salaryTemplates.map((t) =>
        t.id !== templateId ? t : { ...t, changes: [...t.changes.filter((c) => c.effectiveFrom !== change.effectiveFrom), { ...change, id: newId('chg'), on: TODAY_ISO }] },
      ),
    })),

  saveHoliday: ({ id, ...rest }) => {
    const holiday: Holiday = { ...rest, id: id ?? newId('hol') }
    set((s) => ({ holidays: id ? s.holidays.map((h) => (h.id === id ? holiday : h)) : [...s.holidays, holiday] }))
    return holiday
  },
  removeHoliday: (id) => set((s) => ({ holidays: s.holidays.filter((h) => h.id !== id) })),

  assignTransport: (studentId, routeId, stopName) => {
    const s = get()
    const student = s.students.find((x) => x.id === studentId)
    if (!student) return undefined
    const fee = (id?: string) => (id ? (s.routeFees.find((r) => r.routeId === id)?.amount ?? 0) : 0)
    const account = s.feeAccounts.find((a) => a.studentId === studentId)
    // The same calculation as the Assign panel's preview.
    const change = account ? applyTransportChange(account, fee(student.routeId), fee(routeId)) : undefined
    set((st) => ({
      students: st.students.map((x) =>
        x.id === studentId ? { ...x, routeId, stopName: routeId ? stopName : undefined, feeStatus: change ? feeStatusOf(change.account) : x.feeStatus } : x,
      ),
      feeAccounts: change ? st.feeAccounts.map((a) => (a.studentId === studentId ? change.account : a)) : st.feeAccounts,
    }))
    return change?.applied ?? 0
  },

  saveTransportAlerts: (settings) => set({ transportAlerts: settings }),

  issueBook: (loan) => {
    const created: LibraryLoan = { ...loan, id: newId('ln') }
    set((s) => ({ libraryLoans: [created, ...s.libraryLoans] }))
    return created
  },

  returnBook: (loanId) => {
    const loan = get().libraryLoans.find((l) => l.id === loanId)
    if (!loan || loan.returnedOn) return 0
    const daysLate = Math.max(0, Math.round((new Date(TODAY_ISO).getTime() - new Date(loan.dueDate).getTime()) / 86_400_000))
    const fine = daysLate * FINE_PER_DAY
    set((s) => ({ libraryLoans: s.libraryLoans.map((l) => (l.id === loanId ? { ...l, returnedOn: TODAY_ISO, fine } : l)) }))
    return fine
  },

  sendLibraryReminders: (loanIds) =>
    set((s) => ({ libraryLoans: s.libraryLoans.map((l) => (loanIds.includes(l.id) ? { ...l, reminderSentOn: TODAY_ISO } : l)) })),

  addPickupPerson: (p) => {
    const created: PickupPerson = { ...p, id: newId('pk') }
    set((s) => ({ pickupPersons: [...s.pickupPersons, created] }))
    return created
  },
  removePickupPerson: (id) => set((s) => ({ pickupPersons: s.pickupPersons.filter((p) => p.id !== id) })),

  requestEarlyExit: (p) => {
    const created: EarlyExitPass = { ...p, id: newId('ex'), status: 'requested', requestedAt: NOW_TIME }
    set((s) => ({ earlyExits: [...s.earlyExits, created] }))
    return created
  },

  setEarlyExitStatus: (id, status, by) => {
    const pass = get().earlyExits.find((p) => p.id === id)
    if (!pass) return undefined
    const issued = get().earlyExits.filter((p) => p.passNo).length
    const updated: EarlyExitPass =
      status === 'approved'
        ? { ...pass, status, approvedBy: by, approvedAt: NOW_TIME, passNo: pass.passNo ?? `EX-${TODAY_ISO.slice(5, 7)}${TODAY_ISO.slice(8)}-${String(issued + 1).padStart(2, '0')}` }
        : status === 'exited'
          ? { ...pass, status, exitedAt: NOW_TIME }
          : { ...pass, status }
    set((s) => ({ earlyExits: s.earlyExits.map((p) => (p.id === id ? updated : p)) }))
    return updated
  },

  checkInVisitor: (v) => {
    const next = 1 + get().visitors.reduce((m, x) => Math.max(m, Number(x.badgeNo.split('-')[1]) || 0), 0)
    const created: VisitorEntry = { ...v, id: newId('vis'), inAt: NOW_TIME, badgeNo: `V-${String(next).padStart(2, '0')}` }
    set((s) => ({ visitors: [...s.visitors, created] }))
    return created
  },
  checkOutVisitor: (id) => set((s) => ({ visitors: s.visitors.map((x) => (x.id === id ? { ...x, outAt: NOW_TIME } : x)) })),
  scheduleReport: (schedule) =>
    set((s) => ({ reportSchedules: [...s.reportSchedules.filter((r) => r.reportId !== schedule.reportId), { ...schedule, createdOn: TODAY_ISO }] })),
  markComplianceGenerated: (id) => set((s) => ({ complianceGenerated: { ...s.complianceGenerated, [id]: TODAY_ISO } })),

  logAudit: (entry) =>
    set((s) => ({
      auditLog: [...s.auditLog, { ...entry, id: newId('aud'), at: `${TODAY_ISO}T${NOW_TIME}`, user: useSession.getState().currentUser?.name ?? 'System' }],
    })),
  updateSchoolProfile: (patch) => {
    const before = get().schoolProfile
    const next = { ...before, ...patch }
    applySchoolProfile(next)
    set({ schoolProfile: next })
    const LABEL: Partial<Record<keyof SchoolProfile, string>> = {
      name: 'School name',
      board: 'Board',
      address: 'Address',
      phone: 'Phone',
      email: 'Email',
      website: 'Website',
      academicYear: 'Academic year',
      financialYear: 'Financial year',
      languages: 'Languages offered',
      logoUrl: 'Logo',
    }
    const show = (v: unknown) => (Array.isArray(v) ? v.join(', ') : String(v ?? '')) || '—'
    for (const key of Object.keys(patch) as (keyof SchoolProfile)[]) {
      if (JSON.stringify(before[key]) === JSON.stringify(next[key])) continue
      const logo = key === 'logoUrl'
      get().logAudit({ area: 'School profile', action: 'Profile updated', entity: LABEL[key] ?? key, before: logo ? 'Previous logo' : show(before[key]), after: logo ? 'New logo' : show(next[key]) })
    }
  },
  setPermission: (role, module, level, on) => {
    const current = get().permissions[role][module] ?? []
    const wanted = new Set<PermissionLevel>(current)
    if (on) {
      wanted.add(level)
      wanted.add('view')
    } else if (level === 'view') wanted.clear()
    else wanted.delete(level)
    const next = PERMISSION_LEVELS.filter((l) => wanted.has(l))
    if (next.join() === current.join()) return
    set((s) => ({ permissions: { ...s.permissions, [role]: { ...s.permissions[role], [module]: next } } }))
    const show = (l: PermissionLevel[]) => (l.length ? l.map((x) => x[0].toUpperCase() + x.slice(1)).join(' + ') : 'No access')
    get().logAudit({
      area: 'Roles & permissions',
      action: 'Permission changed',
      entity: `${PERMISSION_ROLE_LABEL[role]} · ${MODULES[module as ModuleKey]?.name ?? module}`,
      before: show(current),
      after: show(next),
    })
  },
  setFieldPermission: (key, on) => {
    if (get().fieldPermissions[key] === on) return
    set((s) => ({ fieldPermissions: { ...s.fieldPermissions, [key]: on } }))
    get().logAudit({ area: 'Roles & permissions', action: 'Field permission changed', entity: FIELD_PERMISSION_LABEL[key], before: on ? 'Off' : 'On', after: on ? 'On' : 'Off' })
  },
  inviteUser: (u) => {
    const created: UserLogin = { id: newId('usr'), staffId: u.staffId, name: u.name, email: u.email, role: u.role, status: 'invited', invitedOn: TODAY_ISO }
    set((s) => ({ userLogins: [...s.userLogins.filter((l) => !u.staffId || l.staffId !== u.staffId), created] }))
    get().logAudit({ area: 'Users', action: 'User invited', entity: u.name, after: LOGIN_ROLE_LABEL[u.role] })
    return created
  },
  setUserRole: (loginId, role) => {
    const login = get().userLogins.find((l) => l.id === loginId)
    if (!login || login.role === role) return
    set((s) => ({ userLogins: s.userLogins.map((l) => (l.id === loginId ? { ...l, role } : l)) }))
    get().logAudit({ area: 'Users', action: 'Role changed', entity: login.name, before: LOGIN_ROLE_LABEL[login.role], after: LOGIN_ROLE_LABEL[role] })
  },
  resetUserPassword: (loginId) => {
    const login = get().userLogins.find((l) => l.id === loginId)
    if (login) get().logAudit({ area: 'Users', action: 'Password reset link sent', entity: login.name, after: login.email })
  },
  setIntegrationConnected: (id, connected) => {
    set((s) => ({ integrations: s.integrations.map((i) => (i.id === id ? { ...i, connected } : i)) }))
    get().logAudit({
      area: 'Integrations',
      action: connected ? 'Integration connected' : 'Integration disconnected',
      entity: INTEGRATION_NAME[id],
      before: connected ? 'Not connected' : 'Connected',
      after: connected ? 'Connected' : 'Not connected',
    })
  },
  saveIntegrationConfig: (id, config) => {
    set((s) => ({ integrations: s.integrations.map((i) => (i.id === id ? { ...i, config: { ...i.config, ...config } } : i)) }))
    get().logAudit({ area: 'Integrations', action: 'Integration settings saved', entity: INTEGRATION_NAME[id] })
  },
  recordIntegrationTest: (id) => {
    set((s) => ({ integrations: s.integrations.map((i) => (i.id === id ? { ...i, lastTested: `${TODAY_ISO}T${NOW_TIME}` } : i)) }))
    get().logAudit({ area: 'Integrations', action: 'Integration tested', entity: INTEGRATION_NAME[id], after: 'OK' })
  },
  setRetention: (r) => {
    const before = get().retention
    set({ retention: r })
    const label = (k: keyof RetentionSettings, v: string) => RETENTION_OPTIONS[k].find((o) => o.value === v)?.label ?? v
    for (const k of Object.keys(r) as (keyof RetentionSettings)[]) {
      if (before[k] !== r[k]) get().logAudit({ area: 'Data', action: 'Retention changed', entity: RETENTION_LABEL[k], before: label(k, before[k]), after: label(k, r[k]) })
    }
  },
  updateSetupDraft: (patch) => set((s) => ({ setupDraft: { ...s.setupDraft, ...patch } })),
  completeSetupStep: (step, label, detail) => {
    const first = step > get().setupStepsDone
    get().setSetupStepsDone(Math.max(get().setupStepsDone, step))
    get().logAudit({ area: 'Setup wizard', action: first ? 'Step completed' : 'Step updated', entity: label, after: detail })
  },
  goLive: () => {
    set((s) => ({ setupDraft: { ...s.setupDraft, wentLiveOn: `${TODAY_ISO}T${NOW_TIME}` } }))
    get().setSetupStepsDone(7)
    get().logAudit({ area: 'Setup wizard', action: 'Went live', entity: get().schoolProfile.name, before: 'Setting up', after: 'Live' })
  },
  // #endregion track-ops actions

  reset: () => set(initial()),
}))

/**
 * Subscribe a component to every store change. Call it once in a screen that reads live data through the '@/mock'
 * selectors. It also follows the people cache (Prompt 9), which those selectors read in an API session.
 */
export function useLiveData() {
  usePeopleCache()
  // Prompt 13: the attendance registers from the API.
  useAttendanceCache()
  // Prompt 14: days, leave, the console's Today and staff check-ins from the API.
  useAttendanceOfficeCache()
  useTimetableCache()
  // Prompt 22: circulars, templates and the calendar from the API.
  useCommsCache()
  // Prompt 24: homework and syllabus from the API.
  useLearningCache()
  // Prompt 23: messages, queries and PTMs from the API.
  useThreadsCache()
  // Prompt 16: fee setup (Fees → Structure) from the API.
  useFeesCache()
  // Prompt 25: exams, papers and marks from the API.
  useExamsCache()
  // Prompt 27: the school dashboard, the server's reports and the compliance checks.
  useDashboardsCache()
  // Prompt 26: results, report cards and the analysis from the API.
  useResultsCache()
  // Prompt 28: staff leave, HR's holidays and claims from the API.
  useHrCache()
  // Prompt 29: payroll runs, salary structures and payslips from the API.
  usePayrollCache()
  return useDataStore()
}
