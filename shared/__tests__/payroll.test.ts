import { describe, expect, it } from 'vitest'
import type { LeaveCalendar } from '../hr'
import {
  addMonths,
  canMoveRun,
  componentsProblem,
  computePayslip,
  daysInMonth,
  DEFAULT_SALARY_TEMPLATES,
  fixedEarningsAt,
  fullEarnings,
  lopTrueUpPaise,
  monthEnd,
  monthLop,
  percentOf,
  prorate,
  resolveStructure,
  roundToRupee,
  rowColumns,
  structureDeductions,
  trueUpLabel,
  type PayLine,
  type PayslipInput,
  type SalaryComponent,
} from '../payroll'

const rs = (rupees: number) => rupees * 100
const TGT = DEFAULT_SALARY_TEMPLATES.find((t) => t.key === 'tgt')!.components

/** Priya: TGT on a basic of ₹52,000, TDS ₹2,000 a month. */
const priya = (overrides: Partial<PayslipInput> = {}): PayslipInput => ({
  monthDays: 30,
  notEmployedHalfDays: 0,
  lopHalfDays: 0,
  basicPaise: rs(52_000),
  components: TGT,
  tdsMonthlyPaise: rs(2_000),
  claims: [],
  adjustments: [],
  loans: [],
  trueUps: [],
  ...overrides,
})

const amounts = (lines: readonly PayLine[], kind: PayLine['kind']) =>
  Object.fromEntries(lines.filter((l) => l.kind === kind).map((l) => [l.code, l.amountPaise]))

describe('months', () => {
  it('counts calendar days, leap years included', () => {
    expect(daysInMonth('2026-09')).toBe(30)
    expect(daysInMonth('2026-10')).toBe(31)
    expect(daysInMonth('2027-02')).toBe(28)
    expect(daysInMonth('2028-02')).toBe(29)
    expect(monthEnd('2026-09')).toBe('2026-09-30')
  })

  it('adds months across a year end', () => {
    expect(addMonths('2026-12', 1)).toBe('2027-01')
    expect(addMonths('2026-09', 1)).toBe('2026-10')
    expect(addMonths('2027-01', -1)).toBe('2026-12')
    expect(addMonths('2026-09', -3)).toBe('2026-06')
    expect(addMonths('2026-03', 0)).toBe('2026-03')
  })
})

describe('rounding', () => {
  it('rounds to the nearest rupee, halves up, in whole paise', () => {
    expect(roundToRupee(149, 1)).toBe(100)
    expect(roundToRupee(150, 1)).toBe(200)
    expect(roundToRupee(49, 1)).toBe(0)
    expect(roundToRupee(50, 1)).toBe(100)
    // ₹52,000 × 29 ÷ 30 = ₹50,266.67
    expect(roundToRupee(rs(52_000) * 29, 30)).toBe(rs(50_267))
    // ₹100.50 exactly: a half goes up.
    expect(roundToRupee(20_100, 2)).toBe(10_100)
  })

  it('refuses anything but whole, non-negative paise', () => {
    expect(() => roundToRupee(1.5, 1)).toThrow(RangeError)
    expect(() => roundToRupee(-100, 1)).toThrow(RangeError)
    expect(() => roundToRupee(100, 0)).toThrow(RangeError)
    expect(() => roundToRupee(Number.MAX_SAFE_INTEGER, 1)).toThrow(RangeError)
  })

  it('takes a percentage of basic to the rupee', () => {
    expect(percentOf(rs(52_000), 4000)).toBe(rs(20_800))
    expect(percentOf(rs(52_000), 1200)).toBe(rs(6_240))
    // 12% of ₹50,267 = ₹6,032.04
    expect(percentOf(rs(50_267), 1200)).toBe(rs(6_032))
    // 10% of ₹19,005 = ₹1,900.50: halves up.
    expect(percentOf(rs(19_005), 1000)).toBe(rs(1_901))
  })

  it('pays a full month exactly as written and rounds a part month', () => {
    expect(prorate(5_200_050, 60, 60)).toBe(5_200_050)
    expect(prorate(rs(52_000), 58, 60)).toBe(rs(50_267))
    expect(prorate(rs(52_000), 59, 60)).toBe(rs(51_133))
    expect(prorate(rs(52_000), 0, 60)).toBe(0)
    expect(prorate(rs(52_000), -4, 60)).toBe(0)
    expect(prorate(rs(52_000), 70, 60)).toBe(rs(52_000))
    expect(() => prorate(rs(52_000), 1.5, 60)).toThrow(RangeError)
  })
})

