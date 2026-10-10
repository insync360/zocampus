// Staff leave, holidays and reimbursement claims (Prompt 28; PRD HR-1, HR-2). The contract of /api/v1/hr/* and the
// pure rules both sides use: counting a leave request's days on the school's real calendar, the year's entitlement,
// the balance derived from the ledger, who may decide whose request, and a claim's states.
//
// Days are counted in HALF DAYS, as integers (a full day is 2, a half day 1), so no balance is ever a fraction a
// float could get wrong. Money is integer paise.
//
// A balance is never stored. It is the sum of an append-only ledger (leave_balance_entries): the year's grant, a
// carry-forward (posted at the year rollover, Prompt 34), HR's adjustments (with a reason), each approved request's
// debit, and the credit that reverses it when the leave is cancelled or a holiday is declared on one of its days.

// ── Leave types ─────────────────────────────────────────────────────────────────────────────────────────────────────

/** "CL": two to five capitals. The code is the type's identity in the API. */
export const LEAVE_TYPE_CODE = /^[A-Z]{2,5}$/

export interface ApiLeaveType {
  code: string
  name: string
  /** Paid leave keeps the day's pay; unpaid leave (loss of pay) is what payroll deducts. */
  paid: boolean
  /** Half days a year, credited in full on 1 April (pro rata for someone who joins later). Null: no quota. */
  quotaHalfDays: number | null
  /** The most that carries into the next year (0: the balance lapses on 31 March). */
  carryForwardMaxHalfDays: number
  sortOrder: number
}

/**
 * Every school's leave types until it has its own rows: casual and sick leave, earned leave, and leave without pay.
 * The quotas are the mock school's (12, 10 and 15 days).
 */
export const DEFAULT_LEAVE_TYPES: readonly ApiLeaveType[] = [
  { code: 'CL', name: 'Casual leave', paid: true, quotaHalfDays: 24, carryForwardMaxHalfDays: 0, sortOrder: 1 },
  { code: 'SL', name: 'Sick leave', paid: true, quotaHalfDays: 20, carryForwardMaxHalfDays: 60, sortOrder: 2 },
  { code: 'EL', name: 'Earned leave', paid: true, quotaHalfDays: 30, carryForwardMaxHalfDays: 90, sortOrder: 3 },
  {
    code: 'LOP',
    name: 'Leave without pay',
    paid: false,
    quotaHalfDays: null,
    carryForwardMaxHalfDays: 0,
    sortOrder: 9,
  },
]

// ── The school's calendar ───────────────────────────────────────────────────────────────────────────────────────────

export const HOLIDAY_KINDS = ['national', 'state', 'festival', 'school'] as const
export type HolidayKind = (typeof HOLIDAY_KINDS)[number]
export const HOLIDAY_NAME_MAX = 100
/** A holiday (a vacation) runs at most this many days. */
export const HOLIDAY_MAX_SPAN_DAYS = 60

/** One entry of the school's ONE holiday list (the holidays table: HR edits it, attendance and the calendar read it). */
export interface ApiHoliday {
  id: string
  date: string
  /** The last day of a holiday of several days; null for one day. */
  endDate: string | null
  name: string
  kind: HolidayKind
}

export interface HolidayBody {
  date: string
  endDate?: string | null
  name: string
  kind: HolidayKind
}

export interface ApiAcademicYear {
  /** "2026-27" */
  label: string
  startsOn: string
  endsOn: string
}

/** What a leave day count needs: which weekdays the school works, and its holidays. */
export interface LeaveCalendar {
  /** 1 = Monday … 6 = Saturday (the timetable's working days). Sunday is never a working day. */
  workingDays: readonly number[]
  holidays: readonly Pick<ApiHoliday, 'date' | 'endDate'>[]
}

/** GET /hr/holidays */
export interface ApiHolidayList {
  year: ApiAcademicYear
  workingDays: number[]
  holidays: ApiHoliday[]
}

/** POST, PUT and DELETE /hr/holidays: the holiday, and how many approved leave requests were counted again. */
export interface HolidayWriteResult {
  holiday: ApiHoliday
  /** Approved requests whose days changed because of this (their balance was credited or debited to match). */
  recounted: number
  /** Of those, the requests whose balance is now below zero (a working day came back that it couldn't cover). */
  overdrawn: number
}

