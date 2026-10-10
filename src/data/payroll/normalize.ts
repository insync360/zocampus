// Prompt 29's API records → the app's shapes (src/mock/types.ts). Pure. Staff ids go through the demo bridge
// (src/data/people/bridge.ts). Paise become rupees and half days become days (÷ 2: a loss of pay may be 0.5).
import {
  COMPONENT_CODE,
  monthStart,
  PAYROLL_EXCEPTION_LABEL,
  RESERVED_CODES,
  type ApiBankAccount,
  type ApiNotOnPayroll,
  type ApiPayrollRow,
  type ApiPayrollRun,
  type ApiPayslip,
  type ApiResolvedStructure,
  type ApiSalaryTemplate,
  type PayLine,
  type SalaryComponent as ApiSalaryComponent,
} from '@shared/payroll'
import { formatINR } from '@/lib/format'
import type { LineItem, SalaryAssignment, SalaryComponent, SalaryTemplateId, Staff } from '@/mock/types'
import type { Bridge } from '@/data/people/bridge'
import type { CachedBank, CachedNotOnPayroll, CachedPayrollRow, CachedPayslip, CachedRun, CachedTemplate } from '@/store/payrollCache'
import { staffIdOf } from '@/data/hr/normalize'

const rupees = (paise: number) => paise / 100

/** none, draft and calculated are the app's 'open'; locked and published its 'processed'. */
export function runFrom(r: ApiPayrollRun): CachedRun {
  const processed = r.status === 'locked' || r.status === 'published'
  return {
    month: r.month,
    status: processed ? 'processed' : 'open',
    ...(r.lockedOn ? { lockedOn: r.lockedOn } : {}),
    ...(r.publishedOn ? { payslipsOn: r.publishedOn } : {}),
    ...(processed && r.payDate ? { paidOn: r.payDate } : {}),
    apiId: r.id,
    apiStatus: r.status,
    origin: r.origin,
    monthDays: r.monthDays,
    workingDays: r.workingDays,
    headcount: r.headcount,
    gross: rupees(r.grossPaise),
    deductions: rupees(r.deductionsPaise),
    net: rupees(r.netPaise),
    netPaise: r.netPaise,
    grossPaise: r.grossPaise,
    deductionsPaise: r.deductionsPaise,
    digest: r.digest ?? null,
    ...(r.lockedByName ? { lockedByName: r.lockedByName } : {}),
    ...(r.calculatedByName ? { calculatedByName: r.calculatedByName } : {}),
  }
}

export function rowFrom(r: ApiPayrollRow, bridge: Bridge): CachedPayrollRow {
  return {
    staffId: staffIdOf(r.staff, bridge),
    daysPaid: r.paidHalfDays / 2,
    lopDays: r.lopHalfDays / 2,
    basic: rupees(r.basicPaise),
    allowances: rupees(r.allowancesPaise),
    reimbursements: rupees(r.reimbursementsPaise),
    gross: rupees(r.grossPaise),
    pf: rupees(r.pfPaise),
    esi: rupees(r.esiPaise),
    pt: rupees(r.ptPaise),
    tds: rupees(r.tdsPaise),
    other: rupees(r.otherPaise),
    net: rupees(r.netPaise),
    exceptions: r.exceptions.map((x) => PAYROLL_EXCEPTION_LABEL[x.code] ?? x.code),
    payslipId: r.payslipId,
    staffName: r.staff.name,
    employeeId: r.staff.employeeId,
    designation: r.staff.designation ?? '',
    department: r.staff.department ?? '',
    monthDays: r.monthDays,
    earningLines: r.earnings,
    deductionLines: r.deductions,
    lopDates: r.lopDays,
    exceptionDetails: r.exceptions,
    hasBank: r.hasBank,
  }
}

export const notOnPayrollFrom = (list: readonly ApiNotOnPayroll[] | undefined): CachedNotOnPayroll[] =>
  (list ?? []).map((n) => ({
    name: n.staff.name,
    reason: n.reason,
    ...(n.amountPaise !== undefined ? { amount: rupees(n.amountPaise) } : {}),
  }))

export const lineItems = (lines: readonly PayLine[]): LineItem[] => lines.map((l) => ({ name: l.label, amount: rupees(l.amountPaise) }))

export function payslipFrom(p: ApiPayslip, bridge: Bridge): CachedPayslip {
  return {
    id: p.id,
    staffId: staffIdOf(p.staff, bridge),
    month: p.month,
    earnings: lineItems(p.earnings),
    deductions: lineItems(p.deductions),
    net: rupees(p.netPaise),
    gross: rupees(p.grossPaise),
    totalDeductions: rupees(p.deductionsPaise),
    paidOn: p.paidOn ?? '',
    hasPaidOn: p.paidOn !== null,
    runStatus: p.runStatus,
    staffName: p.staff.name,
    employeeId: p.staff.employeeId,
    designation: p.staff.designation ?? '',
    department: p.staff.department ?? '',
    joiningDate: p.staff.joiningDate,
    monthDays: p.monthDays,
    daysPaid: p.paidHalfDays / 2,
    lopDays: p.lopHalfDays / 2,
    lopDates: p.lopDays,
    bank: p.bank,
  }
}