describe('a salary structure', () => {
  it('TGT on ₹52,000 is Priya’s pay: gross ₹79,600, deductions ₹4,000, net ₹75,600', () => {
    const resolved = resolveStructure(rs(52_000), rs(2_000), TGT)
    expect(resolved.earnings).toEqual([
      { code: 'basic', name: 'Basic', amountPaise: rs(52_000) },
      { code: 'hra', name: 'HRA', amountPaise: rs(20_800) },
      { code: 'da', name: 'DA', amountPaise: rs(5_200) },
      { code: 'ta', name: 'Transport allowance', amountPaise: rs(1_600) },
    ])
    expect(resolved.deductions).toEqual([
      { code: 'pf', name: 'Provident fund', amountPaise: rs(1_800) },
      { code: 'pt', name: 'Professional tax', amountPaise: rs(200) },
      { code: 'tds', name: 'TDS', amountPaise: rs(2_000) },
    ])
    expect(resolved).toMatchObject({ grossPaise: rs(79_600), deductionsPaise: rs(4_000), netPaise: rs(75_600) })
  })

  it('variable and claim-based components are not part of the monthly pay', () => {
    expect(fullEarnings(rs(52_000), TGT).map((e) => e.code)).toEqual(['basic', 'hra', 'da', 'ta'])
  })

  it('PF is 12% of the basic paid, up to its cap; PT only from its threshold', () => {
    // A basic of ₹12,000: 12% is ₹1,440, under the cap. Gross ₹19,600: below the PT threshold.
    expect(structureDeductions(rs(12_000), rs(19_600), TGT, 0)).toEqual([
      { code: 'pf', label: 'Provident fund', amountPaise: rs(1_440) },
    ])
    // Exactly at the threshold PT applies; a rupee under it does not.
    expect(structureDeductions(rs(15_600), rs(25_000), TGT, 0).map((d) => d.code)).toEqual(['pf', 'pt'])
    expect(structureDeductions(rs(15_600), rs(24_999), TGT, 0).map((d) => d.code)).toEqual(['pf'])
    // Exactly at the cap: 12% of ₹15,000 is ₹1,800.
    expect(structureDeductions(rs(15_000), rs(30_000), TGT, 0)[0]).toMatchObject({ amountPaise: rs(1_800) })
    expect(structureDeductions(rs(15_100), rs(30_000), TGT, 0)[0]).toMatchObject({ amountPaise: rs(1_800) })
  })

  it('nothing is deducted from a month with no pay', () => {
    expect(structureDeductions(0, 0, TGT, rs(2_000))).toEqual([])
  })

  it.each([
    [[{ code: 'Basic!', name: 'X', type: 'earning', pay: 'fixed', calc: 'amount', value: 1 }], /code/],
    [[{ code: 'basic', name: 'X', type: 'earning', pay: 'fixed', calc: 'amount', value: 1 }], /not a component/],
    [[{ code: 'tds', name: 'X', type: 'deduction', pay: 'fixed', calc: 'amount', value: 1 }], /not a component/],
    [
      [
        { code: 'hra', name: 'HRA', type: 'earning', pay: 'fixed', calc: 'amount', value: 1 },
        { code: 'hra', name: 'HRA 2', type: 'earning', pay: 'fixed', calc: 'amount', value: 1 },
      ],
      /share the code/,
    ],
    [[{ code: 'hra', name: ' ', type: 'earning', pay: 'fixed', calc: 'amount', value: 1 }], /Name every/],
    [[{ code: 'hra', name: 'HRA', type: 'earning', pay: 'fixed', calc: 'amount', value: -1 }], /zero or more/],
    [[{ code: 'hra', name: 'HRA', type: 'earning', pay: 'fixed', calc: 'amount', value: 1.5 }], /whole number/],
    [[{ code: 'hra', name: 'HRA', type: 'earning', pay: 'fixed', calc: 'percent_of_basic', value: 10_001 }], /100%/],
    [
      [{ code: 'ot', name: 'OT', type: 'earning', pay: 'variable', calc: 'percent_of_basic', value: 100 }],
      /fixed monthly/,
    ],
    [[{ code: 'fine', name: 'Fine', type: 'deduction', pay: 'variable', calc: 'amount', value: 100 }], /fixed monthly/],
    [[{ code: 'pf', name: 'PF', type: 'deduction', pay: 'fixed', calc: 'amount', value: 1, capPaise: -1 }], /limit/],
  ] as [SalaryComponent[], RegExp][])('refuses bad components', (components, message) => {
    expect(componentsProblem(components)).toMatch(message)
  })

  it('accepts every default template', () => {
    for (const t of DEFAULT_SALARY_TEMPLATES) expect(componentsProblem(t.components)).toBeNull()
  })
})

