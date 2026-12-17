// Mock data types. Dates are ISO strings ("2026-09-10"); times are "HH:mm" (24h), formatted with formatTime().
// Fields named …Pct are 0–100 (94 means 94%). Rates in SchoolStats are fractions (0.945). pct() takes a fraction.

import type { ISODate } from '@shared/types/common'
import type { FeeInstalment, FeeStatus } from '@shared/types/fees'

// Moved to shared/ (used by the app and the server); re-exported so app imports don't change.
export type { ISODate } from '@shared/types/common'
export type { FeeInstalment, FeeStatus, Payment, PaymentMode } from '@shared/types/fees'

export interface LineItem {
  name: string
  amount: number
}

export interface School {
  name: string
  board: string
  academicYear: string
  logoUrl: string
  address: string
}

/** School-wide dashboard numbers. Rates are fractions. */
export interface SchoolStats {
  students: number
  teachers: number
  studentAttendance: number
  staffAttendance: { present: number; total: number; rate: number }
  fees: {
    collectedToday: number
    collectedThisMonth: number
    outstanding: number
    outstandingStudents: number
    collectionRate: number
  }
  academicProgress: { actual: number; expected: number }
}

export interface Section {
  id: string
  /** "10" */
  className: string
  /** "A" */
  sectionName: string
  classTeacherId: string
  room: string
}

export interface Subject {
  id: string
  name: string
  code: string
  /** Everyday name, e.g. "Maths". Falls back to name. */
  shortName?: string
}

export type Gender = 'M' | 'F'

export interface Student {
  id: string
  admissionNo: string
  firstName: string
  lastName: string
  photoUrl?: string
  sectionId: string
  rollNo: number
  dob: ISODate
  gender: Gender
  house: string
  guardianIds: string[]
  siblingIds: string[]
  routeId?: string
  stopName?: string
  apaarId: string
  /** 0–100, from the attendance history */
  attendancePct: number
  feeStatus: FeeStatus
  /**
   * API sessions (Prompt 27): register days behind `attendancePct` this year. 0 means there is no figure to show (no
   * register yet, or the role may not see attendance): screens print "—", never 0%. Undefined in the mock.
   */
  attendanceDays?: number
  /** API sessions: false when `feeStatus` isn't known (no fee account, or hidden from the role): screens print "—". */
  feeKnown?: boolean
  /**
   * API sessions (Prompt 34): where the student stands. A withdrawn or graduated student has no class this year
   * (`sectionId` is '' and `rollNo` 0) and isn't in the students list. Undefined in the mock (everyone is active).
   */
  status?: 'active' | 'withdrawn' | 'graduated'
}

export type Language = 'en' | 'hi' | 'kn' | 'te'

export interface Guardian {
  id: string
  name: string
  relation: 'father' | 'mother' | 'guardian'
  phone: string
  email?: string
  language: Language
  hasWhatsApp: boolean
}

export interface Staff {
  id: string
  employeeId: string
  name: string
  type: 'teaching' | 'non-teaching'
  department: string
  designation: string
  subjectIds: string[]
  sectionIds: string[]
  joiningDate: ISODate
  /** 0–100 */
  attendancePct: number
  /** API sessions (Prompt 27): days recorded behind `attendancePct` this year; 0 = no figure ("—"). */
  attendanceDays?: number
  
  leaveBalance: { CL: number; SL: number; EL: number }
  salary: { basic: number; allowances: LineItem[]; deductions: LineItem[] }
}

/** 1 = Monday … 6 = Saturday */
export type Weekday = 1 | 2 | 3 | 4 | 5 | 6

export interface BellPeriod {
  period: number
  startTime: string
  endTime: string
}

export interface TimetableSlot {
  id: string
  sectionId: string
  day: Weekday
  /** 1–8 */
  period: number
  startTime: string
  endTime: string
  subjectId: string
  teacherId: string
  room: string
}

export type AttendanceStatus = 'present' | 'absent' | 'late' | 'halfday' | 'leave' | 'holiday'

export interface AttendanceRecord {
  id: string
  studentId: string
  date: ISODate
  status: AttendanceStatus
  period?: number
  /** "08:55": when the register was marked */
  markedAt?: string
  /** Staff id of whoever submitted the register */
  markedBy?: string
}

/** A teacher's correction to an already-submitted register. */
export interface AttendanceCorrection {
  id: string
  sectionId: string
  date: ISODate
  /** undefined for the morning (daily) register */
  period?: number
  /** Staff id */
  by: string
  /** Their name as recorded (API registers; the mock finds the name from `by`). */
  byName?: string
  /** "13:10" */
  at: string
  reason: string
  /** How many students' statuses changed */
  changes: number
}

