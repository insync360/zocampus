// The statutory files (Prompt 30; PRD HR-5), on Prompt 20's export pattern as the bank transfer sheet follows it
// (src/payroll/export.ts): planned first (which run, how many rows, what is left out and why; refused over the cap,
// never cut short), audited by the route before a byte leaves, then written a page at a time, each page read in its
// own short transaction.
//
// Every file is made from the statutory rows of a LOCKED run (payslip_statutory, frozen with the run): nothing is
// worked out here, so the figures are the ones that were locked. Identifiers are read as they stand today (a UAN
// entered after the lock is what the file needs), opened a page at a time, held only while that page is written, and
// never logged. Someone a file can't carry (no UAN, no insured-person number) is counted in the plan, named in the
// month's exceptions and, where the layout allows, listed in the file after its total: never dropped silently.
//
// School OS makes files only: nothing here calls EPFO, ESIC, TRACES or any other service.
import { sql, type SQL } from 'drizzle-orm'
import { monthEnd, monthLabel, monthStart, rowColumns, type PayLine } from '@shared/payroll'
import {
  addRegisterRow,
  ecrArrearLine,
  ecrLine,
  esiFooter,
  esiHeader,
  esiRow,
  financialYearMonths,
  form16Footer,
  form16Header,
  form16Row,
  ptFooter,
  ptHeader,
  ptRow,
  quarterOf,
  registerFooter,
  registerHeader,
  registerRow,
  STATUTORY_FILE_LIMITS,
  statutoryFileName,
  tdsFooter,
  tdsHeader,
  tdsRow,
  validateEcr,
  validateEcrArrear,
  zeroRegisterTotals,
  type EsiOutside,
  type StatutoryExportBody,
  type StatutoryExportKind,
} from '@shared/statutory'
import type { AuthSecrets } from '../auth/crypto'
import type { SchoolScope } from '../db/school-scope'
import { AppError } from '../lib/errors'
import type { Transaction } from './export'
import { openIdentifier } from './identifiers'
import {
  isLocked,
  NAME_USABLE,
  statutoryMonth,
  statutoryMonths,
  statutoryRunById,
  type StatutoryRun,
} from './statutory'
import { rulesInForce, statutorySettings } from './statutory-rules'
import { refusal } from './structures'
import { payrollTallyXml } from './tally'

export interface StatutoryFilePlan {
  kind: StatutoryExportKind
  fileName: string
  contentType: string
  /** "September 2026", "2026-27 Q2", "2026-27". */
  period: string
  /** Rows in the file, and people or amounts the month's exceptions name for it. */
  rows: number
  exceptions: number
  /** The file's headline amount (contributions, tax or net pay), for the audit entry. */
  totalPaise: number
  /** What personal identifiers the file carries in full. */
  contains: string
  body: AsyncGenerator<string>
}

const { page: PAGE, maxRows: MAX } = STATUTORY_FILE_LIMITS
const CSV = 'text/csv; charset=utf-8'

async function schoolOf({ tx, schoolId }: SchoolScope): Promise<{ slug: string; name: string }> {
  const { rows } = await tx.execute<{ subdomain: string; name: string }>(
    sql`SELECT subdomain, name FROM schools WHERE id = ${schoolId}`,
  )
  return { slug: rows[0]?.subdomain ?? 'school', name: rows[0]?.name ?? 'School' }
}

/** The run a file is made from: it exists, is locked, and has statutory records. */
async function lockedRun(scope: SchoolScope, runId: string | undefined): Promise<StatutoryRun> {
  if (!runId) throw new AppError('bad_request', 'Say which payroll run the file is for.')
  const run = await statutoryRunById(scope, runId)
  if (!run) throw new AppError('not_found', 'No such payroll run.')
  if (!isLocked(run)) {
    throw refusal('not_locked', 'A statutory file is made from a locked run. Lock the run first.')
  }
  if (!run.recorded) {
    throw refusal(
      'not_recorded',
      'This month was locked before statutory records were kept, so no file can be made from it.',
    )
  }
  return run
}

function capped(rows: number): void {
  if (rows > MAX) throw new AppError('bad_request', `That is more rows than one file holds (${MAX}).`)
}

/** Reads `fetch` a page at a time, each page in its own transaction, until a short page. */
async function* paged<T>(
  run: Transaction,
  fetch: (scope: SchoolScope, after: T | null) => Promise<T[]>,
): AsyncGenerator<T[]> {
  let after: T | null = null
  for (;;) {
    const cursor: T | null = after
    const page: T[] = await run((scope) => fetch(scope, cursor))
    if (page.length) {
      yield page
      after = page[page.length - 1]!
    }
    if (page.length < PAGE) return
  }
}

const num = (v: unknown) => Number(v)

/** Plans a statutory file (see the header). Throws 409 with the reason when the file can't be made. */
export async function planStatutoryFile(
  run: Transaction,
  secrets: AuthSecrets,
  body: StatutoryExportBody,
): Promise<StatutoryFilePlan> {
  switch (body.kind) {
    case 'epf_ecr':
      return planEcr(run, secrets, body)
    case 'esi':
      return planEsi(run, secrets, body)
    case 'pt':
      return planPt(run, body)
    case 'tds':
      return planTds(run, secrets, body)
    case 'form24q':
      return planForm24q(run, secrets, body)
    case 'form16':
      return planForm16(run, secrets, body)
    case 'register':
      return planRegister(run, body)
    case 'tally':
      return planTally(run, body)
  }
}

