// Single source of mock data. Import from '@/mock'; never hard-code numbers in a screen.
//
// Static fixtures (school, sections, staff, timetable…) are exported directly.
// Data that screens can change (students, attendance, homework, syllabus, exams, marks, leave, enquiries,
// announcements, payments, fee accounts) lives in the zustand store; read it through the selectors below.
// A screen that shows live data should call useLiveData() from '@/store' so it re-renders on writes.
import { useDataStore } from '@/store/data'
import { TODAY, TODAY_ISO, sections, subjects, routes } from './data/school'
import { staff } from './data/staff'
import { guardians } from './data/students'
import { timetableSlots } from './data/timetable'
import { ENQUIRY_STAGES } from './data/comms'
import type { Announcement, Enquiry, EnquiryStage, Guardian, Homework, Mark, Student, SyllabusPlan, TimetableSlot } from './types'
import type { ModuleKey } from '@/lib/design'
import { formatDate, formatINR, parseISODate } from '@/lib/format'

export * from './types'
export { school, academicYears, TODAY, TODAY_ISO, schoolStats, sections, subjects, bellSchedule, lunchBreak, routes, calendarEvents, feeStructures } from './data/school'
export { staff, staffAttendance, payslips, TEACHING } from './data/staff'
export { guardians, HISTORY_DAYS, ABSENT_STREAK_IDS, attendancePctOf } from './data/students'
export { timetableSlots } from './data/timetable'
export { ENQUIRY_STAGES } from './data/comms'
export * from './styleguide'

const live = () => useDataStore.getState()

// ── Lookups ───────────────────────────────────────────────────────────────────
export const fullName = (s: Pick<Student, 'firstName' | 'lastName'>) => `${s.firstName} ${s.lastName}`
export const getSection = (id: string) => sections.find((s) => s.id === id)
/** "sec-10a" → "10-A" */
export const sectionLabel = (id: string) => {
  const s = getSection(id)
  return s ? `${s.className}-${s.sectionName}` : id
}
export const getSubject = (id: string) => subjects.find((s) => s.id === id)
export const getStaff = (id: string) => staff.find((s) => s.id === id)
export const getGuardian = (id: string) => guardians.find((g) => g.id === id)
export const getRoute = (id: string) => routes.find((r) => r.id === id)

// ── Selectors ─────────────────────────────────────────────────────────────────
export function getStudent(id: string): Student | undefined {
  return live().students.find((s) => s.id === id)
}

export function getStudentsBySection(sectionId: string): Student[] {
  return live().students.filter((s) => s.sectionId === sectionId).sort((a, b) => a.rollNo - b.rollNo)
}

export function getGuardiansOf(studentId: string): Guardian[] {
  const student = getStudent(studentId)
  return (student?.guardianIds ?? []).map(getGuardian).filter((g): g is Guardian => Boolean(g))
}

export function getChildrenOf(guardianId: string): Student[] {
  return live().students.filter((s) => s.guardianIds.includes(guardianId))
}

/** A teacher's periods on a date (Monday–Saturday), in period order. */
export function getTodayPeriods(teacherId: string, date: Date = TODAY): TimetableSlot[] {
  const day = date.getDay()
  if (day === 0) return []
  return timetableSlots.filter((t) => t.teacherId === teacherId && t.day === day).sort((a, b) => a.period - b.period)
}

/** month = "2026-09" */
export function getAttendance(studentId: string, month: string) {
  return live()
    .attendance.filter((r) => r.studentId === studentId && r.date.startsWith(month))
    .sort((a, b) => a.date.localeCompare(b.date))
}

export function getSyllabus(sectionId: string, subjectId: string): SyllabusPlan | undefined {
  return live().syllabus.find((p) => p.sectionId === sectionId && p.subjectId === subjectId)
}

/** Actual = average chapter progress. Expected = where the target dates say we should be today. Both 0–100. */
export function getSyllabusProgress(plan: SyllabusPlan, todayISO: string = TODAY_ISO) {
  const n = plan.chapters.length || 1
  const actualPct = plan.chapters.reduce((s, c) => s + c.progressPct, 0) / n
  const expectedPct =
    plan.chapters.reduce((s, c) => {
      if (c.targetEnd <= todayISO) return s + 100
      if (c.targetStart > todayISO) return s
      const span = new Date(c.targetEnd).getTime() - new Date(c.targetStart).getTime()
      const done = new Date(todayISO).getTime() - new Date(c.targetStart).getTime()
      return s + (span > 0 ? (done / span) * 100 : 100)
    }, 0) / n
  return { actualPct: Math.round(actualPct), expectedPct: Math.round(expectedPct) }
}

