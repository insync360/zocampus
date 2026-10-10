// Reading runs and payslips as they are stored (Prompt 29; PRD HR-4, HR-6). A payslip is its row and its lines, exactly
// as calculated; once its run is locked neither ever changes, so what the office locked, what the person sees on Me and
// what prints are the same rows.
//
// Bank details: a row of the register says only WHETHER an account is on file; a payslip carries the bank's name and
// the account's last four digits. The number itself is opened only by src/payroll/bank.ts.
import { sql, type SQL } from 'drizzle-orm'
import {
  rowColumns,
  type ApiNotOnPayroll,
  type ApiPayrollRow,
  type ApiPayrollRun,
  type ApiPayslip,
  type LopDay,
  type PayLine,
  type PayrollException,
  type PayrollRunOrigin,
  type PayrollRunStatus,
} from '@shared/payroll'
import type { SchoolScope } from '../db/school-scope'
import { istDateOf } from '../lib/clock'

export interface RunRow extends Record<string, unknown> {
  id: string
  month: string
  origin: PayrollRunOrigin
  status: PayrollRunStatus
  month_days: number
  working_days: number
  as_of: string | null
  pay_date: string | null
  calc_digest: string | null
  not_on_payroll: ApiNotOnPayroll[]
  headcount: number
  gross_paise: string | number
  deductions_paise: string | number
  net_paise: string | number
  calculated_by_name: string | null
  calculated_at: Date | string | null
  locked_by_name: string | null
  locked_at: Date | string | null
  published_by_name: string | null
  published_at: Date | string | null
}

export const SELECT_RUN = sql`
  SELECT r.id, r.month, r.origin, r.status, r.month_days, r.working_days, r.as_of::text AS as_of,
         r.pay_date::text AS pay_date, r.calc_digest, r.not_on_payroll, r.headcount, r.gross_paise, r.deductions_paise, r.net_paise,
         r.calculated_by_name, r.calculated_at, r.locked_by_name, r.locked_at, r.published_by_name, r.published_at
    FROM payroll_runs r`

const day = (v: Date | string | null) => (v === null ? null : istDateOf(new Date(v)))

export function toRun(r: RunRow): ApiPayrollRun {
  return {
    id: r.id,
    month: r.month,
    status: r.status,
    origin: r.origin,
    monthDays: Number(r.month_days),
    workingDays: Number(r.working_days),
    asOf: r.as_of,
    payDate: r.pay_date,
    headcount: Number(r.headcount),
    grossPaise: Number(r.gross_paise),
    deductionsPaise: Number(r.deductions_paise),
    netPaise: Number(r.net_paise),
    // A history run's digest is a placeholder: nothing was calculated here.
    digest: r.origin === 'run' ? r.calc_digest : null,
    calculatedOn: day(r.calculated_at),
    calculatedByName: r.calculated_by_name,
    lockedOn: day(r.locked_at),
    lockedByName: r.locked_by_name,
    publishedOn: day(r.published_at),
    publishedByName: r.published_by_name,
  }
}

interface SlipRow extends Record<string, unknown> {
  id: string
  run_id: string
  run_status: PayrollRunStatus
  pay_date: string | null
  staff_id: string
  month: string
  employee_id: string
  staff_name: string
  designation: string | null
  department: string | null
  joining_date: string
  month_days: number
  paid_half_days: number
  lop_half_days: number
  lop_days: LopDay[]
  exceptions: PayrollException[]
  gross_paise: string | number
  deductions_paise: string | number
  net_paise: string | number
  bank_name: string | null
  bank_account_last4: string | null
}

const SELECT_SLIP = sql`
  SELECT p.id, p.run_id, r.status AS run_status, r.pay_date::text AS pay_date, p.staff_id, p.month, p.employee_id,
         p.staff_name, p.designation, p.department, p.joining_date::text AS joining_date, p.month_days,
         p.paid_half_days, p.lop_half_days, p.lop_days, p.exceptions, p.gross_paise, p.deductions_paise, p.net_paise,
         p.bank_name, p.bank_account_last4
    FROM payslips p JOIN payroll_runs r ON r.school_id = p.school_id AND r.id = p.run_id`

interface LineRow extends Record<string, unknown> {
  payslip_id: string
  kind: 'earning' | 'deduction'
  code: string
  label: string
  amount_paise: string | number
  full_paise: string | number | null
  for_month: string | null
  half_days: number | null
}

