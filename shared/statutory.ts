// Statutory deductions and exports (Prompt 30; PRD HR-5): the contract of /api/v1/payroll/statutory/* and
// POST /api/v1/payroll/exports/statutory, the formats of a person's identifiers, and the layout of every file, as
// pure functions (a row in, a line out), so each layout is tested against a golden file without a database.
//
// The rules themselves (rates, ceilings, slabs, rounding) are shared/statutory-rules.ts; nothing here holds a figure.
//
// Every file is made from the statutory rows of a LOCKED run and nothing else (payslip_statutory, frozen with the
// run), through Prompt 20's export pattern: POST, payroll.export, planned first, audited before the first byte, read
// a page at a time, capped. School OS makes FILES: it never signs in to, uploads to or calls EPFO, ESIC, the
// commercial-tax department, TRACES or any other service.
//
// Layouts (none could be checked against the portal it is for: say so wherever the file is offered):
//   EPF ECR      EPFO's ECR text file: one member per line, eleven fields separated by "#~#", whole rupees, no header.
//                Pay returned for an earlier month is EPFO's ARREAR file: its own layout of eight fields.
//   ESI          ESIC's monthly-contribution sheet columns, as CSV, with each person's two contributions added.
//   PT           A statement of the month: each person's pay and tax, and the count and tax per slab.
//   TDS          Each person's pay and tax for a month (challan data), a quarter (Form 24Q's deductee rows) or a
//                financial year (Form 16 data).
//   Register     The payroll register with the statutory wages and the employer's contributions beside each payslip.
//   Tally        One Journal voucher for the month's payroll (Tally's XML import), with the employer's contributions.
import { csvRow, paiseToDecimal } from './fee-reports'
import type { ApiHrStaff } from './hr'
import { monthLabel, type PayrollRunOrigin, type PayrollRunStatus } from './payroll'
import {
  contribution,
  type EpfRule,
  type RuleOrigin,
  type StatutoryKind,
  type StatutoryRuleByKind,
  type StatutoryRules,
} from './statutory-rules'

// ── Identifiers ─────────────────────────────────────────────────────────────────────────────────────────────────────

/** Permanent Account Number: five letters, four digits, a letter. */
export const PAN = /^[A-Z]{5}[0-9]{4}[A-Z]$/
/** Universal Account Number (EPFO): twelve digits. */
export const UAN = /^[0-9]{12}$/
/** ESIC insured person's number: ten digits. */
export const ESI_IP = /^[0-9]{10}$/
/** The school's own registrations. TAN: four letters, five digits, a letter. */
export const TAN = /^[A-Z]{4}[0-9]{5}[A-Z]$/
/** As the registration certificate writes it (the shape varies by state): capitals, digits, "/" and "-". */
export const PT_REGISTRATION = /^[A-Z0-9/-]{5,25}$/

export const IDENTIFIER_FIELDS = ['pan', 'uan', 'esiIp'] as const
export type IdentifierField = (typeof IDENTIFIER_FIELDS)[number]

export const IDENTIFIER_FORMAT: Record<IdentifierField, RegExp> = { pan: PAN, uan: UAN, esiIp: ESI_IP }
export const IDENTIFIER_LABEL: Record<IdentifierField, string> = { pan: 'PAN', uan: 'UAN', esiIp: 'ESI IP number' }
export const IDENTIFIER_HINT: Record<IdentifierField, string> = {
  pan: 'Five letters, four digits and a letter, like ABCDE1234F',
  uan: 'Twelve digits',
  esiIp: 'Ten digits',
}

/** "•••• 234F": all a list, a payslip or the audit log ever carries. */
export const maskIdentifier = (last4: string) => `•••• ${last4}`

/** A person's identifiers as the office sees them: which are on file and their last four characters. Never a value. */
export interface ApiStaffIdentifiers {
  staff: ApiHrStaff
  panLast4: string | null
  uanLast4: string | null
  esiIpLast4: string | null
  updatedOn: string | null
  updatedByName: string | null
}

/** PUT /payroll/statutory/identifiers/:staffId. A field left out stays as it is; null removes it. */
export interface IdentifiersBody {
  pan?: string | null
  uan?: string | null
  esiIp?: string | null
}

/** POST /payroll/statutory/identifiers/:staffId/reveal */
export interface RevealIdentifierBody {
  field: IdentifierField
}

/**
 * The school's registrations that a file carries: its TAN (the TDS files) and its professional tax registration (the
 * PT statement). `state` is the school profile's (Settings → School profile).
 */
export interface ApiStatutorySettings {
  state: string | null
  tan: string | null
  ptRegistration: string | null
  updatedOn: string | null
  updatedByName: string | null
}

/** PUT /payroll/statutory/settings: every field as it should now stand (null: none). */
export interface StatutorySettingsBody {
  tan: string | null
  ptRegistration: string | null
}

// ── Rules ───────────────────────────────────────────────────────────────────────────────────────────────────────────

export const RULE_NOTE_MAX = 300

