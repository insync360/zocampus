// The statutory rules (Prompt 30): each rule at and around its threshold, rounding, dated versions, and a payslip
// worked out with them. The figures in the rules below are the ones migration 0032 seeds (Prompt 30's, and the demo
// school's pension share); the functions under test hold none of their own.
import { describe, expect, it } from 'vitest'
import {
  computePayslip,
  DEFAULT_SALARY_TEMPLATES,
  resolveStructure,
  rowColumns,
  type PayslipInput,
  type SalaryComponent,
} from '../payroll'
import {
  computeStatutory,
  contribution,
  dueDate,
  esiCovered,
  ptAmount,
  roundPaise,
  ruleInForce,
  ruleProblem,
  statutoryDelta,
  toRupee,
  zeroStatutory,
  type EpfRule,
  type EsiRule,
  type PtRule,
  type RuleVersion,
  type StatutoryRules,
} from '../statutory-rules'

const rs = (rupees: number) => Math.round(rupees * 100)

const EPF: EpfRule = {
  enabled: true,
  employeeBp: 1200,
  employerBp: 1200,
  epsBp: 833,
  wageCeilingPaise: rs(15_000),
  wageCodes: ['basic'],
  rounding: 'nearest_rupee',
  dueDay: 15,
}
const ESI: EsiRule = {
  enabled: true,
  employeeBp: 75,
  employerBp: 325,
  wageCeilingPaise: rs(21_000),
  rounding: 'up_rupee',
  dueDay: 15,
}
const PT: PtRule = {
  enabled: true,
  state: 'Karnataka',
  slabs: [
    { fromPaise: 0, amountPaise: 0 },
    { fromPaise: rs(25_000), amountPaise: rs(200) },
  ],
  dueDay: 20,
}
const RULES: StatutoryRules = { epf: EPF, esi: ESI, pt: PT }
const all = { pfApplies: true, esiApplies: true, ptApplies: true }

describe('rounding', () => {
  it('nearest rupee, halves up; up to the next rupee; integers throughout', () => {
    expect(roundPaise(149_949, 1, 'nearest_rupee')).toBe(149_900)
    expect(roundPaise(149_950, 1, 'nearest_rupee')).toBe(150_000)
    expect(roundPaise(149_901, 1, 'up_rupee')).toBe(150_000)
    expect(roundPaise(149_900, 1, 'up_rupee')).toBe(149_900)
    expect(roundPaise(0, 1, 'up_rupee')).toBe(0)
    expect(toRupee(1_234_550)).toBe(1_234_600)
    // 8.33% of ₹15,000 is ₹1,249.50: to the nearest rupee ₹1,250.
    expect(contribution(rs(15_000), 833, 'nearest_rupee')).toBe(rs(1_250))
    // 0.75% of ₹12,050 is ₹90.375: up to ₹91.
    expect(contribution(rs(12_050), 75, 'up_rupee')).toBe(rs(91))
    expect(() => roundPaise(-1, 1, 'up_rupee')).toThrow(RangeError)
    expect(() => roundPaise(1.5, 1, 'nearest_rupee')).toThrow(RangeError)
  })
})

