// The statutory rules of payroll (Prompt 30; PRD HR-5): EPF, ESI and professional tax, as pure functions of DATED
// RULES. No rate, wage ceiling or slab is written in this file: every figure is a field of a rule, a rule is a row in
// the database in force from a month (platform_statutory_rules for the platform's defaults, statutory_rules for a
// school's own), and the functions here only apply whichever rule they are handed. TDS is not a rule: it is entered
// by hand per person per month (the automated engine is v1.1).
//
// Money is integer paise. Rounding, in one place and tested:
//   - Wages a contribution is worked out on are rounded to the nearest rupee first, halves up (the files that report
//     them carry whole rupees, and the contribution must be the stated percentage of the wage the file states).
//   - A contribution is the rule's percentage of that wage, rounded as the RULE says (`rounding`): to the nearest
//     rupee, halves up, or up to the next rupee.
//   - Professional tax is the slab's amount as written: nothing is rounded.
//
// What each rule means:
//   EPF  The employee pays `employeeBp` of their PF wages, the employer `employerBp`; PF wages are the month's paid
//        amounts of the earning codes in `wageCodes`, up to `wageCeilingPaise`. Of the employer's share, `epsBp` of
//        the same capped wages goes to the pension scheme and the rest to the provident fund. `epsBp` null: the split
//        has not been entered, so the whole employer share is shown as provident fund and no ECR file can be made.
//   ESI  A person is covered in a month when the rule is on and their structure's FULL monthly pay (the rate of
//        wages, not what a month with loss of pay happened to pay) is at most `wageCeilingPaise`. Contributions are
//        on the wages actually paid: `employeeBp` from the employee, `employerBp` from the employer.
//   PT   The slab whose `fromPaise` is the highest at or below the month's gross pay gives the amount; a slab may
//        name a different amount for particular calendar months (`monthAmounts`, "02" → paise).
//
// A locked month never changes. When a later run returns pay for it (shared/payroll.ts lop_trueup), what that month
// owes is worked out again BY THE RULE THE MONTH WAS LOCKED WITH (the run keeps its rules), and the later payslip
// carries only the difference from what has been contributed for the month so far (statutoryDelta). Contributions for
// a month never go down: pay recovered later does not take back what was already remitted for it.

export const STATUTORY_KINDS = ['epf', 'esi', 'pt'] as const
export type StatutoryKind = (typeof STATUTORY_KINDS)[number]

/** nearest_rupee: halves up. up_rupee: any part of a rupee becomes the next rupee. */
export const STATUTORY_ROUNDINGS = ['nearest_rupee', 'up_rupee'] as const
export type StatutoryRounding = (typeof STATUTORY_ROUNDINGS)[number]

/** Day of the following month a payment falls due, or null when the rule doesn't say. */
export type DueDay = number | null

export interface EpfRule {
  /** false: the school is not under the scheme from this month; nothing is worked out. */
  enabled: boolean
  /** Basis points of PF wages (1200 = 12%). */
  employeeBp: number
  employerBp: number
  /** Of the employer's share: basis points of the capped wages that go to the pension scheme. Null: not entered. */
  epsBp: number | null
  wageCeilingPaise: number
  /** The earning codes that are PF wages ("basic", "da" …). */
  wageCodes: string[]
  rounding: StatutoryRounding
  dueDay: DueDay
}

export interface EsiRule {
  enabled: boolean
  employeeBp: number
  employerBp: number
  wageCeilingPaise: number
  rounding: StatutoryRounding
  dueDay: DueDay
}

export interface PtSlab {
  /** Gross pay from this amount (inclusive) up to the next slab's. */
  fromPaise: number
  amountPaise: number
  /** Calendar months ("01"–"12") in which this slab takes a different amount. */
  monthAmounts?: Record<string, number>
}

export interface PtRule {
  enabled: boolean
  /** The state whose slabs these are (a school's own rule records the state it was entered for). */
  state: string
  slabs: PtSlab[]
  dueDay: DueDay
}

export interface StatutoryRuleByKind {
  epf: EpfRule
  esi: EsiRule
  pt: PtRule
}

/** The rules in force in one payroll month. Null: no rule is in force (nothing is worked out, and the run says so). */
export interface StatutoryRules {
  epf: EpfRule | null
  esi: EsiRule | null
  pt: PtRule | null
}