/** A parent's leave request for a child. */
export interface StudentLeaveRequest {
  id: string
  studentId: string
  from: ISODate
  to: ISODate
  reason: string
  note?: string
  status: 'pending' | 'approved' | 'rejected'
  appliedOn: ISODate
  /** Guardian id */
  appliedBy: string
  /** The applicant's name as recorded (API requests, Prompt 14). */
  appliedByName?: string
}

/** A class teacher's remarks for one student in one monthly report. */
export interface ReportRemark {
  reportId: string
  studentId: string
  academics: string
  behaviour: string
  sports: string
  interest: string
  observation: string
}

/** A monthly progress report published to parents. */
export interface ProgressReport {
  id: string
  title: string
  /** "2026-08" */
  month: string
  publishedOn: ISODate
  sectionIds: string[]
}

export interface StaffAttendance {
  staffId: string
  date: ISODate
  status: AttendanceStatus
  checkIn?: string
  checkOut?: string
  /** Where the day came from (API records, Prompt 14): the person's app, a device, or the office's manual entry. */
  source?: 'app' | 'device' | 'manual'
}

export type ChapterStatus = 'not_started' | 'in_progress' | 'completed'

export interface Chapter {
  id: string
  title: string
  targetStart: ISODate
  targetEnd: ISODate
  actualEnd?: ISODate
  /** 0–100 */
  progressPct: number
  status: ChapterStatus
  /** The teacher's note from the last progress update. */
  note?: string
}

export interface SyllabusPlan {
  id: string
  sectionId: string
  subjectId: string
  teacherId: string
  chapters: Chapter[]
  /** Last time the teacher updated progress. */
  lastUpdated?: ISODate
}

export interface Homework {
  id: string
  sectionId: string
  subjectId: string
  teacherId: string
  title: string
  description: string
  dueDate: ISODate
  /** ISO date-time, "2026-09-09T15:10" */
  postedAt: string
  attachmentName?: string
}

export type ExamStatus = 'draft' | 'marks_entry' | 'moderation' | 'published'

export interface Exam {
  id: string
  name: string
  term: string
  sectionIds: string[]
  subjects: { subjectId: string; maxMarks: number; date: ISODate }[]
  status: ExamStatus
}

export interface Mark {
  examId: string
  studentId: string
  subjectId: string
  /** null = not entered yet (or absent) */
  marks: number | null
  absent: boolean
}

export interface FeeStructure {
  className: string
  heads: LineItem[]
  instalments: { name: string; dueDate: ISODate; amount: number }[]
}

export interface FeeAccount {
  studentId: string
  /** Fee heads that apply to this student (Transport only for bus users). */
  heads: LineItem[]
  annualFee: number
  paid: number
  due: number
  concessions: LineItem[]
  instalments: FeeInstalment[]
  // Prompt 18 (API sessions).
  /** Held for the family as credit (paid beyond every due); the next charge uses it up. */
  credit?: number
  /** Late fees charged this year. */
  lateFees?: number
  /** The student's guardians, for "Paid by" at the counter. */
  payerOptions?: { id: string; name: string; relation: string | null }[]
  /** The office's notes on the account, oldest first (Hostel: "Moved to a cheaper room …"). Never on parent screens. */
  notes?: { body: string; createdAt: string; createdByName: string }[]
}

export type Channel = 'push' | 'whatsapp' | 'sms'

export interface Announcement {
  id: string
  title: string
  body: string
  /** e.g. "All parents", "Class 10-A parents", "All staff" */
  audience: string
  channels: Channel[]
  /** ISO date-time */
  sentAt: string
  sentBy: string
  delivered: number
  read: number
  attachmentName?: string
  /** Unread for the signed-in parent. */
  unread: boolean
  /** A circular written from a message template: parents can "Translate" it to the template's Hindi, Kannada or Telugu body. */
  templateId?: string
  /** Fixed template values (e.g. { date: '2026-09-12' }); the child's name, class and dues are filled per family. */
  templateVars?: Record<string, string>
}

export type CalendarEventType = 'holiday' | 'exam' | 'ptm' | 'event' | 'fee_due'

export interface CalendarEvent {
  id: string
  title: string
  date: ISODate
  /** For multi-day events such as Dussehra holidays. */
  endDate?: ISODate
  type: CalendarEventType
}

/** LOP: leave without pay (no balance; payroll deducts it). */
export type LeaveType = 'CL' | 'SL' | 'EL' | 'LOP'

export interface LeaveRequest {
  id: string
  staffId: string
  type: LeaveType
  from: ISODate
  to: ISODate
  reason: string
  status: 'pending' | 'approved' | 'rejected' | 'cancelled'
  appliedOn: ISODate
  /** Half a day (from = to). */
  halfDay?: boolean
  /** Working days it takes, as the API counted them (weekly offs and holidays left out). Absent in a mock session. */
  days?: number
}