describe('EPF: 12% of wages capped at ₹15,000', () => {
  const pf = (wages: number, rule: EpfRule = EPF) =>
    computeStatutory({ ...RULES, epf: rule }, '2026-09', { ...all, pfWagesPaise: rs(wages), grossPaise: rs(wages) })

  it('below, at and above the wage ceiling', () => {
    expect(pf(14_999)).toMatchObject({
      pfWagesPaise: rs(14_999),
      pfEmployeePaise: rs(1_800), // 1,799.88
      epsEmployerPaise: rs(1_249), // 1,249.42
      epfEmployerPaise: rs(551),
    })
    expect(pf(15_000)).toMatchObject({
      pfWagesPaise: rs(15_000),
      epsWagesPaise: rs(15_000),
      edliWagesPaise: rs(15_000),
      pfEmployeePaise: rs(1_800),
      epsEmployerPaise: rs(1_250),
      epfEmployerPaise: rs(550),
    })
    expect(pf(15_001)).toMatchObject({ pfWagesPaise: rs(15_000), pfEmployeePaise: rs(1_800) })
    expect(pf(52_000)).toMatchObject({
      pfWagesPaise: rs(15_000),
      pfEmployeePaise: rs(1_800),
      epsEmployerPaise: rs(1_250),
    })
  })

  it('a part month below the ceiling pays on what was paid, to the rupee', () => {
    // ₹15,000 basic, 16 of 30 days paid: ₹8,000. 12% = ₹960; 8.33% = ₹666.40 → ₹666; the rest ₹294.
    expect(pf(8_000)).toMatchObject({
      pfWagesPaise: rs(8_000),
      pfEmployeePaise: rs(960),
      epsEmployerPaise: rs(666),
      epfEmployerPaise: rs(294),
    })
    // Wages with paise are rounded to the rupee before the rate is applied.
    expect(pf(7_999.5).pfWagesPaise).toBe(rs(8_000))
  })

  it('the employer share is tracked apart from the employee deduction, and always adds up', () => {
    for (const wages of [1, 99, 4_321, 14_999, 15_000, 80_000]) {
      const a = pf(wages)
      expect(a.epsEmployerPaise + a.epfEmployerPaise).toBe(contribution(a.pfWagesPaise, EPF.employerBp, EPF.rounding))
    }
  })

  it('zero pay, a structure without PF, the scheme switched off, or no rule: nothing', () => {
    expect(pf(0)).toEqual(zeroStatutory())
    const none = { ...all, pfApplies: false, esiApplies: false, ptApplies: false }
    expect(computeStatutory(RULES, '2026-09', { ...none, pfWagesPaise: rs(15_000), grossPaise: rs(15_000) })).toEqual(
      zeroStatutory(),
    )
    expect(pf(15_000, { ...EPF, enabled: false }).pfEmployeePaise).toBe(0)
    expect(
      computeStatutory({ ...RULES, epf: null }, '2026-09', {
        ...all,
        esiApplies: false,
        pfWagesPaise: rs(15_000),
        grossPaise: rs(100),
      }).pfEmployeePaise,
    ).toBe(0)
  })

  it('without a pension share the whole employer share is provident fund, and no EPS wages are stated', () => {
    expect(pf(15_000, { ...EPF, epsBp: null })).toMatchObject({
      pfEmployeePaise: rs(1_800),
      epsWagesPaise: 0,
      epsEmployerPaise: 0,
      epfEmployerPaise: rs(1_800),
    })
  })
})

describe('ESI: 0.75% and 3.25% for wages up to ₹21,000', () => {
  it('cover is decided on the full monthly pay: at the ceiling yes, a paisa above no', () => {
    expect(esiCovered(ESI, rs(21_000))).toBe(true)
    expect(esiCovered(ESI, rs(21_000) + 1)).toBe(false)
    expect(esiCovered(ESI, rs(20_999))).toBe(true)
    expect(esiCovered(ESI, 0)).toBe(false)
    expect(esiCovered({ ...ESI, enabled: false }, rs(10_000))).toBe(false)
    expect(esiCovered(null, rs(10_000))).toBe(false)
  })

  it('contributions on the wages paid, each rounded up to the rupee', () => {
    const esi = (wages: number) =>
      computeStatutory(RULES, '2026-09', {
        ...all,
        pfApplies: false,
        ptApplies: false,
        pfWagesPaise: 0,
        grossPaise: rs(wages),
      })
    expect(esi(21_000)).toMatchObject({
      esiWagesPaise: rs(21_000),
      esiEmployeePaise: rs(158),
      esiEmployerPaise: rs(683),
    })
    expect(esi(20_000)).toMatchObject({ esiEmployeePaise: rs(150), esiEmployerPaise: rs(650) })
    // A part month: ₹12,050 paid. 0.75% = 90.375 → ₹91; 3.25% = 391.625 → ₹392.
    expect(esi(12_050)).toMatchObject({ esiEmployeePaise: rs(91), esiEmployerPaise: rs(392) })
    expect(esi(0)).toEqual(zeroStatutory())
  })

  it('someone not covered contributes nothing, whatever a month with loss of pay happened to pay', () => {
    const out = computeStatutory(RULES, '2026-09', {
      ...all,
      esiApplies: false,
      pfWagesPaise: 0,
      grossPaise: rs(12_000),
    })
    expect(out.esiEmployeePaise).toBe(0)
    expect(out.esiEmployerPaise).toBe(0)
  })
})

