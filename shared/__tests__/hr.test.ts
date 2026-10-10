import { describe, expect, it } from 'vitest'
import {
  academicYearStart,
  addDaysIso,
  balanceFrom,
  cancelLeaveProblem,
  carryForwardHalfDays,
  claimExpenseDateProblem,
  claimNumber,
  claimPayoutProblem,
  claimReceiptProblem,
  CLAIM_RECEIPT_MAX_BYTES,
  DEFAULT_LEAVE_TYPES,
  entitlementHalfDays,
  isWorkingDay,
  leaveDays,
  leaveHalfDays,
  leaveRequestProblem,
  mayDecideLeave,
  requestableHalfDays,
  STAFF_LEAVE_MAX_SPAN_DAYS,
  weekdayOfIso,
  workingDaysInMonth,
  type LeaveCalendar,
} from '../hr'

// September 2026: the 10th is a Thursday, the 13th a Sunday, the 14th (Monday) Ganesh Chaturthi; Dussehra 19–24 Oct.
const CALENDAR: LeaveCalendar = {
  workingDays: [1, 2, 3, 4, 5, 6],
  holidays: [
    { date: '2026-09-14', endDate: null },
    { date: '2026-10-19', endDate: '2026-10-24' },
    { date: '2026-12-25', endDate: null },
    { date: '2027-01-26', endDate: null },
  ],
}
const YEAR = { startsOn: '2026-04-01', endsOn: '2027-03-31' }
const [CL, SL, EL, LOP] = DEFAULT_LEAVE_TYPES as [
  (typeof DEFAULT_LEAVE_TYPES)[0],
  (typeof DEFAULT_LEAVE_TYPES)[0],
  (typeof DEFAULT_LEAVE_TYPES)[0],
  (typeof DEFAULT_LEAVE_TYPES)[0],
]

describe('dates', () => {
  it('weekdays without a time zone', () => {
    expect(weekdayOfIso('2026-09-10')).toBe(4)
    expect(weekdayOfIso('2026-09-13')).toBe(0)
    expect(addDaysIso('2026-12-31', 1)).toBe('2027-01-01')
    expect(addDaysIso('2027-03-01', -1)).toBe('2027-02-28')
  })

  it('the academic year runs April to March', () => {
    expect(academicYearStart('2026-04-01')).toBe('2026-04-01')
    expect(academicYearStart('2027-03-31')).toBe('2026-04-01')
    expect(academicYearStart('2027-04-01')).toBe('2027-04-01')
  })
})