/** The mock's sources, plus the real leads' field, fair and import (shared/admissions-field.ts LEAD_SOURCES). */
export type EnquirySource = 'walk-in' | 'website' | 'whatsapp' | 'referral' | 'phone' | 'field' | 'fair' | 'import'
/** One list of stages for the mock CRM and the real leads (shared/admissions-field.ts, Phase 4). */
export type { EnquiryStage } from '@shared/admissions-field'
import type { EnquiryStage } from '@shared/admissions-field'

export interface Enquiry {
  id: string
  childName: string
  classApplying: string
  guardianName: string
  phone: string
  source: EnquirySource
  stage: EnquiryStage
  counsellorId: string
  /** '' for a real lead with no follow-up set. */
  nextFollowUp: ISODate
  /** `by`: who wrote it (real leads). */
  notes: { at: string; text: string; by?: string }[]
  documents: { name: string; received: boolean }[]
  /** A real school's lead (src/data/admissions/view.ts leadToEnquiry): what the mock's enquiries don't have. */
  lead?: LeadExtras
}

/** The parts of a real lead (shared/admissions-field.ts ApiLead) beyond the mock's Enquiry. */
export interface LeadExtras {
  ownerName: string | null
  area?: string
  pinCode?: string
  address?: string
  currentSchool?: string
  admissionYear: string
  reopened: boolean
  visitedByOthers: boolean
  /** The IST date it was created. */
  receivedOn: ISODate
  createdByName: string
}

export interface Payslip {
  staffId: string
  /** "2026-08" */
  month: string
  earnings: LineItem[]
  deductions: LineItem[]
  net: number
}

export interface ChatMessage {
  id: string
  from: 'parent' | 'staff'
  /** Guardian or staff id */
  authorId: string
  text: string
  /** ISO date-time */
  at: string
  /** The author's name, as the API sends it (Prompt 23); the mock looks it up from authorId. */
  authorName?: string
}

/** A parent's conversation with a child's class teacher. */
export interface MessageThread {
  id: string
  studentId: string
  staffId: string
  guardianId: string
  messages: ChatMessage[]
  /** From the API (Prompt 23): names to show when the person isn't loaded on this screen, and the caller's unread count. */
  studentName?: string
  studentFirstName?: string
  classLabel?: string
  staffName?: string
  unread?: number
}

export interface PtmBooking {
  eventId: string
  studentId: string
  staffId: string
  /** "10:30" */
  time: string
  bookedAt: string
}

export interface GalleryAlbum {
  id: string
  title: string
  date: ISODate
  photoCount: number
  description: string
}

export type QueryCategory = 'Fees' | 'Transport' | 'Academics' | 'Other'
export type QueryStatus = 'open' | 'in_progress' | 'resolved'

export interface QueryMessage {
  id: string
  from: 'parent' | 'school'
  /** Display name, e.g. "Accounts office" */
  author: string
  text: string
  at: string
}

/** A parent's support ticket to the school. */
export interface ParentQuery {
  id: string
  studentId: string
  guardianId: string
  category: QueryCategory
  status: QueryStatus
  createdAt: string
  updatedAt: string
  messages: QueryMessage[]
}

export interface BusRoute {
  id: string
  name: string
  area: string
  vehicleNo: string
  driverId?: string
  stops: { name: string; time: string }[]
}

// Parallel tracks: each track adds new types only inside its own region.
// #region track-staff types
/** One class-subject a teacher teaches, e.g. 10-A Maths. */
export interface ClassSubject {
  sectionId: string
  subjectId: string
}

/** A teacher's submission of one exam's marks for a class and subject. The marks stay locked while the HOD moderates them. */
export interface MarkSubmission {
  examId: string
  sectionId: string
  subjectId: string
  /** Staff id */
  by: string
  /** ISO date-time */
  at: string
  /** Missing = submitted and waiting. The principal approves it on Today; sending it back removes the submission. */
  status?: 'submitted' | 'approved'
  /** Staff id of whoever approved it */
  decidedBy?: string
  /** API sessions: whether the exam cell ('admin') or the principal approved it. */
  decidedByRole?: 'admin' | 'principal'
}

/** One row read from an uploaded marks sheet. */
export interface MarksImportRow {
  rollNo: number
  name: string
  marks: number
  /** The matched student; missing when the roll and name aren't in the class. */
  studentId?: string
  error?: string
  /** An API session's sheet (Prompt 25): "AB" in the marks cell, what the cell said, and what's wrong (shared/exams.ts). */
  absent?: boolean
  marksText?: string
  errorCode?: 'not_found' | 'over_max' | 'not_a_mark' | 'blank' | 'duplicate'
}

export type RemarkCategory = 'positive' | 'attention' | 'academic' | 'behaviour'