export const bankFrom = (a: ApiBankAccount): CachedBank => ({
  holderName: a.holderName,
  bankName: a.bankName,
  ifsc: a.ifsc,
  accountLast4: a.accountLast4,
  updatedOn: a.updatedOn,
})

// ── Templates ───────────────────────────────────────────────────────────────────────────────────────────────────────

const noteOf = (c: ApiSalaryComponent): string | undefined =>
  c.capPaise !== undefined && c.capPaise !== null
    ? `Up to ${formatINR(rupees(c.capPaise))} a month`
    : c.minGrossPaise !== undefined && c.minGrossPaise !== null
      ? `When gross is ${formatINR(rupees(c.minGrossPaise))} or more`
      : undefined

/** An API component as the app's: basis points → %, paise → rupees, pay → kind and unit, type → the deduction flag. */
export function componentFrom(c: ApiSalaryComponent): SalaryComponent {
  const note = noteOf(c)
  return {
    id: c.code,
    name: c.name,
    kind: c.pay,
    value: c.calc === 'percent_of_basic' ? c.value / 100 : rupees(c.value),
    unit: c.calc === 'percent_of_basic' ? 'percent' : c.pay === 'variable' ? 'day' : c.pay === 'claim' ? 'cap' : 'month',
    ...(c.type === 'deduction' ? { deduction: true } : {}),
    ...(note ? { note } : {}),
  }
}

/** Basic is not a component on the server (it is the person's own): the app shows it as the first row. */
export const BASIC_ROW: SalaryComponent = { id: 'basic', name: 'Basic', kind: 'fixed', value: 0, unit: 'staff', note: 'From the staff record' }

export const componentsFrom = (list: readonly ApiSalaryComponent[]): SalaryComponent[] => [BASIC_ROW, ...list.map(componentFrom)]

function codeFor(c: SalaryComponent, taken: Set<string>): string {
  if (COMPONENT_CODE.test(c.id) && !(RESERVED_CODES as readonly string[]).includes(c.id) && !taken.has(c.id)) return c.id
  const slug =
    c.name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^[^a-z]+/, '')
      .replace(/_+$/, '')
      .slice(0, 20) || 'component'
  let code = (RESERVED_CODES as readonly string[]).includes(slug) ? `${slug}_x` : slug
  for (let n = 2; taken.has(code); n++) code = `${slug.slice(0, 20)}_${n}`
  return code
}

/**
 * The app's components as the API takes them. The Basic row is display only and never sent. A component the server
 * already has keeps its cap and threshold (the editor doesn't show them); a new one gets a code from its name.
 */
export function componentsToApi(list: readonly SalaryComponent[], existing: readonly ApiSalaryComponent[]): ApiSalaryComponent[] {
  const known = new Map(existing.map((c) => [c.code, c]))
  const taken = new Set<string>()
  return list
    .filter((c) => c.unit !== 'staff')
    .map((c) => {
      const code = codeFor(c, taken)
      taken.add(code)
      const before = known.get(code)
      const percent = c.unit === 'percent'
      return {
        code,
        name: c.name.trim(),
        type: c.deduction ? ('deduction' as const) : ('earning' as const),
        pay: c.deduction || percent ? ('fixed' as const) : c.kind,
        calc: percent ? ('percent_of_basic' as const) : ('amount' as const),
        value: Math.round(c.value * 100),
        ...(before && before.capPaise !== undefined && before.capPaise !== null ? { capPaise: before.capPaise } : {}),
        ...(before && before.minGrossPaise !== undefined && before.minGrossPaise !== null ? { minGrossPaise: before.minGrossPaise } : {}),
      }
    })
}

export function templateFrom(t: ApiSalaryTemplate): CachedTemplate {
  return {
    // The school's own keys; the mock's five are the defaults.
    id: t.key as SalaryTemplateId,
    name: t.name,
    description: t.description,
    basicRange: [rupees(t.basicMinPaise), rupees(t.basicMaxPaise)],
    components: componentsFrom(t.components),
    changes: t.scheduled.map((c) => ({
      id: `${t.key}:${c.effectiveMonth}`,
      effectiveFrom: monthStart(c.effectiveMonth),
      summary: c.summary ?? 'Components changed',
      components: componentsFrom(c.components),
      by: c.byName,
      on: c.on,
    })),
    apiComponents: t.components,
    effectiveMonth: t.effectiveMonth,
  }
}

export function assignmentFrom(staffId: string, s: ApiResolvedStructure): SalaryAssignment {
  return { staffId, templateId: (s.templateKey ?? '') as SalaryTemplateId, effectiveFrom: monthStart(s.effectiveMonth) }
}

/** A structure's full-month lines as the staff record's salary (basic, the other earnings, the deductions). */
export function salaryFrom(s: Pick<ApiResolvedStructure, 'basicPayPaise' | 'earnings' | 'deductions'>): Staff['salary'] {
  return {
    basic: rupees(s.basicPayPaise),
    allowances: s.earnings.filter((e) => e.code !== 'basic').map((e) => ({ name: e.name, amount: rupees(e.amountPaise) })),
    deductions: s.deductions.map((d) => ({ name: d.name, amount: rupees(d.amountPaise) })),
  }
}