describe('a payslip', () => {
  it('a full month: Priya’s ₹75,600', () => {
    const slip = computePayslip(priya())
    expect(slip).toMatchObject({
      paidHalfDays: 60,
      lopHalfDays: 0,
      regularGrossPaise: rs(79_600),
      grossPaise: rs(79_600),
      deductionsPaise: rs(4_000),
      netPaise: rs(75_600),
    })
    expect(amounts(slip.lines, 'earning')).toEqual({ basic: rs(52_000), hra: rs(20_800), da: rs(5_200), ta: rs(1_600) })
    expect(amounts(slip.lines, 'deduction')).toEqual({ pf: rs(1_800), pt: rs(200), tds: rs(2_000) })
  })

  it('one day’s loss of pay: every earning pro-rated by 29 of 30 days and rounded to the rupee', () => {
    const slip = computePayslip(priya({ lopHalfDays: 2 }))
    expect(amounts(slip.lines, 'earning')).toEqual({
      basic: rs(50_267), // 52,000 × 29 ÷ 30 = 50,266.67
      hra: rs(20_107), // 20,800 × 29 ÷ 30 = 20,106.67
      da: rs(5_027), // 5,200 × 29 ÷ 30 = 5,026.67
      ta: rs(1_547), // 1,600 × 29 ÷ 30 = 1,546.67
    })
    expect(slip.grossPaise).toBe(rs(76_948))
    // PF: 12% of ₹50,267 is over the cap. PT and TDS as they are.
    expect(amounts(slip.lines, 'deduction')).toEqual({ pf: rs(1_800), pt: rs(200), tds: rs(2_000) })
    expect(slip.netPaise).toBe(rs(72_948))
    expect(slip.paidHalfDays).toBe(58)
    // The monthly amount each line was pro-rated from is kept, for a later adjustment.
    expect(slip.lines.find((l) => l.code === 'basic')).toMatchObject({ fullPaise: rs(52_000) })
  })

  it('half a day’s loss of pay', () => {
    const slip = computePayslip(priya({ lopHalfDays: 1 }))
    expect(amounts(slip.lines, 'earning')).toEqual({
      basic: rs(51_133), // 52,000 × 59 ÷ 60 = 51,133.33
      hra: rs(20_453), // 20,453.33
      da: rs(5_113), // 5,113.33
      ta: rs(1_573), // 1,573.33
    })
    expect(slip.paidHalfDays).toBe(59)
  })

  it('a 31-day month divides by 31', () => {
    const slip = computePayslip(priya({ monthDays: 31, lopHalfDays: 2 }))
    // 52,000 × 30 ÷ 31 = 50,322.58
    expect(slip.lines.find((l) => l.code === 'basic')?.amountPaise).toBe(rs(50_323))
  })

  it('someone who joins on the 16th is paid from the 16th', () => {
    const slip = computePayslip(priya({ notEmployedHalfDays: 30, tdsMonthlyPaise: 0 }))
    expect(slip.paidHalfDays).toBe(30)
    expect(amounts(slip.lines, 'earning')).toEqual({ basic: rs(26_000), hra: rs(10_400), da: rs(2_600), ta: rs(800) })
    expect(amounts(slip.lines, 'deduction')).toEqual({ pf: rs(1_800), pt: rs(200) })
  })

  it('loss of pay never exceeds the days employed', () => {
    const slip = computePayslip(priya({ notEmployedHalfDays: 40, lopHalfDays: 50 }))
    expect(slip).toMatchObject({ paidHalfDays: 0, lopHalfDays: 20, grossPaise: 0, deductionsPaise: 0, netPaise: 0 })
    expect(slip.lines).toEqual([])
  })

  it('claims, adjustments and returned pay are added as lines of their own, never pro-rated', () => {
    const slip = computePayslip(
      priya({
        lopHalfDays: 2,
        claims: [{ id: 'c1', number: 'CLM-0036', amountPaise: rs(1_250) }],
        adjustments: [
          { id: 'a1', kind: 'earning', label: 'Exam duty, 2 days', amountPaise: rs(1_000) },
          { id: 'a2', kind: 'deduction', label: 'Excess paid in August', amountPaise: rs(300) },
        ],
        trueUps: [{ forMonth: '2026-08', halfDays: -2, amountPaise: rs(2_568) }],
      }),
    )
    const claim = slip.lines.find((l) => l.code === 'claim')
    expect(claim).toMatchObject({
      kind: 'earning',
      label: 'Reimbursement CLM-0036',
      amountPaise: rs(1_250),
      claimId: 'c1',
    })
    expect(
      slip.lines.filter((l) => l.code === 'adjustment').map((l) => [l.kind, l.amountPaise, l.adjustmentId]),
    ).toEqual([
      ['earning', rs(1_000), 'a1'],
      ['deduction', rs(300), 'a2'],
    ])
    expect(slip.lines.find((l) => l.code === 'lop_trueup')).toMatchObject({
      kind: 'earning',
      amountPaise: rs(2_568),
      forMonth: '2026-08',
      halfDays: -2,
      label: 'Loss of pay returned for August 2026 (1 day)',
    })
    expect(slip.grossPaise).toBe(rs(76_948 + 1_250 + 1_000 + 2_568))
    expect(slip.deductionsPaise).toBe(rs(4_000 + 300))
    expect(slip.regularGrossPaise).toBe(rs(76_948))
  })

  it('pay recovered for an earlier month is a deduction', () => {
    const slip = computePayslip(priya({ trueUps: [{ forMonth: '2026-08', halfDays: 1, amountPaise: -rs(1_284) }] }))
    expect(slip.lines.find((l) => l.code === 'lop_trueup')).toMatchObject({
      kind: 'deduction',
      amountPaise: rs(1_284),
      label: 'Loss of pay for August 2026 (0.5 days)',
    })
    expect(slip.netPaise).toBe(rs(75_600 - 1_284))
  })

  it('a loan takes its instalment, never more than is still owed', () => {
    const loan = { id: 'l1', label: 'Salary advance recovery', instalmentPaise: rs(2_000), outstandingPaise: rs(6_000) }
    expect(computePayslip(priya({ loans: [loan] })).netPaise).toBe(rs(73_600))
    const last = computePayslip(priya({ loans: [{ ...loan, outstandingPaise: rs(500) }] }))
    expect(last.lines.find((l) => l.code === 'loan')).toMatchObject({ amountPaise: rs(500), loanId: 'l1' })
    expect(
      computePayslip(priya({ loans: [{ ...loan, outstandingPaise: 0 }] })).lines.some((l) => l.code === 'loan'),
    ).toBe(false)
  })

  it('a loan never takes pay below zero: the rest stays owed', () => {
    const slip = computePayslip(
      priya({
        basicPaise: rs(10_000),
        tdsMonthlyPaise: 0,
        // 2 paid days of 30: gross ₹1,160; PF ₹80.
        lopHalfDays: 56,
        loans: [{ id: 'l1', label: 'Loan', instalmentPaise: rs(5_000), outstandingPaise: rs(50_000) }],
      }),
    )
    expect(slip.netPaise).toBe(0)
    expect(slip.lines.find((l) => l.code === 'loan')?.amountPaise).toBe(slip.grossPaise - rs(80))
  })

  it('other deductions can exceed the pay: the payslip says so (and such a run cannot be locked)', () => {
    const slip = computePayslip(priya({ lopHalfDays: 58, tdsMonthlyPaise: rs(9_000) }))
    expect(slip.grossPaise).toBe(rs(2_652))
    expect(slip.netPaise).toBeLessThan(0)
    expect(slip.netPaise).toBe(slip.grossPaise - slip.deductionsPaise)
  })

  it('the lines always add up to the totals', () => {
    let seed = 20260910
    const next = (n: number) => {
      seed = (seed * 1103515245 + 12345) % 2147483648
      return seed % n
    }
    for (let i = 0; i < 2_000; i++) {
      const monthDays = [28, 29, 30, 31][next(4)]!
      const input = priya({
        monthDays,
        notEmployedHalfDays: next(3) === 0 ? next(monthDays * 2) : 0,
        lopHalfDays: next(4) === 0 ? next(monthDays * 2 + 4) : next(5),
        basicPaise: next(9_000_000) + (next(2) ? 50 : 0),
        components: DEFAULT_SALARY_TEMPLATES[next(5)]!.components,
        tdsMonthlyPaise: next(3) === 0 ? rs(next(5_000)) : 0,
        claims: next(3) === 0 ? [{ id: 'c', number: 'CLM-0001', amountPaise: next(500_000) + 1 }] : [],
        adjustments:
          next(4) === 0
            ? [{ id: 'a', kind: next(2) ? 'earning' : 'deduction', label: 'A', amountPaise: next(90_000) + 1 }]
            : [],
        loans:
          next(4) === 0
            ? [{ id: 'l', label: 'Loan', instalmentPaise: rs(next(3_000) + 1), outstandingPaise: rs(next(9_000)) }]
            : [],
      })
      const slip = computePayslip(input)
      const earn = slip.lines.filter((l) => l.kind === 'earning').reduce((s, l) => s + l.amountPaise, 0)
      const ded = slip.lines.filter((l) => l.kind === 'deduction').reduce((s, l) => s + l.amountPaise, 0)
      expect(slip.grossPaise).toBe(earn)
      expect(slip.deductionsPaise).toBe(ded)
      expect(slip.netPaise).toBe(earn - ded)
      expect(slip.lines.every((l) => Number.isSafeInteger(l.amountPaise) && l.amountPaise > 0)).toBe(true)
      expect(slip.paidHalfDays).toBeGreaterThanOrEqual(0)
      expect(slip.paidHalfDays + slip.lopHalfDays).toBeLessThanOrEqual(monthDays * 2)
      // The register's columns are the same lines, grouped: they add up too.
      const cols = rowColumns(slip.lines)
      expect(cols.basicPaise + cols.allowancesPaise + cols.reimbursementsPaise).toBe(slip.grossPaise)
      expect(cols.pfPaise + cols.esiPaise + cols.ptPaise + cols.tdsPaise + cols.otherPaise).toBe(slip.deductionsPaise)
      expect(cols.netPaise).toBe(slip.netPaise)
    }
  })
})