export interface ApiRuleVersion<K extends StatutoryKind = StatutoryKind> {
  kind: K
  origin: RuleOrigin
  effectiveMonth: string
  rule: StatutoryRuleByKind[K]
  /** A school's own note, or where the platform's figures came from. */
  note: string | null
  byName: string | null
  /** The IST date it was saved on (a platform default: null). */
  on: string | null
}

export type RuleOrigins = { [K in StatutoryKind]: { origin: RuleOrigin; effectiveMonth: string } | null }

/** GET /payroll/statutory/rules */
export interface ApiStatutoryRules {
  /** The school's month, and the rules in force in it. */
  month: string
  /** The school's state (professional tax is its state's). */
  state: string | null
  /** The earliest month a rule can take effect from: after the latest locked run. Null: any month. */
  earliestEffectiveMonth: string | null
  inForce: StatutoryRules
  origins: RuleOrigins
  /** Every version on record that this school reads, oldest first: the platform's defaults and its own. */
  versions: ApiRuleVersion[]
}

/** PUT /payroll/statutory/rules/:kind */
export interface RuleChangeBody<K extends StatutoryKind = StatutoryKind> {
  effectiveMonth: string
  rule: StatutoryRuleByKind[K]
  note?: string | null
}

// ── TDS by hand ─────────────────────────────────────────────────────────────────────────────────────────────────────

export const TDS_NOTE_MAX = 200

export interface ApiTdsRow {
  staff: ApiHrStaff
  /** The standing monthly amount on the person's structure in this month. */
  standingPaise: number
  /** What was entered for this month, if anything (zero is an entry). */
  enteredPaise: number | null
  /** What the month's payslip takes: the entry, else the standing amount. */
  amountPaise: number
  note: string | null
  updatedByName: string | null
}

/** GET /payroll/statutory/tds?month= */
export interface ApiTdsMonth {
  month: string
  /** False once the month's payroll is locked: nothing in it changes. */
  editable: boolean
  rows: ApiTdsRow[]
}

/** PUT /payroll/statutory/tds/:staffId. amountPaise null removes the entry (the standing amount applies again). */
export interface TdsEntryBody {
  month: string
  amountPaise: number | null
  note?: string | null
}

// ── A month's statutory figures ─────────────────────────────────────────────────────────────────────────────────────

export const STATUTORY_EXPORT_KINDS = ['epf_ecr', 'esi', 'pt', 'tds', 'form24q', 'form16', 'register', 'tally'] as const
export type StatutoryExportKind = (typeof STATUTORY_EXPORT_KINDS)[number]

export const STATUTORY_EXCEPTION_CODES = [
  'uan_missing',
  'esi_ip_missing',
  'pan_missing',
  'name_unusable',
  'zero_days',
  'arrears',
  'registration_missing',
] as const
export type StatutoryExceptionCode = (typeof STATUTORY_EXCEPTION_CODES)[number]

/** Something the office must put right, or know, before a file is filed. Never a silent omission. */
export interface StatutoryException {
  file: StatutoryExportKind
  code: StatutoryExceptionCode
  /** Whose, when it is about a person. */
  staff?: ApiHrStaff
  detail: string
}

/**
 * final: the run is locked (its files can be made). provisional: calculated, not locked yet (figures only).
 * not_run: no payroll run for the month. not_recorded: locked before statutory records were kept (no files).
 */
export type StatutoryMonthState = 'final' | 'provisional' | 'not_run' | 'not_recorded'

export interface ApiStatutoryMonth {
  month: string
  state: StatutoryMonthState
  run: { id: string; status: PayrollRunStatus; origin: PayrollRunOrigin; payDate: string | null } | null
  /** Months whose files can be made (locked, with statutory records), newest first. */
  months: string[]
  epf: {
    members: number
    wagesPaise: number
    employeePaise: number
    /** The employer's share: to the pension scheme, to the provident fund, and together. */
    employerEpsPaise: number
    employerEpfPaise: number
    employerPaise: number
    dueOn: string | null
    /**
     * What the ECR file of this month carries as identifiers stand now: a member with no UAN (or a name the file
     * can't carry) is in the figures above and NOT in the file. The screen says so beside the download.
     */
    inFile: { members: number; employeePaise: number }
  }
  esi: {
    members: number
    wagesPaise: number
    employeePaise: number
    employerPaise: number
    dueOn: string | null
    /** The insured persons among the ESI file's rows: someone with no IP number is listed after its total instead. */
    inFile: { members: number; employeePaise: number }
  }
  pt: {
    members: number
    amountPaise: number
    state: string | null
    dueOn: string | null
    /** The month's own pay by slab: how many people, at what tax each. */
    slabs: { fromPaise: number; amountPaise: number; members: number; totalPaise: number }[]
  }
  tds: { members: number; amountPaise: number }
  /** Of the figures above: what this run added for earlier locked months whose pay it returned. */
  arrears: { forMonth: string; members: number; employeePaise: number; employerPaise: number }[]
  /** The rules the run was calculated with (a month not run: the rules in force in it now). */
  rules: StatutoryRules
  origins: RuleOrigins
  exceptions: StatutoryException[]
  /** A file that can't be made yet, and why. */
  blocked: Partial<Record<StatutoryExportKind, string>>
}