/** A teacher's note on a student (Students → Remarks). */
export interface StudentRemark {
  id: string
  studentId: string
  category: RemarkCategory
  text: string
  date: ISODate
  /** Staff id */
  by: string
  /** Visible to the student's parents in their app. */
  sharedWithParent: boolean
}

export type ClaimType = 'Travel' | 'Other'
export type ClaimStatus = 'submitted' | 'approved' | 'paid' | 'rejected'

/** A staff member's reimbursement claim (Me → Claims). */
export interface ReimbursementClaim {
  /** "CLM-0031" */
  id: string
  staffId: string
  type: ClaimType
  amount: number
  /** When the expense happened */
  date: ISODate
  description: string
  receiptName?: string
  status: ClaimStatus
  submittedOn: ISODate
  /** The office's note, e.g. why a claim was rejected */
  note?: string
}

/** A month's payslip with its totals. id = "stf-priya-2026-08". */
export interface PayslipView extends Payslip {
  id: string
  gross: number
  totalDeductions: number
  paidOn: ISODate
}

/** One exam paper (class × subject) as the exam cell sees it. */
export type PaperStatus = 'not_started' | 'draft' | 'submitted' | 'moderated' | 'published'

export interface PaperCell {
  examId: string
  sectionId: string
  subjectId: string
  status: PaperStatus
  /** Students with marks or marked absent. */
  entered: number
  total: number
  submission?: MarkSubmission
}

/** Delivery figures for a circular sent from the console. Delivered and read live on the announcement itself. */
export interface CircularStats {
  /** Everyone the audience reaches: parents (every guardian), staff, or the numbers on a custom list. */
  recipients: number
  /** Messages that went out on WhatsApp / by SMS. Push in the app goes to everyone. */
  whatsapp: number
  sms: number
  /** Not reached on any channel when it went out. */
  failed: number
  /** The failed recipients were sent it again by SMS. */
  resent?: boolean
  /** Rupees at MESSAGE_RATES. Unknown for circulars sent before the console. */
  cost?: number
}

/** A circular waiting for its send time. The clock is fixed, so it waits until someone sends it now or cancels it. */
export interface ScheduledCircular {
  id: string
  title: string
  body: string
  audience: string
  channels: Channel[]
  attachmentName?: string
  sentBy: string
  /** "2026-09-11T08:00" */
  scheduledFor: string
  reach: { recipients: number; whatsapp: number; sms: number }
  /** Set when it was written from a message template, so parents can read it in Hindi, Kannada or Telugu. */
  templateId?: string
  templateVars?: Record<string, string>
}

export type TemplateLang = 'en' | 'hi' | 'kn' | 'te'

/** A reusable message (Communication → Templates) with English, Hindi, Kannada and Telugu bodies. */
export interface MessageTemplate {
  id: string
  name: string
  /** When it's used, shown on the card. */
  use: string
  title: string
  /** Without braces: "student_name". */
  variables: string[]
  bodies: Record<TemplateLang, string>
}

/** A parent-teacher meeting set up in the console. The fixture PTM (Sat 12 Sep) is PTM in comms. */
export interface ConsolePtm {
  /** Its calendar event. */
  eventId: string
  date: ISODate
  start: string
  end: string
  slotMinutes: number
  teacherIds: string[]
  sectionIds: string[]
}
// #endregion track-staff types
// #region track-console types
/**
 * A section anywhere in the school (32 sections, 1,250 students). The four sample sections keep their ids
 * and read students, registers and plans from the store; the rest carry summary numbers only.
 */
export interface SchoolSection {
  id: string
  className: string
  sectionName: string
  /** Display name. Primary class teachers are not in the sample staff list. */
  classTeacher: string
  /** Set when the class teacher is in the staff fixture. */
  classTeacherId?: string
  /** Number of students. */
  strength: number
  /** One of the four sample sections (10-A, 9-B, 8-A, 6-B). */
  sample: boolean
  /** Today's morning register for non-sample sections (marked by the class teacher). Undefined = not marked yet. */
  register?: { present: number; markedAt: string }
}

/** Progress of a class-subject plan outside the sample plans, for whole-school dashboards. Both 0–100. */
export interface SyllabusSnapshot {
  sectionId: string
  subjectId: string
  teacherId: string
  expectedPct: number
  actualPct: number
  lastUpdated: ISODate
}

/** Whole-school fee collected on one day (counter and online). */
export interface DailyCollection {
  date: ISODate
  amount: number
}

export interface FunnelStage {
  stage: EnquiryStage
  label: string
  count: number
}

export type NoteCategory = 'Academic' | 'Behaviour' | 'Sports' | 'Health' | 'Achievement' | 'Discipline' | 'Safety'

/**
 * A note or incident on a student's school file, recorded by the office or a teacher outside the teacher's
 * Remarks page. Teachers' own remarks are StudentRemark (staff track); the profile shows both in one timeline.
 */