export function getFeeAccount(studentId: string) {
  return live().feeAccounts.find((a) => a.studentId === studentId)
}

export function getHomework(sectionId: string): Homework[] {
  return live()
    .homework.filter((h) => h.sectionId === sectionId)
    .sort((a, b) => b.postedAt.localeCompare(a.postedAt))
}

/** Marks for one exam and subject, for every student in the section, in roll order. */
export function getMarks(examId: string, sectionId: string, subjectId: string): (Mark & { student: Student })[] {
  const roster = getStudentsBySection(sectionId)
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
  const { leaveRequests, exams } = live()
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
    .filter((e) => e.status === 'moderation')
    .map((e) => ({ id: `appr-${e.id}`, kind: 'marks', title: `${e.name}: publish marks`, detail: `${e.sectionIds.length} sections`, requestedBy: 'Exam cell', date: TODAY_ISO, refId: e.id }))
  return [...leaves, ...moderation]
}

// ── Inbox and notifications ───────────────────────────────────────────────────
type RoleKey = 'parent' | 'teacher' | 'principal' | 'staff' | 'admin' | 'accountant'

/** Announcements a role receives, newest first. Parents don't see staff-only notices. */
export function getInbox(role: RoleKey): Announcement[] {
  return live()
    .announcements.filter((a) => role !== 'parent' || a.audience !== 'All staff')
    .sort((a, b) => b.sentAt.localeCompare(a.sentAt))
}

export interface NotificationItem {
  id: string
  kind: 'announcement' | 'approval' | 'payment' | 'task'
  title: string
  /** ISO date-time */
  at: string
  module: ModuleKey
  unread: boolean
  refId: string
}

/** Newest first. The bell shows the first five. */
export function getNotifications(role: RoleKey, userId?: string): NotificationItem[] {
  const { leaveRequests, payments, exams, marks } = live()
  const items: NotificationItem[] = getInbox(role).map((a) => ({
    id: `n-${a.id}`, kind: 'announcement', title: a.title, at: a.sentAt, module: 'com', unread: a.unread, refId: a.id,
  }))

  if (role === 'principal' || role === 'admin') {
    for (const l of leaveRequests.filter((x) => x.status === 'pending')) {
      items.push({ id: `n-${l.id}`, kind: 'approval', title: `${getStaff(l.staffId)?.name} requested ${l.type} leave`, at: `${l.appliedOn}T09:00`, module: 'hr', unread: true, refId: l.id })
    }
  }
  if (role === 'accountant' || role === 'admin') {
    for (const p of payments.filter((x) => x.date === TODAY_ISO)) {
      const s = getStudent(p.studentId)
      items.push({ id: `n-${p.id}`, kind: 'payment', title: `${formatINR(p.amount)} received from ${s ? fullName(s) : p.studentId}`, at: `${p.date}T10:00`, module: 'fin', unread: false, refId: p.id })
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
          items.push({ id: `n-${exam.id}-${subjectId}`, kind: 'task', title: `${exam.name}: ${getSubject(subjectId)?.name} marks pending for ${pending.map(sectionLabel).join(', ')}`, at: `${TODAY_ISO}T08:00`, module: 'aca', unread: true, refId: exam.id })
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

  const students = live()
    .students.filter((s) => allowed(s.id) && (fullName(s).toLowerCase().includes(q) || s.admissionNo.toLowerCase().includes(q)))
    .slice(0, 5)
    .map((s) => ({ id: s.id, kind: 'student' as const, title: fullName(s), subtitle: `${sectionLabel(s.sectionId)} · Roll ${s.rollNo} · ${s.admissionNo}` }))

  const people = staff
    .filter((s) => (!scope?.teachingStaffOnly || s.type === 'teaching') && [s.name, s.employeeId, s.designation].some((v) => v.toLowerCase().includes(q)))
    .slice(0, 5)
    .map((s) => ({ id: s.id, kind: 'staff' as const, title: s.name, subtitle: `${s.designation} · ${s.employeeId}` }))

  const receipts = live()
    .payments.filter((p) => allowed(p.studentId) && p.receiptNo.toLowerCase().includes(q))
    .slice(0, 5)
    .map((p) => {
      const s = getStudent(p.studentId)
      return { id: p.id, kind: 'receipt' as const, title: p.receiptNo, subtitle: `${formatINR(p.amount)} · ${s ? fullName(s) : ''} · ${formatDate(parseISODate(p.date))}` }
    })

  return { students, staff: people, receipts }
}
