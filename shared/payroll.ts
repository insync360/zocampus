// Payroll (Prompt 29; PRD HR-3, HR-4, HR-6). The contract of /api/v1/payroll/* and the pure rules both sides use: a
// salary structure's lines, a month's loss of pay from staff attendance and approved leave, pro-rating and its
// rounding, a payslip's lines and totals, the adjustment a later run makes for a month that is already locked, and a
// run's states.
//
// Money is integer paise. Days are counted in HALF DAYS, as integers (shared/hr.ts), so half a day's loss of pay is
// never a fraction a float could get wrong.
//
// The rules, in one place:
//   - A month is paid by its CALENDAR days (September: 30). Loss of pay is counted on WORKING days only (weekly offs
//     and holidays are never lost): a day of approved leave without pay, a day recorded absent, and a day recorded as
//     leave that nobody approved. A day with no record is paid (and flagged while it is in the past).
//   - A full month pays every amount as it is written. A part month pays amount × paid days ÷ days in the month,
//     rounded to the nearest rupee, halves up, line by line (prorate).
//   - A percentage of basic is rounded to the nearest rupee (percentOf). A deduction that is a percentage is taken on
//     the basic actually paid, up to its cap; one with a threshold applies only when the month's regular gross reaches
//     it.
//   - Gross is the sum of the earning lines, deductions the sum of the deduction lines, net = gross − deductions. A
//     payslip never stores a total that its lines don't add up to (the database checks it when the run locks).
//   - A locked run never changes. What turns out different afterwards (leave approved or cancelled late, an absence
//     recorded or corrected, a holiday declared) is settled in the next run as one line per month: what the month's
//     fixed earnings should have been, less what they were (lopTrueUpPaise).
//
// Statutory deductions (Prompt 30; shared/statutory-rules.ts): when a payslip is worked out with the month's dated
// rules (PayslipInput.statutory; the API always passes them), the lines `pf`, `esi` and `pt` are the rules' amounts,
// not the template's: a template's `pf` or `pt` component only says that the structure carries provident fund or
// professional tax (its percentage, cap and threshold are no longer read), ESI covers everyone the rule covers, and
// TDS is the amount entered for the person for the month. Without rules (the mock, a unit test of the generic
// components) a deduction component is still worked out as written: a percentage with a cap, an amount with a
// threshold.
import { addDaysIso, isWorkingDay, type ApiHrStaff, type LeaveCalendar } from './hr'
import type { StaffDayStatus } from './attendance-office'
import {
  computeStatutory,
  esiCovered,
  isZeroStatutory,
  zeroStatutory,
  type StatutoryAmounts,
  type StatutoryRules,
} from './statutory-rules'

// ── Months ──────────────────────────────────────────────────────────────────────────────────────────────────────────

export const PAYROLL_MONTH = /^\d{4}-(0[1-9]|1[0-2])$/

export function isPayrollMonth(value: string): boolean {
  return PAYROLL_MONTH.test(value)
}

/** Calendar days in a month ("2026-09" → 30). */
export function daysInMonth(month: string): number {
  const [y, m] = month.split('-').map(Number) as [number, number]
  return new Date(Date.UTC(y, m, 0)).getUTCDate()
}

/** The month `n` months after (or before) a month: ("2026-12", 1) → "2027-01". */
export function addMonths(month: string, n: number): string {
  const [y, m] = month.split('-').map(Number) as [number, number]
  const index = y * 12 + (m - 1) + n
  return `${Math.floor(index / 12)}-${String((index % 12) + 1).padStart(2, '0')}`
}

export const monthStart = (month: string) => `${month}-01`
export const monthEnd = (month: string) => `${month}-${String(daysInMonth(month)).padStart(2, '0')}`
export const monthOf = (isoDate: string) => isoDate.slice(0, 7)

// ── Salary structures ───────────────────────────────────────────────────────────────────────────────────────────────

/** ₹1 crore: more than any monthly amount here; a typing slip above it is refused. */
export const PAY_MAX_PAISE = 1_00_00_000_00
export const COMPONENT_CODE = /^[a-z][a-z0-9_]{0,23}$/
export const COMPONENT_NAME_MAX = 40
export const TEMPLATE_KEY = /^[a-z][a-z0-9_-]{0,23}$/
export const TEMPLATE_COMPONENTS_MAX = 24
export const TEMPLATE_SUMMARY_MAX = 300

export type ComponentType = 'earning' | 'deduction'
/** Fixed every month; variable per day worked; or claim-based against receipts up to a limit. */
export type ComponentPay = 'fixed' | 'variable' | 'claim'

/**
 * One line of a salary template. `value` is basis points of basic for a percentage (4000 = 40%), else paise: a month
 * for a fixed amount, a day for a variable one, the monthly limit for a claim-based one. Only FIXED components are
 * paid by a run on their own; variable and claim-based ones are paid as they occur (an adjustment, a claim).
 */
export interface SalaryComponent {
  code: string
  name: string
  type: ComponentType
  pay: ComponentPay
  calc: 'percent_of_basic' | 'amount'
  value: number
  /** The most a percentage comes to in a month (PF: 12% of basic up to ₹1,800). */
  capPaise?: number | null
  /** Applies only when the month's regular gross is at least this (professional tax from ₹25,000). */
  minGrossPaise?: number | null
}

/** Codes a template may not use: basic comes from the person's structure, the rest are a run's own lines. */
export const RESERVED_CODES = ['basic', 'tds', 'claim', 'adjustment', 'loan', 'lop_trueup'] as const
/** The deduction lines the statutory rules decide (EPF, ESI, professional tax) or the office enters by hand (TDS). */
export const STATUTORY_CODES = ['pf', 'esi', 'pt', 'tds'] as const
/** The three worked out by dated rules (shared/statutory-rules.ts). */
export const RULE_CODES = ['pf', 'esi', 'pt'] as const
const isRuleCode = (code: string) => (RULE_CODES as readonly string[]).includes(code)
export const ESI_LINE_LABEL = 'ESI'

