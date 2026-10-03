// The client cache for Prompt 14's attendance from the API (docs/backend/ui-migration-pattern.md): students' days (the
// daily view), monthly registers' rosters, student leave, the console's Today, the corrections audit and staff days.
// Loaders (src/data/attendance/office-loaders.ts) write here; the '@/mock' selectors (getDailyAttendance,
// getStudentLeaves, getSchoolRegisters, getStaffToday …) read it in a real (API) session. A dev-switcher session never
// touches it. Ids are the app's ids (the mock's keys for the demo school, src/data/people/bridge.ts; the API's UUIDs
// otherwise), with maps back to the API's ids for calls.
import { create } from 'zustand'
import type { AttendanceRecord, StaffAttendance, StaffAttendanceEntry, StudentLeaveRequest } from '@/mock/types'
import type { RosterStudent } from './attendanceCache'

/** A leave request in the app's shape, plus what the API adds. */
export interface CachedLeave extends StudentLeaveRequest {
  apiId: string
  /** The student's section (app id), for the teacher's list. */
  sectionId?: string
  /** The applicant's name as recorded (the guardian may not be among the caller's people). */
  appliedByName: string
  decidedByName?: string
}

/** One section on the console's Today. */
export interface OverviewSection {
  sectionId: string
  label: string
  className: string
  sectionName: string
  classTeacher: string
  classTeacherId?: string
  /** Students on School OS in the section that day (0: a section on paper, which takes a head count). */
  enrolled: number
  morning?: { present: number; total: number; markedAt: string; markedBy: string }
  /** A section on paper: its class size at its latest head count (the next count's default). */
  lastTotal?: number
  headcount?: { present: number; total: number; markedAt: string; markedBy: string }
}

export interface OverviewAbsentee {
  studentId: string
  sectionId: string
  period?: number
  firstName: string
  lastName: string
  rollNo: number
}

export interface CachedOverview {
  date: string
  sections: OverviewSection[]
  absentees: OverviewAbsentee[]
}

/** A correction as the console's audit lists it: one row per student changed. */
export interface CachedCorrection {
  id: string
  date: string
  sectionId: string
  period?: number
  studentId: string
  studentName: string
  from: StudentDayStatus
  to: StudentDayStatus
  reason: string
  by: string
  at: string
}
type StudentDayStatus = 'present' | 'absent' | 'late' | 'halfday' | 'leave'

/** A staff day with where it came from; a manual entry also carries the entry. */
export type CachedStaffDay = StaffAttendance & { manual?: StaffAttendanceEntry }

export interface AttendanceOfficeCacheState {
  /** Bumped by reset(): a load that started before a sign-out or role switch must not write into the new session. */
  generation: number
  /** Student app id → date → the day (latest register). */
  days: Record<string, Record<string, AttendanceRecord>>
  /** Student app id → the dates loaded for them (inclusive ranges). */
  dayRanges: Record<string, { from: string; to: string }[]>
  /** "<section app id>|<month>" → the monthly register's roster. */
  monthRosters: Record<string, RosterStudent[]>
  /** Leave request API id → request. */
  leave: Record<string, CachedLeave>
  /** Students whose requests are all loaded (`'*'`: everyone in the caller's scope). */
  leaveLoaded: Record<string, true>
  /** The console's Today, per date; null when the caller may not read it. */
  overview: Record<string, CachedOverview | null>
  corrections: { from: string; to: string; rows: CachedCorrection[] } | null
  /** "<staff app id>|<date>" → the day. */
  staffDays: Record<string, CachedStaffDay>
  /** Dates loaded for the whole staff, and per person (inclusive ranges). */
  staffDaysLoaded: { all: { from: string; to: string }[]; staff: Record<string, { from: string; to: string }[]> }
  ids: {
    section: Record<string, string>
    student: Record<string, string>
    staff: Record<string, string>
  }
  ingestDays: (studentId: string, range: { from: string; to: string }, days: AttendanceRecord[]) => void
  ingestMonth: (key: string, roster: RosterStudent[], range: { from: string; to: string }, days: AttendanceRecord[]) => void
  ingestLeave: (leave: CachedLeave[], loaded?: string[]) => void
  ingestOverview: (date: string, overview: CachedOverview | null) => void
  ingestCorrections: (from: string, to: string, rows: CachedCorrection[]) => void
  ingestStaffDays: (days: CachedStaffDay[], loaded: { from: string; to: string; staffId?: string }) => void
  mapIds: (ids: Partial<AttendanceOfficeCacheState['ids']>) => void
  reset: () => void
}

