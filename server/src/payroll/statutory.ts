// A payroll month's statutory figures (Prompt 30; PRD HR-5): EPF, ESI, professional tax and TDS as the month's run
// recorded them (payslip_statutory: written with the payslips, frozen with them), what stands in the way of each file,
// and Form 16's list for a financial year. Everything here READS stored rows: nothing is worked out again, so a rule
// or an identifier entered later never moves a locked month's figure. The employee's side is, to the paisa, the
// payslips' own pf / esi / pt / tds lines (the database checks it when the run locks), so the totals here are the
// register's columns.
//
// Identifiers: only whether one is on file. A value is opened by the files alone (src/payroll/statutory-export.ts).
//
// Repositories take a SchoolScope (withSchool); the routes decide who may call them.
import { sql } from 'drizzle-orm'
import { formatINR } from '@shared/format'
import { monthLabel, type PayrollRunOrigin, type PayrollRunStatus } from '@shared/payroll'
import {
  financialYearMonths,
  financialYearOf,
  STATUTORY_EXPORT_KINDS,
  type ApiForm16,
  type ApiForm16Row,
  type ApiStatutoryMonth,
  type StatutoryException,
  type StatutoryExportKind,
  type StatutoryMonthState,
} from '@shared/statutory'
import { dueDate } from '@shared/statutory-rules'
import type { RunStatutory } from '../db/payroll-schema'
import type { SchoolScope } from '../db/school-scope'
import { toHrStaff } from '../hr/common'
import { rulesInForce, statutorySettings } from './statutory-rules'

const money = (paise: number) => formatINR(paise / 100)

export interface StatutoryRun {
  id: string
  month: string
  status: PayrollRunStatus
  origin: PayrollRunOrigin
  payDate: string | null
  statutory: RunStatutory | null
  /** Whether the run has statutory rows (a run locked before they were kept has none). */
  recorded: boolean
}

interface RunRow extends Record<string, unknown> {
  id: string
  month: string
  status: PayrollRunStatus
  origin: PayrollRunOrigin
  pay_date: string | null
  statutory: RunStatutory | null
  recorded: boolean
}

const SELECT_RUN = sql`
  SELECT r.id, r.month, r.status, r.origin, r.pay_date::text AS pay_date, r.statutory,
         EXISTS (SELECT 1 FROM payslip_statutory s WHERE s.school_id = r.school_id AND s.run_id = r.id) AS recorded
    FROM payroll_runs r`

const toRun = (r: RunRow): StatutoryRun => ({
  id: r.id,
  month: r.month,
  status: r.status,
  origin: r.origin,
  payDate: r.pay_date,
  statutory: r.statutory,
  recorded: r.recorded,
})

export async function statutoryRunById({ tx }: SchoolScope, id: string): Promise<StatutoryRun | null> {
  const { rows } = await tx.execute<RunRow>(sql`${SELECT_RUN} WHERE r.id = ${id}`)
  return rows[0] ? toRun(rows[0]) : null
}

export const isLocked = (run: Pick<StatutoryRun, 'status'>) => run.status === 'locked' || run.status === 'published'

/** A member's name the ECR can carry has a letter in it (shared/statutory.ts ecrName keeps letters, spaces and dots). */
export const NAME_USABLE = sql`p.staff_name ~ '[A-Za-z]'`

/** The months whose files can be made: locked, with statutory records. Newest first. */
export async function statutoryMonths({ tx }: SchoolScope): Promise<string[]> {
  const { rows } = await tx.execute<{ month: string }>(sql`
    SELECT r.month FROM payroll_runs r
     WHERE r.status IN ('locked', 'published')
       AND EXISTS (SELECT 1 FROM payslip_statutory s WHERE s.school_id = r.school_id AND s.run_id = r.id)
     ORDER BY r.month DESC LIMIT 240`)
  return rows.map((r) => r.month)
}

const NOT_LOCKED = 'Lock the payroll run first: a file is made from a locked month.'
const NOT_RECORDED =
  'This month was locked before statutory records were kept, so no file can be made from it. Its payslips are unchanged.'