// ── Form 16 ─────────────────────────────────────────────────────────────────────────────────────────────────────────

export const FINANCIAL_YEAR = /^\d{4}-\d{2}$/

/** The financial year (April to March) a payroll month falls in: "2026-09" → "2026-27". */
export function financialYearOf(month: string): string {
  const [y, m] = month.split('-').map(Number) as [number, number]
  const start = m >= 4 ? y : y - 1
  return `${start}-${String((start + 1) % 100).padStart(2, '0')}`
}

/** A financial year's twelve payroll months, April first. Throws on a label that isn't one ("2026-28"). */
export function financialYearMonths(fy: string): string[] {
  const start = Number(fy.slice(0, 4))
  if (!FINANCIAL_YEAR.test(fy) || Number(fy.slice(5)) !== (start + 1) % 100) {
    throw new RangeError('financialYearMonths: a financial year is written 2026-27')
  }
  return Array.from({ length: 12 }, (_, i) => {
    const m = ((i + 3) % 12) + 1
    return `${m >= 4 ? start : start + 1}-${String(m).padStart(2, '0')}`
  })
}

export const isFinancialYear = (fy: string) => {
  try {
    financialYearMonths(fy)
    return true
  } catch {
    return false
  }
}

/** The quarter of the financial year a month is in: April–June is 1. */
export function quarterOf(month: string): 1 | 2 | 3 | 4 {
  const m = Number(month.slice(5, 7))
  return (m >= 4 ? Math.floor((m - 4) / 3) + 1 : 4) as 1 | 2 | 3 | 4
}

/** ready: tax was deducted and the PAN is on file. pan_missing: tax was deducted, no PAN. not_required: no tax deducted. */
export type Form16Status = 'ready' | 'pan_missing' | 'not_required'

export interface ApiForm16Row {
  staff: ApiHrStaff
  status: Form16Status
  /** Locked payroll months of the year the person has a payslip in. */
  months: number
  grossPaise: number
  tdsPaise: number
  panLast4: string | null
}

/** GET /payroll/statutory/form16?fy= */
export interface ApiForm16 {
  fy: string
  /** Financial years with a locked payroll month, newest first. */
  years: string[]
  /** The locked months of `fy` the rows cover, oldest first. */
  monthsCovered: string[]
  rows: ApiForm16Row[]
}

// ── Exports ─────────────────────────────────────────────────────────────────────────────────────────────────────────

/** POST /payroll/exports/statutory */
export interface StatutoryExportBody {
  kind: StatutoryExportKind
  /** epf_ecr, esi, pt, tds, register, tally: the locked run. */
  runId?: string
  /** epf_ecr only: the earlier month whose arrears (returned pay) this file is for, instead of the run's own month. */
  forMonth?: string
  /** form24q, form16: the financial year. */
  fy?: string
  /** form24q: the quarter. */
  quarter?: 1 | 2 | 3 | 4
  /** form16: one person; left out, everyone. */
  staffId?: string
}

/** Rows per page the server reads for a file, and the most one file holds. */
export const STATUTORY_FILE_LIMITS = { page: 200, maxRows: 5_000 } as const

export const STATUTORY_FILE_LABEL: Record<StatutoryExportKind, string> = {
  epf_ecr: 'EPF ECR file',
  esi: 'ESI contribution file',
  pt: 'Professional tax statement',
  tds: 'TDS statement',
  form24q: 'Form 24Q data',
  form16: 'Form 16 data',
  register: 'Payroll register with statutory columns',
  tally: 'Payroll journal for Tally',
}

export function statutoryFileName(
  slug: string,
  body: Pick<StatutoryExportBody, 'kind' | 'forMonth' | 'fy' | 'quarter'>,
  month: string | null,
  /** form16 for one person: their employee id (never their PAN), so the file isn't named like the all-staff one. */
  employeeId?: string | null,
): string {
  const person = employeeId ? `-${employeeId.replace(/[^A-Za-z0-9-]+/g, '-')}` : ''
  switch (body.kind) {
    case 'epf_ecr':
      return body.forMonth
        ? `epf-arrear-ecr-${slug}-${body.forMonth}-paid-${month}.txt`
        : `epf-ecr-${slug}-${month}.txt`
    case 'esi':
      return `esi-contributions-${slug}-${month}.csv`
    case 'pt':
      return `professional-tax-${slug}-${month}.csv`
    case 'tds':
      return `tds-${slug}-${month}.csv`
    case 'form24q':
      return `form-24q-data-${slug}-${body.fy}-q${body.quarter}.csv`
    case 'form16':
      return `form-16-data-${slug}-${body.fy}${person}.csv`
    case 'register':
      return `payroll-register-${slug}-${month}.csv`
    case 'tally':
      return `tally-payroll-${slug}-${month}.xml`
  }
}