describe('the register’s columns', () => {
  it('group a payslip’s lines', () => {
    const slip = computePayslip(
      priya({
        claims: [{ id: 'c1', number: 'CLM-0036', amountPaise: rs(1_250) }],
        loans: [{ id: 'l1', label: 'Advance', instalmentPaise: rs(2_000), outstandingPaise: rs(6_000) }],
      }),
    )
    expect(rowColumns(slip.lines)).toEqual({
      basicPaise: rs(52_000),
      allowancesPaise: rs(27_600),
      reimbursementsPaise: rs(1_250),
      grossPaise: rs(80_850),
      pfPaise: rs(1_800),
      esiPaise: 0,
      ptPaise: rs(200),
      tdsPaise: rs(2_000),
      otherPaise: rs(2_000),
      deductionsPaise: rs(6_000),
      netPaise: rs(74_850),
    })
  })
})

// September 2026: the 6th, 13th, 20th and 27th are Sundays; Monday the 14th is Ganesh Chaturthi. 25 working days.
const CALENDAR: LeaveCalendar = { workingDays: [1, 2, 3, 4, 5, 6], holidays: [{ date: '2026-09-14', endDate: null }] }
const lop = (overrides: Partial<Parameters<typeof monthLop>[0]> = {}) =>
  monthLop({
    month: '2026-09',
    calendar: CALENDAR,
    joiningDate: '2014-06-02',
    lastWorkingDay: null,
    leaveDays: [],
    attendance: [],
    asOf: '2026-09-10',
    ...overrides,
  })