/** The month's figures and what blocks the file, read once for the plan. */
async function monthPlan(scope: SchoolScope, body: StatutoryExportBody) {
  const found = await lockedRun(scope, body.runId)
  const summary = await statutoryMonth(scope, found.month)
  const school = await schoolOf(scope)
  return { run: found, summary, school }
}

// ── EPF ECR ─────────────────────────────────────────────────────────────────────────────────────────────────────────

interface EcrDbRow extends Record<string, unknown> {
  employee_id: string
  staff_id: string
  staff_name: string
  gross_wages_paise: string | number
  pf_wages_paise: string | number
  eps_wages_paise: string | number
  edli_wages_paise: string | number
  pf_employee_paise: string | number
  eps_employer_paise: string | number
  epf_employer_paise: string | number
  ncp_days: number
  uan_sealed: string
}

async function planEcr(run: Transaction, secrets: AuthSecrets, body: StatutoryExportBody): Promise<StatutoryFilePlan> {
  const forMonth = body.forMonth ?? null
  const plan = await run(async (scope) => {
    const p = await monthPlan(scope, body)
    if (forMonth !== null && forMonth >= p.run.month) {
      throw new AppError('bad_request', 'An arrears file is for a month before the run’s own.')
    }
    // The rule the wages were worked out under: the run's own month's, or (arrears) the earlier month's own.
    let rule = p.run.statutory?.rules.epf ?? (await rulesInForce(scope, p.run.month)).rules.epf
    if (forMonth !== null) {
      const { rows } = await scope.tx.execute<{ statutory: StatutoryRun['statutory'] }>(
        sql`SELECT statutory FROM payroll_runs WHERE month = ${forMonth} AND status IN ('locked', 'published')`,
      )
      rule = rows[0]?.statutory?.rules.epf ?? null
    } else if (p.summary.blocked.epf_ecr) throw refusal('nothing_to_file', p.summary.blocked.epf_ecr)
    if (!rule || rule.epsBp === null) {
      throw refusal(
        'eps_share_missing',
        'The pension (EPS) share of the employer’s contribution was not set when this month was calculated, so its ECR can’t be made.',
      )
    }
    const which =
      forMonth === null
        ? sql`s.own`
        : sql`NOT s.own AND s.for_month = ${forMonth} AND s.pf_wages_paise + s.pf_employee_paise + s.eps_employer_paise + s.epf_employer_paise > 0`
    const { rows: counts } = await scope.tx.execute<{ members: number; in_file: number; total: string | number }>(sql`
      SELECT count(*)::int AS members,
             count(*) FILTER (WHERE i.uan_sealed IS NOT NULL AND ${NAME_USABLE})::int AS in_file,
             coalesce(sum(s.pf_employee_paise + s.eps_employer_paise + s.epf_employer_paise)
                        FILTER (WHERE i.uan_sealed IS NOT NULL AND ${NAME_USABLE}), 0) AS total
        FROM payslip_statutory s
        JOIN payslips p ON p.school_id = s.school_id AND p.id = s.payslip_id
        LEFT JOIN staff_statutory_ids i ON i.school_id = s.school_id AND i.staff_id = s.staff_id
       WHERE s.run_id = ${p.run.id} AND s.pf_applies AND ${which}`)
    return { ...p, rule, which, counts: counts[0]! }
  })
  const { counts, rule } = plan
  capped(counts.in_file)
  if (counts.members === 0) throw refusal('nothing_to_file', 'There is no provident fund to file for that month.')
  if (counts.in_file === 0) {
    throw refusal(
      'nothing_to_file',
      'Nobody under provident fund has a UAN on file yet, so the ECR would be empty. Enter the UANs first.',
    )
  }

  async function* file(): AsyncGenerator<string> {
    const pages = paged<{ employeeId: string; line: string }>(run, async (scope, after) => {
      const { rows } = await scope.tx.execute<EcrDbRow>(sql`
        SELECT p.employee_id, p.staff_id, p.staff_name, s.gross_wages_paise, s.pf_wages_paise, s.eps_wages_paise,
               s.edli_wages_paise, s.pf_employee_paise, s.eps_employer_paise, s.epf_employer_paise, s.ncp_days,
               i.uan_sealed
          FROM payslip_statutory s
          JOIN payslips p ON p.school_id = s.school_id AND p.id = s.payslip_id
          JOIN staff_statutory_ids i ON i.school_id = s.school_id AND i.staff_id = s.staff_id
         WHERE s.run_id = ${plan.run.id} AND s.pf_applies AND ${plan.which} AND i.uan_sealed IS NOT NULL
           AND ${NAME_USABLE} AND p.employee_id > ${after?.employeeId ?? ''}
         ORDER BY p.employee_id LIMIT ${PAGE}`)
      return rows.map((r) => {
        const row = {
          uan: openIdentifier(secrets, scope.schoolId, r.staff_id, 'uan', r.uan_sealed),
          name: r.staff_name,
          grossWagesPaise: num(r.gross_wages_paise),
          epfWagesPaise: num(r.pf_wages_paise),
          epsWagesPaise: num(r.eps_wages_paise),
          edliWagesPaise: num(r.edli_wages_paise),
          epfContributionPaise: num(r.pf_employee_paise),
          epsContributionPaise: num(r.eps_employer_paise),
          differencePaise: num(r.epf_employer_paise),
          ncpDays: Number(r.ncp_days),
        }
        // Arrears are EPFO's arrear file (eight fields), not a second monthly return for the earlier month.
        return { employeeId: r.employee_id, line: forMonth === null ? ecrLine(row) : ecrArrearLine(row) }
      })
    })
    for await (const page of pages) {
      const text = page.map((r) => r.line).join('')
      // A page that isn't a well-formed ECR under the month's own rule is never sent: the download fails instead.
      const problems = forMonth === null ? validateEcr(text, rule!) : validateEcrArrear(text, rule!)
      if (problems.length) throw new Error(`ECR page failed its format check: ${problems.length} problem(s)`)
      yield text
    }
  }

  return {
    kind: 'epf_ecr',
    fileName: statutoryFileName(plan.school.slug, body, plan.run.month),
    contentType: 'text/plain; charset=utf-8',
    period: forMonth
      ? `${monthLabel(forMonth)} arrears paid in ${monthLabel(plan.run.month)}`
      : monthLabel(plan.run.month),
    rows: counts.in_file,
    exceptions: counts.members - counts.in_file,
    totalPaise: num(counts.total),
    contains: 'full UAN',
    body: file(),
  }
}