const BOM = '﻿'
const rupees = (paise: number) => paiseToDecimal(paise)
/** Whole rupees for a file that carries no paise: an amount that isn't whole is refused, never rounded on the way out. */
export function wholeRupees(paise: number): string {
  if (!Number.isSafeInteger(paise) || paise < 0 || paise % 100 !== 0) {
    throw new RangeError('wholeRupees: a whole number of rupees, zero or more')
  }
  return String(paise / 100)
}

// ── EPF: the ECR text file ──────────────────────────────────────────────────────────────────────────────────────────

export const ECR_SEPARATOR = '#~#'
export const ECR_FIELDS = [
  'UAN',
  'Member name',
  'Gross wages',
  'EPF wages',
  'EPS wages',
  'EDLI wages',
  'EPF contribution remitted',
  'EPS contribution remitted',
  'EPF and EPS difference remitted',
  'NCP days',
  'Refund of advances',
] as const
export const ECR_NAME_MAX = 85

export interface EcrRow {
  uan: string
  name: string
  grossWagesPaise: number
  epfWagesPaise: number
  epsWagesPaise: number
  edliWagesPaise: number
  /** The employee's share. */
  epfContributionPaise: number
  /** The employer's share to the pension scheme, and the rest of the employer's share. */
  epsContributionPaise: number
  differencePaise: number
  ncpDays: number
}

/** A member's name as the file can carry it: letters, spaces and full stops, single-spaced. Empty: it can't be used. */
export function ecrName(name: string): string {
  return (
    name
      .normalize('NFKD')
      // An accent goes and its letter stays ("Renée" is "Renee", not "Rene e").
      .replace(/\p{M}+/gu, '')
      .replace(/[^A-Za-z. ]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, ECR_NAME_MAX)
      .trim()
  )
}

/** One member's line. Gross wages are rounded to the rupee (the file carries none smaller); the rest are whole already. */
export function ecrLine(r: EcrRow): string {
  return (
    [
      r.uan,
      ecrName(r.name),
      wholeRupees(Math.round(r.grossWagesPaise / 100) * 100),
      wholeRupees(r.epfWagesPaise),
      wholeRupees(r.epsWagesPaise),
      wholeRupees(r.edliWagesPaise),
      wholeRupees(r.epfContributionPaise),
      wholeRupees(r.epsContributionPaise),
      wholeRupees(r.differencePaise),
      String(r.ncpDays),
      '0',
    ].join(ECR_SEPARATOR) + '\r\n'
  )
}

/**
 * Checks an ECR text file against the file structure and against the rule it was made under. Returns what is wrong,
 * line by line (empty: the file is well formed):
 *   - every line has the eleven fields, separated by "#~#", with no header and no blank line;
 *   - the UAN is twelve digits and appears once; the name is letters, spaces and full stops, 1 to 85 characters;
 *   - every amount is a whole number of rupees, zero or more; NCP days are 0 to 31;
 *   - EPS and EDLI wages are at most the wage ceiling and at most the EPF wages;
 *   - the EPF contribution is the rule's employee rate of the EPF wages, the EPS contribution the rule's pension rate
 *     of the EPS wages, and the difference the rest of the employer's share, each rounded as the rule says.
 */
export function validateEcr(text: string, rule: EpfRule): string[] {
  const problems: string[] = []
  if (rule.epsBp === null) return ['The rule has no pension (EPS) share: an ECR can’t be checked without it.']
  if (text === '') return ['The file is empty.']
  if (!text.endsWith('\n')) problems.push('The last line does not end with a line break.')
  const lines = text.replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n')
  const seen = new Set<string>()
  lines.forEach((line, i) => {
    const at = `Line ${i + 1}`
    if (line.trim() === '') return problems.push(`${at}: blank.`)
    const f = line.split(ECR_SEPARATOR)
    if (f.length !== ECR_FIELDS.length) {
      return problems.push(`${at}: ${f.length} fields, not ${ECR_FIELDS.length}.`)
    }
    const [uan, name] = f as [string, string]
    if (!UAN.test(uan)) problems.push(`${at}: the UAN is not twelve digits.`)
    else if (seen.has(uan)) problems.push(`${at}: the UAN appears more than once.`)
    seen.add(uan)
    if (!/^[A-Za-z. ]{1,85}$/.test(name) || name !== name.trim()) problems.push(`${at}: the member name is not usable.`)
    const numbers = f.slice(2)
    if (numbers.some((v) => !/^(0|[1-9][0-9]*)$/.test(v))) {
      return problems.push(`${at}: an amount is not a whole number.`)
    }
    const [gross, epf, eps, edli, ee, pension, difference, ncp] = numbers.map(Number) as number[]
    const ceiling = rule.wageCeilingPaise / 100
    if (eps! > ceiling) problems.push(`${at}: EPS wages are above the wage ceiling.`)
    if (edli! > ceiling) problems.push(`${at}: EDLI wages are above the wage ceiling.`)
    if (eps! > epf! || edli! > epf!) problems.push(`${at}: EPS or EDLI wages are above the EPF wages.`)
    if (epf! > gross!) problems.push(`${at}: EPF wages are above the gross wages.`)
    if (ncp! > 31) problems.push(`${at}: NCP days are above 31.`)
    const due = (wages: number, bp: number) => contribution(wages * 100, bp, rule.rounding) / 100
    const employer = due(epf!, rule.employerBp)
    const pensionDue = Math.min(employer, due(eps!, rule.epsBp!))
    if (ee !== due(epf!, rule.employeeBp)) {
      problems.push(`${at}: the EPF contribution is not the rate of the EPF wages.`)
    }
    if (pension !== pensionDue) problems.push(`${at}: the EPS contribution is not the rate of the EPS wages.`)
    if (difference !== employer - pensionDue) {
      problems.push(`${at}: the difference is not the employer's share less the EPS contribution.`)
    }
  })
  return problems
}

