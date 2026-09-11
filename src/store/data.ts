import { create } from 'zustand'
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
  SyllabusPlan,
} from '@/mock/types'
import { NOW_TIME, TODAY_ISO } from '@/mock/data/school'
import { instalmentRemaining, nextReceiptNo } from '@/lib/fees'
import { attendanceRecords, feeAccounts, payments, studentLeaveRequests, students } from '@/mock/data/students'
import { exams, homework, marks, syllabusPlans } from '@/mock/data/academics'
import { leaveRequests, staffAttendance } from '@/mock/data/staff'
import { announcements, enquiries, messageThreads, parentQueries, ptmTakenSlots } from '@/mock/data/comms'
// Parallel tracks: each track adds its imports, collections and actions only inside its own regions.
// #region track-staff imports
import type { MarkSubmission, ReimbursementClaim, StudentRemark } from '@/mock/types'
import { reimbursementClaims, studentRemarks } from '@/mock/data/staffMe'
// #endregion track-staff imports
// #region track-console imports
import { SETUP_STEPS } from '@/mock/data/console'
// #endregion track-console imports
// #region track-ops imports
import type { ChequeEntry, ClassFeeSetup, ConcessionRequest, ConcessionRule, DayClosing, FeeHeadSetting, FeeReminder, Gender, Guardian, RouteFee } from '@/mock/types'
import { chequeEntries, concessionRequests, concessionRules, dayClosings, feeReminders, feeSetup, routeFees } from '@/mock/data/fees'
import { schoolSections } from '@/mock/data/console'
import { admissionFees, buildAdmissionAccount, HOUSES } from '@/lib/admissions'
import type { Holiday, PayrollRow, PayrollRun, SalaryAssignment, SalaryTemplate, SalaryTemplateChange, SalaryTemplateId } from '@/mock/types'
import { HOLIDAYS, PAYROLL_RUNS, SALARY_TEMPLATES, salaryAssignments } from '@/mock/data/hr'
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
  // #endregion track-staff collections
  // #region track-console collections
  /** Setup wizard steps completed (of SETUP_STEPS.total). The dashboard banner shows until all are done. */
  setupStepsDone: number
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
  // #endregion track-staff action types
  // #region track-console action types
  /** For the setup wizard: how many of SETUP_STEPS.total steps are done. */
  setSetupStepsDone: (n: number) => void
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
    // #endregion track-staff initial
    // #region track-console initial
    setupStepsDone: SETUP_STEPS.completed,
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
    // #endregion track-ops initial
  })
}

let seq = 0
const newId = (prefix: string) => `${prefix}-new-${++seq}`
const nowTime = () => {
  const d = new Date()
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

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
    const created: Announcement = { ...a, id: newId('an'), sentAt: `${TODAY_ISO}T${nowTime()}`, delivered: 0, read: 0, unread: false }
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

  bookPtmSlot: (booking) => {
    const { ptmBookings } = get()
    const already = ptmBookings.some((b) => b.eventId === booking.eventId && b.studentId === booking.studentId)
    const taken =
      (ptmTakenSlots[booking.staffId] ?? []).includes(booking.time) ||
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

  recordAttendanceCorrection: (c) =>
    set((s) => ({ attendanceCorrections: [...s.attendanceCorrections, { ...c, id: newId('corr'), at: NOW_TIME }] })),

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
  // #endregion track-staff actions
  // #region track-console actions
  setSetupStepsDone: (n) => set({ setupStepsDone: Math.max(0, Math.min(SETUP_STEPS.total, n)) }),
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
  // #endregion track-ops actions

  reset: () => set(initial()),
}))

/** Subscribe a component to every store change. Call it once in a screen that reads live data through the '@/mock' selectors. */
export function useLiveData() {
  return useDataStore()
}