// ── ESI ─────────────────────────────────────────────────────────────────────────────────────────────────────────────

async function planEsi(run: Transaction, secrets: AuthSecrets, body: StatutoryExportBody): Promise<StatutoryFilePlan> {
  const plan = await run(async (scope) => {
    const p = await monthPlan(scope, body)
    if (p.summary.blocked.esi) throw refusal('nothing_to_file', p.summary.blocked.esi)
    const { rows: counts } = await scope.tx.execute<{ in_file: number; outside: number }>(sql`
      SELECT count(*) FILTER (WHERE s.own AND i.esi_ip_sealed IS NOT NULL)::int AS in_file,
             count(*) FILTER (WHERE NOT s.own OR i.esi_ip_sealed IS NULL)::int AS outside
        FROM payslip_statutory s
        LEFT JOIN staff_statutory_ids i ON i.school_id = s.school_id AND i.staff_id = s.staff_id
       WHERE s.run_id = ${p.run.id}
         AND ((s.own AND s.esi_applies) OR (NOT s.own AND s.esi_employee_paise + s.esi_employer_paise > 0))`)
    return { ...p, counts: counts[0]! }
  })
  capped(plan.counts.in_file + plan.counts.outside)
  const first = monthStart(plan.run.month)
  const last = monthEnd(plan.run.month)

  async function* file(): AsyncGenerator<string> {
    yield esiHeader()
    const totals = { rows: 0, wagesPaise: 0, employeePaise: 0, employerPaise: 0 }
    const pages = paged<{ employeeId: string; text: string; wages: number; ee: number; er: number }>(
      run,
      async (scope, after) => {
        const { rows } = await scope.tx.execute<Record<string, string | number | null>>(sql`
          SELECT p.employee_id, p.staff_id, p.staff_name, p.paid_half_days, s.esi_wages_paise, s.esi_employee_paise,
                 s.esi_employer_paise, i.esi_ip_sealed,
                 CASE WHEN st.last_working_day BETWEEN ${first}::date AND ${last}::date
                      THEN st.last_working_day::text END AS last_working_day
            FROM payslip_statutory s
            JOIN payslips p ON p.school_id = s.school_id AND p.id = s.payslip_id
            JOIN staff st ON st.school_id = s.school_id AND st.id = s.staff_id
            JOIN staff_statutory_ids i ON i.school_id = s.school_id AND i.staff_id = s.staff_id
           WHERE s.run_id = ${plan.run.id} AND s.own AND s.esi_applies AND i.esi_ip_sealed IS NOT NULL
             AND p.employee_id > ${after?.employeeId ?? ''}
           ORDER BY p.employee_id LIMIT ${PAGE}`)
        return rows.map((r) => ({
          employeeId: String(r.employee_id),
          wages: num(r.esi_wages_paise),
          ee: num(r.esi_employee_paise),
          er: num(r.esi_employer_paise),
          text: esiRow({
            ipNumber: openIdentifier(secrets, scope.schoolId, String(r.staff_id), 'esiIp', String(r.esi_ip_sealed)),
            name: String(r.staff_name),
            // A half day paid is a day wages were paid for.
            daysPaid: Math.ceil(num(r.paid_half_days) / 2),
            wagesPaise: num(r.esi_wages_paise),
            employeePaise: num(r.esi_employee_paise),
            employerPaise: num(r.esi_employer_paise),
            lastWorkingDay: r.last_working_day === null ? null : String(r.last_working_day),
          }),
        }))
      },
    )
    for await (const page of pages) {
      yield page.map((r) => r.text).join('')
      for (const r of page) {
        totals.rows++
        totals.wagesPaise += r.wages
        totals.employeePaise += r.ee
        totals.employerPaise += r.er
      }
    }
    // Who the rows above leave out, with their amounts, so the file reconciles with the month's figures.
    const outside = await run(async ({ tx }) => {
      const { rows } = await tx.execute<Record<string, string | number | boolean>>(sql`
        SELECT p.employee_id, p.staff_name, s.own, s.for_month, s.esi_wages_paise, s.esi_employee_paise,
               s.esi_employer_paise
          FROM payslip_statutory s
          JOIN payslips p ON p.school_id = s.school_id AND p.id = s.payslip_id
          LEFT JOIN staff_statutory_ids i ON i.school_id = s.school_id AND i.staff_id = s.staff_id
         WHERE s.run_id = ${plan.run.id}
           AND ((s.own AND s.esi_applies AND i.esi_ip_sealed IS NULL)
                OR (NOT s.own AND s.esi_employee_paise + s.esi_employer_paise > 0))
         ORDER BY p.employee_id, s.for_month LIMIT ${MAX}`)
      return rows.map((r): EsiOutside => ({
        employeeId: String(r.employee_id),
        name: String(r.staff_name),
        reason: r.own ? 'No ESI IP number on file' : `Arrears for ${monthLabel(String(r.for_month))}`,
        wagesPaise: num(r.esi_wages_paise),
        employeePaise: num(r.esi_employee_paise),
        employerPaise: num(r.esi_employer_paise),
      }))
    })
    yield esiFooter(totals, outside)
  }

  return {
    kind: 'esi',
    fileName: statutoryFileName(plan.school.slug, body, plan.run.month),
    contentType: CSV,
    period: monthLabel(plan.run.month),
    rows: plan.counts.in_file,
    exceptions: plan.counts.outside,
    totalPaise: plan.summary.esi.employeePaise + plan.summary.esi.employerPaise,
    contains: 'full ESI insured-person numbers',
    body: file(),
  }
}