/** GET /payroll/statutory?month= */
export async function statutoryMonth(scope: SchoolScope, month: string): Promise<ApiStatutoryMonth> {
  const { tx } = scope
  const { rows: runs } = await tx.execute<RunRow>(sql`${SELECT_RUN} WHERE r.month = ${month}`)
  const run = runs[0] ? toRun(runs[0]) : null
  const months = await statutoryMonths(scope)
  const inForce = await rulesInForce(scope, month)
  // The rules the run was calculated with; a month not run yet (or a history month) shows the rules in force in it.
  const { rules, origins } = run?.statutory ?? inForce
  const state: StatutoryMonthState =
    !run || run.status === 'draft'
      ? 'not_run'
      : !run.recorded
        ? isLocked(run)
          ? 'not_recorded'
          : 'not_run'
        : isLocked(run)
          ? 'final'
          : 'provisional'

  const base: ApiStatutoryMonth = {
    month,
    state,
    run: run ? { id: run.id, status: run.status, origin: run.origin, payDate: run.payDate } : null,
    months,
    epf: {
      members: 0,
      wagesPaise: 0,
      employeePaise: 0,
      employerEpsPaise: 0,
      employerEpfPaise: 0,
      employerPaise: 0,
      dueOn: dueDate(month, rules.epf?.dueDay ?? null),
      inFile: { members: 0, employeePaise: 0 },
    },
    esi: {
      members: 0,
      wagesPaise: 0,
      employeePaise: 0,
      employerPaise: 0,
      dueOn: dueDate(month, rules.esi?.dueDay ?? null),
      inFile: { members: 0, employeePaise: 0 },
    },
    pt: {
      members: 0,
      amountPaise: 0,
      state: rules.pt?.state ?? inForce.state,
      dueOn: dueDate(month, rules.pt?.dueDay ?? null),
      slabs: [],
    },
    tds: { members: 0, amountPaise: 0 },
    arrears: [],
    rules,
    origins,
    exceptions: [],
    blocked: {},
  }
  const blockAll = (why: string) => {
    for (const kind of STATUTORY_EXPORT_KINDS) base.blocked[kind] = why
  }
  if (!run || !run.recorded) {
    blockAll(state === 'not_recorded' ? NOT_RECORDED : NOT_LOCKED)
    return base
  }

  const { rows: totals } = await tx.execute<Record<string, string | number>>(sql`
    SELECT count(*) FILTER (WHERE s.own AND s.pf_applies)::int AS pf_members,
           coalesce(sum(s.pf_wages_paise), 0) AS pf_wages,
           coalesce(sum(s.pf_employee_paise), 0) AS pf_employee,
           coalesce(sum(s.eps_employer_paise), 0) AS eps_employer,
           coalesce(sum(s.epf_employer_paise), 0) AS epf_employer,
           count(*) FILTER (WHERE s.own AND s.esi_applies)::int AS esi_members,
           coalesce(sum(s.esi_wages_paise), 0) AS esi_wages,
           coalesce(sum(s.esi_employee_paise), 0) AS esi_employee,
           coalesce(sum(s.esi_employer_paise), 0) AS esi_employer,
           count(DISTINCT s.payslip_id) FILTER (WHERE s.pt_paise > 0)::int AS pt_members,
           coalesce(sum(s.pt_paise), 0) AS pt,
           count(*) FILTER (WHERE s.tds_paise > 0)::int AS tds_members,
           coalesce(sum(s.tds_paise), 0) AS tds,
           -- What the month's ECR and ESI files carry as identifiers stand now (the files' own conditions).
           count(*) FILTER (WHERE s.own AND s.pf_applies AND i.uan_sealed IS NOT NULL AND ${NAME_USABLE})::int
             AS ecr_members,
           coalesce(sum(s.pf_employee_paise)
                      FILTER (WHERE s.own AND s.pf_applies AND i.uan_sealed IS NOT NULL AND ${NAME_USABLE}), 0)
             AS ecr_employee,
           count(*) FILTER (WHERE s.own AND s.esi_applies AND i.esi_ip_sealed IS NOT NULL)::int AS esi_file_members,
           coalesce(sum(s.esi_employee_paise)
                      FILTER (WHERE s.own AND s.esi_applies AND i.esi_ip_sealed IS NOT NULL), 0) AS esi_file_employee
      FROM payslip_statutory s
      JOIN payslips p ON p.school_id = s.school_id AND p.id = s.payslip_id
      LEFT JOIN staff_statutory_ids i ON i.school_id = s.school_id AND i.staff_id = s.staff_id
     WHERE s.run_id = ${run.id}`)
  const t = totals[0]!
  const n = (key: string) => Number(t[key])
  base.epf = {
    ...base.epf,
    members: n('pf_members'),
    wagesPaise: n('pf_wages'),
    employeePaise: n('pf_employee'),
    employerEpsPaise: n('eps_employer'),
    employerEpfPaise: n('epf_employer'),
    employerPaise: n('eps_employer') + n('epf_employer'),
    inFile: { members: n('ecr_members'), employeePaise: n('ecr_employee') },
  }
  base.esi = {
    ...base.esi,
    members: n('esi_members'),
    wagesPaise: n('esi_wages'),
    employeePaise: n('esi_employee'),
    employerPaise: n('esi_employer'),
    inFile: { members: n('esi_file_members'), employeePaise: n('esi_file_employee') },
  }
  base.pt = { ...base.pt, members: n('pt_members'), amountPaise: n('pt') }
  base.tds = { members: n('tds_members'), amountPaise: n('tds') }

  // Professional tax by slab, on the month's own pay (the run's own rule).
  const slabs = [...(rules.pt?.slabs ?? [])].sort((a, b) => a.fromPaise - b.fromPaise)
  if (slabs.length) {
    const { rows: bySlab } = await tx.execute<{ slab: number; members: number; total: string | number }>(sql`
      SELECT (SELECT count(*) FROM unnest(${sql.param(slabs.map((s) => s.fromPaise))}::bigint[]) AS f(v)
               WHERE f.v <= s.gross_wages_paise)::int AS slab,
             count(*)::int AS members, coalesce(sum(s.pt_paise), 0) AS total
        FROM payslip_statutory s
       WHERE s.run_id = ${run.id} AND s.own AND s.pt_applies AND s.gross_wages_paise > 0
       GROUP BY 1`)
    base.pt.slabs = slabs.map((slab, i) => {
      const found = bySlab.find((b) => Number(b.slab) === i + 1)
      return {
        fromPaise: slab.fromPaise,
        amountPaise: slab.monthAmounts?.[month.slice(5, 7)] ?? slab.amountPaise,
        members: found ? Number(found.members) : 0,
        totalPaise: found ? Number(found.total) : 0,
      }
    })
  }

  const { rows: arrears } = await tx.execute<{
    for_month: string
    members: number
    employee: string | number
    employer: string | number
  }>(sql`
    SELECT s.for_month, count(*)::int AS members,
           sum(s.pf_employee_paise + s.esi_employee_paise + s.pt_paise) AS employee,
           sum(s.eps_employer_paise + s.epf_employer_paise + s.esi_employer_paise) AS employer
      FROM payslip_statutory s WHERE s.run_id = ${run.id} AND NOT s.own
     GROUP BY s.for_month ORDER BY s.for_month`)
  base.arrears = arrears.map((a) => ({
    forMonth: a.for_month,
    members: Number(a.members),
    employeePaise: Number(a.employee),
    employerPaise: Number(a.employer),
  }))

  // Who a file can't carry, or carries with a gap: never dropped without a word.
  const { rows: gaps } = await tx.execute<{
    staff_id: string
    employee_id: string
    staff_name: string
    designation: string | null
    department: string | null
    pf_applies: boolean
    esi_applies: boolean
    tds_paise: string | number
    paid_half_days: number
    has_uan: boolean
    has_ip: boolean
    has_pan: boolean
    name_usable: boolean
  }>(sql`
    SELECT p.staff_id, p.employee_id, p.staff_name, p.designation, p.department, s.pf_applies, s.esi_applies,
           s.tds_paise, p.paid_half_days, i.uan_sealed IS NOT NULL AS has_uan, i.esi_ip_sealed IS NOT NULL AS has_ip,
           i.pan_sealed IS NOT NULL AS has_pan, ${NAME_USABLE} AS name_usable
      FROM payslip_statutory s
      JOIN payslips p ON p.school_id = s.school_id AND p.id = s.payslip_id
      LEFT JOIN staff_statutory_ids i ON i.school_id = s.school_id AND i.staff_id = s.staff_id
     WHERE s.run_id = ${run.id} AND s.own
       AND ((s.pf_applies AND (i.uan_sealed IS NULL OR NOT ${NAME_USABLE}))
            OR (s.esi_applies AND (i.esi_ip_sealed IS NULL OR p.paid_half_days = 0))
            OR (s.tds_paise > 0 AND i.pan_sealed IS NULL))
     ORDER BY p.staff_name, p.id LIMIT 5000`)
  const exceptions: StatutoryException[] = []
  for (const g of gaps) {
    const staff = toHrStaff({
      id: g.staff_id,
      employee_id: g.employee_id,
      name: g.staff_name,
      designation: g.designation,
      department: g.department,
    })
    if (g.pf_applies && !g.has_uan) {
      exceptions.push({ file: 'epf_ecr', code: 'uan_missing', staff, detail: 'No UAN on file: not in the ECR file.' })
    } else if (g.pf_applies && !g.name_usable) {
      exceptions.push({
        file: 'epf_ecr',
        code: 'name_unusable',
        staff,
        detail: 'The name has no letters the ECR can carry: not in the ECR file.',
      })
    }
    if (g.esi_applies && !g.has_ip) {
      exceptions.push({
        file: 'esi',
        code: 'esi_ip_missing',
        staff,
        detail: 'No ESI IP number on file: listed after the total, not among the rows.',
      })
    } else if (g.esi_applies && Number(g.paid_half_days) === 0) {
      exceptions.push({
        file: 'esi',
        code: 'zero_days',
        staff,
        detail: 'No day was paid this month: enter ESIC’s reason code for zero working days in the file.',
      })
    }
    if (Number(g.tds_paise) > 0 && !g.has_pan) {
      exceptions.push({
        file: 'tds',
        code: 'pan_missing',
        staff,
        detail: 'Tax was deducted and no PAN is on file: the row says so in place of the PAN.',
      })
    }
  }
  for (const a of base.arrears) {
    exceptions.push({
      file: 'epf_ecr',
      code: 'arrears',
      detail: `${money(a.employeePaise)} was taken with pay returned for ${monthLabel(a.forMonth)} (${a.members} ${a.members === 1 ? 'person' : 'people'}), by ${monthLabel(a.forMonth)}'s own rules. It is in this month's figures, not in this month's ECR: download the arrears file for ${monthLabel(a.forMonth)}.`,
    })
  }
  const settings = await statutorySettings(scope)
  if (base.tds.amountPaise > 0 && !settings.tan) {
    exceptions.push({
      file: 'tds',
      code: 'registration_missing',
      detail: 'The school’s TAN isn’t on file: the TDS files say so in its place.',
    })
  }
  if (base.pt.amountPaise > 0 && !settings.ptRegistration) {
    exceptions.push({
      file: 'pt',
      code: 'registration_missing',
      detail: 'The school’s professional tax registration isn’t on file: the statement says so in its place.',
    })
  }
  base.exceptions = exceptions

  if (!isLocked(run)) blockAll(NOT_LOCKED)
  else {
    const why = fileBlocked(base)
    for (const kind of STATUTORY_EXPORT_KINDS) if (why[kind]) base.blocked[kind] = why[kind]
  }
  return base
}

