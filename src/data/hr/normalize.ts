// Prompt 28's API records → the app's shapes (src/mock/types.ts). Pure. Staff ids go through the demo bridge
// (src/data/people/bridge.ts): for the demo school a staff member keeps the mock's id, so screens and modules still on
// the mock find them; any other school uses the API's ids. Half days become days (÷ 2) and paise become rupees.
import {
  halfDaysToDays,
  type ApiClaim,
  type ApiHoliday,
  type ApiHrStaff,
  type ApiLeaveBalance,
  type ApiLeaveType,
  type ApiStaffAway,
  type ApiStaffLeaveRequest,
} from '@shared/hr'
import type { ClaimType, Holiday, LeavePolicy, LeaveType } from '@/mock/types'
import type { Bridge } from '@/data/people/bridge'
import type { CachedAway, CachedBalance, CachedClaim, CachedLeaveRequest, HrStaffRef } from '@/store/hrCache'

export const staffIdOf = (s: Pick<ApiHrStaff, 'id' | 'employeeId'>, bridge: Bridge) => bridge.staff(s.id, s.employeeId)

export function staffRefFrom(s: ApiHrStaff, bridge: Bridge): HrStaffRef {
  return { id: staffIdOf(s, bridge), employeeId: s.employeeId, name: s.name, designation: s.designation ?? '', department: s.department ?? '' }
}

/** Refs and the app id → API id map for a list of staff. */
export function staffRefsFrom(list: readonly ApiHrStaff[], bridge: Bridge): { refs: HrStaffRef[]; apiIds: Record<string, string> } {
  const refs = list.map((s) => staffRefFrom(s, bridge))
  return { refs, apiIds: Object.fromEntries(list.map((s, i) => [refs[i]!.id, s.id])) }
}

export function leaveRequestFrom(r: ApiStaffLeaveRequest, bridge: Bridge): CachedLeaveRequest {
  return {
    id: r.id,
    staffId: staffIdOf(r.staff, bridge),
    // The API's codes are the school's own; the defaults are the app's four.
    type: r.typeCode as LeaveType,
    from: r.from,
    to: r.to,
    reason: r.reason,
    status: r.status,
    appliedOn: r.appliedOn,
    ...(r.halfDay ? { halfDay: true } : {}),
    days: halfDaysToDays(r.halfDays),
    paid: r.paid,
    ...(r.decisionNote ? { decisionNote: r.decisionNote } : {}),
    ...(r.decidedOn ? { decidedOn: r.decidedOn } : {}),
    ...(r.decidedBy?.name ? { decidedByName: r.decidedBy.name } : {}),
    ...(r.cancelReason ? { cancelReason: r.cancelReason } : {}),
  }
}

/** Balances by staff app id, in days. Types without a quota (leave without pay) have no balance. */
export function balancesFrom(list: readonly ApiLeaveBalance[], appIdOf: (apiStaffId: string) => string): Record<string, CachedBalance[]> {
  const out: Record<string, CachedBalance[]> = {}
  for (const b of list) {
    const staffId = appIdOf(b.staffId)
    ;(out[staffId] ??= []).push({
      type: b.typeCode,
      entitled: halfDaysToDays(b.entitledHalfDays),
      left: halfDaysToDays(b.availableHalfDays),
      pending: halfDaysToDays(b.pendingHalfDays),
    })
  }
  return out
}

const HOLIDAY_KIND = { national: 'National', state: 'State', festival: 'Festival', school: 'School' } as const
export const HOLIDAY_KIND_KEY = { National: 'national', State: 'state', Festival: 'festival', School: 'school' } as const

export function holidayFrom(h: ApiHoliday): Holiday {
  return { id: h.id, date: h.date, ...(h.endDate && h.endDate !== h.date ? { endDate: h.endDate } : {}), name: h.name, kind: HOLIDAY_KIND[h.kind] }
}

const CLAIM_TYPE: Record<ApiClaim['type'], ClaimType> = { travel: 'Travel', other: 'Other' }
export const CLAIM_TYPE_KEY: Record<ClaimType, ApiClaim['type']> = { Travel: 'travel', Other: 'other' }

export function claimFrom(c: ApiClaim, bridge: Bridge): CachedClaim {
  return {
    id: c.number,
    apiId: c.id,
    staffId: staffIdOf(c.staff, bridge),
    type: CLAIM_TYPE[c.type],
    amount: c.amountPaise / 100,
    amountPaise: c.amountPaise,
    date: c.expenseDate,
    description: c.description,
    ...(c.receipt ? { receiptName: c.receipt.fileName } : {}),
    hasReceipt: Boolean(c.receipt),
    status: c.status,
    submittedOn: c.submittedOn,
    ...(c.note ? { note: c.note } : {}),
    ...(c.payout ? { payout: c.payout } : {}),
    ...(c.payrollMonth ? { payrollMonth: c.payrollMonth } : {}),
    ...(c.paidOn ? { paidOn: c.paidOn } : {}),
    ...(c.decidedBy?.name ? { decidedByName: c.decidedBy.name } : {}),
  }
}

export function awayFrom(a: ApiStaffAway, bridge: Bridge): CachedAway {
  return { staffId: staffIdOf(a.staff, bridge), requestId: a.requestId, type: a.typeCode, date: a.date, halfDay: a.halfDays === 1 }
}

const daysText = (halfDays: number) => {
  const days = halfDaysToDays(halfDays)
  return `${days} ${days === 1 ? 'day' : 'days'}`
}

/** A leave type as a row of HR's policy table (the console, English). */
export function policyFrom(t: ApiLeaveType): LeavePolicy {
  const quota = t.quotaHalfDays
  return {
    code: t.code,
    name: t.name,
    quota: quota === null ? null : halfDaysToDays(quota),
    accrual: quota === null ? (t.paid ? '—' : 'When other leave is used up') : 'Credited in full on 1 April (pro rata for new joiners)',
    carryForward: quota === null ? '—' : t.carryForwardMaxHalfDays > 0 ? `Up to ${daysText(t.carryForwardMaxHalfDays)}` : 'Lapses on 31 March',
    encashment: '—',
  }
}