// ── Professional tax ────────────────────────────────────────────────────────────────────────────────────────────────

async function planPt(run: Transaction, body: StatutoryExportBody): Promise<StatutoryFilePlan> {
  const plan = await run(async (scope) => {
    const p = await monthPlan(scope, body)
    if (p.summary.blocked.pt) throw refusal('nothing_to_file', p.summary.blocked.pt)
    const { rows } = await scope.tx.execute<{ n: number }>(
      sql`SELECT count(*)::int AS n FROM payslip_statutory s WHERE s.run_id = ${p.run.id} AND s.pt_paise > 0`,
    )
    return { ...p, rows: rows[0]!.n, settings: await statutorySettings(scope) }
  })
  capped(plan.rows)

  async function* file(): AsyncGenerator<string> {
    yield ptHeader({
      name: plan.school.name,
      month: plan.run.month,
      state: plan.summary.pt.state,
      registration: plan.settings.ptRegistration,
    })
    let n = 0
    let total = 0
    const pages = paged<{
      employeeId: string
      forMonth: string
      own: boolean
      name: string
      gross: number
      pt: number
    }>(run, async ({ tx }, after) => {
      const { rows } = await tx.execute<Record<string, string | number | boolean>>(sql`
          SELECT p.employee_id, p.staff_name, s.own, s.for_month, s.gross_wages_paise, s.pt_paise
            FROM payslip_statutory s JOIN payslips p ON p.school_id = s.school_id AND p.id = s.payslip_id
           WHERE s.run_id = ${plan.run.id} AND s.pt_paise > 0
             AND (p.employee_id, s.for_month) > (${after?.employeeId ?? ''}, ${after?.forMonth ?? ''})
           ORDER BY p.employee_id, s.for_month LIMIT ${PAGE}`)
      return rows.map((r) => ({
        employeeId: String(r.employee_id),
        forMonth: String(r.for_month),
        own: Boolean(r.own),
        name: String(r.staff_name),
        gross: num(r.gross_wages_paise),
        pt: num(r.pt_paise),
      }))
    })
    for await (const page of pages) {
      yield page
        .map((r) =>
          ptRow(
            {
              employeeId: r.employeeId,
              name: r.name,
              grossPaise: r.gross,
              ptPaise: r.pt,
              forMonth: r.own ? null : r.forMonth,
            },
            ++n,
          ),
        )
        .join('')
      total += page.reduce((sum, r) => sum + r.pt, 0)
    }
    yield ptFooter({ rows: n, ptPaise: total }, plan.summary.pt.slabs)
  }

  return {
    kind: 'pt',
    fileName: statutoryFileName(plan.school.slug, body, plan.run.month),
    contentType: CSV,
    period: monthLabel(plan.run.month),
    rows: plan.rows,
    exceptions: plan.summary.exceptions.filter((x) => x.file === 'pt').length,
    totalPaise: plan.summary.pt.amountPaise,
    contains: 'no identifiers',
    body: file(),
  }
}

// ── TDS: a month, a quarter ─────────────────────────────────────────────────────────────────────────────────────────

interface TdsDbRow extends Record<string, unknown> {
  month: string
  employee_id: string
  staff_id: string
  staff_name: string
  pay_date: string | null
  gross_paise: string | number
  tds_paise: string | number
  pan_sealed: string | null
}