const DAY_MS = 86_400_000
const ISO = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/
const utc = (iso: string) => Date.parse(`${iso}T00:00:00Z`)

export function isIsoDate(value: string): boolean {
  return ISO.test(value) && new Date(utc(value)).toISOString().slice(0, 10) === value
}

/** The date `days` after (or before) an ISO date. */
export function addDaysIso(iso: string, days: number): string {
  return new Date(utc(iso) + days * DAY_MS).toISOString().slice(0, 10)
}

/** 0 = Sunday … 6 = Saturday, for an ISO date (no time zone involved). */
export function weekdayOfIso(iso: string): number {
  return new Date(utc(iso)).getUTCDay()
}

export function isHoliday(iso: string, holidays: LeaveCalendar['holidays']): boolean {
  return holidays.some((h) => h.date <= iso && iso <= (h.endDate ?? h.date))
}

/** A day the school works: one of its working weekdays, and not a holiday. */
export function isWorkingDay(iso: string, calendar: LeaveCalendar): boolean {
  const day = weekdayOfIso(iso)
  return day !== 0 && calendar.workingDays.includes(day) && !isHoliday(iso, calendar.holidays)
}

/** Working days in a month ("2026-09"). */
export function workingDaysInMonth(month: string, calendar: LeaveCalendar): number {
  let n = 0
  for (let d = `${month}-01`; d.slice(0, 7) === month; d = addDaysIso(d, 1)) if (isWorkingDay(d, calendar)) n++
  return n
}

/** The longest request: a term's worth. Longer leave is applied for in parts. */
export const STAFF_LEAVE_MAX_SPAN_DAYS = 92
/** Leave already taken (a sick day) can be applied for up to this many days later. */
export const STAFF_LEAVE_BACKDATE_DAYS = 7
export const STAFF_LEAVE_REASON_MAX = 500
export const LEAVE_DECISION_NOTE_MAX = 200

export interface LeaveDay {
  date: string
  /** 2: the whole day; 1: half of it. */
  halfDays: 1 | 2
}

/**
 * The days a request takes from the balance: every working day from `from` to `to`, weekly offs and holidays left
 * out. A half day is one day (from = to) and counts 1; on a day off it counts nothing.
 */
export function leaveDays(
  request: { from: string; to: string; halfDay?: boolean },
  calendar: LeaveCalendar,
): LeaveDay[] {
  const days: LeaveDay[] = []
  if (!isIsoDate(request.from) || !isIsoDate(request.to) || request.to < request.from) return days
  const last = request.halfDay ? request.from : request.to
  // Bounded, so a wild range can never spin: the route refuses anything longer anyway.
  for (let d = request.from, i = 0; d <= last && i <= 400; d = addDaysIso(d, 1), i++) {
    if (isWorkingDay(d, calendar)) days.push({ date: d, halfDays: request.halfDay ? 1 : 2 })
  }
  return days
}

export function leaveHalfDays(
  request: { from: string; to: string; halfDay?: boolean },
  calendar: LeaveCalendar,
): number {
  return leaveDays(request, calendar).reduce((sum, d) => sum + d.halfDays, 0)
}

/** Half days as days: 3 → 1.5. */
export const halfDaysToDays = (halfDays: number) => halfDays / 2

/** The academic year (1 April to 31 March) a date falls in, as its first day: "2027-01-15" → "2026-04-01". */
export function academicYearStart(iso: string): string {
  const year = Number(iso.slice(0, 4))
  return `${Number(iso.slice(5, 7)) >= 4 ? year : year - 1}-04-01`
}

export type LeaveRequestProblem =
  'bad_dates' | 'half_day_range' | 'too_long' | 'too_early' | 'spans_years' | 'outside_year' | 'no_working_days'

/**
 * Why a request can't be made, or null. A request stays inside one academic year (each year has its own balance), so
 * leave across 31 March is two requests.
 */