export interface SalaryTemplateDefault {
  key: string
  name: string
  description: string
  basicMinPaise: number
  basicMaxPaise: number
  components: SalaryComponent[]
}

const rs = (rupees: number) => rupees * 100
const earning = (code: string, name: string, pay: ComponentPay, calc: SalaryComponent['calc'], value: number) =>
  ({ code, name, type: 'earning', pay, calc, value }) satisfies SalaryComponent

/** What every default template shares: HRA 40% and DA 10% of basic, ₹1,600 transport, PF 12% up to ₹1,800, PT ₹200. */
function defaultComponents(extra: SalaryComponent[]): SalaryComponent[] {
  return [
    earning('hra', 'HRA', 'fixed', 'percent_of_basic', 4000),
    earning('da', 'DA', 'fixed', 'percent_of_basic', 1000),
    earning('ta', 'Transport allowance', 'fixed', 'amount', rs(1_600)),
    ...extra,
    {
      code: 'pf',
      name: 'Provident fund',
      type: 'deduction',
      pay: 'fixed',
      calc: 'percent_of_basic',
      value: 1200,
      capPaise: rs(1_800),
    },
    {
      code: 'pt',
      name: 'Professional tax',
      type: 'deduction',
      pay: 'fixed',
      calc: 'amount',
      value: rs(200),
      minGrossPaise: rs(25_000),
    },
  ]
}

/**
 * Every school's salary templates until it has its own rows (the mock school's five). The API writes them the first
 * time the school writes a structure.
 */
export const DEFAULT_SALARY_TEMPLATES: readonly SalaryTemplateDefault[] = [
  {
    key: 'pgt',
    name: 'PGT',
    description: 'Principal and post-graduate teachers',
    basicMinPaise: rs(55_000),
    basicMaxPaise: rs(1_00_000),
    components: defaultComponents([
      earning('exam', 'Exam duty allowance', 'variable', 'amount', rs(500)),
      earning('books', 'Books and journals', 'claim', 'amount', rs(1_000)),
    ]),
  },
  {
    key: 'tgt',
    name: 'TGT',
    description: 'Trained graduate teachers, Classes 6–10',
    basicMinPaise: rs(34_000),
    basicMaxPaise: rs(55_000),
    components: defaultComponents([
      earning('sub', 'Substitution allowance', 'variable', 'amount', rs(300)),
      earning('books', 'Books and journals', 'claim', 'amount', rs(750)),
    ]),
  },
  {
    key: 'prt',
    name: 'PRT',
    description: 'Primary teachers, Classes 1–5',
    basicMinPaise: rs(28_000),
    basicMaxPaise: rs(38_000),
    components: defaultComponents([
      earning('sub', 'Substitution allowance', 'variable', 'amount', rs(250)),
      earning('books', 'Books and teaching aids', 'claim', 'amount', rs(600)),
    ]),
  },
  {
    key: 'office',
    name: 'Office',
    description: 'Administration, accounts, front office, IT and health',
    basicMinPaise: rs(22_000),
    basicMaxPaise: rs(40_000),
    components: defaultComponents([
      earning('ot', 'Overtime', 'variable', 'amount', rs(400)),
      earning('phone', 'Phone and internet', 'claim', 'amount', rs(500)),
    ]),
  },
  {
    key: 'support',
    name: 'Support',
    description: 'Drivers, security, lab and facilities staff',
    basicMinPaise: rs(15_000),
    basicMaxPaise: rs(28_000),
    components: defaultComponents([
      earning('night', 'Night duty allowance', 'variable', 'amount', rs(300)),
      earning('uniform', 'Uniform', 'claim', 'amount', rs(100)),
    ]),
  },
]

/** The month a default template's first version applies from: before any payroll month. */
export const DEFAULT_TEMPLATE_MONTH = '2000-01'

/** Why a template's components can't be saved, or null. */
export function componentsProblem(components: readonly SalaryComponent[]): string | null {
  if (components.length > TEMPLATE_COMPONENTS_MAX)
    return `A structure has at most ${TEMPLATE_COMPONENTS_MAX} components.`
  const seen = new Set<string>()
  for (const c of components) {
    if (!COMPONENT_CODE.test(c.code)) return 'A component code is lower-case letters, digits and underscores.'
    if ((RESERVED_CODES as readonly string[]).includes(c.code))
      return `"${c.code}" is not a component: it is set elsewhere.`
    if (seen.has(c.code)) return `Two components share the code "${c.code}".`
    seen.add(c.code)
    if (!c.name.trim() || c.name.length > COMPONENT_NAME_MAX) return 'Name every component (40 characters at most).'
    if (!Number.isSafeInteger(c.value) || c.value < 0) return `${c.name}: the amount is a whole number, zero or more.`
    if (c.calc === 'percent_of_basic') {
      if (c.value > 10_000) return `${c.name}: a percentage of basic is at most 100%.`
      if (c.pay !== 'fixed') return `${c.name}: a percentage of basic is a fixed monthly component.`
    } else if (c.value > PAY_MAX_PAISE) return `${c.name}: the amount is too large.`
    if (c.type === 'deduction' && c.pay !== 'fixed') return `${c.name}: a deduction is a fixed monthly component.`
    for (const limit of [c.capPaise, c.minGrossPaise]) {
      if (
        limit !== undefined &&
        limit !== null &&
        (!Number.isSafeInteger(limit) || limit < 0 || limit > PAY_MAX_PAISE)
      ) {
        return `${c.name}: its limit is a whole number of paise, zero or more.`
      }
    }
  }
  return null
}

// ── Pay maths ───────────────────────────────────────────────────────────────────────────────────────────────────────

