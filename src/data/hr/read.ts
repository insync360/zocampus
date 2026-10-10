// How the '@/mock' selectors read Prompt 28's cache in an API session: staff leave requests and balances, leave types,
// the calendar leave is counted on, HR's holiday list, who is away, and claims. Nothing here falls back to the mock:
// the demo school's leave, claims and holidays are seeded on the server, so what hasn't loaded is honestly empty.
import { leaveHalfDays, workingDaysInMonth, type ApiLeaveType, type LeaveCalendar } from '@shared/hr'
import { formatINR, formatINRPaise } from '@/lib/format'
import type { Holiday } from '@/mock/types'
import { useHrCache, type CachedAway, type CachedBalance, type CachedClaim, type CachedLeaveRequest, type HrStaffRef } from '@/store/hrCache'
import { apiIdOf } from '@/data/people/read'

const cache = () => useHrCache.getState()

/** Monday to Saturday: the week until the school's own working days load. */
const DEFAULT_WORKING_DAYS = [1, 2, 3, 4, 5, 6]

export const cachedHrHolidays = (): Holiday[] => cache().holidays ?? []
export const hrHolidaysLoaded = () => cache().holidays !== null
export const cachedLeaveTypes = (): ApiLeaveType[] => cache().context?.types ?? []
export const cachedHrToday = (): string | undefined => cache().context?.today || undefined
export const cachedHrYear = () => cache().context?.year ?? null

/** The calendar a leave request's days are counted on: the school's working weekdays and its holiday list. */
export function hrCalendar(): LeaveCalendar {
  return {
    workingDays: cache().context?.workingDays ?? DEFAULT_WORKING_DAYS,
    holidays: cachedHrHolidays().map((h) => ({ date: h.date, endDate: h.endDate ?? null })),
  }
}

/** Working days a request would take, by the shared rule (weekly offs and holidays left out; a half day is 0.5). */
export function previewLeaveDays(request: { from: string; to: string; halfDay?: boolean }): number {
  return leaveHalfDays(request, hrCalendar()) / 2
}

export const cachedWorkingDays = (month: string): number => workingDaysInMonth(month, hrCalendar())

export const cachedLeaveRequest = (id: string): CachedLeaveRequest | undefined => cache().requests[id]
export const cachedLeaveRequests = (): CachedLeaveRequest[] => Object.values(cache().requests)
export const cachedLeaveRequestsOf = (staffId: string): CachedLeaveRequest[] => cachedLeaveRequests().filter((r) => r.staffId === staffId)
export const cachedBalancesOf = (staffId: string): CachedBalance[] => cache().balances[staffId] ?? []
/**
 * Whether this person's balances have loaded: their own load answered, or the whole school's did and listed them. Until
 * then (and when the load was refused or failed) a balance is unknown, never zero.
 */
export function hrBalancesKnown(staffId: string): boolean {
  const { balancesLoaded, balances } = cache()
  return Boolean(balancesLoaded.staff[staffId]) || (balancesLoaded.all && staffId in balances)
}
export const cachedHrStaff = (staffId: string): HrStaffRef | undefined => cache().staff[staffId]
/** The current staff HR's balances list, in the API's order. */
export const cachedHrStaffList = (): HrStaffRef[] =>
  cache()
    .staffOrder.map((id) => cache().staff[id])
    .filter((s): s is HrStaffRef => Boolean(s))

export const cachedClaims = (): CachedClaim[] => Object.values(cache().claims)
export const cachedClaimsOf = (staffId: string): CachedClaim[] => cachedClaims().filter((c) => c.staffId === staffId)
export const cachedClaim = (id: string): CachedClaim | undefined => cache().claims[id]

export const cachedAway = (): CachedAway[] => cache().away

/** A staff member's API id: from the HR responses, or the people cache. */
export function hrStaffApiId(staffId: string): string | undefined {
  return cache().ids.staff[staffId] ?? apiIdOf(staffId)
}

/** A claim's amount in rupees, with its paise when it has any: ₹1,250 or ₹640.50. */
export function formatClaimAmount(rupees: number): string {
  return Number.isInteger(rupees) ? formatINR(rupees) : formatINRPaise(rupees)
}