export function leaveRequestProblem(
  request: { from: string; to: string; halfDay?: boolean },
  context: { today: string; year: Pick<ApiAcademicYear, 'startsOn' | 'endsOn'> | null; calendar: LeaveCalendar },
): LeaveRequestProblem | null {
  const { from, to } = request
  if (!isIsoDate(from) || !isIsoDate(to) || to < from) return 'bad_dates'
  if (request.halfDay && from !== to) return 'half_day_range'
  if ((utc(to) - utc(from)) / DAY_MS > STAFF_LEAVE_MAX_SPAN_DAYS) return 'too_long'
  if (from < addDaysIso(context.today, -STAFF_LEAVE_BACKDATE_DAYS)) return 'too_early'
  if (academicYearStart(from) !== academicYearStart(to)) return 'spans_years'
  if (!context.year || from < context.year.startsOn || to > context.year.endsOn) return 'outside_year'
  if (leaveHalfDays(request, context.calendar) === 0) return 'no_working_days'
  return null
}

export const LEAVE_PROBLEM_TEXT: Record<LeaveRequestProblem, string> = {
  bad_dates: 'Choose the first and last day of the leave, in that order.',
  half_day_range: 'A half day is for one day.',
  too_long: `Apply for at most ${STAFF_LEAVE_MAX_SPAN_DAYS} days at a time.`,
  too_early: `Leave can be applied for up to ${STAFF_LEAVE_BACKDATE_DAYS} days after it was taken.`,
  spans_years: 'Leave across 31 March is two requests: one for each academic year.',
  outside_year: 'Those dates are outside the school’s academic years.',
  no_working_days: 'Those dates have no working days: the school is closed.',
}

// ── Entitlement and balance ─────────────────────────────────────────────────────────────────────────────────────────

/**
 * The year's grant for one type: the whole quota for someone on the staff when the year starts; pro rata by the
 * months left (the joining month counts) for someone who joins during it, rounded down to a half day; nothing for a
 * type without a quota or someone who joins after the year.
 */
export function entitlementHalfDays(
  type: Pick<ApiLeaveType, 'quotaHalfDays'>,
  year: Pick<ApiAcademicYear, 'startsOn' | 'endsOn'>,
  joiningDate: string,
): number {
  const quota = type.quotaHalfDays
  if (quota === null || quota <= 0) return 0
  if (joiningDate <= year.startsOn) return quota
  if (joiningDate > year.endsOn) return 0
  const startYear = Number(year.startsOn.slice(0, 4))
  const startMonth = Number(year.startsOn.slice(5, 7))
  const monthsGone = (Number(joiningDate.slice(0, 4)) - startYear) * 12 + (Number(joiningDate.slice(5, 7)) - startMonth)
  const monthsLeft = Math.max(0, Math.min(12, 12 - monthsGone))
  return Math.floor((quota * monthsLeft) / 12)
}

/** What carries into the next year: the closing balance, never negative, up to the type's cap. */
export function carryForwardHalfDays(
  closingHalfDays: number,
  type: Pick<ApiLeaveType, 'carryForwardMaxHalfDays'>,
): number {
  return Math.max(0, Math.min(Math.floor(closingHalfDays), type.carryForwardMaxHalfDays))
}

/**
 * The ledger's entry kinds. A credit is positive, a debit negative:
 *   grant           + the year's quota                      carry_forward   + brought from last year (Prompt 34)
 *   adjustment      ± HR's correction, with a reason        leave           − an approved request's days
 *   leave_reversal  + that request, cancelled               leave_recount   ± its days counted again (a holiday changed)
 */
export const LEAVE_ENTRY_KINDS = [
  'grant',
  'carry_forward',
  'adjustment',
  'leave',
  'leave_reversal',
  'leave_recount',
] as const
export type LeaveEntryKind = (typeof LEAVE_ENTRY_KINDS)[number]

export interface LedgerSums {
  /** grant + carry_forward: what the year gave. */
  entitled: number
  /** HR's adjustments, signed. */
  adjusted: number
  /** Approved leave, net of reversals and recounts, as a positive number. */
  used: number
}