/** numerator ÷ divisor paise, rounded to the nearest whole rupee, halves up. Integers in, integer paise out. */
export function roundToRupee(numerator: number, divisor: number): number {
  if (!Number.isSafeInteger(numerator) || !Number.isSafeInteger(divisor) || divisor <= 0 || numerator < 0) {
    throw new RangeError('roundToRupee: whole, non-negative paise over a positive divisor')
  }
  const scaled = numerator * 2 + divisor * 100
  if (!Number.isSafeInteger(scaled)) throw new RangeError('roundToRupee: the amount is too large')
  return Math.floor(scaled / (divisor * 200)) * 100
}

/** A percentage of an amount (basis points), to the nearest rupee: 12% of ₹52,000 → ₹6,240. */
export function percentOf(paise: number, basisPoints: number): number {
  return roundToRupee(paise * basisPoints, 10_000)
}

/**
 * What a monthly amount pays for `paidUnits` of `totalUnits` half days. A full month pays the amount exactly as it is
 * written; a part month is rounded to the nearest rupee, halves up.
 */
export function prorate(fullPaise: number, paidUnits: number, totalUnits: number): number {
  if (!Number.isInteger(paidUnits) || !Number.isInteger(totalUnits) || totalUnits <= 0) {
    throw new RangeError('prorate: whole half days of a month')
  }
  if (paidUnits >= totalUnits) return fullPaise
  if (paidUnits <= 0) return 0
  return roundToRupee(fullPaise * paidUnits, totalUnits)
}

/** A structure's fixed monthly earnings for a basic pay, before any pro-rating: basic first, then the template's. */
export function fullEarnings(
  basicPaise: number,
  components: readonly SalaryComponent[],
): { code: string; label: string; fullPaise: number }[] {
  return [
    { code: 'basic', label: 'Basic', fullPaise: basicPaise },
    ...components
      .filter((c) => c.type === 'earning' && c.pay === 'fixed')
      .map((c) => ({
        code: c.code,
        label: c.name,
        fullPaise: c.calc === 'percent_of_basic' ? percentOf(basicPaise, c.value) : c.value,
      })),
  ].filter((line) => line.fullPaise > 0)
}

/**
 * A person's month under the statutory rules, from the structure's earning lines as paid (shared/statutory-rules.ts
 * says what each rule means). Provident fund and professional tax apply to a structure whose template carries a `pf`
 * or `pt` deduction component; ESI to everyone the rule covers.
 */
export interface PayslipStatutory {
  pfApplies: boolean
  esiApplies: boolean
  ptApplies: boolean
  /** The full-month amounts of the PF wage components (what a later run settles this month's PF wages from). */
  pfFull: number[]
  /** This month's own amounts. */
  own: StatutoryAmounts
  /** Earlier locked months this payslip returns pay for: what each now owes beyond what was contributed for it. */
  arrears: { forMonth: string; amounts: StatutoryAmounts }[]
}

export function statutoryOf(
  rules: StatutoryRules,
  month: string,
  components: readonly SalaryComponent[],
  earnings: readonly { code: string; amountPaise: number; fullPaise: number }[],
): Omit<PayslipStatutory, 'arrears'> {
  const carries = (code: string) =>
    components.some((c) => c.type === 'deduction' && c.pay === 'fixed' && c.code === code)
  const wageCodes = rules.epf?.wageCodes ?? []
  const pfLines = earnings.filter((e) => wageCodes.includes(e.code))
  const grossPaise = earnings.reduce((sum, e) => sum + e.amountPaise, 0)
  const basis = {
    pfApplies: Boolean(rules.epf?.enabled) && carries('pf'),
    ptApplies: Boolean(rules.pt?.enabled) && carries('pt'),
    esiApplies: esiCovered(
      rules.esi,
      earnings.reduce((sum, e) => sum + e.fullPaise, 0),
    ),
  }
  return {
    ...basis,
    pfFull: basis.pfApplies ? pfLines.map((e) => e.fullPaise) : [],
    own: computeStatutory(rules, month, {
      ...basis,
      pfWagesPaise: pfLines.reduce((sum, e) => sum + e.amountPaise, 0),
      grossPaise,
    }),
  }
}

/**
 * What a structure's fixed deductions take, given the basic and the regular gross actually paid this month. With
 * `statutory` (the month's amounts under the dated rules) the `pf`, `esi` and `pt` lines are those amounts; without it
 * every component is worked out as it is written.
 */
export function structureDeductions(
  paidBasicPaise: number,
  regularGrossPaise: number,
  components: readonly SalaryComponent[],
  tdsMonthlyPaise: number,
  statutory?: StatutoryAmounts,
): { code: string; label: string; amountPaise: number }[] {
  if (regularGrossPaise <= 0) return []
  const lines = components
    .filter((c) => c.type === 'deduction' && c.pay === 'fixed')
    // Under the rules, a template's own "esi" component is not a second deduction: the rule's line is added below.
    .filter((c) => !(statutory && c.code === 'esi'))
    .map((c) => {
      if (statutory && isRuleCode(c.code)) {
        return {
          code: c.code,
          label: c.name,
          amountPaise: c.code === 'pf' ? statutory.pfEmployeePaise : statutory.ptPaise,
        }
      }
      if (c.minGrossPaise !== undefined && c.minGrossPaise !== null && regularGrossPaise < c.minGrossPaise) {
        return { code: c.code, label: c.name, amountPaise: 0 }
      }
      const raw = c.calc === 'percent_of_basic' ? percentOf(paidBasicPaise, c.value) : c.value
      const capped = c.capPaise !== undefined && c.capPaise !== null ? Math.min(raw, c.capPaise) : raw
      return { code: c.code, label: c.name, amountPaise: capped }
    })
  if (statutory && statutory.esiEmployeePaise > 0) {
    lines.push({ code: 'esi', label: ESI_LINE_LABEL, amountPaise: statutory.esiEmployeePaise })
  }
  if (tdsMonthlyPaise > 0) lines.push({ code: 'tds', label: 'TDS', amountPaise: tdsMonthlyPaise })
  return lines.filter((line) => line.amountPaise > 0)
}

export type PayLineKind = 'earning' | 'deduction'