describe('professional tax by slab', () => {
  it('just below and at the slab edge', () => {
    expect(ptAmount(PT, '2026-09', rs(25_000) - 1)).toBe(0)
    expect(ptAmount(PT, '2026-09', rs(25_000))).toBe(rs(200))
    expect(ptAmount(PT, '2026-09', rs(90_000))).toBe(rs(200))
    expect(ptAmount(PT, '2026-09', 0)).toBe(0)
  })

  it('a slab can take a different amount in a named month; a rule off or missing takes nothing', () => {
    const feb: PtRule = { ...PT, slabs: [PT.slabs[0]!, { ...PT.slabs[1]!, monthAmounts: { '02': rs(300) } }] }
    expect(ptAmount(feb, '2027-02', rs(30_000))).toBe(rs(300))
    expect(ptAmount(feb, '2027-01', rs(30_000))).toBe(rs(200))
    expect(ptAmount({ ...PT, enabled: false }, '2026-09', rs(30_000))).toBe(0)
    expect(ptAmount(null, '2026-09', rs(30_000))).toBe(0)
  })

  it('several slabs: the highest at or below the pay applies, in whatever order they are written', () => {
    const three: PtRule = {
      ...PT,
      slabs: [
        { fromPaise: rs(20_000), amountPaise: rs(150) },
        { fromPaise: 0, amountPaise: 0 },
        { fromPaise: rs(10_000), amountPaise: rs(100) },
      ],
    }
    expect(ptAmount(three, '2026-09', rs(9_999))).toBe(0)
    expect(ptAmount(three, '2026-09', rs(10_000))).toBe(rs(100))
    expect(ptAmount(three, '2026-09', rs(19_999))).toBe(rs(100))
    expect(ptAmount(three, '2026-09', rs(20_000))).toBe(rs(150))
  })
})

describe('dated rules', () => {
  const v = (origin: 'platform' | 'school', effectiveMonth: string, employeeBp: number): RuleVersion<EpfRule> => ({
    origin,
    effectiveMonth,
    rule: { ...EPF, employeeBp },
  })

  it('the latest version at or before the month is in force; a later one changes nothing before its month', () => {
    const versions = [v('platform', '2026-04', 1200), v('platform', '2026-11', 1000)]
    expect(ruleInForce(versions, '2026-03')).toBeNull()
    expect(ruleInForce(versions, '2026-04')!.rule.employeeBp).toBe(1200)
    expect(ruleInForce(versions, '2026-10')!.rule.employeeBp).toBe(1200)
    expect(ruleInForce(versions, '2026-11')!.rule.employeeBp).toBe(1000)
    expect(ruleInForce(versions, '2027-03')!.rule.employeeBp).toBe(1000)
  })

  it('a school’s own rule stays in force: a platform default dated later never overrides what the school entered', () => {
    const versions = [v('platform', '2026-04', 1200), v('school', '2026-06', 1100), v('platform', '2027-04', 900)]
    // Before the school's own rule: the platform's default.
    expect(ruleInForce(versions, '2026-05')).toMatchObject({ origin: 'platform', effectiveMonth: '2026-04' })
    expect(ruleInForce(versions, '2026-09')).toMatchObject({ origin: 'school', effectiveMonth: '2026-06' })
    // A later platform default (a new ceiling, say) does not switch back on what the school switched off or changed.
    expect(ruleInForce(versions, '2027-04')).toMatchObject({ origin: 'school', effectiveMonth: '2026-06' })
    expect(ruleInForce([...versions].reverse(), '2027-04')!.origin).toBe('school')
    // The school's own later version is the one in force from its month.
    expect(ruleInForce([...versions, v('school', '2027-05', 1000)], '2027-06')!.rule.employeeBp).toBe(1000)
    // A school with none of its own follows the platform's latest.
    expect(ruleInForce([versions[0]!, versions[2]!], '2027-04')!.rule.employeeBp).toBe(900)
    expect(() => ruleInForce(versions, '2026-9')).toThrow(RangeError)
  })

  it('a school that switched ESI off stays off when the platform publishes a new default', () => {
    const off: RuleVersion<EsiRule> = { origin: 'school', effectiveMonth: '2026-06', rule: { ...ESI, enabled: false } }
    const versions: RuleVersion<EsiRule>[] = [
      { origin: 'platform', effectiveMonth: '2026-04', rule: ESI },
      off,
      { origin: 'platform', effectiveMonth: '2027-04', rule: { ...ESI, wageCeilingPaise: rs(25_000) } },
    ]
    expect(esiCovered(ruleInForce(versions, '2027-06')!.rule, rs(18_000))).toBe(false)
  })

  it('a mid-year change: each month is worked out by the rule in force in it', () => {
    const versions = [v('platform', '2026-04', 1200), v('school', '2026-10', 1000)]
    const pf = (month: string) =>
      computeStatutory({ ...RULES, epf: ruleInForce(versions, month)!.rule }, month, {
        ...all,
        pfWagesPaise: rs(15_000),
        grossPaise: rs(30_000),
      }).pfEmployeePaise
    expect(pf('2026-09')).toBe(rs(1_800))
    expect(pf('2026-10')).toBe(rs(1_500))
  })

  it('due dates fall in the following month', () => {
    expect(dueDate('2026-09', 15)).toBe('2026-10-15')
    expect(dueDate('2026-12', 7)).toBe('2027-01-07')
    expect(dueDate('2026-09', null)).toBeNull()
  })
})

