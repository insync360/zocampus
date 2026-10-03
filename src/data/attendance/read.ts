// How the '@/mock' register selectors read the attendance cache in an API session (Prompt 13). Each selector asks
// first whether the cache can answer (the day was loaded, or the register was opened here); if it can't, the demo
// school falls back to the mock (screens still on the mock, such as the console's attendance until Prompt 14, keep
// working) and any other school gets the cache's honest "nothing".
import { registerCounts, type MarkStatus } from '@shared/attendance'
import type { AttendanceCorrection, AttendanceRecord } from '@/mock/types'
import { slotKey, useAttendanceCache, type AttendanceCacheState, type CachedRegister, type LeaveNote, type PendingRegister, type RosterStudent } from '@/store/attendanceCache'

const cache = () => useAttendanceCache.getState()

/** A register for Teacher Today's pill and MarkAttendance's header. `pending`: saved on this phone, not yet sent. */
export interface PeriodRegisterView {
  present: number
  total: number
  markedAt?: string
  markedBy?: string
  markedByName?: string
  pending?: boolean
}

export interface RegisterSummaryView {
  date: string
  sectionId: string
  period?: number
  present: number
  late: number
  absent: number
  total: number
  markedAt?: string
  markedBy?: string
  markedByName?: string
}

const dayLoaded = (c: AttendanceCacheState, date: string) => Boolean(c.days[date] || (c.range && c.range.from <= date && date <= c.range.to))

/** Whether the cache knows whether this register was submitted. */
export function registerKnown(sectionId: string, date: string, period?: number): boolean {
  const c = cache()
  const slot = slotKey(sectionId, date, period)
  return dayLoaded(c, date) || c.opened[slot] === 'ready' || Boolean(c.pending[slot])
}

/** Whether the cache knows the register's marks (opened, submitted or corrected here, or waiting on this phone). */
export function marksKnown(sectionId: string, date: string, period?: number): boolean {
  const c = cache()
  const slot = slotKey(sectionId, date, period)
  return Boolean(c.details[slot] || c.pending[slot])
}

function pendingView(p: PendingRegister): PeriodRegisterView {
  const counts = registerCounts(Object.values(p.statuses))
  return { present: counts.present, total: counts.total, markedAt: p.markedAt, markedBy: p.markedBy, pending: true }
}

const registerView = (r: CachedRegister): PeriodRegisterView => ({
  present: r.counts.present,
  total: r.counts.total,
  markedAt: r.markedAt,
  markedBy: r.markedBy,
  markedByName: r.markedByName,
})

export function cachedPeriodRegister(sectionId: string, period: number | undefined, date: string): PeriodRegisterView | undefined {
  const c = cache()
  const slot = slotKey(sectionId, date, period)
  const register = c.registers[slot]
  if (register) return registerView(register)
  const pending = c.pending[slot]
  return pending ? pendingView(pending) : undefined
}

export function cachedPending(sectionId: string, date: string, period?: number): PendingRegister | undefined {
  return cache().pending[slotKey(sectionId, date, period)]
}

/** The register's marks as the app's records, keyed by student id (empty when it wasn't submitted). */
export function cachedRegisterRecords(sectionId: string, date: string, period?: number): Map<string, AttendanceRecord> {
  const c = cache()
  const slot = slotKey(sectionId, date, period)
  const register = c.registers[slot]
  const pending = c.pending[slot]
  const marks: Record<string, MarkStatus> | undefined = register ? c.details[slot]?.marks : (pending?.statuses ?? c.details[slot]?.marks)
  const markedAt = register?.markedAt ?? pending?.markedAt
  const markedBy = register?.markedBy ?? pending?.markedBy
  return new Map(
    Object.entries(marks ?? {}).map(([studentId, status]) => [
      studentId,
      { id: `att-${studentId}-${date}${period ? `-p${period}` : ''}`, studentId, date, status, period, markedAt, markedBy },
    ]),
  )
}

export function cachedCorrections(sectionId: string, date: string, period?: number): AttendanceCorrection[] {
  return cache().details[slotKey(sectionId, date, period)]?.corrections ?? []
}

/** Whether every register from `fromDate` to `toDate` is loaded (history). */
export function rangeLoaded(fromDate: string, toDate: string): boolean {
  const { range } = cache()
  return Boolean(range && range.from <= fromDate && toDate <= range.to)
}

/** Registers in the cache for these sections since `fromDate`, newest first (history rows). */
export function cachedRegisterSummaries(sectionIds: string[], fromDate: string): RegisterSummaryView[] {
  const wanted = new Set(sectionIds)
  return Object.values(cache().registers)
    .filter((r) => r.date >= fromDate && wanted.has(r.sectionId))
    .map((r) => ({
      date: r.date,
      sectionId: r.sectionId,
      period: r.period,
      present: r.counts.present,
      late: r.counts.late,
      absent: r.counts.absent + r.counts.leave,
      total: r.counts.total,
      markedAt: r.markedAt,
      markedBy: r.markedBy,
      markedByName: r.markedByName,
    }))
    .sort((a, b) => b.date.localeCompare(a.date) || a.sectionId.localeCompare(b.sectionId) || (b.period ?? 0) - (a.period ?? 0))
}

/** The roster the API gave for an opened register, or undefined when it wasn't opened here. */
export function cachedRegisterRoster(sectionId: string, date: string, period?: number): RosterStudent[] | undefined {
  return cache().rosters[slotKey(sectionId, date, period)]
}

/** Approved leave the API reported for a student on a date (Prompt 14 fills the API's side). */
export function cachedApprovedLeave(studentId: string, date: string): LeaveNote | undefined {
  return cache().leave[`${studentId}|${date}`]
}