/** One line of a payslip. Lines with nothing to pay or take are never written. */
export interface PayLine {
  kind: PayLineKind
  /** basic, a component's code, tds, claim, adjustment, loan or lop_trueup. */
  code: string
  label: string
  amountPaise: number
  /** A pro-rated earning's monthly amount before pro-rating (what a later adjustment is worked out from). */
  fullPaise?: number | null
  claimId?: string | null
  adjustmentId?: string | null
  loanId?: string | null
  /** lop_trueup: the locked month it settles, and the change in its loss of pay in half days (negative: returned). */
  forMonth?: string | null
  halfDays?: number | null
}

export interface PayslipInput {
  monthDays: number
  /** Half days of the month before the person joined or after their last working day. */
  notEmployedHalfDays: number
  lopHalfDays: number
  basicPaise: number
  components: readonly SalaryComponent[]
  tdsMonthlyPaise: number
  /** Approved claims set to be paid with this month's salary. */
  claims: readonly { id: string; number: string; amountPaise: number }[]
  /** Adjustments waiting for this run. */
  adjustments: readonly { id: string; kind: PayLineKind; label: string; amountPaise: number }[]
  /** Loans and advances being repaid: this month's instalment, never more than what is still owed. */
  loans: readonly { id: string; label: string; instalmentPaise: number; outstandingPaise: number }[]
  /** Earlier locked months whose loss of pay has changed: + is pay returned, − pay recovered. */
  trueUps: readonly { forMonth: string; halfDays: number; amountPaise: number }[]
  /**
   * The statutory rules in force in this payroll month, and (for each earlier locked month in `trueUps` whose pay is
   * returned) what that month now owes by ITS OWN rule beyond what was contributed for it. Left out: the template's
   * deduction components are worked out as written (see the header).
   */
  statutory?: {
    month: string
    rules: StatutoryRules
    arrears: readonly { forMonth: string; amounts: StatutoryAmounts }[]
  }
}

export interface ComputedPayslip {
  /** Half days of the month that are paid: its days, less days not employed and loss of pay. */
  paidHalfDays: number
  /** Loss of pay applied (never more than the days employed). */
  lopHalfDays: number
  /** The structure's fixed earnings actually paid (before claims, adjustments and anything else). */
  regularGrossPaise: number
  lines: PayLine[]
  grossPaise: number
  deductionsPaise: number
  netPaise: number
  /** The month under the statutory rules, when it was worked out with them: what the lines above were taken from. */
  statutory?: PayslipStatutory
}

const sumOf = (lines: readonly PayLine[], kind: PayLineKind) =>
  lines.filter((l) => l.kind === kind).reduce((sum, l) => sum + l.amountPaise, 0)

/**
 * A payslip from its inputs (see the rules at the top). Order: the structure's earnings, claims, adjustments and
 * returned pay; then the structure's deductions, TDS, adjustments, recovered pay, and last the loan instalments,
 * which are never taken beyond what is left to pay (the rest stays owed). Net can still come out below zero when the
 * other deductions exceed the pay: that is reported, and such a run cannot be locked.
 */
export function computePayslip(input: PayslipInput): ComputedPayslip {
  const totalUnits = input.monthDays * 2
  const employedUnits = Math.max(0, totalUnits - Math.max(0, input.notEmployedHalfDays))
  const lopHalfDays = Math.min(Math.max(0, input.lopHalfDays), employedUnits)
  const paidUnits = employedUnits - lopHalfDays
  const lines: PayLine[] = []

  // The structure's earnings as paid this month (a line that pays nothing is not written, but still counts as wages
  // of nothing for the statutory rules below).
  const structure = fullEarnings(input.basicPaise, input.components).map((e) => ({
    ...e,
    amountPaise: prorate(e.fullPaise, paidUnits, totalUnits),
  }))
  for (const e of structure) {
    if (e.amountPaise > 0) {
      lines.push({
        kind: 'earning',
        code: e.code,
        label: e.label,
        amountPaise: e.amountPaise,
        fullPaise: e.fullPaise,
      })
    }
  }
  const regularGrossPaise = sumOf(lines, 'earning')
  const paidBasicPaise = lines.find((l) => l.code === 'basic')?.amountPaise ?? 0

  for (const c of input.claims) {
    if (c.amountPaise > 0) {
      lines.push({
        kind: 'earning',
        code: 'claim',
        label: `Reimbursement ${c.number}`,
        amountPaise: c.amountPaise,
        claimId: c.id,
      })
    }
  }
  for (const a of input.adjustments.filter((x) => x.kind === 'earning')) {
    lines.push({ kind: 'earning', code: 'adjustment', label: a.label, amountPaise: a.amountPaise, adjustmentId: a.id })
  }
  for (const t of input.trueUps.filter((x) => x.amountPaise > 0)) {
    lines.push({
      kind: 'earning',
      code: 'lop_trueup',
      label: trueUpLabel(t.forMonth, t.halfDays),
      amountPaise: t.amountPaise,
      forMonth: t.forMonth,
      halfDays: t.halfDays,
    })
  }

  let statutory: PayslipStatutory | undefined
  if (input.statutory) {
    const own = statutoryOf(input.statutory.rules, input.statutory.month, input.components, structure)
    // Only for a month whose pay this payslip actually returns (a recovery, or one left waiting, adds nothing).
    const returned = new Set(input.trueUps.filter((t) => t.amountPaise > 0).map((t) => t.forMonth))
    statutory = {
      ...own,
      arrears: input.statutory.arrears
        .filter((a) => returned.has(a.forMonth) && !isZeroStatutory(a.amounts))
        .map((a) => ({ forMonth: a.forMonth, amounts: a.amounts })),
    }
  }
  for (const d of structureDeductions(
    paidBasicPaise,
    regularGrossPaise,
    input.components,
    input.tdsMonthlyPaise,
    statutory ? (regularGrossPaise > 0 ? statutory.own : zeroStatutory()) : undefined,
  )) {
    lines.push({ kind: 'deduction', code: d.code, label: d.label, amountPaise: d.amountPaise })
  }
  for (const a of statutory?.arrears ?? []) {
    for (const [code, label, amountPaise] of [
      ['pf', 'Provident fund', a.amounts.pfEmployeePaise],
      ['esi', ESI_LINE_LABEL, a.amounts.esiEmployeePaise],
      ['pt', 'Professional tax', a.amounts.ptPaise],
    ] as const) {
      if (amountPaise > 0) {
        lines.push({ kind: 'deduction', code, label: `${label} for ${monthLabel(a.forMonth)}`, amountPaise })
      }
    }
  }
  for (const a of input.adjustments.filter((x) => x.kind === 'deduction')) {
    lines.push({
      kind: 'deduction',
      code: 'adjustment',
      label: a.label,
      amountPaise: a.amountPaise,
      adjustmentId: a.id,
    })
  }
  for (const t of input.trueUps.filter((x) => x.amountPaise < 0)) {
    lines.push({
      kind: 'deduction',
      code: 'lop_trueup',
      label: trueUpLabel(t.forMonth, t.halfDays),
      amountPaise: -t.amountPaise,
      forMonth: t.forMonth,
      halfDays: t.halfDays,
    })
  }
  let left = sumOf(lines, 'earning') - sumOf(lines, 'deduction')
  for (const loan of input.loans) {
    const amountPaise = Math.max(0, Math.min(loan.instalmentPaise, loan.outstandingPaise, left))
    if (amountPaise > 0) {
      lines.push({ kind: 'deduction', code: 'loan', label: loan.label, amountPaise, loanId: loan.id })
      left -= amountPaise
    }
  }

  const grossPaise = sumOf(lines, 'earning')
  const deductionsPaise = sumOf(lines, 'deduction')
  return {
    paidHalfDays: paidUnits,
    lopHalfDays,
    regularGrossPaise,
    lines,
    grossPaise,
    deductionsPaise,
    netPaise: grossPaise - deductionsPaise,
    ...(statutory ? { statutory } : {}),
  }
}

