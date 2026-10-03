// API registers → the app's shapes (Prompt 13). Pure. Ids go through the demo bridge (src/data/people/bridge.ts):
// for the demo school a section, student or staff member keeps the mock's id, so screens and modules still on the mock
// find them; any other school uses the API's ids.
import type { ApiAttendanceActor, ApiOpenRegister, ApiRegister, ApiRegisterSummary } from '@shared/attendance'
import type { AttendanceCorrection } from '@/mock/types'
import type { Bridge } from '@/data/people/bridge'
import { slotKey, type AttendanceCacheState, type CachedRegister, type LeaveNote, type RegisterDetail } from '@/store/attendanceCache'

const staffOf = (actor: ApiAttendanceActor, bridge: Bridge) => (actor.staffId ? bridge.staff(actor.staffId, actor.employeeId ?? '') : undefined)

export function registerFrom(r: ApiRegisterSummary, bridge: Bridge): CachedRegister {
  return {
    apiId: r.id,
    sectionId: bridge.section(r.section),
    date: r.date,
    period: r.period ?? undefined,
    markedAt: r.markedAt,
    markedBy: staffOf(r.markedBy, bridge),
    markedByName: r.markedBy.name,
    counts: r.counts,
    corrections: r.corrections,
  }
}

/** Section app id → API id, for the registers' sections. */
export function sectionIdsOf(registers: { section: ApiRegisterSummary['section'] }[], bridge: Bridge): Record<string, string> {
  return Object.fromEntries(registers.map((r) => [bridge.section(r.section), r.section.id]))
}

/** A register's marks and corrections, with students as app ids (`studentApp`: API id → app id). */
export function detailFrom(r: ApiRegister, bridge: Bridge, studentApp: (apiId: string) => string): RegisterDetail {
  const sectionId = bridge.section(r.section)
  return {
    marks: Object.fromEntries(r.marks.map((m) => [studentApp(m.studentId), m.status])),
    corrections: r.correctionList.map(
      (k): AttendanceCorrection => ({
        id: k.id,
        sectionId,
        date: r.date,
        period: r.period ?? undefined,
        by: staffOf(k.by, bridge) ?? '',
        byName: k.by.name,
        at: k.atTime,
        reason: k.reason,
        changes: k.changes.length,
      }),
    ),
  }
}

/** Everything an opened register adds to the cache. */
export function openFrom(o: ApiOpenRegister, bridge: Bridge, knownStudentApp: Record<string, string>) {
  const studentApp: Record<string, string> = { ...knownStudentApp }
  for (const s of o.roster) studentApp[s.id] = bridge.student(s.id, s.admissionNo)
  const appOf = (apiId: string) => studentApp[apiId] ?? apiId
  const sectionId = bridge.section(o.section)
  const slot = slotKey(sectionId, o.date, o.period)
  const leave: Record<string, LeaveNote> = Object.fromEntries(
    o.leave.map((l) => [`${appOf(l.studentId)}|${o.date}`, { reason: l.reason, ...(l.note ? { note: l.note } : {}) }]),
  )
  const ids: Partial<AttendanceCacheState['ids']> = {
    section: { [sectionId]: o.section.id },
    student: Object.fromEntries(o.roster.map((s) => [appOf(s.id), s.id])),
    studentApp: Object.fromEntries(o.roster.map((s) => [s.id, appOf(s.id)])),
  }
  return {
    slot,
    morningSlot: o.period === null ? null : slotKey(sectionId, o.date, null),
    register: o.register ? registerFrom(o.register, bridge) : null,
    detail: o.register ? detailFrom(o.register, bridge, appOf) : null,
    morning: o.morning ? Object.fromEntries(o.morning.marks.map((m) => [appOf(m.studentId), m.status])) : null,
    leave,
    roster: o.roster.map((s, i) => ({
      id: appOf(s.id),
      admissionNo: s.admissionNo,
      firstName: s.firstName,
      lastName: s.lastName ?? '',
      rollNo: s.rollNo ?? i + 1,
    })),
    ids,
  }
}