describe('loss of pay in a month', () => {
  it('nothing recorded: nothing lost, 25 working days, and the past working days are open', () => {
    const m = lop()
    expect(m).toMatchObject({ lopHalfDays: 0, workingDays: 25, notEmployedHalfDays: 0, days: [] })
    // 1–10 September less Sunday the 6th.
    expect(m.openDays).toEqual([
      '2026-09-01',
      '2026-09-02',
      '2026-09-03',
      '2026-09-04',
      '2026-09-05',
      '2026-09-07',
      '2026-09-08',
      '2026-09-09',
      '2026-09-10',
    ])
  })

  it('approved leave without pay loses its days; paid leave loses nothing', () => {
    const m = lop({
      leaveDays: [
        { date: '2026-09-22', halfDays: 2, paid: false },
        { date: '2026-09-23', halfDays: 1, paid: false },
        { date: '2026-09-18', halfDays: 2, paid: true },
      ],
    })
    expect(m).toMatchObject({ lopHalfDays: 3, leaveHalfDays: 3, attendanceHalfDays: 0 })
    expect(m.days).toEqual([
      { date: '2026-09-22', halfDays: 2, source: 'unpaid_leave' },
      { date: '2026-09-23', halfDays: 1, source: 'unpaid_leave' },
    ])
  })

  it('a day recorded absent, or as leave nobody approved, is lost; present and late days are not', () => {
    const m = lop({
      attendance: [
        { date: '2026-09-01', status: 'present' },
        { date: '2026-09-02', status: 'late' },
        { date: '2026-09-03', status: 'absent' },
        { date: '2026-09-04', status: 'leave' },
        { date: '2026-09-05', status: 'halfday' },
      ],
    })
    expect(m).toMatchObject({ lopHalfDays: 5, leaveHalfDays: 0, attendanceHalfDays: 5 })
    expect(m.days).toEqual([
      { date: '2026-09-03', halfDays: 2, source: 'absent' },
      { date: '2026-09-04', halfDays: 2, source: 'unapproved_leave' },
      { date: '2026-09-05', halfDays: 1, source: 'half_day' },
    ])
    expect(m.openDays).toEqual(['2026-09-07', '2026-09-08', '2026-09-09', '2026-09-10'])
  })

  it('holidays and weekly offs are never lost, whatever was recorded on them', () => {
    const m = lop({
      attendance: [
        { date: '2026-09-06', status: 'absent' }, // Sunday
        { date: '2026-09-14', status: 'absent' }, // Ganesh Chaturthi
      ],
      leaveDays: [{ date: '2026-09-14', halfDays: 2, paid: false }],
    })
    expect(m.lopHalfDays).toBe(0)
    expect(m.days).toEqual([])
  })

  it('approved leave covers a day recorded absent; what it does not cover is lost', () => {
    // Paid leave for the whole day: nothing lost, even though the device recorded "leave" or the office "absent".
    expect(
      lop({
        attendance: [{ date: '2026-09-10', status: 'leave' }],
        leaveDays: [{ date: '2026-09-10', halfDays: 2, paid: true }],
      }).lopHalfDays,
    ).toBe(0)
    // Half a day's paid leave and absent for the day: the other half is lost.
    const half = lop({
      attendance: [{ date: '2026-09-10', status: 'absent' }],
      leaveDays: [{ date: '2026-09-10', halfDays: 1, paid: true }],
    })
    expect(half).toMatchObject({ lopHalfDays: 1, attendanceHalfDays: 1, leaveHalfDays: 0 })
    // Half a day's unpaid leave and absent for the day: the whole day is lost, once.
    const both = lop({
      attendance: [{ date: '2026-09-10', status: 'absent' }],
      leaveDays: [{ date: '2026-09-10', halfDays: 1, paid: false }],
    })
    expect(both).toMatchObject({ lopHalfDays: 2, attendanceHalfDays: 1, leaveHalfDays: 1 })
    // A recorded half day that approved half-day leave covers loses nothing.
    expect(
      lop({
        attendance: [{ date: '2026-09-10', status: 'halfday' }],
        leaveDays: [{ date: '2026-09-10', halfDays: 1, paid: true }],
      }).lopHalfDays,
    ).toBe(0)
  })

  it('a day with approved leave for the whole day is not open; one with half a day is', () => {
    const m = lop({
      leaveDays: [
        { date: '2026-09-08', halfDays: 2, paid: true },
        { date: '2026-09-09', halfDays: 1, paid: true },
      ],
    })
    expect(m.openDays).not.toContain('2026-09-08')
    expect(m.openDays).toContain('2026-09-09')
  })

  it('days before joining and after the last working day are not employed, and never lost or open', () => {
    const joined = lop({ joiningDate: '2026-09-16', attendance: [{ date: '2026-09-03', status: 'absent' }] })
    expect(joined).toMatchObject({ notEmployedHalfDays: 30, lopHalfDays: 0, openDays: [] })
    // 16–30 September: 13 working days (the 20th and 27th are Sundays).
    expect(joined.workingDays).toBe(13)
    const left = lop({ lastWorkingDay: '2026-09-10' })
    expect(left).toMatchObject({ notEmployedHalfDays: 40, workingDays: 9 })
    const gone = lop({ lastWorkingDay: '2026-08-31' })
    expect(gone).toMatchObject({ notEmployedHalfDays: 60, workingDays: 0 })
  })
})