const MONTH_NAMES = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
]
/** "2026-09" → "September 2026" (English: a payslip line is a record, written once). */
export const monthLabel = (month: string) => `${MONTH_NAMES[Number(month.slice(5, 7)) - 1]} ${month.slice(0, 4)}`

const daysText = (halfDays: number) => {
  const days = Math.abs(halfDays) / 2
  return `${days} ${days === 1 ? 'day' : 'days'}`
}

/** "Loss of pay returned for September 2026 (1 day)" / "Loss of pay for September 2026 (0.5 days)". */
export function trueUpLabel(forMonth: string, halfDays: number): string {
  return halfDays < 0
    ? `Loss of pay returned for ${monthLabel(forMonth)} (${daysText(halfDays)})`
    : `Loss of pay for ${monthLabel(forMonth)} (${daysText(halfDays)})`
}

/** A month's fixed earnings as a function of its loss of pay: what the payslip's pro-rated lines come to. */
export function fixedEarningsAt(
  fullLines: readonly { fullPaise: number }[],
  monthDays: number,
  notEmployedHalfDays: number,
  lopHalfDays: number,
): number {
  const totalUnits = monthDays * 2
  // Days not on the staff and days lost are both simply unpaid: pay depends on their sum alone.
  const unpaid = Math.min(totalUnits, Math.max(0, notEmployedHalfDays) + Math.max(0, lopHalfDays))
  return fullLines.reduce((sum, line) => sum + prorate(line.fullPaise, totalUnits - unpaid, totalUnits), 0)
}

/**
 * What a later run owes for a locked month whose loss of pay is now `nowHalfDays` where `accountedHalfDays` has been
 * settled so far (the locked payslip's, plus any earlier adjustment): the month's fixed earnings as they should be,
 * less as they were. Positive: pay returned; negative: pay recovered. Because both sides are the same function of the
 * loss of pay, any number of adjustments add up to exactly what one fresh calculation of the month would have paid.
 */
export function lopTrueUpPaise(
  fullLines: readonly { fullPaise: number }[],
  monthDays: number,
  notEmployedHalfDays: number,
  accountedHalfDays: number,
  nowHalfDays: number,
): number {
  return (
    fixedEarningsAt(fullLines, monthDays, notEmployedHalfDays, nowHalfDays) -
    fixedEarningsAt(fullLines, monthDays, notEmployedHalfDays, accountedHalfDays)
  )
}

/**
 * How many months back a run looks for locked months whose loss of pay has changed: a year, so a recovery that waits
 * for pay (someone on long unpaid leave) or for the office (someone who has left) is not forgotten meanwhile.
 */
export const TRUEUP_LOOKBACK_MONTHS = 12

// ── Loss of pay ─────────────────────────────────────────────────────────────────────────────────────────────────────

/** unpaid_leave: approved leave without pay. absent / unapproved_leave / half_day: as staff attendance recorded it. */
export type LopSource = 'unpaid_leave' | 'absent' | 'unapproved_leave' | 'half_day'

export interface LopDay {
  date: string
  halfDays: 1 | 2
  source: LopSource
}

export interface MonthLopInput {
  month: string
  /** The school's working weekdays and holidays (shared/hr.ts). */
  calendar: LeaveCalendar
  joiningDate: string
  /** The last day on the staff, for someone leaving or gone; null otherwise. */
  lastWorkingDay: string | null
  /** The person's approved leave days in the month. */
  leaveDays: readonly { date: string; halfDays: number; paid: boolean }[]
  /** The person's recorded staff attendance in the month (as recorded: not merged with leave). */
  attendance: readonly { date: string; status: StaffDayStatus }[]
  /** The school's day: days after it can't have been recorded yet. */
  asOf: string
}