describe('ruleProblem', () => {
  it('accepts the seeded rules and refuses what is not a rule', () => {
    expect(ruleProblem('epf', EPF)).toBeNull()
    expect(ruleProblem('epf', { ...EPF, epsBp: null })).toBeNull()
    expect(ruleProblem('esi', ESI)).toBeNull()
    expect(ruleProblem('pt', PT)).toBeNull()
    expect(ruleProblem('epf', { ...EPF, epsBp: 1300 })).toMatch(/pension share/)
    expect(ruleProblem('epf', { ...EPF, wageCodes: [] })).toMatch(/PF wages/)
    expect(ruleProblem('epf', { ...EPF, wageCeilingPaise: 0 })).toMatch(/ceiling/)
    expect(ruleProblem('epf', { ...EPF, employeeBp: 10_001 })).toMatch(/percentage/)
    expect(ruleProblem('epf', { ...EPF, rounding: 'down' as never })).toMatch(/rounded/)
    expect(ruleProblem('esi', { ...ESI, dueDay: 31 })).toMatch(/due day/)
    expect(ruleProblem('pt', { ...PT, state: ' ' })).toMatch(/state/)
    expect(ruleProblem('pt', { ...PT, slabs: [] })).toMatch(/at least one slab/)
    expect(ruleProblem('pt', { ...PT, enabled: false, slabs: [] })).toBeNull()
    expect(ruleProblem('pt', { ...PT, slabs: [PT.slabs[1]!, PT.slabs[0]!] })).toMatch(/go up/)
    expect(ruleProblem('pt', { ...PT, slabs: [{ fromPaise: 0, amountPaise: 0, monthAmounts: { '13': 1 } }] })).toMatch(
      /month/,
    )
  })
})

describe('what a later payslip adds for a locked month', () => {
  it('only the difference from what was contributed, and never less than nothing', () => {
    const locked = computeStatutory(RULES, '2026-09', {
      ...all,
      esiApplies: false,
      pfWagesPaise: rs(7_500),
      grossPaise: rs(12_050),
    })
    const now = computeStatutory(RULES, '2026-09', {
      ...all,
      esiApplies: false,
      pfWagesPaise: rs(8_000),
      grossPaise: rs(12_850),
    })
    const delta = statutoryDelta(now, locked)
    expect(delta.pfWagesPaise).toBe(rs(500))
    expect(delta.pfEmployeePaise).toBe(rs(60))
    expect(delta.epsEmployerPaise + delta.epfEmployerPaise).toBe(rs(60))
    // Pay recovered later: the month's contributions stay as locked.
    expect(statutoryDelta(locked, now)).toEqual(zeroStatutory())
    // Already at the ceiling: more pay adds no PF.
    const capped = computeStatutory(RULES, '2026-09', {
      ...all,
      esiApplies: false,
      pfWagesPaise: rs(15_000),
      grossPaise: rs(24_000),
    })
    const more = computeStatutory(RULES, '2026-09', {
      ...all,
      esiApplies: false,
      pfWagesPaise: rs(16_000),
      grossPaise: rs(25_600),
    })
    expect(statutoryDelta(more, capped)).toMatchObject({ pfEmployeePaise: 0, pfWagesPaise: 0, ptPaise: rs(200) })
  })

  it('the employer’s share goes up as a whole: its two parts never add more than the share itself rose by', () => {
    // PF wages ₹13,005 → ₹13,008. Employer 12%: ₹1,561 → ₹1,561 (1,560.60 and 1,560.96). Pension 8.33%: ₹1,083 →
    // ₹1,084 (1,083.32 and 1,083.57). Part by part the pension would add ₹1 and the rest lose ₹1 (clipped to nothing):
    // ₹1 more than the share. As a whole, nothing is added.
    const at = (wages: number) =>
      computeStatutory(RULES, '2026-09', { ...all, esiApplies: false, pfWagesPaise: rs(wages), grossPaise: rs(wages) })
    const before = at(13_005)
    const after = at(13_008)
    expect(after.epsEmployerPaise - before.epsEmployerPaise).toBe(rs(1))
    expect(after.epfEmployerPaise - before.epfEmployerPaise).toBe(-rs(1))
    const delta = statutoryDelta(after, before)
    expect(delta.epsEmployerPaise + delta.epfEmployerPaise).toBe(0)
    // And when the share does rise, the parts add up to exactly the rise.
    const big = statutoryDelta(at(14_000), at(13_005))
    expect(big.epsEmployerPaise + big.epfEmployerPaise).toBe(
      contribution(rs(14_000), EPF.employerBp, EPF.rounding) - contribution(rs(13_005), EPF.employerBp, EPF.rounding),
    )
  })
})