/** The rows of the months given (locked, recorded), with TDS: a page at a time, by month then employee. */
function tdsPages(run: Transaction, secrets: AuthSecrets, months: readonly string[]) {
  return paged<{ month: string; employeeId: string; text: (n: number) => string; gross: number; tds: number }>(
    run,
    async (scope, after) => {
      const { rows } = await scope.tx.execute<TdsDbRow>(sql`
        SELECT r.month, p.employee_id, p.staff_id, p.staff_name, r.pay_date::text AS pay_date,
               ${SALARY_PAID} AS gross_paise, s.tds_paise, i.pan_sealed
          FROM payslip_statutory s
          JOIN payslips p ON p.school_id = s.school_id AND p.id = s.payslip_id
          JOIN payroll_runs r ON r.school_id = s.school_id AND r.id = s.run_id
          LEFT JOIN staff_statutory_ids i ON i.school_id = s.school_id AND i.staff_id = s.staff_id
         WHERE s.own AND s.tds_paise > 0 AND r.status IN ('locked', 'published')
           AND r.month = ANY(${sql.param([...months])}::text[])
           AND (r.month, p.employee_id) > (${after?.month ?? ''}, ${after?.employeeId ?? ''})
         ORDER BY r.month, p.employee_id LIMIT ${PAGE}`)
      return rows.map((r) => {
        const row = {
          pan: r.pan_sealed ? openIdentifier(secrets, scope.schoolId, r.staff_id, 'pan', r.pan_sealed) : '',
          employeeId: r.employee_id,
          name: r.staff_name,
          month: r.month,
          paidOn: r.pay_date,
          grossPaise: num(r.gross_paise),
          tdsPaise: num(r.tds_paise),
        }
        return {
          month: r.month,
          employeeId: r.employee_id,
          gross: row.grossPaise,
          tds: row.tdsPaise,
          text: (n: number) => tdsRow(row, n),
        }
      })
    },
  )
}

/**
 * "Amount paid" on the TDS files: a payslip's earnings without its expense reimbursements (a claim repaid is not
 * salary; the Tally journal posts it apart too). Pay recovered for an earlier month is a deduction on the payslip and
 * is not netted off here.
 */
const SALARY_PAID = sql`(p.gross_paise - coalesce((SELECT sum(c.amount_paise) FROM payslip_lines c
                          WHERE c.school_id = p.school_id AND c.payslip_id = p.id AND c.kind = 'earning'
                            AND c.code = 'claim'), 0))`

/**
 * A payslip's whole statutory record: its own month's row and any row for an earlier month it returned pay for
 * (Form 16's provident fund and professional tax are everything the payslip took, arrears included).
 */
const PAYSLIP_TAKEN = sql`LEFT JOIN LATERAL (
    SELECT sum(x.pf_employee_paise) AS pf, sum(x.pt_paise) AS pt
      FROM payslip_statutory x WHERE x.school_id = p.school_id AND x.payslip_id = p.id) taken ON true`

const TDS_COUNTS = (months: readonly string[]): SQL => sql`
  SELECT count(*)::int AS rows, count(*) FILTER (WHERE i.pan_sealed IS NULL)::int AS no_pan,
         coalesce(sum(s.tds_paise), 0) AS total
    FROM payslip_statutory s
    JOIN payroll_runs r ON r.school_id = s.school_id AND r.id = s.run_id
    LEFT JOIN staff_statutory_ids i ON i.school_id = s.school_id AND i.staff_id = s.staff_id
   WHERE s.own AND s.tds_paise > 0 AND r.status IN ('locked', 'published')
     AND r.month = ANY(${sql.param([...months])}::text[])`

async function* tdsFile(header: string, pages: ReturnType<typeof tdsPages>): AsyncGenerator<string> {
  yield header
  let n = 0
  const totals = { rows: 0, grossPaise: 0, tdsPaise: 0 }
  for await (const page of pages) {
    yield page.map((r) => r.text(++n)).join('')
    for (const r of page) {
      totals.rows++
      totals.grossPaise += r.gross
      totals.tdsPaise += r.tds
    }
  }
  yield tdsFooter(totals)
}

async function planTds(run: Transaction, secrets: AuthSecrets, body: StatutoryExportBody): Promise<StatutoryFilePlan> {
  const plan = await run(async (scope) => {
    const p = await monthPlan(scope, body)
    if (p.summary.blocked.tds) throw refusal('nothing_to_file', p.summary.blocked.tds)
    const { rows } = await scope.tx.execute<{ rows: number; no_pan: number; total: string | number }>(
      TDS_COUNTS([p.run.month]),
    )
    return { ...p, counts: rows[0]!, settings: await statutorySettings(scope) }
  })
  capped(plan.counts.rows)
  return {
    kind: 'tds',
    fileName: statutoryFileName(plan.school.slug, body, plan.run.month),
    contentType: CSV,
    period: monthLabel(plan.run.month),
    rows: plan.counts.rows,
    exceptions: plan.counts.no_pan,
    totalPaise: num(plan.counts.total),
    contains: 'full PAN',
    body: tdsFile(
      tdsHeader({
        name: plan.school.name,
        month: plan.run.month,
        tan: plan.settings.tan,
        title: 'TDS on salaries (challan data)',
        period: monthLabel(plan.run.month),
      }),
      tdsPages(run, secrets, [plan.run.month]),
    ),
  }
}

/** The financial year asked for, or 400. */
function yearMonths(fy: string | undefined): string[] {
  try {
    return financialYearMonths(fy ?? '')
  } catch {
    throw new AppError('bad_request', 'Say which financial year, like 2026-27.')
  }
}