export interface MonthLop {
  lopHalfDays: number
  /** Of it, from approved leave without pay, and from attendance. */
  leaveHalfDays: number
  attendanceHalfDays: number
  days: LopDay[]
  /** Half days of the month outside the person's time on the staff (calendar days × 2). */
  notEmployedHalfDays: number
  /** Working days up to `asOf` with no attendance record and no full day of approved leave. */
  openDays: string[]
  /** Working days of the month within the person's time on the staff. */
  workingDays: number
}

/**
 * A person's loss of pay in a month. For each WORKING day they were on the staff:
 *   - approved leave without pay loses its half days;
 *   - a day recorded absent, or as leave nobody approved, loses whatever approved leave doesn't cover;
 *   - a recorded half day loses half a day unless approved leave covers it.
 * Paid approved leave loses nothing. Holidays and weekly offs lose nothing, whatever was recorded on them.
 */
export function monthLop(input: MonthLopInput): MonthLop {
  const first = monthStart(input.month)
  const last = monthEnd(input.month)
  const from = input.joiningDate > first ? input.joiningDate : first
  const to = input.lastWorkingDay !== null && input.lastWorkingDay < last ? input.lastWorkingDay : last
  const leave = new Map(input.leaveDays.map((d) => [d.date, d]))
  const marked = new Map(input.attendance.map((d) => [d.date, d.status]))
  const result: MonthLop = {
    lopHalfDays: 0,
    leaveHalfDays: 0,
    attendanceHalfDays: 0,
    days: [],
    notEmployedHalfDays: 0,
    openDays: [],
    workingDays: 0,
  }
  for (let d = first; d <= last; d = addDaysIso(d, 1)) {
    if (d < from || d > to) {
      result.notEmployedHalfDays += 2
      continue
    }
    if (!isWorkingDay(d, input.calendar)) continue
    result.workingDays++
    const onLeave = leave.get(d)
    const leaveHalf = onLeave ? Math.min(2, Math.max(0, onLeave.halfDays)) : 0
    if (onLeave && !onLeave.paid && leaveHalf > 0) {
      result.leaveHalfDays += leaveHalf
      result.days.push({ date: d, halfDays: leaveHalf === 1 ? 1 : 2, source: 'unpaid_leave' })
    }
    const status = marked.get(d)
    const away = status === 'absent' || status === 'leave' ? 2 - leaveHalf : status === 'halfday' ? 1 - leaveHalf : 0
    if (away > 0) {
      result.attendanceHalfDays += away
      result.days.push({
        date: d,
        halfDays: away === 1 ? 1 : 2,
        source: status === 'absent' ? 'absent' : status === 'leave' ? 'unapproved_leave' : 'half_day',
      })
    }
    if (status === undefined && leaveHalf < 2 && d <= input.asOf) result.openDays.push(d)
  }
  result.lopHalfDays = result.leaveHalfDays + result.attendanceHalfDays
  return result
}

// ── Runs ────────────────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * draft → calculated → locked → published. A draft has no payslips yet; calculating writes them (and can be done
 * again while the run is not locked); locking freezes them for good; publishing shows them to the staff and marks the
 * month's claims paid. Nothing goes back: a locked run is corrected by an adjustment in the next one.
 */
export const PAYROLL_RUN_STATUSES = ['draft', 'calculated', 'locked', 'published'] as const
export type PayrollRunStatus = (typeof PAYROLL_RUN_STATUSES)[number]

export const PAYROLL_TRANSITIONS: Record<PayrollRunStatus, readonly PayrollRunStatus[]> = {
  draft: ['calculated'],
  calculated: ['calculated', 'locked'],
  locked: ['published'],
  published: [],
}

export const canMoveRun = (from: PayrollRunStatus, to: PayrollRunStatus) => PAYROLL_TRANSITIONS[from].includes(to)
export const isRunFrozen = (status: PayrollRunStatus) => status === 'locked' || status === 'published'

/** run: calculated here. history: payslips from before School OS, loaded as they were paid (never recalculated). */
export type PayrollRunOrigin = 'run' | 'history'

export const PAYROLL_EXCEPTION_CODES = [
  'bank_missing',
  'attendance_open',
  'leave_pending',
  'loan',
  'adjustment',
  'lop_trueup',
  'negative_net',
  'statutory',
  'statutory_rule_missing',
] as const
export type PayrollExceptionCode = (typeof PAYROLL_EXCEPTION_CODES)[number]

export interface PayrollException {
  code: PayrollExceptionCode
  /** What exactly, for the person reviewing: "4 working days have no attendance record". */
  detail: string
}

export const PAYROLL_EXCEPTION_LABEL: Record<PayrollExceptionCode, string> = {
  bank_missing: 'Bank details missing',
  attendance_open: 'Attendance not locked',
  leave_pending: 'Leave request pending',
  loan: 'Loan repayment',
  adjustment: 'Adjustment',
  lop_trueup: 'Earlier month adjusted',
  negative_net: 'Deductions exceed pay',
  statutory: 'Statutory deductions',
  statutory_rule_missing: 'Statutory rule missing',
}

/** A run with one of these on any payslip cannot be locked. */
export const BLOCKING_EXCEPTIONS: readonly PayrollExceptionCode[] = ['negative_net', 'statutory_rule_missing']

export interface ApiPayrollRun {
  /** Null for a preview that isn't stored. */
  id: string | null
  month: string
  /** none: not run yet (a preview). */
  status: PayrollRunStatus | 'none'
  origin: PayrollRunOrigin
  monthDays: number
  workingDays: number
  /** The school's day the figures were worked out on. */
  asOf: string | null
  /** Salary day: set when the run is locked. */
  payDate: string | null
  headcount: number
  grossPaise: number
  deductionsPaise: number
  netPaise: number
  /**
   * What was calculated, as a fingerprint (no figure can be read from it): locking sends it back, so only the figures
   * the approver was shown are ever locked. Null for a draft, a preview or a history run.
   */
  digest: string | null
  calculatedOn: string | null
  calculatedByName: string | null
  lockedOn: string | null
  lockedByName: string | null
  publishedOn: string | null
  publishedByName: string | null
}