/** A payslip's line as the API gives it: never the ids of the claim, adjustment or loan behind it. */
const toLine = (l: LineRow): PayLine => ({
  kind: l.kind,
  code: l.code,
  label: l.label,
  amountPaise: Number(l.amount_paise),
  ...(l.full_paise !== null ? { fullPaise: Number(l.full_paise) } : {}),
  ...(l.for_month !== null ? { forMonth: l.for_month, halfDays: Number(l.half_days) } : {}),
})

async function linesOf({ tx }: SchoolScope, where: SQL): Promise<Map<string, PayLine[]>> {
  const { rows } = await tx.execute<LineRow>(sql`
    SELECT l.payslip_id, l.kind, l.code, l.label, l.amount_paise, l.full_paise, l.for_month, l.half_days
      FROM payslip_lines l WHERE ${where} ORDER BY l.payslip_id, l.sort`)
  const map = new Map<string, PayLine[]>()
  for (const r of rows) {
    const list = map.get(r.payslip_id)
    if (list) list.push(toLine(r))
    else map.set(r.payslip_id, [toLine(r)])
  }
  return map
}

const staffOf = (s: SlipRow) => ({
  id: s.staff_id,
  employeeId: s.employee_id,
  name: s.staff_name,
  designation: s.designation,
  department: s.department,
})

function toPayslip(s: SlipRow, lines: readonly PayLine[]): ApiPayslip {
  return {
    id: s.id,
    month: s.month,
    runStatus: s.run_status,
    staff: { ...staffOf(s), joiningDate: s.joining_date },
    monthDays: Number(s.month_days),
    paidHalfDays: Number(s.paid_half_days),
    lopHalfDays: Number(s.lop_half_days),
    lopDays: s.lop_days,
    earnings: lines.filter((l) => l.kind === 'earning'),
    deductions: lines.filter((l) => l.kind === 'deduction'),
    grossPaise: Number(s.gross_paise),
    deductionsPaise: Number(s.deductions_paise),
    netPaise: Number(s.net_paise),
    paidOn: s.pay_date,
    bank: s.bank_name && s.bank_account_last4 ? { bankName: s.bank_name, accountLast4: s.bank_account_last4 } : null,
  }
}

/** A run's register: one row per payslip, by name. */
export async function runRows(scope: SchoolScope, runId: string): Promise<ApiPayrollRow[]> {
  const { rows } = await scope.tx.execute<SlipRow>(
    sql`${SELECT_SLIP} WHERE p.run_id = ${runId} ORDER BY p.staff_name, p.id`,
  )
  const lines = await linesOf(scope, sql`l.run_id = ${runId}`)
  return rows.map((s) => {
    const mine = lines.get(s.id) ?? []
    return {
      payslipId: s.id,
      staff: staffOf(s),
      monthDays: Number(s.month_days),
      paidHalfDays: Number(s.paid_half_days),
      lopHalfDays: Number(s.lop_half_days),
      lopDays: s.lop_days,
      ...rowColumns(mine),
      earnings: mine.filter((l) => l.kind === 'earning'),
      deductions: mine.filter((l) => l.kind === 'deduction'),
      exceptions: s.exceptions,
      hasBank: s.bank_name !== null,
    }
  })
}

/** One payslip, with whose it is (for the route's check). Null when there is none. */
export async function getPayslip(scope: SchoolScope, id: string): Promise<ApiPayslip | null> {
  const { rows } = await scope.tx.execute<SlipRow>(sql`${SELECT_SLIP} WHERE p.id = ${id}`)
  if (!rows[0]) return null
  return toPayslip(rows[0], (await linesOf(scope, sql`l.payslip_id = ${id}`)).get(id) ?? [])
}

/** How many of a person's payslips a list returns: ten years of months. */
const LIST_LIMIT = 120

/**
 * A person's payslips, newest first. `publishedOnly`: what the person themselves sees (a payslip is theirs to see once
 * the office has published it); otherwise every locked one (the office's view of a staff member).
 */
export async function payslipsOf(scope: SchoolScope, staffId: string, publishedOnly: boolean): Promise<ApiPayslip[]> {
  const { rows } = await scope.tx.execute<SlipRow>(sql`${SELECT_SLIP}
     WHERE p.staff_id = ${staffId}
       AND r.status IN (${publishedOnly ? sql`'published'` : sql`'locked', 'published'`})
     ORDER BY p.month DESC LIMIT ${LIST_LIMIT}`)
  if (!rows.length) return []
  const lines = await linesOf(scope, sql`l.payslip_id = ANY(${sql.param(rows.map((r) => r.id))}::uuid[])`)
  return rows.map((s) => toPayslip(s, lines.get(s.id) ?? []))
}