export interface StudentNote {
  id: string
  studentId: string
  date: ISODate
  kind: 'remark' | 'incident'
  category: NoteCategory
  text: string
  /** Display name of whoever recorded it. */
  by: string
}

export interface StudentHealth {
  studentId: string
  bloodGroup: string
  /** "None" when there are none. */
  allergies: string
  /** One row per term; null = not measured yet. */
  measurements: { term: string; heightCm: number | null; weightKg: number | null }[]
  emergencyContact: { name: string; relation: string; phone: string }
}

export interface StudentDocument {
  id: string
  studentId: string
  /** "Birth certificate" */
  name: string
  fileName: string
  /** Undefined = not uploaded yet. */
  uploadedOn?: ISODate
  /** Masked number shown instead of the real one (Aadhaar). */
  masked?: string
}

/** A correction an admin made to a student's attendance for one day. */
export interface AttendanceAuditNote {
  id: string
  studentId: string
  date: ISODate
  from: AttendanceStatus
  to: AttendanceStatus
  reason: string
  /** Display name */
  by: string
  /** "13:10" */
  at: string
  /** The period register corrected; undefined = the morning (or the day's latest) register. */
  period?: number
}

/** A head count for a section whose students aren't on ZoCampus yet (from the paper register). */
export interface SectionHeadcount {
  sectionId: string
  date: ISODate
  present: number
  total: number
  /** "13:10" */
  markedAt: string
  /** Staff id */
  markedBy: string
}

export type CertificateType = 'bonafide' | 'study' | 'conduct' | 'transfer'

export interface IssuedCertificate {
  id: string
  studentId: string
  type: CertificateType
  /** "APS/BON/2026-27/0043" */
  serial: string
  issuedOn: ISODate
  by: string
}

/** One row of the sample Excel import. `error` is set on rows that fail validation. */
export interface ImportRow {
  /** Row number in the spreadsheet (the header is row 1). */
  rowNo: number
  firstName: string
  lastName: string
  className: string
  sectionName: string
  /** As typed in the file: "DD/MM/YYYY" */
  dob: string
  gender: string
  guardianName: string
  guardianPhone: string
  admissionNo: string
  error?: string
}

/** What the Add student flow (and the import) collects for a new student. */
export interface NewStudentInput {
  firstName: string
  lastName: string
  dob: ISODate
  gender: Gender
  house: string
  apaarId?: string
  sectionId: string
  routeId?: string
  stopName?: string
  guardians: Omit<Guardian, 'id'>[]
  concessions: LineItem[]
  admissionNo?: string
  /** Imported records: Terms 1 and 2 were paid before ZoCampus. */
  paidBeforeSchoolOS?: boolean
}

export type EmploymentStatus = 'Active' | 'On probation' | 'Notice period'
export type EmploymentType = 'Permanent' | 'Probation' | 'Contract'

/** HR details the staff fixture doesn't carry (staff console). */
export interface StaffProfile {
  staffId: string
  employmentType: EmploymentType
  status: EmploymentStatus
  /** Staff id of the manager; undefined = the managing committee (the principal). */
  reportingTo?: string
  phone: string
  email: string
  qualification: string
  /** Last formal appraisal; undefined = none yet. */
  lastAppraisal?: ISODate
  /** Where check-ins come from, e.g. "Biometric device 2". */
  attendanceSource: string
  /** Notice period only: last working day. */
  lastDay?: ISODate
}

/** A document on a staff member's file. Numbers are stored masked. */
export interface StaffDocumentFile {
  id: string
  staffId: string
  /** "PAN card" */
  name: string
  fileName: string
  /** Undefined = not uploaded yet. */
  uploadedOn?: ISODate
  /** "XXXXX4821X", "XXXX XXXX 1234", "A/c XXXXXX4410 · HDFC0001234" */
  masked?: string
}

/** A classroom (or work) observation, for appraisal. */
export interface StaffObservation {
  id: string
  staffId: string
  date: ISODate
  /** Display name */
  by: string
  /** "10-A Maths", "Annual appraisal" */
  context: string
  rating: 'Excellent' | 'Good' | 'Needs support'
  notes: string
}

/** A manual attendance entry made in the console; the reason is kept for the audit trail. */
export interface StaffAttendanceEntry extends StaffAttendance {
  reason: string
  /** Display name */
  by: string
  /** "13:10" */
  at: string
}

/** What Add staff collects. Salary structures and templates are HR's (SalaryTemplate, SalaryAssignment). */
export interface NewStaffInput {
  name: string
  gender: Gender
  phone: string
  email?: string
  joiningDate: ISODate
  employmentType: EmploymentType
  type: Staff['type']
  department: string
  designation: string
  subjectIds: string[]
  sectionIds: string[]
  reportingTo?: string
  qualification?: string
  salary: Staff['salary']
}