async function planForm24q(
  run: Transaction,
  secrets: AuthSecrets,
  body: StatutoryExportBody,
): Promise<StatutoryFilePlan> {
  const quarter = body.quarter
  if (!quarter) throw new AppError('bad_request', 'Say which quarter (1 to 4).')
  const inQuarter = yearMonths(body.fy).filter((m) => quarterOf(m) === quarter)
  const plan = await run(async (scope) => {
    const months = (await statutoryMonths(scope)).filter((m) => inQuarter.includes(m)).sort()
    if (!months.length) {
      throw refusal('nothing_to_file', 'No payroll month of that quarter is locked with statutory records yet.')
    }
    const { rows } = await scope.tx.execute<{ rows: number; no_pan: number; total: string | number }>(
      TDS_COUNTS(months),
    )
    return { months, counts: rows[0]!, school: await schoolOf(scope), settings: await statutorySettings(scope) }
  })
  capped(plan.counts.rows)
  if (plan.counts.rows === 0)
    throw refusal('nothing_to_file', 'No TDS was deducted in the locked months of that quarter.')
  const period = `${body.fy} Q${quarter}: ${plan.months.map(monthLabel).join(', ')} (locked months only)`
  return {
    kind: 'form24q',
    fileName: statutoryFileName(plan.school.slug, body, null),
    contentType: CSV,
    period: `${body.fy} Q${quarter}`,
    rows: plan.counts.rows,
    exceptions: plan.counts.no_pan,
    totalPaise: num(plan.counts.total),
    contains: 'full PAN',
    body: tdsFile(
      tdsHeader({
        name: plan.school.name,
        month: plan.months[0]!,
        tan: plan.settings.tan,
        title: 'Form 24Q data (salary paid and tax deducted, by deductee)',
        period,
      }),
      tdsPages(run, secrets, plan.months),
    ),
  }
}

// ── Form 16 data ────────────────────────────────────────────────────────────────────────────────────────────────────