export const NO_STATUTORY_RULES: StatutoryRules = { epf: null, esi: null, pt: null }

/** ₹1 crore: more than any monthly amount; a typing slip above it is refused (shared/payroll.ts PAY_MAX_PAISE). */
const MAX_PAISE = 1_00_00_000_00
const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/
const CODE = /^[a-z][a-z0-9_]{0,23}$/
export const PT_SLABS_MAX = 12
export const STATUTORY_STATE_MAX = 60

const wholePaise = (v: unknown): v is number =>
  typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 && v <= MAX_PAISE
const basisPoints = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 10_000
const dueDayOk = (v: unknown) => v === null || (typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= 28)
const roundingOk = (v: unknown) => (STATUTORY_ROUNDINGS as readonly unknown[]).includes(v)

/** Why a rule can't be saved, or null. The API validates with it; the database stores the rule as written. */
export function ruleProblem<K extends StatutoryKind>(kind: K, rule: StatutoryRuleByKind[K]): string | null {
  if (typeof rule !== 'object' || rule === null) return 'A rule is an object.'
  if (typeof rule.enabled !== 'boolean') return 'Say whether the rule applies.'
  if (!dueDayOk(rule.dueDay)) return 'The due day is a day of the following month, 1 to 28, or left empty.'
  if (kind === 'epf') {
    const r = rule as EpfRule
    if (!basisPoints(r.employeeBp) || !basisPoints(r.employerBp)) return 'A rate is a percentage from 0 to 100.'
    if (r.epsBp !== null && (!basisPoints(r.epsBp) || r.epsBp > r.employerBp)) {
      return 'The pension share is part of the employer’s share: it can’t be more than it.'
    }
    if (!wholePaise(r.wageCeilingPaise) || r.wageCeilingPaise === 0) return 'The wage ceiling is an amount above zero.'
    if (!Array.isArray(r.wageCodes) || !r.wageCodes.length || r.wageCodes.length > 24) {
      return 'Name at least one earning that counts as PF wages.'
    }
    if (
      r.wageCodes.some((c) => typeof c !== 'string' || !CODE.test(c)) ||
      new Set(r.wageCodes).size !== r.wageCodes.length
    ) {
      return 'PF wage components are earning codes, each named once.'
    }
    if (!roundingOk(r.rounding)) return 'Choose how a contribution is rounded.'
    return null
  }
  if (kind === 'esi') {
    const r = rule as EsiRule
    if (!basisPoints(r.employeeBp) || !basisPoints(r.employerBp)) return 'A rate is a percentage from 0 to 100.'
    if (!wholePaise(r.wageCeilingPaise) || r.wageCeilingPaise === 0) return 'The wage ceiling is an amount above zero.'
    if (!roundingOk(r.rounding)) return 'Choose how a contribution is rounded.'
    return null
  }
  const r = rule as PtRule
  if (typeof r.state !== 'string' || !r.state.trim() || r.state.length > STATUTORY_STATE_MAX) return 'Name the state.'
  if (!Array.isArray(r.slabs) || r.slabs.length > PT_SLABS_MAX) return `At most ${PT_SLABS_MAX} slabs.`
  if (r.enabled && !r.slabs.length) return 'Enter at least one slab.'
  let last = -1
  for (const s of r.slabs) {
    if (!wholePaise(s.fromPaise) || !wholePaise(s.amountPaise)) return 'A slab is an amount of pay and the tax on it.'
    if (s.fromPaise <= last) return 'Slabs go up: each starts above the one before.'
    last = s.fromPaise
    for (const [month, amount] of Object.entries(s.monthAmounts ?? {})) {
      if (!/^(0[1-9]|1[0-2])$/.test(month) || !wholePaise(amount))
        return 'A month’s own amount is a month (01–12) and an amount.'
    }
  }
  return null
}

// ── Dated rules ─────────────────────────────────────────────────────────────────────────────────────────────────────

/** platform: the platform's default for every school (or every school of a state). school: the school's own. */
export type RuleOrigin = 'platform' | 'school'

export interface RuleVersion<R> {
  origin: RuleOrigin
  /** The first payroll month the rule applies to. */
  effectiveMonth: string
  rule: R
}