/** A teacher covering another teacher's period on one date (Timetable → Substitutions). */
export interface Substitution {
  id: string
  date: ISODate
  sectionId: string
  period: number
  subjectId: string
  /** The teacher who is away */
  absentTeacherId: string
  substituteId: string
  /** "13:10" */
  assignedAt: string
  /** "Notify teachers" has been sent */
  notified: boolean
}

/** Timetable → Settings. The builder's grid follows these. */
export interface TimetableSettings {
  periodsPerDay: number
  /** One entry per period, in order */
  bells: BellPeriod[]
  /** Lunch comes after this period */
  lunchAfter: number
  lunch: { startTime: string; endTime: string }
  workingDays: Weekday[]
}
// #endregion track-console types
// #region track-ops types
/** How a fee head is billed. Amounts are annual; termly heads are split across the three terms. */
export type FeeFrequency = 'termly' | 'annual' | 'monthly' | 'one_time'

export interface FeeHeadSetting {
  name: string
  /** Annual amount */
  amount: number
  frequency: FeeFrequency
  /** Only charged to students who use the school bus (Transport). */
  busOnly?: boolean
}

/** A class's fee heads as set up on the console Structure tab. */
export interface ClassFeeSetup {
  className: string
  heads: FeeHeadSetting[]
}

export interface RouteFee {
  routeId: string
  /** Annual */
  amount: number
}

export interface OneTimeFee {
  name: string
  amount: number
  refundable: boolean
  note: string
}

export interface ConcessionRule {
  id: string
  /** Matches the concession line on fee accounts, e.g. "Sibling discount". */
  name: string
  kind: 'percent' | 'fixed' | 'discretionary'
  /** Percent for 'percent', rupees for 'fixed', unused for 'discretionary'. */
  value: number
  appliesTo: 'Tuition' | 'All heads'
  /** Upper limit in rupees for percentage rules. */
  cap?: number
  eligibility: string
  approver: 'Accountant' | 'Principal' | 'Admin'
  active: boolean
}

export interface ConcessionRequest {
  id: string
  studentId: string
  ruleId: string
  /** Rupees off the annual fee */
  amount: number
  reason: string
  /** Staff id */
  requestedBy: string
  requestedOn: ISODate
  status: 'pending' | 'approved' | 'rejected'
  decidedBy?: string
  decidedOn?: ISODate
}

/** received (at the counter) → in_clearing (deposited at day close) → cleared, or bounced. */
export type ChequeStatus = 'received' | 'in_clearing' | 'cleared' | 'bounced'

export interface ChequeEntry {
  id: string
  kind: 'cheque' | 'dd'
  number: string
  bank: string
  studentId: string
  amount: number
  receivedOn: ISODate
  status: ChequeStatus
  /** The payment it credited (a bounced cheque never credited one). */
  paymentId?: string
  depositedOn?: ISODate
  clearedOn?: ISODate
  note?: string
  /** API sessions (Prompt 20): the student as the register names them, so no student lookup is needed. */
  studentName?: string
  classLabel?: string
}

/** The latest fee reminder sent to a student's family. */
export interface FeeReminder {
  studentId: string
  sentOn: ISODate
  /** 'app' (API sessions, Prompt 20): in the app and by push only. */
  channel: 'whatsapp' | 'sms' | 'app'
}

/** A closed counter day. Totals are computed from the payments. */
export interface DayClosing {
  date: ISODate
  /** "17:05" */
  closedAt: string
  /** Staff id */
  closedBy: string
  /** Deposit slip number, e.g. "DS-0910" */
  slipNo: string
  /** Payments locked by this closing (set for closings made in the app). */
  paymentIds?: string[]
  /** API closings (Prompt 17): who closed it, by name, and what was deposited against it so far. */
  closedByName?: string
  id?: string
  deposited?: number
  toDeposit?: number
}

/**
 * Admissions pipeline fields on an enquiry (Prompt 25), declared here so they merge into the Enquiry interface above.
 * Details for the seed enquiries are in data/admissions.ts (ENQUIRY_EXTRAS); store values win.
 */
export interface Enquiry {
  /** "16:30", goes with nextFollowUp */
  followUpTime?: string
  lostReason?: string
  /** The stage it was lost from, for the funnel. */
  lostFromStage?: EnquiryStage
  /** Assessment or interaction slot, "2026-09-12T10:30" */
  testSlot?: string
  testResult?: string
  childDob?: ISODate
  childGender?: Gender
  /** The student created on admission. */
  admittedStudentId?: string
}