describe('settling a locked month in a later run', () => {
  const full = fullEarnings(rs(52_000), TGT)

  it('the month’s fixed earnings are a function of its loss of pay', () => {
    expect(fixedEarningsAt(full, 30, 0, 0)).toBe(rs(79_600))
    expect(fixedEarningsAt(full, 30, 0, 2)).toBe(rs(76_948))
    expect(fixedEarningsAt(full, 30, 0, 999)).toBe(0)
  })

  it('a day of unpaid leave cancelled after the lock is returned exactly', () => {
    // Locked with one day lost (₹76,948); now none (₹79,600).
    expect(lopTrueUpPaise(full, 30, 0, 2, 0)).toBe(rs(2_652))
    expect(trueUpLabel('2026-09', -2)).toBe('Loss of pay returned for September 2026 (1 day)')
  })

  it('a day recorded absent after the lock is recovered exactly', () => {
    expect(lopTrueUpPaise(full, 30, 0, 0, 2)).toBe(-rs(2_652))
    expect(trueUpLabel('2026-09', 3)).toBe('Loss of pay for September 2026 (1.5 days)')
  })

  it('days not on the staff and days lost are both unpaid: a last working day set after the lock is recovered', () => {
    // Locked as a full month; the person turns out to have left on the 20th (ten days, twenty half days, unpaid).
    expect(fixedEarningsAt(full, 30, 20, 0)).toBe(fixedEarningsAt(full, 30, 0, 20))
    expect(lopTrueUpPaise(full, 30, 0, 0, 20)).toBe(fixedEarningsAt(full, 30, 20, 0) - rs(79_600))
    // Never more unpaid than the month has.
    expect(fixedEarningsAt(full, 30, 40, 40)).toBe(0)
  })

  it('a month that paid nothing is settled from the structure, not from the lines it never had', () => {
    // Joined on the 31st of a 31-day month and absent that day: nothing paid. The absence is removed: one day is due.
    expect(lopTrueUpPaise(fullEarnings(rs(30_000), TGT), 31, 0, 62, 60)).toBe(rs(968 + 387 + 97 + 52))
  })

  it('nothing changed: nothing to settle', () => {
    expect(lopTrueUpPaise(full, 30, 0, 3, 3)).toBe(0)
  })

  it('any number of adjustments add up to one fresh calculation of the month', () => {
    const steps = [0, 2, 5, 1, 4, 0, 3]
    for (const monthDays of [28, 30, 31]) {
      let paid = fixedEarningsAt(full, monthDays, 0, steps[0]!)
      for (let i = 1; i < steps.length; i++) {
        paid += lopTrueUpPaise(full, monthDays, 0, steps[i - 1]!, steps[i]!)
        expect(paid).toBe(fixedEarningsAt(full, monthDays, 0, steps[i]!))
      }
    }
  })
})

describe('a run’s states', () => {
  it('draft → calculated → locked → published, and nothing goes back', () => {
    expect(canMoveRun('draft', 'calculated')).toBe(true)
    expect(canMoveRun('calculated', 'calculated')).toBe(true)
    expect(canMoveRun('calculated', 'locked')).toBe(true)
    expect(canMoveRun('locked', 'published')).toBe(true)
    expect(canMoveRun('draft', 'locked')).toBe(false)
    expect(canMoveRun('draft', 'published')).toBe(false)
    expect(canMoveRun('calculated', 'published')).toBe(false)
    expect(canMoveRun('calculated', 'draft')).toBe(false)
    expect(canMoveRun('locked', 'calculated')).toBe(false)
    expect(canMoveRun('locked', 'draft')).toBe(false)
    expect(canMoveRun('locked', 'locked')).toBe(false)
    expect(canMoveRun('published', 'locked')).toBe(false)
    expect(canMoveRun('published', 'published')).toBe(false)
  })
})