/**
 * The rule in force in a payroll month. A school that has a rule of its own at or before the month is on ITS latest
 * one: what a school entered (its own slabs, a scheme switched off, a share its accountant gave it) is never
 * overridden by a platform default dated later, which the school sees and takes up by saving it. A school with none
 * of its own is on the platform's latest default at or before the month. Null: no rule yet.
 */
export function ruleInForce<R>(versions: readonly RuleVersion<R>[], month: string): RuleVersion<R> | null {
  if (!MONTH.test(month)) throw new RangeError('ruleInForce: a payroll month is YYYY-MM')
  const latest = (origin: RuleOrigin) => {
    let found: RuleVersion<R> | null = null
    for (const v of versions) {
      if (v.origin !== origin || v.effectiveMonth > month) continue
      if (!found || v.effectiveMonth > found.effectiveMonth) found = v
    }
    return found
  }
  return latest('school') ?? latest('platform')
}

// ── Rounding ────────────────────────────────────────────────────────────────────────────────────────────────────────

/** numerator ÷ divisor paise as whole rupees (in paise), rounded as the mode says. Integers in, integer paise out. */
export function roundPaise(numerator: number, divisor: number, mode: StatutoryRounding): number {
  if (!Number.isSafeInteger(numerator) || !Number.isSafeInteger(divisor) || divisor <= 0 || numerator < 0) {
    throw new RangeError('roundPaise: whole, non-negative paise over a positive divisor')
  }
  const rupee = divisor * 100
  const scaled = numerator * 2 + rupee
  if (!Number.isSafeInteger(scaled)) throw new RangeError('roundPaise: the amount is too large')
  // Integer arithmetic throughout: no float ever decides which rupee an amount lands on.
  if (mode === 'up_rupee') return Math.floor((numerator + rupee - 1) / rupee) * 100
  return Math.floor(scaled / (rupee * 2)) * 100
}

/** An amount to the nearest whole rupee, halves up (wages, before a rate is applied). */
export const toRupee = (paise: number) => roundPaise(paise, 1, 'nearest_rupee')

/** `basisPoints` of whole-rupee wages, rounded as the rule says. */
export function contribution(wagesPaise: number, basisPoints: number, mode: StatutoryRounding): number {
  return roundPaise(wagesPaise * basisPoints, 10_000, mode)
}

// ── The month's amounts ─────────────────────────────────────────────────────────────────────────────────────────────

/** What one person's pay for one month comes to under the rules. Every field is paise, zero or more. */
export interface StatutoryAmounts {
  /** EPF wages: PF wages up to the ceiling, to the rupee. EPS and EDLI wages are the same capped wages. */
  pfWagesPaise: number
  epsWagesPaise: number
  edliWagesPaise: number
  pfEmployeePaise: number
  /** The employer's share: to the pension scheme, and the rest to the provident fund. */
  epsEmployerPaise: number
  epfEmployerPaise: number
  esiWagesPaise: number
  esiEmployeePaise: number
  esiEmployerPaise: number
  ptPaise: number
}

export const STATUTORY_FIELDS = [
  'pfWagesPaise',
  'epsWagesPaise',
  'edliWagesPaise',
  'pfEmployeePaise',
  'epsEmployerPaise',
  'epfEmployerPaise',
  'esiWagesPaise',
  'esiEmployeePaise',
  'esiEmployerPaise',
  'ptPaise',
] as const satisfies readonly (keyof StatutoryAmounts)[]

export const zeroStatutory = (): StatutoryAmounts => ({
  pfWagesPaise: 0,
  epsWagesPaise: 0,
  edliWagesPaise: 0,
  pfEmployeePaise: 0,
  epsEmployerPaise: 0,
  epfEmployerPaise: 0,
  esiWagesPaise: 0,
  esiEmployeePaise: 0,
  esiEmployerPaise: 0,
  ptPaise: 0,
})

export function addStatutory(a: StatutoryAmounts, b: StatutoryAmounts): StatutoryAmounts {
  const sum = zeroStatutory()
  for (const f of STATUTORY_FIELDS) sum[f] = a[f] + b[f]
  return sum
}

export const isZeroStatutory = (a: StatutoryAmounts) => STATUTORY_FIELDS.every((f) => a[f] === 0)