/** A closed enquiry from earlier in the season (analytics only; not on the board). */
export interface ArchivedEnquiry {
  id: string
  classApplying: string
  source: EnquirySource
  counsellorId: string
  createdOn: ISODate
  /** The furthest stage reached */
  reached: EnquiryStage
  outcome: 'admitted' | 'lost'
  lostReason?: string
}

// ── HR and payroll (Prompt 26) ──
/** HR's decision on a staff leave request (merged into LeaveRequest). */
export interface LeaveRequest {
  decisionNote?: string
  /** Staff id */
  decidedBy?: string
  decidedOn?: ISODate
}

/** How HR pays an approved claim (merged into ReimbursementClaim). */
export interface ReimbursementClaim {
  payout?: 'payroll' | 'separate'
  /** "2026-09" when it's paid with that month's salary */
  payrollMonth?: string
  paidOn?: ISODate
  /** Staff id */
  decidedBy?: string
}

export interface LeavePolicy {
  code: string
  name: string
  /** Days a year; null for leave without pay */
  quota: number | null
  accrual: string
  carryForward: string
  encashment: string
}

/** Fixed every month, variable per day worked, or claim-based against receipts. */
export type SalaryComponentKind = 'fixed' | 'variable' | 'claim'

export interface SalaryComponent {
  id: string
  name: string
  kind: SalaryComponentKind
  /** % of basic, ₹ a month, ₹ a day or the monthly cap, by unit */
  value: number
  unit: 'staff' | 'percent' | 'month' | 'day' | 'cap'
  deduction?: boolean
  note?: string
}

export type SalaryTemplateId = 'pgt' | 'tgt' | 'prt' | 'office' | 'support'

/** A dated change to a template's components (takes effect from the next payroll month or later). */
export interface SalaryTemplateChange {
  id: string
  effectiveFrom: ISODate
  summary: string
  components: SalaryComponent[]
  /** Staff id */
  by: string
  on: ISODate
}

export interface SalaryTemplate {
  id: SalaryTemplateId
  name: string
  description: string
  basicRange: [number, number]
  /** Current components */
  components: SalaryComponent[]
  changes: SalaryTemplateChange[]
}

export interface SalaryAssignment {
  staffId: string
  templateId: SalaryTemplateId
  effectiveFrom: ISODate
}

/** One staff member's line in a payroll run. net = basic + allowances + reimbursements − pf − esi − pt − tds − other. */
export interface PayrollRow {
  staffId: string
  daysPaid: number
  lopDays: number
  basic: number
  allowances: number
  reimbursements: number
  gross: number
  pf: number
  esi: number
  pt: number
  tds: number
  other: number
  net: number
  exceptions: string[]
}

export interface PayrollRun {
  /** "2026-09" */
  month: string
  status: 'open' | 'processed'
  lockedOn?: ISODate
  /** Staff id */
  lockedBy?: string
  payslipsOn?: ISODate
  paidOn?: ISODate
  /** The rows as locked (runs locked in the app). */
  rows?: PayrollRow[]
}

export interface Holiday {
  id: string
  date: ISODate
  endDate?: ISODate
  name: string
  kind: 'National' | 'State' | 'Festival' | 'School'
}

export interface Form16Record {
  /** "2025-26" */
  fy: string
  staffId: string
  status: 'issued' | 'pending' | 'not_required'
  issuedOn?: ISODate
  note?: string
}

// ── Transport, library and gate (Prompt 27) ──
export interface BusVehicle {
  id: string
  /** Registration number, e.g. "KA-01-AF-4423" */
  number: string
  /** Undefined for the spare bus */
  routeId?: string
  make: string
  capacity: number
  /** Set when the driver is on the staff list */
  driverId?: string
  driverName: string
  attendantName: string
  insuranceExpiry: ISODate
  fitnessExpiry: ISODate
  permitExpiry: ISODate
}

/** Parent alerts for the school bus. */
export interface TransportAlertSettings {
  /** Minutes before the child's stop */
  arrivingMinutes: number
  boarded: boolean
  dropped: boolean
  channel: 'app' | 'whatsapp'
}

export interface TransportAlertEntry {
  id: string
  /** "07:43" */
  time: string
  routeId: string
  studentId?: string
  event: 'arriving' | 'boarded' | 'dropped' | 'reached_school' | 'delayed'
  detail: string
  channel: 'app' | 'whatsapp' | 'none'
}

export interface LibraryBook {
  id: string
  title: string
  author: string
  isbn: string
  category: string
  copies: number
}

export interface LibraryLoan {
  id: string
  bookId: string
  borrowerKind: 'student' | 'staff'
  /** Student or staff id */
  borrowerId: string
  issuedOn: ISODate
  dueDate: ISODate
  returnedOn?: ISODate
  /** Fine paid on return (₹2 a day late) */
  fine?: number
  reminderSentOn?: ISODate
}