async function planForm16(
  run: Transaction,
  secrets: AuthSecrets,
  body: StatutoryExportBody,
): Promise<StatutoryFilePlan> {
  const inYear = yearMonths(body.fy)
  const staffId = body.staffId ?? null
  const plan = await run(async (scope) => {
    const months = (await statutoryMonths(scope)).filter((m) => inYear.includes(m)).sort()
    if (!months.length) {
      throw refusal('nothing_to_file', 'No payroll month of that year is locked with statutory records yet.')
    }
    const { rows } = await scope.tx.execute<{ rows: number; no_pan: number; total: string | number }>(sql`
      SELECT count(*)::int AS rows, count(*) FILTER (WHERE NOT x.has_pan)::int AS no_pan, coalesce(sum(x.tds), 0) AS total
        FROM (SELECT s.staff_id, sum(s.tds_paise) AS tds, bool_or(i.pan_sealed IS NOT NULL) AS has_pan
                FROM payslip_statutory s
                JOIN payroll_runs r ON r.school_id = s.school_id AND r.id = s.run_id
                LEFT JOIN staff_statutory_ids i ON i.school_id = s.school_id AND i.staff_id = s.staff_id
               WHERE s.own AND r.status IN ('locked', 'published') AND r.month = ANY(${sql.param(months)}::text[])
                 AND (${staffId}::uuid IS NULL OR s.staff_id = ${staffId}::uuid)
               GROUP BY s.staff_id HAVING sum(s.tds_paise) > 0) x`)
    // One person's file is named with their employee id (never their PAN).
    const { rows: one } = staffId
      ? await scope.tx.execute<{ employee_id: string }>(sql`SELECT employee_id FROM staff WHERE id = ${staffId}`)
      : { rows: [] }
    return {
      months,
      counts: rows[0]!,
      school: await schoolOf(scope),
      settings: await statutorySettings(scope),
      employeeId: one[0]?.employee_id ?? null,
    }
  })
  capped(plan.counts.rows)
  if (plan.counts.rows === 0) {
    throw refusal(
      'nothing_to_file',
      staffId
        ? 'No tax was deducted from this person in the year’s locked months.'
        : 'No tax was deducted in the year’s locked months.',
    )
  }
  const quarterMonths = ([1, 2, 3, 4] as const).map((q) => plan.months.filter((m) => quarterOf(m) === q))
  const qSum = (column: SQL, q: number) =>
    sql`coalesce(sum(${column}) FILTER (WHERE r.month = ANY(${sql.param(quarterMonths[q]!)}::text[])), 0)`

  async function* file(): AsyncGenerator<string> {
    yield form16Header({ name: plan.school.name, fy: body.fy!, tan: plan.settings.tan, monthsCovered: plan.months })
    let n = 0
    const totals = {
      rows: 0,
      grossPaise: 0,
      pfEmployeePaise: 0,
      ptPaise: 0,
      quarterGrossPaise: [0, 0, 0, 0],
      quarterTdsPaise: [0, 0, 0, 0],
      tdsPaise: 0,
    }
    type Form16Page = { staffId: string; employeeId: string; row: Parameters<typeof form16Row>[0] }
    // In employee-id order (the order of the TDS and register files), a page at a time.
    const pages = paged<Form16Page>(run, async (scope, after) => {
      const { rows } = await scope.tx.execute<Record<string, string | number | null>>(sql`
        SELECT * FROM (
        SELECT s.staff_id, max(p.employee_id) AS employee_id,
               (array_agg(p.staff_name ORDER BY r.month DESC))[1] AS staff_name,
               min(r.month) AS first_month, max(r.month) AS last_month, count(*)::int AS months,
               sum(${SALARY_PAID}) AS gross, sum(taken.pf) AS pf, sum(taken.pt) AS pt, sum(s.tds_paise) AS tds,
               ${qSum(SALARY_PAID, 0)} AS g1, ${qSum(SALARY_PAID, 1)} AS g2,
               ${qSum(SALARY_PAID, 2)} AS g3, ${qSum(SALARY_PAID, 3)} AS g4,
               ${qSum(sql`s.tds_paise`, 0)} AS t1, ${qSum(sql`s.tds_paise`, 1)} AS t2,
               ${qSum(sql`s.tds_paise`, 2)} AS t3, ${qSum(sql`s.tds_paise`, 3)} AS t4,
               max(i.pan_sealed) AS pan_sealed
          FROM payslip_statutory s
          JOIN payslips p ON p.school_id = s.school_id AND p.id = s.payslip_id
          JOIN payroll_runs r ON r.school_id = s.school_id AND r.id = s.run_id
          ${PAYSLIP_TAKEN}
          LEFT JOIN staff_statutory_ids i ON i.school_id = s.school_id AND i.staff_id = s.staff_id
         WHERE s.own AND r.status IN ('locked', 'published') AND r.month = ANY(${sql.param(plan.months)}::text[])
           AND (${staffId}::uuid IS NULL OR s.staff_id = ${staffId}::uuid)
         GROUP BY s.staff_id HAVING sum(s.tds_paise) > 0
        ) g
         WHERE (g.employee_id, g.staff_id::text) > (${after?.employeeId ?? ''}, ${after?.staffId ?? ''})
         ORDER BY g.employee_id, g.staff_id::text LIMIT ${PAGE}`)
      return rows.map((r) => {
        const row = {
          pan: r.pan_sealed
            ? openIdentifier(secrets, scope.schoolId, String(r.staff_id), 'pan', String(r.pan_sealed))
            : '',
          employeeId: String(r.employee_id),
          name: String(r.staff_name),
          from: String(r.first_month),
          to: String(r.last_month),
          months: num(r.months),
          grossPaise: num(r.gross),
          pfEmployeePaise: num(r.pf),
          ptPaise: num(r.pt),
          quarterGrossPaise: [num(r.g1), num(r.g2), num(r.g3), num(r.g4)] as [number, number, number, number],
          quarterTdsPaise: [num(r.t1), num(r.t2), num(r.t3), num(r.t4)] as [number, number, number, number],
          tdsPaise: num(r.tds),
        }
        return { staffId: String(r.staff_id), employeeId: row.employeeId, row }
      })
    })
    for await (const page of pages) {
      yield page.map((r) => form16Row(r.row, ++n)).join('')
      for (const { row } of page) {
        totals.rows++
        totals.grossPaise += row.grossPaise
        totals.pfEmployeePaise += row.pfEmployeePaise
        totals.ptPaise += row.ptPaise
        totals.tdsPaise += row.tdsPaise
        row.quarterGrossPaise.forEach((v, q) => (totals.quarterGrossPaise[q]! += v))
        row.quarterTdsPaise.forEach((v, q) => (totals.quarterTdsPaise[q]! += v))
      }
    }
    yield form16Footer(totals)
  }

  return {
    kind: 'form16',
    fileName: statutoryFileName(plan.school.slug, body, null, plan.employeeId),
    contentType: CSV,
    period: body.fy!,
    rows: plan.counts.rows,
    exceptions: plan.counts.no_pan,
    totalPaise: num(plan.counts.total),
    contains: 'full PAN',
    body: file(),
  }
}

// ── The register with statutory columns ─────────────────────────────────────────────────────────────────────────────

