// Prompt 14's API records → the app's shapes. Pure. Ids go through the demo bridge (src/data/people/bridge.ts): for
// the demo school a section, student, guardian or staff member keeps the mock's id, so screens and modules still on
// the mock find them; any other school uses the API's ids.
import type { ApiAttendanceActor, ApiRegisterStudent } from '@shared/attendance'
import type {
  ApiAttendanceOverview,
  ApiCorrectionEntry,
  ApiLeaveRequest,
  ApiSectionMonth,
  ApiStaffDay,
  ApiStudentDay,
} from '@shared/attendance-office'
import type { AttendanceRecord } from '@/mock/types'
import type { Bridge } from '@/data/people/bridge'
import type { RosterStudent } from '@/store/attendanceCache'
import type { CachedCorrection, CachedLeave, CachedOverview, CachedStaffDay } from '@/store/attendanceOfficeCache'

const staffOf = (actor: ApiAttendanceActor, bridge: Bridge) => (actor.staffId ? bridge.staff(actor.staffId, actor.employeeId ?? '') : undefined)
const studentOf = (s: ApiRegisterStudent, bridge: Bridge) => bridge.student(s.id, s.admissionNo)

/** A student's day as the app's attendance record (the latest register that day). */
export function dayFrom(studentId: string, d: Pick<ApiStudentDay, 'date' | 'period' | 'status'> & Partial<ApiStudentDay>, bridge: Bridge): AttendanceRecord {
  return {
    id: `day-${studentId}-${d.date}`,
    studentId,
    date: d.date,
    status: d.status,
    ...(d.period ? { period: d.period } : {}),
    ...(d.markedAt ? { markedAt: d.markedAt } : {}),
    ...(d.markedBy ? { markedBy: staffOf(d.markedBy, bridge) } : {}),
  }
}

export function leaveFrom(l: ApiLeaveRequest, bridge: Bridge): CachedLeave {
  const studentId = studentOf(l.student, bridge)
  const appliedBy = l.appliedBy.guardianId ? bridge.guardian({ id: l.appliedBy.guardianId, name: l.appliedBy.name, phone: '' }, studentId) : ''
  return {
    id: l.id,
    apiId: l.id,
    studentId,
    from: l.from,
    to: l.to,
    reason: l.reason,
    ...(l.note ? { note: l.note } : {}),
    status: l.status === 'declined' ? 'rejected' : l.status,
    appliedOn: l.appliedOn,
    appliedBy,
    appliedByName: l.appliedBy.name,
    ...(l.decidedBy ? { decidedByName: l.decidedBy.name } : {}),
  }
}

/** The monthly register: its roster (roll order) and every day, with the student ids the app uses. */
export function monthFrom(m: ApiSectionMonth, bridge: Bridge) {
  const appOf = new Map(m.roster.map((s) => [s.id, studentOf(s, bridge)]))
  const roster: RosterStudent[] = m.roster.map((s, i) => ({
    id: appOf.get(s.id)!,
    admissionNo: s.admissionNo,
    firstName: s.firstName,
    lastName: s.lastName ?? '',
    rollNo: s.rollNo ?? i + 1,
  }))
  const days = m.days.flatMap((d) => {
    const studentId = appOf.get(d.studentId)
    return studentId ? [dayFrom(studentId, d, bridge)] : []
  })
  return {
    sectionId: bridge.section(m.section),
    roster,
    days,
    leave: m.leave.map((l) => leaveFrom(l, bridge)),
    studentIds: Object.fromEntries(m.roster.map((s) => [appOf.get(s.id)!, s.id])),
  }
}

export function overviewFrom(o: ApiAttendanceOverview, bridge: Bridge): { overview: CachedOverview; sectionIds: Record<string, string>; studentIds: Record<string, string> } {
  const sectionIds: Record<string, string> = {}
  const sections = o.sections.map((d) => {
    const sectionId = bridge.section(d.section)
    sectionIds[sectionId] = d.section.id
    const teacherId = d.classTeacher ? staffOf(d.classTeacher, bridge) : undefined
    return {
      sectionId,
      label: d.section.label,
      className: d.section.className,
      sectionName: d.section.sectionName,
      classTeacher: d.classTeacher?.name ?? '',
      ...(teacherId ? { classTeacherId: teacherId } : {}),
      enrolled: d.enrolled,
      ...(d.lastHeadcountTotal ? { lastTotal: d.lastHeadcountTotal } : {}),
      ...(d.morning
        ? { morning: { present: d.morning.counts.present, total: d.morning.counts.total, markedAt: d.morning.markedAt, markedBy: d.morning.markedBy.name } }
        : {}),
      ...(d.headcount
        ? { headcount: { present: d.headcount.present, total: d.headcount.total, markedAt: d.headcount.markedAt, markedBy: d.headcount.recordedBy.name } }
        : {}),
    }
  })
  const bySection = new Map(o.sections.map((d) => [d.section.id, d.section]))
  const studentIds: Record<string, string> = {}
  const absentees = o.absentees.map((a) => {
    const studentId = studentOf(a.student, bridge)
    studentIds[studentId] = a.student.id
    const section = bySection.get(a.sectionId)
    return {
      studentId,
      sectionId: section ? bridge.section(section) : a.sectionId,
      ...(a.period ? { period: a.period } : {}),
      firstName: a.student.firstName,
      lastName: a.student.lastName ?? '',
      rollNo: a.student.rollNo ?? 0,
    }
  })
  return { overview: { date: o.date, sections, absentees }, sectionIds, studentIds }
}

/** A correction as one row per student it changed, newest first as listed. */
export function correctionRowsFrom(k: ApiCorrectionEntry, bridge: Bridge): CachedCorrection[] {
  const students = new Map(k.students.map((s) => [s.id, s]))
  const sectionId = bridge.section(k.section)
  return k.changes.map((ch) => {
    const s = students.get(ch.studentId)
    return {
      id: `${k.id}-${ch.studentId}`,
      date: k.date,
      sectionId,
      ...(k.period ? { period: k.period } : {}),
      studentId: s ? studentOf(s, bridge) : ch.studentId,
      studentName: s ? [s.firstName, s.lastName].filter(Boolean).join(' ') : '',
      from: ch.from ?? ch.to,
      to: ch.to,
      reason: k.reason,
      by: k.by.name,
      at: k.atTime,
    }
  })
}

export function staffDayFrom(d: ApiStaffDay, bridge: Bridge): CachedStaffDay {
  const staffId = bridge.staff(d.staffId, d.employeeId)
  const base = {
    staffId,
    date: d.date,
    status: d.status,
    ...(d.checkIn ? { checkIn: d.checkIn } : {}),
    ...(d.checkOut ? { checkOut: d.checkOut } : {}),
    source: d.source,
  }
  if (d.source !== 'manual') return base
  return { ...base, manual: { ...base, reason: d.reason ?? '', by: d.recordedByName ?? '', at: d.recordedAtTime } }
}