describe('counting leave days on the school calendar', () => {
  it('counts working days only: Sundays and holidays are left out', () => {
    // Sat 12, (Sun 13), (Mon 14 Ganesh Chaturthi), Tue 15: two days.
    expect(leaveDays({ from: '2026-09-12', to: '2026-09-15' }, CALENDAR)).toEqual([
      { date: '2026-09-12', halfDays: 2 },
      { date: '2026-09-15', halfDays: 2 },
    ])
    expect(leaveHalfDays({ from: '2026-09-12', to: '2026-09-15' }, CALENDAR)).toBe(4)
  })

  it('leaves out the days of a holiday that runs several days', () => {
    // Sat 17 Oct, (Sun 18), (19–24 Dussehra), (Sun 25), Mon 26.
    expect(leaveHalfDays({ from: '2026-10-17', to: '2026-10-26' }, CALENDAR)).toBe(4)
    expect(leaveHalfDays({ from: '2026-10-19', to: '2026-10-24' }, CALENDAR)).toBe(0)
  })

  it("follows the school's own weekly offs", () => {
    const fiveDay: LeaveCalendar = { ...CALENDAR, workingDays: [1, 2, 3, 4, 5] }
    // Thu 10, Fri 11, (Sat 12 off), (Sun 13), (Mon 14 holiday), Tue 15.
    expect(leaveHalfDays({ from: '2026-09-10', to: '2026-09-15' }, fiveDay)).toBe(6)
    expect(isWorkingDay('2026-09-12', fiveDay)).toBe(false)
    expect(isWorkingDay('2026-09-12', CALENDAR)).toBe(true)
    // Sunday is never a working day, whatever the list says.
    expect(isWorkingDay('2026-09-13', { ...CALENDAR, workingDays: [0, 1, 2, 3, 4, 5, 6] })).toBe(false)
  })

  it('a half day is one half, and nothing on a day off', () => {
    expect(leaveDays({ from: '2026-09-11', to: '2026-09-11', halfDay: true }, CALENDAR)).toEqual([
      { date: '2026-09-11', halfDays: 1 },
    ])
    expect(leaveHalfDays({ from: '2026-09-14', to: '2026-09-14', halfDay: true }, CALENDAR)).toBe(0)
    expect(leaveHalfDays({ from: '2026-09-13', to: '2026-09-13', halfDay: true }, CALENDAR)).toBe(0)
  })

  it('counts across the calendar year end inside one academic year', () => {
    // Thu 24 Dec, (Fri 25 Christmas), Sat 26, (Sun 27), Mon 28 … Thu 31, Fri 1 Jan, Sat 2 Jan.
    expect(leaveHalfDays({ from: '2026-12-24', to: '2027-01-02' }, CALENDAR)).toBe(16)
  })

  it('an impossible range counts nothing', () => {
    expect(leaveDays({ from: '2026-09-15', to: '2026-09-12' }, CALENDAR)).toEqual([])
    expect(leaveDays({ from: '2026-02-30', to: '2026-03-02' }, CALENDAR)).toEqual([])
  })

  it('working days in a month', () => {
    // September 2026: 30 days, 4 Sundays, 1 holiday.
    expect(workingDaysInMonth('2026-09', CALENDAR)).toBe(25)
    // October: 31 days, 4 Sundays, 6 Dussehra days (Mon–Sat).
    expect(workingDaysInMonth('2026-10', CALENDAR)).toBe(21)
  })
})

describe('whether a request can be made', () => {
  const context = { today: '2026-09-10', year: YEAR, calendar: CALENDAR }

  it('accepts an ordinary request', () => {
    expect(leaveRequestProblem({ from: '2026-09-12', to: '2026-09-15' }, context)).toBeNull()
    expect(leaveRequestProblem({ from: '2026-09-11', to: '2026-09-11', halfDay: true }, context)).toBeNull()
  })

  it('refuses bad dates, a half day over a range, and a request with no working day', () => {
    expect(leaveRequestProblem({ from: '2026-09-15', to: '2026-09-12' }, context)).toBe('bad_dates')
    expect(leaveRequestProblem({ from: 'tomorrow', to: '2026-09-12' }, context)).toBe('bad_dates')
    expect(leaveRequestProblem({ from: '2026-09-11', to: '2026-09-12', halfDay: true }, context)).toBe('half_day_range')
    expect(leaveRequestProblem({ from: '2026-09-13', to: '2026-09-14' }, context)).toBe('no_working_days')
  })

  it('leave already taken can be applied for a week later, not more', () => {
    expect(leaveRequestProblem({ from: '2026-09-03', to: '2026-09-03' }, context)).toBeNull()
    expect(leaveRequestProblem({ from: '2026-09-02', to: '2026-09-02' }, context)).toBe('too_early')
  })

  it('refuses a request across 31 March, outside the year, or too long', () => {
    const march = { today: '2027-03-20', year: YEAR, calendar: CALENDAR }
    expect(leaveRequestProblem({ from: '2027-03-30', to: '2027-04-02' }, march)).toBe('spans_years')
    expect(leaveRequestProblem({ from: '2027-03-30', to: '2027-03-31' }, march)).toBeNull()
    expect(leaveRequestProblem({ from: '2027-04-01', to: '2027-04-02' }, march)).toBe('outside_year')
    expect(leaveRequestProblem({ from: '2026-09-12', to: '2026-09-15' }, { ...context, year: null })).toBe(
      'outside_year',
    )
    const end = addDaysIso('2026-09-12', STAFF_LEAVE_MAX_SPAN_DAYS + 1)
    expect(leaveRequestProblem({ from: '2026-09-12', to: end }, context)).toBe('too_long')
  })
})