const empty = () => ({
  days: {},
  dayRanges: {},
  monthRosters: {},
  leave: {},
  leaveLoaded: {},
  overview: {},
  corrections: null,
  staffDays: {},
  staffDaysLoaded: { all: [], staff: {} },
  ids: { section: {}, student: {}, staff: {} },
})

const addRange = (ranges: { from: string; to: string }[] | undefined, range: { from: string; to: string }) => [...(ranges ?? []), range]

/** Whether a date falls in any of the ranges. */
export const inRanges = (ranges: { from: string; to: string }[] | undefined, date: string) =>
  (ranges ?? []).some((r) => r.from <= date && date <= r.to)

export const staffDayKey = (staffId: string, date: string) => `${staffId}|${date}`

export const useAttendanceOfficeCache = create<AttendanceOfficeCacheState>()((set) => ({
  generation: 0,
  ...empty(),
  ingestDays: (studentId, range, list) =>
    set((s) => {
      // The range is loaded whole: days no longer on the server drop out.
      const kept = Object.fromEntries(Object.entries(s.days[studentId] ?? {}).filter(([date]) => date < range.from || date > range.to))
      for (const d of list) kept[d.date] = d
      return { days: { ...s.days, [studentId]: kept }, dayRanges: { ...s.dayRanges, [studentId]: addRange(s.dayRanges[studentId], range) } }
    }),
  ingestMonth: (key, roster, range, list) =>
    set((s) => {
      const days = { ...s.days }
      const dayRanges = { ...s.dayRanges }
      const byStudent = new Map<string, AttendanceRecord[]>()
      for (const d of list) byStudent.set(d.studentId, [...(byStudent.get(d.studentId) ?? []), d])
      for (const student of roster) {
        const kept = Object.fromEntries(Object.entries(days[student.id] ?? {}).filter(([date]) => date < range.from || date > range.to))
        for (const d of byStudent.get(student.id) ?? []) kept[d.date] = d
        days[student.id] = kept
        dayRanges[student.id] = addRange(dayRanges[student.id], range)
      }
      return { days, dayRanges, monthRosters: { ...s.monthRosters, [key]: roster } }
    }),
  ingestLeave: (list, loaded) =>
    set((s) => {
      const leave = { ...s.leave }
      // A student whose requests were loaded whole: requests no longer listed drop out.
      for (const studentId of loaded ?? []) {
        if (studentId === '*') {
          for (const id of Object.keys(leave)) delete leave[id]
        } else for (const [id, l] of Object.entries(leave)) if (l.studentId === studentId) delete leave[id]
      }
      for (const l of list) leave[l.apiId] = l
      const leaveLoaded = { ...s.leaveLoaded }
      for (const id of loaded ?? []) leaveLoaded[id] = true
      return { leave, leaveLoaded }
    }),
  ingestOverview: (date, overview) => set((s) => ({ overview: { ...s.overview, [date]: overview } })),
  ingestCorrections: (from, to, rows) => set({ corrections: { from, to, rows } }),
  ingestStaffDays: (list, loaded) =>
    set((s) => {
      const range = { from: loaded.from, to: loaded.to }
      const staffDays = Object.fromEntries(
        Object.entries(s.staffDays).filter(([, d]) => {
          const inside = d.date >= range.from && d.date <= range.to
          return !(inside && (!loaded.staffId || d.staffId === loaded.staffId))
        }),
      )
      for (const d of list) staffDays[staffDayKey(d.staffId, d.date)] = d
      const staffDaysLoaded = loaded.staffId
        ? { ...s.staffDaysLoaded, staff: { ...s.staffDaysLoaded.staff, [loaded.staffId]: addRange(s.staffDaysLoaded.staff[loaded.staffId], range) } }
        : { ...s.staffDaysLoaded, all: addRange(s.staffDaysLoaded.all, range) }
      return { staffDays, staffDaysLoaded }
    }),
  mapIds: (ids) =>
    set((s) => ({
      ids: {
        section: { ...s.ids.section, ...ids.section },
        student: { ...s.ids.student, ...ids.student },
        staff: { ...s.ids.staff, ...ids.staff },
      },
    })),
  reset: () => set((s) => ({ generation: s.generation + 1, ...empty() })),
}))