/** One staff member's balance for one type in one year, in half days. */
export interface ApiLeaveBalance {
  staffId: string
  typeCode: string
  /** The year's entitlement: its grant plus anything carried forward. */
  entitledHalfDays: number
  adjustedHalfDays: number
  usedHalfDays: number
  /** entitled + adjusted − used: what approved leave has left. */
  availableHalfDays: number
  /** Days asked for and not decided yet. They are held: a new request can't take them too. */
  pendingHalfDays: number
}

export function balanceFrom(
  staffId: string,
  typeCode: string,
  sums: LedgerSums,
  pendingHalfDays: number,
): ApiLeaveBalance {
  return {
    staffId,
    typeCode,
    entitledHalfDays: sums.entitled,
    adjustedHalfDays: sums.adjusted,
    usedHalfDays: sums.used,
    availableHalfDays: sums.entitled + sums.adjusted - sums.used,
    pendingHalfDays,
  }
}

/** What a new request may still take: the balance less what is already asked for. */
export function requestableHalfDays(balance: Pick<ApiLeaveBalance, 'availableHalfDays' | 'pendingHalfDays'>): number {
  return balance.availableHalfDays - balance.pendingHalfDays
}

// ── Leave requests ──────────────────────────────────────────────────────────────────────────────────────────────────

export const STAFF_LEAVE_STATUSES = ['pending', 'approved', 'rejected', 'cancelled'] as const
export type StaffLeaveStatus = (typeof STAFF_LEAVE_STATUSES)[number]

/** A staff member as HR's responses name them. */
export interface ApiHrStaff {
  id: string
  employeeId: string
  name: string
  designation: string | null
  department: string | null
}

export interface ApiStaffLeaveRequest {
  id: string
  staff: ApiHrStaff
  typeCode: string
  from: string
  to: string
  halfDay: boolean
  /** The working days it takes, in half days: counted when applied, and again when approved or a holiday changes. */
  halfDays: number
  paid: boolean
  reason: string
  status: StaffLeaveStatus
  appliedAt: string
  /** The IST date it was applied on. */
  appliedOn: string
  decidedAt: string | null
  decidedOn: string | null
  decidedBy: { staffId: string | null; name: string } | null
  decisionNote: string | null
  cancelledAt: string | null
  cancelledBy: { name: string } | null
  cancelReason: string | null
}

/** POST /hr/leave/requests: the signed-in staff member applies for their own leave. */
export interface ApplyStaffLeaveBody {
  typeCode: string
  from: string
  to: string
  halfDay?: boolean
  reason: string
}

/** POST /hr/leave/requests/:id/decision */
export interface DecideStaffLeaveBody {
  decision: 'approved' | 'rejected'
  note?: string | null
}

/** POST /hr/leave/requests/:id/cancel */
export interface CancelStaffLeaveBody {
  reason?: string | null
}

/** GET /hr/leave/requests */
export interface StaffLeaveListQuery {
  status?: StaffLeaveStatus
  staffId?: string
  /** Requests overlapping these dates. */
  from?: string
  to?: string
  page?: number
  limit?: number
}

/** What the day counts and balances in a response are measured against. */
export interface ApiLeaveContext {
  year: ApiAcademicYear | null
  /** The school's day: the IST date, or the demo school's fixed day. */
  today: string
  types: ApiLeaveType[]
  calendar: { workingDays: number[]; holidays: ApiHoliday[] }
}

/** GET /hr/leave/me: the signed-in staff member's own leave. */
export interface ApiMyLeave extends ApiLeaveContext {
  staff: ApiHrStaff
  balances: ApiLeaveBalance[]
  requests: ApiStaffLeaveRequest[]
}

/** GET /hr/leave/balances: every current staff member's balances (HR's table). */
export interface ApiLeaveBalances extends ApiLeaveContext {
  staff: ApiHrStaff[]
  balances: ApiLeaveBalance[]
}

/** POST /hr/leave/adjustments: HR corrects a balance (an opening balance, a correction), with a reason. */
export interface LeaveAdjustmentBody {
  staffId: string
  typeCode: string
  /** Signed half days: negative takes days away. Never zero. */
  halfDays: number
  reason: string
}
export const LEAVE_ADJUSTMENT_REASON_MAX = 200
export const LEAVE_ADJUSTMENT_MAX_HALF_DAYS = 730