describe('entitlement', () => {
  it('the whole quota for someone on the staff when the year starts', () => {
    expect(entitlementHalfDays(CL, YEAR, '2019-06-03')).toBe(24)
    expect(entitlementHalfDays(CL, YEAR, '2026-04-01')).toBe(24)
    expect(entitlementHalfDays(EL, YEAR, '2020-01-01')).toBe(30)
  })

  it('pro rata by the months left for someone who joins during the year, rounded down to a half day', () => {
    // April counts as 12 months left, October as 6, March as 1.
    expect(entitlementHalfDays(CL, YEAR, '2026-04-15')).toBe(24)
    expect(entitlementHalfDays(CL, YEAR, '2026-10-05')).toBe(12)
    expect(entitlementHalfDays(SL, YEAR, '2026-10-05')).toBe(10)
    expect(entitlementHalfDays(EL, YEAR, '2026-09-01')).toBe(17) // 30 × 7 / 12 = 17.5 half days → 17
    expect(entitlementHalfDays(CL, YEAR, '2027-03-31')).toBe(2)
  })

  it('nothing for leave without pay, or for someone who joins after the year', () => {
    expect(entitlementHalfDays(LOP, YEAR, '2019-06-03')).toBe(0)
    expect(entitlementHalfDays(CL, YEAR, '2027-04-01')).toBe(0)
  })

  it('carry forward is capped by the type, and never negative', () => {
    expect(carryForwardHalfDays(10, CL)).toBe(0)
    expect(carryForwardHalfDays(10, SL)).toBe(10)
    expect(carryForwardHalfDays(75, SL)).toBe(60)
    expect(carryForwardHalfDays(-4, EL)).toBe(0)
  })
})

describe('the balance', () => {
  it('is what the ledger adds up to', () => {
    const b = balanceFrom('s1', 'CL', { entitled: 24, adjusted: -6, used: 2 }, 3)
    expect(b).toEqual({
      staffId: 's1',
      typeCode: 'CL',
      entitledHalfDays: 24,
      adjustedHalfDays: -6,
      usedHalfDays: 2,
      availableHalfDays: 16,
      pendingHalfDays: 3,
    })
    // Days already asked for are held.
    expect(requestableHalfDays(b)).toBe(13)
  })

  it('can go below zero only through an adjustment, and then nothing more can be asked for', () => {
    const b = balanceFrom('s1', 'SL', { entitled: 20, adjusted: -22, used: 0 }, 0)
    expect(b.availableHalfDays).toBe(-2)
    expect(requestableHalfDays(b)).toBeLessThan(1)
  })
})

describe('who decides and who cancels', () => {
  it('nobody decides their own request', () => {
    expect(mayDecideLeave({ staffId: 'meera' }, { staffId: 'priya' })).toBe(true)
    expect(mayDecideLeave({ staffId: 'meera' }, { staffId: 'meera' })).toBe(false)
    // Someone who decides without a staff record of their own (an office account) has no request to decide.
    expect(mayDecideLeave({ staffId: null }, { staffId: 'priya' })).toBe(true)
  })

  it('the applicant withdraws a pending request at any time', () => {
    const own = { staffId: 'priya', mayDecide: false }
    expect(
      cancelLeaveProblem({ status: 'pending', from: '2026-09-01', staffId: 'priya' }, own, '2026-09-10'),
    ).toBeNull()
  })

  it('an approved request is cancelled by the applicant only before it starts', () => {
    const own = { staffId: 'priya', mayDecide: false }
    const approved = { status: 'approved' as const, staffId: 'priya' }
    expect(cancelLeaveProblem({ ...approved, from: '2026-09-11' }, own, '2026-09-10')).toBeNull()
    expect(cancelLeaveProblem({ ...approved, from: '2026-09-10' }, own, '2026-09-10')).toBe('started')
    expect(cancelLeaveProblem({ ...approved, from: '2026-09-08' }, own, '2026-09-10')).toBe('started')
  })

  it("someone who decides leave cancels another person's, started or not; nobody else does", () => {
    const approved = { status: 'approved' as const, from: '2026-09-08', staffId: 'priya' }
    expect(cancelLeaveProblem(approved, { staffId: 'meera', mayDecide: true }, '2026-09-10')).toBeNull()
    expect(cancelLeaveProblem(approved, { staffId: 'ravi', mayDecide: false }, '2026-09-10')).toBe('not_yours')
    // Their own started leave is not theirs to cancel either.
    expect(
      cancelLeaveProblem({ ...approved, staffId: 'meera' }, { staffId: 'meera', mayDecide: true }, '2026-09-10'),
    ).toBe('started')
  })

  it('a rejected or cancelled request is closed', () => {
    const own = { staffId: 'priya', mayDecide: false }
    for (const status of ['rejected', 'cancelled'] as const) {
      expect(cancelLeaveProblem({ status, from: '2026-09-20', staffId: 'priya' }, own, '2026-09-10')).toBe(
        'already_closed',
      )
    }
  })
})