/** Whether a person is under ESI in a month: the rule is on and their structure's full monthly pay is within the ceiling. */
export function esiCovered(rule: EsiRule | null, fullMonthPayPaise: number): boolean {
  return Boolean(rule?.enabled) && fullMonthPayPaise > 0 && fullMonthPayPaise <= rule!.wageCeilingPaise
}

/** Professional tax on a month's gross pay by the rule's slabs ("2026-02" takes a slab's February amount if it has one). */
export function ptAmount(rule: PtRule | null, month: string, grossPaise: number): number {
  if (!rule?.enabled || grossPaise <= 0) return 0
  let slab: PtSlab | null = null
  for (const s of rule.slabs) if (s.fromPaise <= grossPaise && (!slab || s.fromPaise > slab.fromPaise)) slab = s
  if (!slab) return 0
  return slab.monthAmounts?.[month.slice(5, 7)] ?? slab.amountPaise
}

export interface StatutoryBasis {
  /** The structure carries provident fund / professional tax (its template has the component). */
  pfApplies: boolean
  ptApplies: boolean
  /** The person is under ESI this month (esiCovered, decided on the full monthly pay). */
  esiApplies: boolean
  /** The month's paid amounts of the PF wage components, before the ceiling. */
  pfWagesPaise: number
  /** The month's gross pay from the structure (what ESI and professional tax are worked out on). */
  grossPaise: number
}

/** One person's month under the rules (see the header). A rule that is missing or switched off contributes nothing. */
export function computeStatutory(rules: StatutoryRules, month: string, basis: StatutoryBasis): StatutoryAmounts {
  const out = zeroStatutory()
  const { epf, esi, pt } = rules
  if (epf?.enabled && basis.pfApplies && basis.pfWagesPaise > 0) {
    const wages = toRupee(Math.min(basis.pfWagesPaise, epf.wageCeilingPaise))
    const employer = contribution(wages, epf.employerBp, epf.rounding)
    out.pfWagesPaise = wages
    out.edliWagesPaise = wages
    out.pfEmployeePaise = contribution(wages, epf.employeeBp, epf.rounding)
    if (epf.epsBp !== null) {
      out.epsWagesPaise = wages
      out.epsEmployerPaise = Math.min(employer, contribution(wages, epf.epsBp, epf.rounding))
    }
    out.epfEmployerPaise = employer - out.epsEmployerPaise
  }
  if (esi?.enabled && basis.esiApplies && basis.grossPaise > 0) {
    const wages = toRupee(basis.grossPaise)
    out.esiWagesPaise = wages
    out.esiEmployeePaise = contribution(wages, esi.employeeBp, esi.rounding)
    out.esiEmployerPaise = contribution(wages, esi.employerBp, esi.rounding)
  }
  if (basis.ptApplies) out.ptPaise = ptAmount(pt, month, basis.grossPaise)
  return out
}

/**
 * What a later payslip adds for a locked month whose pay it returns: the month's amounts as its own rule now works
 * them out (`target`), less everything contributed for it so far (the locked payslip, and any later one). Never
 * negative, field by field: contributions for a month only ever go up.
 */
export function statutoryDelta(target: StatutoryAmounts, contributed: StatutoryAmounts): StatutoryAmounts {
  const delta = zeroStatutory()
  for (const f of STATUTORY_FIELDS) delta[f] = Math.max(0, target[f] - contributed[f])
  // The employer's EPF share is one amount split in two: it goes up as a whole, the pension part first, so the two
  // parts added for a month never come to more than the share itself went up by (each part rounds on its own).
  const employer = Math.max(
    0,
    target.epsEmployerPaise + target.epfEmployerPaise - contributed.epsEmployerPaise - contributed.epfEmployerPaise,
  )
  delta.epsEmployerPaise = Math.min(delta.epsEmployerPaise, employer)
  delta.epfEmployerPaise = employer - delta.epsEmployerPaise
  return delta
}

// ── Due dates ───────────────────────────────────────────────────────────────────────────────────────────────────────

/** The day a month's payment falls due: `dueDay` of the following month ("2026-09", 15 → "2026-10-15"). Null: unknown. */
export function dueDate(month: string, dueDay: DueDay): string | null {
  if (dueDay === null) return null
  const [y, m] = month.split('-').map(Number) as [number, number]
  const next = m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`
  return `${next}-${String(dueDay).padStart(2, '0')}`
}