/** One person's line of a run, with the columns the register shows (rowColumns) and the payslip's own lines. */
export interface ApiPayrollRow extends PayrollColumns {
  /** Null in a preview. */
  payslipId: string | null
  staff: ApiHrStaff
  monthDays: number
  paidHalfDays: number
  lopHalfDays: number
  lopDays: LopDay[]
  earnings: PayLine[]
  deductions: PayLine[]
  exceptions: PayrollException[]
  /** Whether a bank account is on file (never the account itself: see GET /payroll/bank-accounts). */
  hasBank: boolean
}

export interface PayrollColumns {
  basicPaise: number
  /** Every other earning that isn't a reimbursement. */
  allowancesPaise: number
  reimbursementsPaise: number
  grossPaise: number
  pfPaise: number
  esiPaise: number
  ptPaise: number
  tdsPaise: number
  /** Every other deduction: loans, adjustments, pay recovered. */
  otherPaise: number
  deductionsPaise: number
  netPaise: number
}

/** A payslip's lines as the register's columns. They add up: gross = basic + allowances + reimbursements, and so on. */
export function rowColumns(lines: readonly PayLine[]): PayrollColumns {
  const of = (kind: PayLineKind, pick: (line: PayLine) => boolean) =>
    lines.filter((l) => l.kind === kind && pick(l)).reduce((sum, l) => sum + l.amountPaise, 0)
  const grossPaise = of('earning', () => true)
  const deductionsPaise = of('deduction', () => true)
  const basicPaise = of('earning', (l) => l.code === 'basic')
  const reimbursementsPaise = of('earning', (l) => l.code === 'claim')
  const pfPaise = of('deduction', (l) => l.code === 'pf')
  const esiPaise = of('deduction', (l) => l.code === 'esi')
  const ptPaise = of('deduction', (l) => l.code === 'pt')
  const tdsPaise = of('deduction', (l) => l.code === 'tds')
  return {
    basicPaise,
    allowancesPaise: grossPaise - basicPaise - reimbursementsPaise,
    reimbursementsPaise,
    grossPaise,
    pfPaise,
    esiPaise,
    ptPaise,
    tdsPaise,
    otherPaise: deductionsPaise - pfPaise - esiPaise - ptPaise - tdsPaise,
    deductionsPaise,
    netPaise: grossPaise - deductionsPaise,
  }
}

/**
 * Someone the run does not pay, and why. no_structure: on the staff in the month with no salary structure in force
 * (assign one, then calculate again). recovery_due: no longer on the staff, and they owe `amountPaise` on balance (a
 * locked month's loss of pay grew, or a deduction is waiting, net of anything owed to them): there is no pay to take
 * it from, so the office recovers it outside payroll and records it as an adjustment (an earning: "Recovered outside
 * payroll"); the next run then writes the payslip that settles the lines at nothing.
 */
export interface ApiNotOnPayroll {
  staff: ApiHrStaff
  reason: 'no_structure' | 'recovery_due'
  amountPaise?: number
}

/** GET /payroll/runs/:id, GET /payroll/preview?month=, and what the run writes answer with. */
export interface ApiPayrollRunDetail {
  run: ApiPayrollRun
  rows: ApiPayrollRow[]
  notOnPayroll: ApiNotOnPayroll[]
}

/** GET /payroll/runs */
export interface ApiPayrollRuns {
  /** The school's day, and its month. */
  today: string
  currentMonth: string
  /** The month a new run may be started for: after the latest run, never ahead of this month. Null: none yet. */
  nextMonth: string | null
  runs: ApiPayrollRun[]
}

/** POST /payroll/runs */
export interface CreateRunBody {
  month: string
}

/** POST /payroll/runs/:id/lock: what the person approving was shown, so nothing else is ever locked. */
export interface LockRunBody {
  /** The run's `digest` as it was shown. */
  expectedDigest: string
  expectedNetPaise: number
  expectedHeadcount: number
  /** Salary day; the month's last day when left out. */
  payDate?: string
}

// ── Payslips ────────────────────────────────────────────────────────────────────────────────────────────────────────

export interface ApiPayslip {
  id: string
  month: string
  runStatus: PayrollRunStatus
  /** The person as they were when the payslip was made. */
  staff: ApiHrStaff & { joiningDate: string }
  monthDays: number
  paidHalfDays: number
  lopHalfDays: number
  lopDays: LopDay[]
  earnings: PayLine[]
  deductions: PayLine[]
  grossPaise: number
  deductionsPaise: number
  netPaise: number
  /** Salary day. */
  paidOn: string | null
  /** The account it is paid to, masked: never the number. */
  bank: { bankName: string; accountLast4: string } | null
}

/** GET /payroll/payslips/me: the signed-in person's published payslips, newest first. */
export interface ApiMyPayslips {
  staff: ApiHrStaff
  items: ApiPayslip[]
}

// ── Structures ──────────────────────────────────────────────────────────────────────────────────────────────────────

export interface ApiTemplateChange {
  effectiveMonth: string
  summary: string | null
  components: SalaryComponent[]
  byName: string
  /** The IST date it was saved on. */
  on: string
}

export interface ApiSalaryTemplate {
  key: string
  name: string
  description: string
  basicMinPaise: number
  basicMaxPaise: number
  /** The components in force in the setup's month, and the month they took effect. */
  components: SalaryComponent[]
  effectiveMonth: string
  /** Versions that take effect later. */
  scheduled: ApiTemplateChange[]
}

export interface ApiStructureLine {
  code: string
  name: string
  amountPaise: number
}

/** A person's structure as it stands in a month: the full month's lines (nothing pro-rated). */
export interface ApiResolvedStructure {
  effectiveMonth: string
  templateKey: string | null
  basicPayPaise: number
  tdsMonthlyPaise: number
  earnings: ApiStructureLine[]
  deductions: ApiStructureLine[]
  grossPaise: number
  deductionsPaise: number
  netPaise: number
}