describe('claims', () => {
  it('numbers them CLM-0001', () => {
    expect(claimNumber(37)).toBe('CLM-0037')
    expect(claimNumber(12345)).toBe('CLM-12345')
  })

  it('only an approved claim gets a payout', () => {
    const body = { method: 'separate' } as const
    expect(claimPayoutProblem({ status: 'approved', submittedOn: '2026-09-01' }, body, '2026-09-10')).toBeNull()
    for (const status of ['submitted', 'rejected', 'paid'] as const) {
      expect(claimPayoutProblem({ status, submittedOn: '2026-09-01' }, body, '2026-09-10')).toBe('not_approved')
    }
  })

  it('a payroll month is this month or later; a separate payment is not dated ahead', () => {
    const approved = { status: 'approved' as const, submittedOn: '2026-09-05' }
    expect(claimPayoutProblem(approved, { method: 'payroll', payrollMonth: '2026-09' }, '2026-09-10')).toBeNull()
    expect(claimPayoutProblem(approved, { method: 'payroll', payrollMonth: '2026-10' }, '2026-09-10')).toBeNull()
    expect(claimPayoutProblem(approved, { method: 'payroll', payrollMonth: '2026-08' }, '2026-09-10')).toBe(
      'month_past',
    )
    expect(claimPayoutProblem(approved, { method: 'separate', paidOn: '2026-09-11' }, '2026-09-10')).toBe('paid_future')
    expect(claimPayoutProblem(approved, { method: 'separate', paidOn: '2026-09-09' }, '2026-09-10')).toBeNull()
    // Never before the claim was made.
    expect(claimPayoutProblem(approved, { method: 'separate', paidOn: '2026-09-05' }, '2026-09-10')).toBeNull()
    expect(claimPayoutProblem(approved, { method: 'separate', paidOn: '2026-09-04' }, '2026-09-10')).toBe(
      'paid_before_claim',
    )
  })

  it('an expense is claimed within a year, and never ahead', () => {
    expect(claimExpenseDateProblem('2026-09-10', '2026-09-10')).toBeNull()
    expect(claimExpenseDateProblem('2026-09-11', '2026-09-10')).toBe('future')
    expect(claimExpenseDateProblem('2025-09-10', '2026-09-10')).toBeNull()
    expect(claimExpenseDateProblem('2025-09-09', '2026-09-10')).toBe('too_old')
  })

  it('a bill is a PDF or a photo of at most 10 MB', () => {
    expect(claimReceiptProblem({ contentType: 'application/pdf', sizeBytes: 1 })).toBeNull()
    expect(claimReceiptProblem({ contentType: 'image/jpeg', sizeBytes: CLAIM_RECEIPT_MAX_BYTES })).toBeNull()
    expect(claimReceiptProblem({ contentType: 'image/png', sizeBytes: CLAIM_RECEIPT_MAX_BYTES + 1 })).not.toBeNull()
    expect(claimReceiptProblem({ contentType: 'application/zip', sizeBytes: 10 })).not.toBeNull()
    expect(claimReceiptProblem({ contentType: 'text/html', sizeBytes: 10 })).not.toBeNull()
    expect(claimReceiptProblem({ contentType: 'application/pdf', sizeBytes: 0 })).not.toBeNull()
  })
})