// ── A payslip worked out with the rules ─────────────────────────────────────────────────────────────────────────────

const TGT = DEFAULT_SALARY_TEMPLATES.find((t) => t.key === 'tgt')!.components
const SUPPORT = DEFAULT_SALARY_TEMPLATES.find((t) => t.key === 'support')!.components

const slip = (over: Partial<PayslipInput> = {}, rules: StatutoryRules = RULES): PayslipInput => ({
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
  statutory: { month: '2026-09', rules, arrears: [] },
  ...over,
})
const deductions = (input: PayslipInput) =>
  computePayslip(input)
    .lines.filter((l) => l.kind === 'deduction')
    .map((l) => [l.code, l.label, l.amountPaise / 100])

describe('computePayslip with the statutory rules', () => {
  it('Priya’s September is unchanged: PF ₹1,800, PT ₹200, TDS ₹2,000, net ₹75,600', () => {
    const out = computePayslip(slip())
    expect(deductions(slip())).toEqual([
      ['pf', 'Provident fund', 1_800],
      ['pt', 'Professional tax', 200],
      ['tds', 'TDS', 2_000],
    ])
    expect(out.netPaise).toBe(rs(75_600))
    expect(out.statutory).toMatchObject({
      pfApplies: true,
      esiApplies: false,
      ptApplies: true,
      pfFull: [rs(52_000)],
      own: { pfWagesPaise: rs(15_000), epsEmployerPaise: rs(1_250), epfEmployerPaise: rs(550), ptPaise: rs(200) },
    })
    // The employer's share is on no line: it never reduces pay.
    expect(rowColumns(out.lines).pfPaise).toBe(rs(1_800))
  })

  it('the template’s own percentage, cap and threshold are no longer read: the rule decides', () => {
    const odd: SalaryComponent[] = TGT.map((c) =>
      c.code === 'pf'
        ? { ...c, value: 500, capPaise: rs(100) }
        : c.code === 'pt'
          ? { ...c, value: rs(999), minGrossPaise: 0 }
          : c,
    )
    expect(deductions(slip({ components: odd }))).toEqual(deductions(slip()))
    // A lower rate from a rule: 10%.
    expect(deductions(slip({}, { ...RULES, epf: { ...EPF, employeeBp: 1000 } }))[0]).toEqual([
      'pf',
      'Provident fund',
      1_500,
    ])
  })

  it('a structure without the component carries no PF or PT; ESI covers whoever the rule covers', () => {
    const bare = TGT.filter((c) => c.type === 'earning')
    expect(deductions(slip({ components: bare, tdsMonthlyPaise: 0 }))).toEqual([])
    // ₹12,000 basic on the support template: gross 12,000 + 4,800 + 1,200 + 1,600 = ₹19,600, within the ceiling.
    const low = slip({ basicPaise: rs(12_000), components: SUPPORT, tdsMonthlyPaise: 0 })
    expect(deductions(low)).toEqual([
      ['pf', 'Provident fund', 1_440],
      ['esi', 'ESI', 147],
    ])
    expect(computePayslip(low).statutory!.own).toMatchObject({ esiWagesPaise: rs(19_600), esiEmployerPaise: rs(637) })
    // A template's own "esi" component is not a second deduction.
    const withEsi: SalaryComponent[] = [
      ...SUPPORT,
      { code: 'esi', name: 'ESI (old)', type: 'deduction', pay: 'fixed', calc: 'amount', value: rs(500) },
    ]
    expect(deductions({ ...low, components: withEsi })).toEqual(deductions(low))
  })

  it('a part month: cover by the full pay, contributions on what was paid, PT by the pay of the month', () => {
    // ₹15,000 basic, support: full gross ₹24,100 (above the ESI ceiling). 15 of 30 days lost.
    const half = slip({ basicPaise: rs(15_000), components: SUPPORT, tdsMonthlyPaise: 0, lopHalfDays: 30 })
    const out = computePayslip(half)
    expect(out.regularGrossPaise).toBe(rs(12_050))
    expect(deductions(half)).toEqual([['pf', 'Provident fund', 900]])
    expect(out.statutory).toMatchObject({
      esiApplies: false,
      own: { pfWagesPaise: rs(7_500), esiEmployeePaise: 0, ptPaise: 0 },
    })
    // Covered on the full pay, a part month contributes on the pay of the month.
    const covered = slip({ basicPaise: rs(12_000), components: SUPPORT, tdsMonthlyPaise: 0, lopHalfDays: 30 })
    expect(deductions(covered)).toEqual([
      ['pf', 'Provident fund', 720],
      ['esi', 'ESI', 74], // 0.75% of ₹9,800 = 73.50, up
    ])
  })

  it('a month with no pay takes nothing, and still records that the person is a PF member', () => {
    const none = computePayslip(slip({ lopHalfDays: 60 }))
    expect(none.lines).toEqual([])
    expect(none.statutory).toMatchObject({ pfApplies: true, pfFull: [rs(52_000)], own: zeroStatutory() })
  })

  it('pay returned for a locked month carries that month’s contributions, labelled with the month', () => {
    const arrears = {
      ...zeroStatutory(),
      pfWagesPaise: rs(500),
      pfEmployeePaise: rs(60),
      epfEmployerPaise: rs(60),
      ptPaise: rs(200),
    }
    const input = slip({
      trueUps: [{ forMonth: '2026-08', halfDays: -2, amountPaise: rs(800) }],
      statutory: { month: '2026-09', rules: RULES, arrears: [{ forMonth: '2026-08', amounts: arrears }] },
    })
    expect(deductions(input)).toEqual([
      ['pf', 'Provident fund', 1_800],
      ['pt', 'Professional tax', 200],
      ['tds', 'TDS', 2_000],
      ['pf', 'Provident fund for August 2026', 60],
      ['pt', 'Professional tax for August 2026', 200],
    ])
    const out = computePayslip(input)
    expect(rowColumns(out.lines)).toMatchObject({ pfPaise: rs(1_860), ptPaise: rs(400) })
    expect(out.statutory!.arrears).toEqual([{ forMonth: '2026-08', amounts: arrears }])
    // A month whose pay is recovered, or not settled by this payslip, adds nothing.
    const recovered = slip({
      trueUps: [{ forMonth: '2026-08', halfDays: 2, amountPaise: -rs(800) }],
      statutory: { month: '2026-09', rules: RULES, arrears: [{ forMonth: '2026-08', amounts: arrears }] },
    })
    expect(computePayslip(recovered).statutory!.arrears).toEqual([])
    expect(deductions(recovered).filter(([code]) => code === 'pf')).toHaveLength(1)
  })

  it('without rules the template’s components are worked out as written (the mock, Prompt 29’s tests)', () => {
    const legacy = slip()
    delete legacy.statutory
    expect(computePayslip(legacy).statutory).toBeUndefined()
    expect(deductions(legacy)).toEqual(deductions(slip()))
  })

  it('a structure’s preview uses the same rules', () => {
    const preview = resolveStructure(rs(12_000), 0, SUPPORT, { month: '2026-09', rules: RULES })
    expect(preview.deductions.map((d) => [d.code, d.amountPaise / 100])).toEqual([
      ['pf', 1_440],
      ['esi', 147],
    ])
    expect(preview.netPaise).toBe(rs(19_600 - 1_440 - 147))
  })
})
