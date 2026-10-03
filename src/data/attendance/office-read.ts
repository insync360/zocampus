// How the '@/mock' selectors read Prompt 14's cache in an API session: students' days (the daily view), leave, the
// console's Today, the corrections audit and staff days. Each reader says whether the cache can answer; if it can't,
// the selector decides (the demo school may fall back to the mock for days and staff check-ins not loaded; any other
// school gets the cache's honest nothing). Student leave never falls back: the demo's leave is on the server now.
import type { AttendanceRecord } from '@/mock/types'
import {
  inRanges,
  staffDayKey,
  useAttendanceOfficeCache,
  type CachedCorrection,
  type CachedLeave,
  type CachedOverview,
  type CachedStaffDay,
} from '@/store/attendanceOfficeCache'

const cache = () => useAttendanceOfficeCache.getState()

/** Whether any of the student's days were loaded (the calendar, the monthly register, a teacher's class). */
export const daysKnown = (studentId: string) => Boolean(cache().dayRanges[studentId]?.length)

/** The student's day (latest register) on a date, from the cache. */
export const cachedDailyRecord = (studentId: string, date: string): AttendanceRecord | undefined => cache().days[studentId]?.[date]

/** The student's days whose date starts with `month` ("2026-09", or "" for all), oldest first. */
export function cachedDailyAttendance(studentId: string, month: string): AttendanceRecord[] {
  return Object.values(cache().days[studentId] ?? {})
    .filter((r) => r.date.startsWith(month))
    .sort((a, b) => a.date.localeCompare(b.date))
}

/** A student's leave requests the cache holds (all of them once their list was loaded). */
export const cachedLeaveOf = (studentId: string): CachedLeave[] => Object.values(cache().leave).filter((l) => l.studentId === studentId)

export const cachedLeave = (id: string): CachedLeave | undefined => cache().leave[id]

/** The console's Today for a date: undefined before it loads, null when the caller may not read it. */
export const cachedOverview = (date: string): CachedOverview | null | undefined => cache().overview[date]

export const cachedCorrections = (): CachedCorrection[] | undefined => cache().corrections?.rows

/** Whether the cache knows a staff member's day: the whole staff's day was loaded, or theirs. */
export function staffDayKnown(staffId: string, date: string): boolean {
  const { staffDaysLoaded } = cache()
  return inRanges(staffDaysLoaded.all, date) || inRanges(staffDaysLoaded.staff[staffId], date)
}

export const cachedStaffDay = (staffId: string, date: string): CachedStaffDay | undefined => cache().staffDays[staffDayKey(staffId, date)]

/** Whether any of a staff member's days were loaded (their own history, the profile's attendance). */
export const staffDaysKnown = (staffId: string) => Boolean(cache().staffDaysLoaded.staff[staffId]?.length)

/** A staff member's days in the cache, month = "2026-09" or "" for all, oldest first. */
export function cachedStaffDays(staffId: string, month: string): CachedStaffDay[] {
  return Object.values(cache().staffDays)
    .filter((d) => d.staffId === staffId && d.date.startsWith(month))
    .sort((a, b) => a.date.localeCompare(b.date))
}

/** The monthly register's roster, if it was loaded. */
export const cachedMonthRoster = (sectionId: string, month: string) => cache().monthRosters[`${sectionId}|${month}`]