/** Someone allowed to collect a student from the gate. */
export interface PickupPerson {
  id: string
  studentId: string
  name: string
  relation: string
  phone: string
}

/** An early-exit request → class teacher approval → pass → left at the gate. Times are "HH:mm" today. */
export interface EarlyExitPass {
  id: string
  studentId: string
  pickupPersonId?: string
  pickupName: string
  reason: string
  pickupTime: string
  requestedAt: string
  requestedBy: string
  status: 'requested' | 'approved' | 'rejected' | 'exited'
  /** Staff id (the class teacher) */
  approvedBy?: string
  approvedAt?: string
  /** "EX-0910-02" */
  passNo?: string
  exitedAt?: string
}

/** Today's visitor log. Times are "HH:mm". */
export interface VisitorEntry {
  id: string
  name: string
  phone: string
  purpose: string
  meeting: string
  badgeNo: string
  inAt: string
  outAt?: string
}

// ── Reports and compliance (Prompt 28) ──
export type ComplianceReportId = 'udise' | 'cbse-loc' | 'rte' | 'payroll-filings' | 'fee-return' | 'inspection'

/** One line of a compliance file's readiness check, worked out from the live data. */
export interface ComplianceCheck {
  id: string
  label: string
  status: 'complete' | 'attention' | 'missing'
  detail: string
  /** Where to fix it */
  fix?: { label: string; to: string }
}

/** A report emailed on a schedule (Reports → Schedule email). */
export interface ReportSchedule {
  reportId: string
  frequency: 'weekly' | 'monthly'
  /** "Monday", or "1st" for monthly */
  day: string
  recipients: string[]
  createdOn: ISODate
}

// ── Settings, permissions and the setup wizard (Prompt 29) ──
/** Roles in the permission matrix (Settings → Roles & permissions). */
export type PermissionRole = 'principal' | 'admin' | 'accountant' | 'teacher' | 'counsellor' | 'parent'
export type PermissionLevel = 'view' | 'edit' | 'approve'
/** Role → module key → the levels granted. A module a role can't use is missing or empty. */
export type PermissionMatrix = Record<PermissionRole, Record<string, PermissionLevel[]>>

/** Field-level exceptions to the matrix. */
export interface FieldPermissions {
  /** Teachers see fee status on a student's profile (teacher portal → Students). */
  teachersSeeFeeStatus: boolean
  /** Admin / HM sees salary figures in HR and payroll. */
  hmSeesSalaries: boolean
}

/** Settings → School profile. Saving also updates the shared `school` object the shell and printouts read. */
export interface SchoolProfile extends School {
  phone: string
  email: string
  website: string
  financialYear: 'apr-mar' | 'jan-dec'
  languages: string[]
}

/** Staff login roles. Parents sign in through the parent app, not from Settings → Users. */
export type LoginRole = Exclude<PermissionRole, 'parent'> | 'staff' | 'sales_executive' | 'warden'

export interface UserLogin {
  id: string
  /** Set when the login belongs to someone on the staff list. */
  staffId?: string
  name: string
  email: string
  role: LoginRole
  status: 'active' | 'invited' | 'disabled'
  /** "2026-09-10T08:21" */
  lastActive?: string
  invitedOn?: ISODate
}

export type IntegrationId = 'whatsapp' | 'sms' | 'payment' | 'biometric' | 'gps' | 'tally' | 'google'

export interface IntegrationState {
  id: IntegrationId
  connected: boolean
  /** The Configure panel's fields (mock values). */
  config: Record<string, string>
  /** "2026-09-09T16:40" */
  lastTested?: string
}

/** One change recorded in Settings → Audit log. */
export interface AuditEntry {
  id: string
  /** "2026-09-10T13:10" */
  at: string
  user: string
  /** Where the change was made, e.g. "Modules" or "Fees". */
  area: string
  action: string
  entity: string
  before?: string
  after?: string
}

export interface RetentionSettings {
  attendanceYears: string
  feeYears: string
  visitorDays: string
  leaverMonths: string
}

export interface SetupTerm {
  name: string
  from: ISODate
  to: ISODate
}

export interface SetupImport {
  file: string
  rows: number
  on: ISODate
}

/** The setup wizard's saved answers. How many steps are done is the store's setupStepsDone. */
export interface SetupDraft {
  yearStart: ISODate
  yearEnd: ISODate
  terms: SetupTerm[]
  /** className → subject names */
  classSubjects: Record<string, string[]>
  staffImport: SetupImport
  studentImport: SetupImport
  /** Step 6 was skipped because Fees was switched off. */
  feeSkipped: boolean
  /** 'app' | 'sms' | 'whatsapp' */
  channels: string[]
  parentLanguage: string
  /** "2026-09-10T13:10" once the school has gone live. */
  wentLiveOn?: string
}
// #endregion track-ops types