/** GET /hr/leave/away: who is on approved leave on which days (the Substitutions tab, the who's-away calendar). */
export interface ApiStaffAway {
  staff: ApiHrStaff
  requestId: string
  typeCode: string
  date: string
  halfDays: 1 | 2
}

/** GET /hr/leave/unpaid?month=: approved leave without pay in a month, for payroll's loss of pay. */
export interface ApiUnpaidLeave {
  month: string
  items: { staff: ApiHrStaff; halfDays: number; days: LeaveDay[] }[]
}

/**
 * Who may decide whose request. Deciding is the principal's and the admin's (hr.leave.decide); nobody decides their
 * own, so the principal's request goes to an admin and an admin's to the principal or another admin.
 */
export function mayDecideLeave(decider: { staffId: string | null }, request: { staffId: string }): boolean {
  return decider.staffId !== request.staffId
}

export type CancelLeaveProblem = 'already_closed' | 'started' | 'not_yours'

/**
 * Whether a request can be cancelled. Its own applicant withdraws a pending request at any time, and an approved one
 * until the day before it starts. Once the leave has started only someone who decides leave may cancel it (never
 * their own). A rejected or cancelled request is closed.
 */
export function cancelLeaveProblem(
  request: { status: StaffLeaveStatus; from: string; staffId: string },
  actor: { staffId: string | null; mayDecide: boolean },
  today: string,
): CancelLeaveProblem | null {
  if (request.status === 'rejected' || request.status === 'cancelled') return 'already_closed'
  if (actor.staffId === request.staffId) {
    return request.status === 'pending' || request.from > today ? null : 'started'
  }
  return actor.mayDecide ? null : 'not_yours'
}

// ── Claims ──────────────────────────────────────────────────────────────────────────────────────────────────────────

export const CLAIM_TYPES = ['travel', 'other'] as const
export type ClaimTypeKey = (typeof CLAIM_TYPES)[number]

/**
 * submitted → approved or rejected (the principal or the admin; never their own claim) → paid. An approved claim is
 * paid with a month's salary (payout "payroll": ready for that payroll run, which marks it paid) or separately.
 */
export const CLAIM_STATUSES = ['submitted', 'approved', 'rejected', 'paid'] as const
export type ClaimStatusKey = (typeof CLAIM_STATUSES)[number]
export const CLAIM_PAYOUTS = ['payroll', 'separate'] as const
export type ClaimPayout = (typeof CLAIM_PAYOUTS)[number]

export const CLAIM_DESCRIPTION_MAX = 300
export const CLAIM_NOTE_MAX = 200
export const CLAIM_REFERENCE_MAX = 60
/** ₹10,00,000: more than any one reimbursement; a typing slip above it is refused. */
export const CLAIM_MAX_PAISE = 1_000_000_00
/** An expense can be claimed for this long. */
export const CLAIM_EXPENSE_PAST_DAYS = 365

/** A bill: a PDF or a photo, at most 10 MB (the document store's limit). */
export const CLAIM_RECEIPT_TYPES = ['application/pdf', 'image/jpeg', 'image/png'] as const
export type ClaimReceiptType = (typeof CLAIM_RECEIPT_TYPES)[number]
export const CLAIM_RECEIPT_MAX_BYTES = 10 * 1024 * 1024
export const CLAIM_RECEIPT_NAME_MAX = 120

export interface ClaimReceiptInput {
  /** From POST /hr/claims/receipt-uploads. */
  uploadId: string
  fileName: string
  contentType: ClaimReceiptType
  sizeBytes: number
}

/** POST /hr/claims/receipt-uploads → a signed PUT link for the bill. */
export interface ClaimReceiptTicket {
  uploadId: string
  method: 'PUT'
  url: string
  headers: Record<string, string>
  expiresAt: string
}

/** POST /hr/claims: the signed-in staff member's own claim. */
export interface SubmitClaimBody {
  type: ClaimTypeKey
  amountPaise: number
  /** When the money was spent. */
  expenseDate: string
  description: string
  receipt?: ClaimReceiptInput | null
}