/**
 * The ARREAR ECR's eight fields. Pay returned for an earlier month is not filed in that month's layout again: EPFO
 * takes arrears as a file of their own, a member a line, with the wages added and the three shares.
 */
export const ECR_ARREAR_FIELDS = [
  'UAN',
  'Member name',
  'Arrear EPF wages',
  'Arrear EPS wages',
  'Arrear EDLI wages',
  'Arrear EPF EE share',
  'Arrear EPF ER share',
  'Arrear EPS share',
] as const

/**
 * One member's line of an arrear ECR: the wages added for the earlier month, the employee's share, the employer's
 * provident fund share, and the employer's pension share.
 */
export function ecrArrearLine(r: Omit<EcrRow, 'grossWagesPaise' | 'ncpDays'>): string {
  return (
    [
      r.uan,
      ecrName(r.name),
      wholeRupees(r.epfWagesPaise),
      wholeRupees(r.epsWagesPaise),
      wholeRupees(r.edliWagesPaise),
      wholeRupees(r.epfContributionPaise),
      wholeRupees(r.differencePaise),
      wholeRupees(r.epsContributionPaise),
    ].join(ECR_SEPARATOR) + '\r\n'
  )
}

/**
 * Checks an arrear ECR against its structure and the rule of the month the arrears are for: eight fields a line, the
 * UAN and name as in the monthly file, whole rupees, and (because a line states an ADDITION to what was filed for the
 * month) each share at most the rule's rate of the wages added, rounded up. A line that adds nothing is an error.
 */
export function validateEcrArrear(text: string, rule: EpfRule): string[] {
  const problems: string[] = []
  if (rule.epsBp === null) return ['The rule has no pension (EPS) share: an ECR can’t be checked without it.']
  if (text === '') return ['The file is empty.']
  if (!text.endsWith('\n')) problems.push('The last line does not end with a line break.')
  const lines = text.replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n')
  const seen = new Set<string>()
  const most = (wages: number, bp: number) => contribution(wages * 100, bp, 'up_rupee') / 100
  lines.forEach((line, i) => {
    const at = `Line ${i + 1}`
    if (line.trim() === '') return problems.push(`${at}: blank.`)
    const f = line.split(ECR_SEPARATOR)
    if (f.length !== ECR_ARREAR_FIELDS.length) {
      return problems.push(`${at}: ${f.length} fields, not ${ECR_ARREAR_FIELDS.length}.`)
    }
    const [uan, name] = f as [string, string]
    if (!UAN.test(uan)) problems.push(`${at}: the UAN is not twelve digits.`)
    else if (seen.has(uan)) problems.push(`${at}: the UAN appears more than once.`)
    seen.add(uan)
    if (!/^[A-Za-z. ]{1,85}$/.test(name) || name !== name.trim()) problems.push(`${at}: the member name is not usable.`)
    const numbers = f.slice(2)
    if (numbers.some((v) => !/^(0|[1-9][0-9]*)$/.test(v))) {
      return problems.push(`${at}: an amount is not a whole number.`)
    }
    const [epf, eps, edli, ee, er, pension] = numbers.map(Number) as number[]
    const ceiling = rule.wageCeilingPaise / 100
    if (epf! + eps! + edli! + ee! + er! + pension! === 0) problems.push(`${at}: the line adds nothing.`)
    if (epf! > ceiling || eps! > ceiling || edli! > ceiling) {
      problems.push(`${at}: arrear wages are above the wage ceiling.`)
    }
    if (eps! > epf! || edli! > epf!) problems.push(`${at}: EPS or EDLI wages are above the EPF wages.`)
    if (ee! > most(epf!, rule.employeeBp)) problems.push(`${at}: the EE share is more than the rate of the wages.`)
    // The pension part of the employer's share may carry a rupee that an earlier return of the same month left behind
    // (the share goes up as a whole): one rupee over is allowed, and the employer's two shares together bound it.
    if (pension! > most(eps!, rule.epsBp!) + 1) {
      problems.push(`${at}: the EPS share is more than the rate of the wages.`)
    }
    if (er! + pension! > most(epf!, rule.employerBp)) {
      problems.push(`${at}: the employer's shares are more than the rate of the wages.`)
    }
  })
  return problems
}

// ── ESI ─────────────────────────────────────────────────────────────────────────────────────────────────────────────