async function planRegister(run: Transaction, body: StatutoryExportBody): Promise<StatutoryFilePlan> {
  const plan = await run(async (scope) => {
    const p = await monthPlan(scope, body)
    const { rows } = await scope.tx.execute<{ n: number; net: string | number }>(
      sql`SELECT count(*)::int AS n, coalesce(sum(net_paise), 0) AS net FROM payslips WHERE run_id = ${p.run.id}`,
    )
    return { ...p, rows: rows[0]!.n, netPaise: num(rows[0]!.net) }
  })
  capped(plan.rows)

  async function* file(): AsyncGenerator<string> {
    yield registerHeader({ name: plan.school.name, month: plan.run.month })
    let n = 0
    const totals = zeroRegisterTotals()
    const pages = paged<{ employeeId: string; row: Parameters<typeof registerRow>[0] }>(run, async ({ tx }, after) => {
      const { rows } = await tx.execute<Record<string, unknown>>(sql`
        SELECT p.employee_id, p.staff_name, p.designation, p.paid_half_days, p.lop_half_days,
               (SELECT coalesce(jsonb_agg(jsonb_build_object('kind', l.kind, 'code', l.code, 'label', l.label,
                                                               'amountPaise', l.amount_paise) ORDER BY l.sort), '[]'::jsonb)
                  FROM payslip_lines l WHERE l.school_id = p.school_id AND l.payslip_id = p.id) AS lines,
               s.pf_wages, s.eps_employer, s.epf_employer, s.esi_wages, s.esi_employer
          FROM payslips p
          LEFT JOIN LATERAL (
            SELECT sum(x.pf_wages_paise) AS pf_wages, sum(x.eps_employer_paise) AS eps_employer,
                   sum(x.epf_employer_paise) AS epf_employer, sum(x.esi_wages_paise) AS esi_wages,
                   sum(x.esi_employer_paise) AS esi_employer
              FROM payslip_statutory x WHERE x.school_id = p.school_id AND x.payslip_id = p.id) s ON true
         WHERE p.run_id = ${plan.run.id} AND p.employee_id > ${after?.employeeId ?? ''}
         ORDER BY p.employee_id LIMIT ${PAGE}`)
      return rows.map((r) => {
        const lines = (r.lines as PayLine[]).map((l) => ({ ...l, amountPaise: Number(l.amountPaise) }))
        return {
          employeeId: String(r.employee_id),
          row: {
            employeeId: String(r.employee_id),
            name: String(r.staff_name),
            designation: (r.designation as string | null) ?? null,
            daysPaid: num(r.paid_half_days) / 2,
            lopDays: num(r.lop_half_days) / 2,
            ...rowColumns(lines),
            pfWagesPaise: num(r.pf_wages ?? 0),
            employerEpsPaise: num(r.eps_employer ?? 0),
            employerEpfPaise: num(r.epf_employer ?? 0),
            esiWagesPaise: num(r.esi_wages ?? 0),
            employerEsiPaise: num(r.esi_employer ?? 0),
          },
        }
      })
    })
    for await (const page of pages) {
      yield page.map((r) => registerRow(r.row, ++n)).join('')
      for (const r of page) addRegisterRow(totals, r.row)
    }
    yield registerFooter(n, totals)
  }

  return {
    kind: 'register',
    fileName: statutoryFileName(plan.school.slug, body, plan.run.month),
    contentType: CSV,
    period: monthLabel(plan.run.month),
    rows: plan.rows,
    exceptions: 0,
    totalPaise: plan.netPaise,
    contains: 'no identifiers',
    body: file(),
  }
}

// ── Tally ───────────────────────────────────────────────────────────────────────────────────────────────────────────

async function planTally(run: Transaction, body: StatutoryExportBody): Promise<StatutoryFilePlan> {
  const plan = await run(async (scope) => {
    const p = await monthPlan(scope, body)
    const { rows } = await scope.tx.execute<Record<string, string | number>>(sql`
      SELECT (SELECT count(*)::int FROM payslips WHERE run_id = ${p.run.id}) AS headcount,
             (SELECT coalesce(sum(net_paise), 0) FROM payslips WHERE run_id = ${p.run.id}) AS net,
             coalesce(sum(l.amount_paise) FILTER (WHERE l.kind = 'earning' AND l.code <> 'claim'), 0) AS salaries,
             coalesce(sum(l.amount_paise) FILTER (WHERE l.kind = 'earning' AND l.code = 'claim'), 0) AS reimbursements,
             coalesce(sum(l.amount_paise) FILTER (WHERE l.kind = 'deduction' AND l.code = 'pf'), 0) AS pf,
             coalesce(sum(l.amount_paise) FILTER (WHERE l.kind = 'deduction' AND l.code = 'esi'), 0) AS esi,
             coalesce(sum(l.amount_paise) FILTER (WHERE l.kind = 'deduction' AND l.code = 'pt'), 0) AS pt,
             coalesce(sum(l.amount_paise) FILTER (WHERE l.kind = 'deduction' AND l.code = 'tds'), 0) AS tds,
             coalesce(sum(l.amount_paise) FILTER (WHERE l.kind = 'deduction'
                                                   AND l.code NOT IN ('pf', 'esi', 'pt', 'tds')), 0) AS other
        FROM payslip_lines l WHERE l.run_id = ${p.run.id}`)
    return { ...p, t: rows[0]! }
  })
  const t = plan.t
  const xml = payrollTallyXml({
    id: plan.run.id,
    month: plan.run.month,
    payDate: plan.run.payDate,
    company: plan.school.name,
    headcount: num(t.headcount),
    journal: {
      salariesPaise: num(t.salaries),
      reimbursementsPaise: num(t.reimbursements),
      employerPfPaise: plan.summary.epf.employerPaise,
      employerEsiPaise: plan.summary.esi.employerPaise,
      pfEmployeePaise: num(t.pf),
      esiEmployeePaise: num(t.esi),
      ptPaise: num(t.pt),
      tdsPaise: num(t.tds),
      otherDeductionsPaise: num(t.other),
      netPaise: num(t.net),
    },
  })
  return {
    kind: 'tally',
    fileName: statutoryFileName(plan.school.slug, body, plan.run.month),
    contentType: 'application/xml; charset=utf-8',
    period: monthLabel(plan.run.month),
    rows: 1,
    exceptions: 0,
    totalPaise: num(t.net),
    contains: 'no identifiers',
    body: (async function* () {
      yield xml
    })(),
  }
}