export interface ApiStaffStructure {
  staff: ApiHrStaff
  current: ApiResolvedStructure | null
  /** The next change on record, if any. */
  upcoming: ApiResolvedStructure | null
}

/** GET /payroll/structures */
export interface ApiSalarySetup {
  /** The month `current` is worked out for: the school's month. */
  month: string
  /** The earliest month a change can take effect: after the latest locked run. Null: any month. */
  earliestEffectiveMonth: string | null
  templates: ApiSalaryTemplate[]
  staff: ApiStaffStructure[]
  /** The statutory rules in force in `month`: what a structure's PF, ESI and professional tax are previewed with. */
  statutoryRules?: StatutoryRules
}

/** PUT /payroll/templates/:key */
export interface TemplateChangeBody {
  effectiveMonth: string
  components: SalaryComponent[]
  summary?: string | null
}

/** PUT /payroll/structures/:staffId */
export interface AssignStructureBody {
  /** Null: basic pay only, no template. */
  templateKey: string | null
  effectiveMonth: string
  /** The person's current basic pay when left out. */
  basicPayPaise?: number
  tdsMonthlyPaise?: number
}

/**
 * A structure's full-month lines and totals (no loss of pay), for a preview before it is saved. With `statutory` (the
 * rules in force in a month) PF, ESI and professional tax are the rules' amounts, as a payslip's are.
 */
export function resolveStructure(
  basicPayPaise: number,
  tdsMonthlyPaise: number,
  components: readonly SalaryComponent[],
  statutory?: { month: string; rules: StatutoryRules },
): Pick<ApiResolvedStructure, 'earnings' | 'deductions' | 'grossPaise' | 'deductionsPaise' | 'netPaise'> {
  const full = fullEarnings(basicPayPaise, components)
  const earnings = full.map((e) => ({
    code: e.code,
    name: e.label,
    amountPaise: e.fullPaise,
  }))
  const grossPaise = earnings.reduce((sum, e) => sum + e.amountPaise, 0)
  const amounts = statutory
    ? statutoryOf(
        statutory.rules,
        statutory.month,
        components,
        full.map((e) => ({ code: e.code, amountPaise: e.fullPaise, fullPaise: e.fullPaise })),
      ).own
    : undefined
  const deductions = structureDeductions(basicPayPaise, grossPaise, components, tdsMonthlyPaise, amounts).map((d) => ({
    code: d.code,
    name: d.label,
    amountPaise: d.amountPaise,
  }))
  const deductionsPaise = deductions.reduce((sum, d) => sum + d.amountPaise, 0)
  return { earnings, deductions, grossPaise, deductionsPaise, netPaise: grossPaise - deductionsPaise }
}

// ── Bank accounts ───────────────────────────────────────────────────────────────────────────────────────────────────

export const IFSC = /^[A-Z]{4}0[A-Z0-9]{6}$/
/** Indian bank account numbers: 9 to 18 digits. */
export const BANK_ACCOUNT_NUMBER = /^[0-9]{9,18}$/
export const BANK_NAME_MAX = 80
export const BANK_HOLDER_MAX = 120

/** A salary account as the office sees it: the last four digits, never the number. */
export interface ApiBankAccount {
  staffId: string
  holderName: string
  bankName: string
  ifsc: string
  accountLast4: string
  updatedOn: string
  updatedByName: string | null
}

/** PUT /payroll/bank-accounts/:staffId */
export interface BankAccountBody {
  holderName: string
  bankName: string
  ifsc: string
  accountNumber: string
}

/** "•••• 4821" */
export const maskAccount = (last4: string) => `•••• ${last4}`

// ── Loans and adjustments ───────────────────────────────────────────────────────────────────────────────────────────

export const LOAN_KINDS = ['advance', 'loan'] as const
export type LoanKind = (typeof LOAN_KINDS)[number]
export const LOAN_DESCRIPTION_MAX = 120
export const PAYROLL_REASON_MAX = 200
export const ADJUSTMENT_LABEL_MAX = 80

export interface ApiLoan {
  id: string
  staff: ApiHrStaff
  kind: LoanKind
  description: string
  principalPaise: number
  instalmentPaise: number
  /** The first payroll month it is repaid in. */
  startMonth: string
  /** What locked runs have taken so far, and what is still owed. */
  recoveredPaise: number
  outstandingPaise: number
  /** closed: repaid in full. cancelled: the office stopped the recovery (what was taken stays taken). */
  status: 'active' | 'closed' | 'cancelled'
  createdOn: string
  createdByName: string
}

/** POST /payroll/loans */
export interface LoanBody {
  staffId: string
  kind: LoanKind
  description: string
  principalPaise: number
  instalmentPaise: number
  startMonth: string
}

export interface ApiAdjustment {
  id: string
  staff: ApiHrStaff
  kind: PayLineKind
  label: string
  reason: string
  amountPaise: number
  /** The locked month it corrects, when it corrects one. */
  forMonth: string | null
  /** pending: waiting for the next run. applied: in a locked run. cancelled: withdrawn before any run took it. */
  status: 'pending' | 'applied' | 'cancelled'
  appliedMonth: string | null
  createdOn: string
  createdByName: string
}

/** POST /payroll/adjustments */
export interface AdjustmentBody {
  staffId: string
  kind: PayLineKind
  label: string
  amountPaise: number
  reason: string
  forMonth?: string | null
}

// ── The bank transfer sheet ─────────────────────────────────────────────────────────────────────────────────────────

/** Rows per page the server reads for the sheet, and the most one sheet holds. */
export const BANK_FILE_LIMITS = { page: 200, maxRows: 5_000 } as const

export const bankFileName = (schoolSlug: string, month: string) => `bank-transfers-${schoolSlug}-${month}.csv`

// ── Links ───────────────────────────────────────────────────────────────────────────────────────────────────────────

/** Where the "payslip ready" bell item opens. */
export const MY_PAYSLIPS_LINK = '/staff/me?tab=payslips'