export interface FileSchool {
  name: string
  month: string
}

export interface EsiRow {
  ipNumber: string
  name: string
  /** Days in the month wages were paid for (a half day paid counts as a day). */
  daysPaid: number
  wagesPaise: number
  employeePaise: number
  employerPaise: number
  /** The last working day, when it fell in the month ("2026-09-18"). */
  lastWorkingDay: string | null
}

/** "2026-09-18" → "18/09/2026" */
const dmy = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`

/** The six columns of ESIC's monthly-contribution sheet, in its order, then each person's two contributions. */
export const ESI_COLUMNS = [
  'IP Number',
  'IP Name',
  'No of Days for which wages paid/payable during the month',
  'Total Monthly Wages',
  'Reason Code for Zero workings days',
  'Last Working Day',
  'Employee contribution',
  'Employer contribution',
] as const

export const esiHeader = () => BOM + csvRow([...ESI_COLUMNS])

/**
 * One insured person. Wages are whole rupees. The reason code is 0 when wages were paid for at least one day; for a
 * month with no paid day it is left EMPTY for the office to fill in from ESIC's own list (and the person is listed as
 * an exception): School OS does not guess why someone was not paid.
 */
export function esiRow(r: EsiRow): string {
  return csvRow([
    r.ipNumber,
    r.name,
    r.daysPaid,
    wholeRupees(r.wagesPaise),
    r.daysPaid > 0 ? 0 : '',
    r.lastWorkingDay ? dmy(r.lastWorkingDay) : '',
    rupees(r.employeePaise),
    rupees(r.employerPaise),
  ])
}

/** Someone whose ESI the rows above leave out, and why (no insured-person number on file; arrears for an earlier month). */
export interface EsiOutside {
  employeeId: string
  name: string
  reason: string
  wagesPaise: number
  employeePaise: number
  employerPaise: number
}

export function esiFooter(
  totals: { rows: number; wagesPaise: number; employeePaise: number; employerPaise: number },
  outside: readonly EsiOutside[],
): string {
  return (
    csvRow([
      `Total of ${totals.rows} insured ${totals.rows === 1 ? 'person' : 'persons'}`,
      '',
      '',
      wholeRupees(totals.wagesPaise),
      '',
      '',
      rupees(totals.employeePaise),
      rupees(totals.employerPaise),
    ]) +
    outside
      .map((m) =>
        csvRow([
          'Not in this file',
          `${m.name} (${m.employeeId})`,
          m.reason,
          wholeRupees(m.wagesPaise),
          '',
          '',
          rupees(m.employeePaise),
          rupees(m.employerPaise),
        ]),
      )
      .join('')
  )
}

// ── Professional tax ────────────────────────────────────────────────────────────────────────────────────────────────

export interface PtRow {
  employeeId: string
  name: string
  grossPaise: number
  ptPaise: number
  /** An earlier month the tax is for, when it was taken with pay returned for it. */
  forMonth: string | null
}

export function ptHeader(school: FileSchool & { state: string | null; registration: string | null }): string {
  return (
    BOM +
    csvRow(['Professional tax statement', school.name]) +
    csvRow(['Month', monthLabel(school.month)]) +
    csvRow(['State', school.state ?? 'Not set']) +
    csvRow(['Registration', school.registration ?? 'Not on file']) +
    csvRow([]) +
    csvRow(['Sl no', 'Employee ID', 'Name', 'Gross pay', 'Professional tax', 'For month'])
  )
}

export const ptRow = (r: PtRow, n: number) =>
  csvRow([n, r.employeeId, r.name, rupees(r.grossPaise), rupees(r.ptPaise), r.forMonth ? monthLabel(r.forMonth) : ''])

export function ptFooter(
  totals: { rows: number; ptPaise: number },
  slabs: readonly { fromPaise: number; amountPaise: number; members: number; totalPaise: number }[],
): string {
  return (
    csvRow([`Total of ${totals.rows} ${totals.rows === 1 ? 'row' : 'rows'}`, '', '', '', rupees(totals.ptPaise), '']) +
    csvRow([]) +
    csvRow(['By slab (this month’s pay)', 'Gross pay (from)', 'Tax a person', 'Persons', 'Tax']) +
    slabs.map((s) => csvRow(['', rupees(s.fromPaise), rupees(s.amountPaise), s.members, rupees(s.totalPaise)])).join('')
  )
}

// ── TDS: a month, a quarter (Form 24Q) or a year (Form 16) ──────────────────────────────────────────────────────────

export interface TdsRow {
  /** Empty when no PAN is on file: the row is still written, and the person is listed as an exception. */
  pan: string
  employeeId: string
  name: string
  month: string
  /** Salary day. */
  paidOn: string | null
  grossPaise: number
  tdsPaise: number
}

export const PAN_NOT_ON_FILE = 'PAN not on file'

export function tdsHeader(school: FileSchool & { tan: string | null; title: string; period: string }): string {
  return (
    BOM +
    csvRow([school.title, school.name]) +
    csvRow(['Period', school.period]) +
    csvRow(['TAN', school.tan ?? 'Not on file']) +
    csvRow(['Section', '192 (salaries)']) +
    csvRow([]) +
    csvRow(['Sl no', 'PAN', 'Employee ID', 'Name', 'Month', 'Date of payment', 'Amount paid', 'Tax deducted'])
  )
}

export const tdsRow = (r: TdsRow, n: number) =>
  csvRow([
    n,
    r.pan || PAN_NOT_ON_FILE,
    r.employeeId,
    r.name,
    monthLabel(r.month),
    r.paidOn ? dmy(r.paidOn) : '',
    rupees(r.grossPaise),
    rupees(r.tdsPaise),
  ])

export const tdsFooter = (totals: { rows: number; grossPaise: number; tdsPaise: number }) =>
  csvRow([
    `Total of ${totals.rows} ${totals.rows === 1 ? 'row' : 'rows'}`,
    '',
    '',
    '',
    '',
    '',
    rupees(totals.grossPaise),
    rupees(totals.tdsPaise),
  ])

export interface Form16Row {
  pan: string
  employeeId: string
  name: string
  /** First and last locked payroll month of the year the person was paid in. */
  from: string
  to: string
  months: number
  grossPaise: number
  pfEmployeePaise: number
  ptPaise: number
  /** Pay and tax by quarter of the financial year (April–June first). */
  quarterGrossPaise: [number, number, number, number]
  quarterTdsPaise: [number, number, number, number]
  tdsPaise: number
}

export function form16Header(school: {
  name: string
  fy: string
  tan: string | null
  monthsCovered: readonly string[]
}): string {
  return (
    BOM +
    csvRow(['Form 16 data', school.name]) +
    csvRow(['Financial year', school.fy]) +
    csvRow(['TAN', school.tan ?? 'Not on file']) +
    csvRow([
      'Locked payroll months covered',
      school.monthsCovered.length ? school.monthsCovered.map(monthLabel).join('; ') : 'None',
    ]) +
    csvRow([]) +
    csvRow([
      'Sl no',
      'PAN',
      'Employee ID',
      'Name',
      'From',
      'To',
      'Months',
      'Gross salary paid',
      'Provident fund (employee)',
      'Professional tax',
      'Amount paid Q1',
      'Amount paid Q2',
      'Amount paid Q3',
      'Amount paid Q4',
      'Tax deducted Q1',
      'Tax deducted Q2',
      'Tax deducted Q3',
      'Tax deducted Q4',
      'Tax deducted in the year',
    ])
  )
}

export const form16Row = (r: Form16Row, n: number) =>
  csvRow([
    n,
    r.pan || PAN_NOT_ON_FILE,
    r.employeeId,
    r.name,
    monthLabel(r.from),
    monthLabel(r.to),
    r.months,
    rupees(r.grossPaise),
    rupees(r.pfEmployeePaise),
    rupees(r.ptPaise),
    ...r.quarterGrossPaise.map(rupees),
    ...r.quarterTdsPaise.map(rupees),
    rupees(r.tdsPaise),
  ])

export const form16Footer = (totals: {
  rows: number
  grossPaise: number
  pfEmployeePaise: number
  ptPaise: number
  quarterGrossPaise: readonly number[]
  quarterTdsPaise: readonly number[]
  tdsPaise: number
}) =>
  csvRow([
    `Total of ${totals.rows} ${totals.rows === 1 ? 'person' : 'people'}`,
    '',
    '',
    '',
    '',
    '',
    '',
    rupees(totals.grossPaise),
    rupees(totals.pfEmployeePaise),
    rupees(totals.ptPaise),
    ...totals.quarterGrossPaise.map(rupees),
    ...totals.quarterTdsPaise.map(rupees),
    rupees(totals.tdsPaise),
  ])

// ── The register with statutory columns ─────────────────────────────────────────────────────────────────────────────

export interface RegisterRow {
  employeeId: string
  name: string
  designation: string | null
  daysPaid: number
  lopDays: number
  basicPaise: number
  allowancesPaise: number
  reimbursementsPaise: number
  grossPaise: number
  pfPaise: number
  esiPaise: number
  ptPaise: number
  tdsPaise: number
  otherPaise: number
  deductionsPaise: number
  netPaise: number
  pfWagesPaise: number
  employerEpsPaise: number
  employerEpfPaise: number
  esiWagesPaise: number
  employerEsiPaise: number
}

const REGISTER_MONEY = [
  'basicPaise',
  'allowancesPaise',
  'reimbursementsPaise',
  'grossPaise',
  'pfPaise',
  'esiPaise',
  'ptPaise',
  'tdsPaise',
  'otherPaise',
  'deductionsPaise',
  'netPaise',
  'pfWagesPaise',
  'employerEpsPaise',
  'employerEpfPaise',
  'esiWagesPaise',
  'employerEsiPaise',
] as const satisfies readonly (keyof RegisterRow)[]

export type RegisterTotals = Record<(typeof REGISTER_MONEY)[number], number>

export const zeroRegisterTotals = (): RegisterTotals =>
  Object.fromEntries(REGISTER_MONEY.map((k) => [k, 0])) as RegisterTotals

export function addRegisterRow(totals: RegisterTotals, r: RegisterRow): RegisterTotals {
  for (const k of REGISTER_MONEY) totals[k] += r[k]
  return totals
}

export function registerHeader(school: FileSchool): string {
  return (
    BOM +
    csvRow(['Payroll register', school.name]) +
    csvRow(['Month', monthLabel(school.month)]) +
    csvRow([]) +
    csvRow([
      'Sl no',
      'Employee ID',
      'Name',
      'Designation',
      'Days paid',
      'Loss of pay days',
      'Basic',
      'Allowances',
      'Reimbursements',
      'Gross',
      'PF',
      'ESI',
      'Professional tax',
      'TDS',
      'Other deductions',
      'Total deductions',
      'Net pay',
      'PF wages',
      'Employer EPS',
      'Employer EPF',
      'ESI wages',
      'Employer ESI',
    ])
  )
}

export const registerRow = (r: RegisterRow, n: number) =>
  csvRow([
    n,
    r.employeeId,
    r.name,
    r.designation ?? '',
    r.daysPaid,
    r.lopDays,
    ...REGISTER_MONEY.map((k) => rupees(r[k])),
  ])

export const registerFooter = (rows: number, totals: RegisterTotals) =>
  csvRow([`Total of ${rows} staff`, '', '', '', '', '', ...REGISTER_MONEY.map((k) => rupees(totals[k]))])

// ── Tally: the month's payroll journal ──────────────────────────────────────────────────────────────────────────────

/** A run's totals as the journal posts them. Every amount is paise, zero or more. */
export interface PayrollJournal {
  /** Earnings other than reimbursements, and reimbursements. */
  salariesPaise: number
  reimbursementsPaise: number
  employerPfPaise: number
  employerEsiPaise: number
  pfEmployeePaise: number
  esiEmployeePaise: number
  ptPaise: number
  tdsPaise: number
  /** Every other deduction: loan and advance instalments, adjustments, pay recovered. */
  otherDeductionsPaise: number
  netPaise: number
}

export const TALLY_PAYROLL_LEDGERS = {
  salaries: { name: 'Salaries and Wages', parent: 'Indirect Expenses' },
  reimbursements: { name: 'Staff Reimbursements', parent: 'Indirect Expenses' },
  employerPf: { name: 'Employer PF Contribution', parent: 'Indirect Expenses' },
  employerEsi: { name: 'Employer ESI Contribution', parent: 'Indirect Expenses' },
  pfPayable: { name: 'PF Payable', parent: 'Current Liabilities' },
  esiPayable: { name: 'ESI Payable', parent: 'Current Liabilities' },
  ptPayable: { name: 'Professional Tax Payable', parent: 'Duties & Taxes' },
  tdsPayable: { name: 'TDS Payable on Salaries', parent: 'Duties & Taxes' },
  recoveries: { name: 'Salary Advances and Recoveries', parent: 'Loans & Advances (Asset)' },
  salaryPayable: { name: 'Salaries Payable', parent: 'Current Liabilities' },
} as const

/**
 * The journal's entries: debits (the cost of the month: pay, reimbursements, the employer's contributions) and
 * credits (what is owed: each statutory payable with BOTH shares, other recoveries, and net pay). Entries of nothing
 * are left out. Throws when the two sides differ: a journal that doesn't balance is never written.
 */
export function payrollJournalEntries(j: PayrollJournal): { ledger: string; paise: number; debit: boolean }[] {
  const L = TALLY_PAYROLL_LEDGERS
  const entries = [
    { ledger: L.salaries.name, paise: j.salariesPaise, debit: true },
    { ledger: L.reimbursements.name, paise: j.reimbursementsPaise, debit: true },
    { ledger: L.employerPf.name, paise: j.employerPfPaise, debit: true },
    { ledger: L.employerEsi.name, paise: j.employerEsiPaise, debit: true },
    { ledger: L.pfPayable.name, paise: j.pfEmployeePaise + j.employerPfPaise, debit: false },
    { ledger: L.esiPayable.name, paise: j.esiEmployeePaise + j.employerEsiPaise, debit: false },
    { ledger: L.ptPayable.name, paise: j.ptPaise, debit: false },
    { ledger: L.tdsPayable.name, paise: j.tdsPaise, debit: false },
    { ledger: L.recoveries.name, paise: j.otherDeductionsPaise, debit: false },
    { ledger: L.salaryPayable.name, paise: j.netPaise, debit: false },
  ]
  if (entries.some((e) => !Number.isSafeInteger(e.paise) || e.paise < 0)) {
    throw new RangeError('payrollJournalEntries: every amount is whole paise, zero or more')
  }
  const side = (debit: boolean) => entries.filter((e) => e.debit === debit).reduce((sum, e) => sum + e.paise, 0)
  if (side(true) !== side(false)) throw new Error('payrollJournalEntries: the journal doesn’t balance')
  return entries.filter((e) => e.paise > 0)
}