/** Why a locked, recorded month's file can't be made (see the header of each reason). */
export function fileBlocked(m: ApiStatutoryMonth): Partial<Record<StatutoryExportKind, string>> {
  const blocked: Partial<Record<StatutoryExportKind, string>> = {}
  if (m.epf.members === 0) blocked.epf_ecr = 'Nobody is under provident fund this month, so there is no ECR.'
  else if (m.rules.epf?.epsBp === null || m.rules.epf === null) {
    blocked.epf_ecr =
      'The pension (EPS) share of the employer’s contribution was not set when this month was calculated, so its ECR can’t be made. Set it under Rules; it applies to months locked after that.'
  }
  if (m.esi.members === 0) blocked.esi = 'Nobody is under ESI this month, so there is no contribution file.'
  if (m.pt.amountPaise === 0) blocked.pt = 'No professional tax was deducted this month.'
  if (m.tds.amountPaise === 0) blocked.tds = 'No TDS was deducted this month.'
  return blocked
}

// ── Form 16 ─────────────────────────────────────────────────────────────────────────────────────────────────────────

/** GET /payroll/statutory/form16?fy=: everyone paid in the year's locked months, and whether their form's data is ready. */
export async function form16List(scope: SchoolScope, fy: string | undefined, today: string): Promise<ApiForm16> {
  const months = await statutoryMonths(scope)
  const years = [...new Set(months.map(financialYearOf))].sort().reverse()
  const year = fy ?? years[0] ?? financialYearOf(today.slice(0, 7))
  const inYear = financialYearMonths(year)
  const covered = months.filter((m) => inYear.includes(m)).sort()
  if (!covered.length) return { fy: year, years, monthsCovered: [], rows: [] }
  const { rows } = await scope.tx.execute<{
    staff_id: string
    employee_id: string
    staff_name: string
    designation: string | null
    department: string | null
    months: number
    gross: string | number
    tds: string | number
    pan_last4: string | null
  }>(sql`
    SELECT p.staff_id, max(p.employee_id) AS employee_id,
           (array_agg(p.staff_name ORDER BY p.month DESC))[1] AS staff_name,
           (array_agg(p.designation ORDER BY p.month DESC))[1] AS designation,
           (array_agg(p.department ORDER BY p.month DESC))[1] AS department,
           count(*)::int AS months,
           -- Salary paid: earnings without expense reimbursements (as the TDS files state it).
           sum(p.gross_paise - coalesce((SELECT sum(c.amount_paise) FROM payslip_lines c
                                          WHERE c.school_id = p.school_id AND c.payslip_id = p.id
                                            AND c.kind = 'earning' AND c.code = 'claim'), 0)) AS gross,
           sum(s.tds_paise) AS tds, max(i.pan_last4) AS pan_last4
      FROM payslip_statutory s
      JOIN payslips p ON p.school_id = s.school_id AND p.id = s.payslip_id
      JOIN payroll_runs r ON r.school_id = s.school_id AND r.id = s.run_id
      LEFT JOIN staff_statutory_ids i ON i.school_id = s.school_id AND i.staff_id = s.staff_id
     WHERE s.own AND r.status IN ('locked', 'published') AND r.month = ANY(${sql.param(covered)}::text[])
     GROUP BY p.staff_id ORDER BY 3, 1 LIMIT 5000`)
  return {
    fy: year,
    years,
    monthsCovered: covered,
    rows: rows.map((r): ApiForm16Row => {
      const tdsPaise = Number(r.tds)
      return {
        staff: toHrStaff({
          id: r.staff_id,
          employee_id: r.employee_id,
          name: r.staff_name,
          designation: r.designation,
          department: r.department,
        }),
        status: tdsPaise === 0 ? 'not_required' : r.pan_last4 ? 'ready' : 'pan_missing',
        months: Number(r.months),
        grossPaise: Number(r.gross),
        tdsPaise,
        panLast4: r.pan_last4,
      }
    }),
  }
}