export interface ApiClaim {
  id: string
  /** "CLM-0037": the school's own running number. */
  number: string
  staff: ApiHrStaff
  type: ClaimTypeKey
  amountPaise: number
  expenseDate: string
  description: string
  receipt: { fileName: string; contentType: string; sizeBytes: number } | null
  status: ClaimStatusKey
  submittedAt: string
  submittedOn: string
  decidedOn: string | null
  decidedBy: { staffId: string | null; name: string } | null
  /** The decision's note: why it was rejected. */
  note: string | null
  payout: ClaimPayout | null
  /** "2026-09": the payroll month an approved claim is paid with. */
  payrollMonth: string | null
  paidOn: string | null
  paidReference: string | null
}

/** GET /hr/claims/me */
export interface ApiMyClaims {
  staff: ApiHrStaff
  today: string
  items: ApiClaim[]
}

/** POST /hr/claims/:id/decision */
export interface DecideClaimBody {
  decision: 'approved' | 'rejected'
  note?: string | null
}

/** POST /hr/claims/:id/payout: with a month's salary, or paid separately now. */
export type ClaimPayoutBody =
  { method: 'payroll'; payrollMonth: string } | { method: 'separate'; paidOn?: string; reference?: string | null }

/** GET /hr/claims */
export interface ClaimListQuery {
  status?: ClaimStatusKey
  staffId?: string
  /** Approved claims set to be paid with this payroll month ("2026-09"). */
  payrollMonth?: string
  page?: number
  limit?: number
}

export function claimNumber(n: number): string {
  return `CLM-${String(n).padStart(4, '0')}`
}

export const PAYROLL_MONTH = /^\d{4}-(0[1-9]|1[0-2])$/

export type ClaimPayoutProblem = 'not_approved' | 'month_past' | 'paid_future' | 'paid_before_claim'

/**
 * Whether an approved claim can be given this payout. Only an approved claim that isn't paid yet; a payroll month is
 * this month or a later one (an earlier month's payroll has run); a separate payment is dated today or earlier, and
 * never before the claim was submitted.
 */
export function claimPayoutProblem(
  claim: { status: ClaimStatusKey; submittedOn: string },
  body: ClaimPayoutBody,
  today: string,
): ClaimPayoutProblem | null {
  if (claim.status !== 'approved') return 'not_approved'
  if (body.method === 'payroll') return body.payrollMonth < today.slice(0, 7) ? 'month_past' : null
  const paidOn = body.paidOn ?? today
  if (paidOn > today) return 'paid_future'
  return paidOn < claim.submittedOn ? 'paid_before_claim' : null
}

/** Why an expense date can't be claimed, or null: not ahead of today, and at most CLAIM_EXPENSE_PAST_DAYS back. */
export function claimExpenseDateProblem(expenseDate: string, today: string): 'future' | 'too_old' | null {
  if (expenseDate > today) return 'future'
  return expenseDate < addDaysIso(today, -CLAIM_EXPENSE_PAST_DAYS) ? 'too_old' : null
}

/** Whether a described bill is one the store takes: a PDF, JPEG or PNG of 1 byte to 10 MB. */
export function claimReceiptProblem(file: { contentType: string; sizeBytes: number }): string | null {
  if (!(CLAIM_RECEIPT_TYPES as readonly string[]).includes(file.contentType)) return 'Attach a PDF, JPEG or PNG.'
  if (!Number.isInteger(file.sizeBytes) || file.sizeBytes < 1) return 'That file is empty.'
  if (file.sizeBytes > CLAIM_RECEIPT_MAX_BYTES) return 'The bill is over 10 MB. Attach a smaller file.'
  return null
}

// ── Notification links ──────────────────────────────────────────────────────────────────────────────────────────────

/** Where a request's bell item opens for someone who decides it: the principal's Today, or the console's HR. */
export function leaveQueueLink(role: string): string {
  return role === 'principal' ? '/staff' : '/admin/hr?tab=leave'
}
export function claimQueueLink(role: string): string {
  return role === 'principal' ? '/staff' : '/admin/hr?tab=claims'
}
/** Where a decision's bell item opens for the person who applied. */
export const MY_LEAVE_LINK = '/staff/me?tab=leave'
export const MY_CLAIMS_LINK = '/staff/me?tab=claims'
