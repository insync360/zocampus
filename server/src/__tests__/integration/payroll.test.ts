// Payroll (Prompt 29; PRD HR-3, HR-4, HR-6), end to end against Postgres: structures in force from a month, a run's
// states (in the API and in the database), two clicks at once, loss of pay from approved unpaid leave and from staff
// attendance, a claim paid once and only with its run, a lock that refuses anything that changed, a locked month that
// nobody can change by any route or by SQL, the next run settling what turned out different, loans, adjustments, who
// may see whose pay, bank account numbers (sealed, masked, audited), the bank sheet, and school B never reaching A.
//
// School A (people harness): P-001 (principal, PGT ₹60,000), T-001 (teacher, TGT ₹52,000 with ₹2,000 TDS: the mock's
// Priya, ₹75,600 net), T-002 (the other teacher, TGT ₹30,000), N-001 (admin, Office ₹20,000, no bank account). The
// accountant has no staff record. The school works Monday to Saturday and has no holidays. The clock starts on Monday
// 28 September 2026, 10:00 IST, and moves to 28 October and 28 November for the later runs.
import { sql } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { ApiClaim, ApiStaffLeaveRequest } from '@shared/hr'
import type {
  ApiAdjustment,
  ApiBankAccount,
  ApiLoan,
  ApiMyPayslips,
  ApiPayrollRow,
  ApiPayrollRun,
  ApiPayrollRunDetail,
  ApiPayrollRuns,
  ApiPayslip,
  ApiSalarySetup,
} from '@shared/payroll'
import { withSchool } from '../../db/school-scope'
import { Browser } from './auth-harness'
import { createPeopleHarness, PASSWORD, type PeopleHarness, type Person } from './people-harness'

let p: PeopleHarness

const rs = (rupees: number) => rupees * 100
/** A digest nobody calculated. */
const NO_DIGEST = 'a'.repeat(64)
const PAYROLL = '/api/v1/payroll'
type Refusal = { error: { code: string; message: string; details?: { reason?: string } & Record<string, unknown> } }

// Sessions don't outlive the months this file moves the clock by: sign in again after each move.
let epoch = 0
const browsers = new Map<string, Browser>()
async function as(person: Person): Promise<Browser> {
  const known = browsers.get(`${epoch}:${person}`)
  if (known) return known
  const school = person === 'adminB' ? p.h.b.subdomain : p.h.a.subdomain
  const browser = new Browser(p.h.app, school)
  await browser.open()
  const r = await browser.post('/api/v1/auth/password/sign-in', {
    identifier: `${person.toLowerCase()}@people.example`,
    password: PASSWORD,
  })
  expect(r.status, JSON.stringify(r.body)).toBe(200)
  browsers.set(`${epoch}:${person}`, browser)
  return browser
}
function moveClock(to: string) {
  p.h.runtime.clock.set(to)
  epoch++
}

const key = () => ({ headers: { 'idempotency-key': p.key() } })
const get = async <T>(who: Person, path: string) => (await as(who)).get<T & Refusal>(`${PAYROLL}${path}`)
const post = async <T>(who: Person, path: string, body: unknown = {}, headers = key()) =>
  (await as(who)).post<T & Refusal>(`${PAYROLL}${path}`, body, headers)
const send = async <T>(who: Person, method: 'PUT' | 'DELETE', path: string, body?: unknown) =>
  (await as(who)).request<T & Refusal>(method, `${PAYROLL}${path}`, body, key())

const q = async <T extends Record<string, unknown>>(text: string, values: unknown[] = []) =>
  (await p.h.db.pool.query<T>(text, values)).rows

/** A statement as app_user inside school A (what the API's own role may do): the SQLSTATE it fails with, or null. */
async function asApp(
  statement: ReturnType<typeof sql> | ReturnType<typeof sql>[],
  schoolId = p.h.a.id,
): Promise<string | null> {
  const error = await withSchool(p.h.appDb, schoolId, async ({ tx }) => {
    for (const one of Array.isArray(statement) ? statement : [statement]) await tx.execute(one)
  }).then(
    () => null,
    (e: unknown) => e,
  )
  if (!error) return null
  let current: unknown = error
  for (let i = 0; current && i < 5; i++) {
    const code = (current as { code?: unknown }).code
    if (typeof code === 'string') return code
    current = (current as { cause?: unknown }).cause
  }
  return 'unknown'
}

const rowOf = (detail: ApiPayrollRunDetail, who: Person): ApiPayrollRow => {
  const row = detail.rows.find((r) => r.staff.id === p.staffIds[who])
  if (!row) throw new Error(`no row for ${who}`)
  return row
}
const sum = (rows: readonly ApiPayrollRow[], pick: (r: ApiPayrollRow) => number) =>
  rows.reduce((s, r) => s + pick(r), 0)

async function assign(who: Person, body: Record<string, unknown>, by: Person = 'accountant', expected = 200) {
  const r = await send<{ structure: ApiSalarySetup['staff'][number] }>(by, 'PUT', `/structures/${p.staffIds[who]}`, {
    effectiveMonth: '2026-04',
    ...body,
  })
  expect(r.status, `${by} assigns ${who}: ${JSON.stringify(r.body)}`).toBe(expected)
  return r.body
}

async function absent(who: Person, date: string) {
  await q(
    `INSERT INTO staff_attendance (school_id, staff_id, attendance_date, status, source, recorded_at)
     VALUES ($1, $2, $3, 'absent', 'device', now())`,
    [p.h.a.id, p.staffIds[who], date],
  )
}

async function claimFor(who: Person, amountPaise: number, payrollMonth?: string): Promise<ApiClaim> {
  const made = await (
    await as(who)
  ).post<ApiClaim>(
    '/api/v1/hr/claims',
    { type: 'travel', amountPaise, expenseDate: '2026-09-25', description: 'Auto fare to the olympiad' },
    key(),
  )
  expect(made.status, JSON.stringify(made.body)).toBe(201)
  const decided = await (
    await as('principal')
  ).post<ApiClaim>(`/api/v1/hr/claims/${made.body.id}/decision`, { decision: 'approved' }, key())
  expect(decided.status, JSON.stringify(decided.body)).toBe(200)
  if (!payrollMonth) return decided.body
  const set = await (
    await as('accountant')
  ).post<ApiClaim>(`/api/v1/hr/claims/${made.body.id}/payout`, { method: 'payroll', payrollMonth }, key())
  expect(set.status, JSON.stringify(set.body)).toBe(200)
  return set.body
}

const claimNow = async (id: string) =>
  (
    await q<{ status: string; paid_on: string | null; payroll_month: string | null }>(
      `SELECT status, paid_on::text AS paid_on, payroll_month FROM staff_claims WHERE id = $1`,
      [id],
    )
  )[0]!

async function audits(action: string) {
  return q<{ actor_id: string; entity_id: string | null; after: Record<string, unknown> }>(
    `SELECT actor_id, entity_id, after FROM audit_log WHERE school_id = $1 AND action = $2 ORDER BY occurred_at, id`,
    [p.h.a.id, action],
  )
}

async function bankFile(who: Person, runId: string) {
  const browser = await as(who)
  const res = await p.h.app.request(`${PAYROLL}/exports/bank-file`, {
    method: 'POST',
    headers: {
      'x-school': browser.school!,
      cookie: [...browser.cookies].map(([k, v]) => `${k}=${v}`).join('; '),
      'x-csrf-token': browser.cookies.get('sos_csrf') ?? '',
      'content-type': 'application/json',
    },
    body: JSON.stringify({ runId }),
  })
  return { status: res.status, headers: res.headers, text: Buffer.from(await res.arrayBuffer()).toString('utf8') }
}

const ACCOUNTS = {
  teacher: '123456789012',
  otherTeacher: '000123456789',
  principal: '987654321098765432',
} as const

let september: ApiPayrollRun
let leave: ApiStaffLeaveRequest
let teacherClaim: ApiClaim
let lateClaim: ApiClaim
let lockedSeptember: ApiPayrollRunDetail

beforeAll(async () => {
  p = await createPeopleHarness()
  moveClock('2026-09-28T10:00:00+05:30')
}, 120_000)

afterAll(async () => {
  await p?.close()
}, 30_000)

describe('salary structures', () => {
  it('a school with none has the default templates and nobody on a structure; nothing is written by reading', async () => {
    const r = await get<ApiSalarySetup>('accountant', '/structures')
    expect(r.status).toBe(200)
    expect(r.body.templates.map((t) => t.key)).toEqual(['pgt', 'tgt', 'prt', 'office', 'support'])
    expect(r.body.month).toBe('2026-09')
    expect(r.body.earliestEffectiveMonth).toBeNull()
    expect(r.body.staff).toHaveLength(4)
    expect(r.body.staff.every((s) => s.current === null)).toBe(true)
    expect(await q(`SELECT count(*)::int AS n FROM salary_templates WHERE school_id = $1`, [p.h.a.id])).toEqual([
      { n: 0 },
    ])
  })

  it('the accountant puts everyone on a structure from April; TGT on ₹52,000 with ₹2,000 TDS is ₹75,600 net', async () => {
    const teacher = await assign('teacher', {
      templateKey: 'tgt',
      basicPayPaise: rs(52_000),
      tdsMonthlyPaise: rs(2_000),
    })
    expect(teacher.structure.current).toMatchObject({
      templateKey: 'tgt',
      effectiveMonth: '2026-04',
      grossPaise: rs(79_600),
      deductionsPaise: rs(4_000),
      netPaise: rs(75_600),
    })
    await assign('otherTeacher', { templateKey: 'tgt', basicPayPaise: rs(30_000) })
    await assign('principal', { templateKey: 'pgt', basicPayPaise: rs(60_000) })
    await assign('admin', { templateKey: 'office', basicPayPaise: rs(20_000) })
    // The staff record's basic pay follows the structure in force.
    expect(await q(`SELECT basic_pay_paise::int AS b FROM staff WHERE id = $1`, [p.staffIds.teacher])).toEqual([
      { b: rs(52_000) },
    ])
    const audit = await audits('salary_structure.assign')
    expect(audit).toHaveLength(4)
    expect(audit[0]!.after).toMatchObject({ template: 'TGT', effectiveMonth: '2026-04', basicRupees: 52_000 })
  })

  it('nobody sets their own pay, and only the payroll office sets anyone’s', async () => {
    const own = await send<Refusal>('admin', 'PUT', `/structures/${p.staffIds.admin}`, {
      templateKey: 'pgt',
      effectiveMonth: '2026-10',
      basicPayPaise: rs(99_000),
    })
    expect(own.status).toBe(403)
    expect(own.body.error.details?.reason).toBe('own_pay')
    for (const who of ['teacher', 'principal', 'counsellor', 'frontOffice'] as const) {
      const r = await send<Refusal>(who, 'PUT', `/structures/${p.staffIds.otherTeacher}`, {
        templateKey: 'pgt',
        effectiveMonth: '2026-10',
      })
      expect(r.status, who).toBe(403)
    }
    expect((await (await p.asParent()).get(`${PAYROLL}/structures`)).status).toBe(403)
    expect((await get('teacher', '/structures')).status).toBe(403)
    // The principal reads structures (HR view with the salaries rule) and changes none.
    expect((await get('principal', '/structures')).status).toBe(200)
  })

  it('a change takes effect from the month chosen: earlier months keep the structure they had', async () => {
    const r = await send<ApiSalarySetup>('accountant', 'PUT', '/templates/tgt', {
      effectiveMonth: '2026-11',
      summary: 'HRA 40% → 45%',
      components: [
        { code: 'hra', name: 'HRA', type: 'earning', pay: 'fixed', calc: 'percent_of_basic', value: 4500 },
        { code: 'da', name: 'DA', type: 'earning', pay: 'fixed', calc: 'percent_of_basic', value: 1000 },
        { code: 'ta', name: 'Transport allowance', type: 'earning', pay: 'fixed', calc: 'amount', value: rs(1_600) },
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
      ],
    })
    expect(r.status, JSON.stringify(r.body)).toBe(200)
    const tgt = r.body.templates.find((t) => t.key === 'tgt')!
    expect(tgt.components.find((c) => c.code === 'hra')!.value).toBe(4000)
    expect(tgt.scheduled).toMatchObject([{ effectiveMonth: '2026-11', summary: 'HRA 40% → 45%' }])
    // This month's pay is unchanged.
    expect(r.body.staff.find((s) => s.staff.id === p.staffIds.teacher)!.current!.netPaise).toBe(rs(75_600))
    // A reserved code, or a deduction that isn't monthly, is refused.
    const bad = await send<Refusal>('accountant', 'PUT', '/templates/tgt', {
      effectiveMonth: '2026-12',
      components: [{ code: 'basic', name: 'Basic', type: 'earning', pay: 'fixed', calc: 'amount', value: 1 }],
    })
    expect(bad.status).toBe(400)
  })

  it('with "HM can see salaries" off, the admin gets nothing of payroll', async () => {
    await q(
      `UPDATE field_permissions SET allowed = false WHERE school_id = $1 AND field = 'salaries' AND role = 'admin'`,
      [p.h.a.id],
    )
    try {
      for (const path of [
        '/structures',
        '/runs',
        '/preview?month=2026-09',
        '/loans',
        '/adjustments',
        '/bank-accounts',
      ]) {
        const r = await get<Refusal>('admin', path)
        expect(r.status, path).toBe(403)
        expect(r.body.error.details?.reason, path).toBe('salaries_hidden')
      }
      expect((await post('admin', '/runs', { month: '2026-09' })).status).toBe(403)
    } finally {
      await q(
        `UPDATE field_permissions SET allowed = true WHERE school_id = $1 AND field = 'salaries' AND role = 'admin'`,
        [p.h.a.id],
      )
    }
  })
})

describe('bank accounts', () => {
  it('are sealed at rest, masked everywhere, and set only by the payroll office', async () => {
    for (const [who, accountNumber] of Object.entries(ACCOUNTS) as [Person, string][]) {
      const r = await send<ApiBankAccount>('accountant', 'PUT', `/bank-accounts/${p.staffIds[who]}`, {
        // A name a spreadsheet would run as a formula: the bank sheet must write it as text.
        holderName: who === 'otherTeacher' ? '=HYPERLINK("http://evil.example","Teacher Two")' : `Holder ${who}`,
        bankName: 'State Bank of India',
        ifsc: 'SBIN0040512',
        accountNumber,
      })
      expect(r.status, JSON.stringify(r.body)).toBe(200)
      expect(r.body.accountLast4).toBe(accountNumber.slice(-4))
      expect(JSON.stringify(r.body)).not.toContain(accountNumber)
    }
    const stored = await q<{ account_sealed: string; account_last4: string }>(
      `SELECT account_sealed, account_last4 FROM staff_bank_accounts WHERE school_id = $1`,
      [p.h.a.id],
    )
    expect(stored).toHaveLength(3)
    for (const row of stored) {
      expect(row.account_sealed.startsWith('v1:')).toBe(true)
      for (const number of Object.values(ACCOUNTS)) expect(row.account_sealed).not.toContain(number)
    }
    const list = await get<{ items: ApiBankAccount[] }>('accountant', '/bank-accounts')
    expect(list.body.items).toHaveLength(3)
    for (const number of Object.values(ACCOUNTS)) expect(JSON.stringify(list.body)).not.toContain(number)
    // Nothing of a number in the audit log either, nor in the stored idempotent answers.
    const logged = JSON.stringify(await q(`SELECT before, after FROM audit_log WHERE school_id = $1`, [p.h.a.id]))
    const replays = JSON.stringify(await q(`SELECT response_body FROM idempotency_keys`))
    for (const number of Object.values(ACCOUNTS)) {
      expect(logged).not.toContain(number)
      expect(replays).not.toContain(number)
    }
    // Bad details are refused; other roles can't read or write accounts at all (the principal included).
    const bad = await send('accountant', 'PUT', `/bank-accounts/${p.staffIds.admin}`, {
      holderName: 'Office Admin',
      bankName: 'SBI',
      ifsc: 'sbin0040512',
      accountNumber: '12AB',
    })
    expect(bad.status).toBe(400)
    for (const who of ['teacher', 'principal', 'counsellor'] as const) {
      expect((await get(who, '/bank-accounts')).status, who).toBe(403)
      expect((await post(who, `/bank-accounts/${p.staffIds.teacher}/reveal`)).status, who).toBe(403)
    }
  })

  it('showing a full number is audited, with who asked; the entry never holds the number', async () => {
    const r = await post<{ accountNumber: string }>('accountant', `/bank-accounts/${p.staffIds.teacher}/reveal`)
    expect(r.status, JSON.stringify(r.body)).toBe(200)
    expect(r.body.accountNumber).toBe(ACCOUNTS.teacher)
    expect(r.headers.get('cache-control')).toContain('no-store')
    const audit = await audits('staff_bank.reveal')
    expect(audit).toHaveLength(1)
    expect(audit[0]!.entity_id).toBe(p.staffIds.teacher)
    expect(JSON.stringify(audit[0]!.after)).not.toContain(ACCOUNTS.teacher)
    expect(audit[0]!.after).toMatchObject({ ending: '9012', shown: 'full number' })
    expect((await post('accountant', `/bank-accounts/${p.staffIds.admin}/reveal`)).status).toBe(404)
  })
})

describe('what September is made of', () => {
  it('a day of approved leave without pay, an absence, and a claim set for the month', async () => {
    const applied = await (
      await as('teacher')
    ).post<ApiStaffLeaveRequest>(
      '/api/v1/hr/leave/requests',
      { typeCode: 'LOP', from: '2026-09-22', to: '2026-09-22', reason: 'Personal work' },
      key(),
    )
    expect(applied.status, JSON.stringify(applied.body)).toBe(201)
    const approved = await (
      await as('principal')
    ).post<ApiStaffLeaveRequest>(
      `/api/v1/hr/leave/requests/${applied.body.id}/decision`,
      { decision: 'approved' },
      key(),
    )
    expect(approved.status, JSON.stringify(approved.body)).toBe(200)
    leave = approved.body
    // Thursday 3 September, and Sunday the 6th (a weekly off: never lost, whatever the device recorded).
    await absent('otherTeacher', '2026-09-03')
    await absent('otherTeacher', '2026-09-06')
    teacherClaim = await claimFor('teacher', 64_000, '2026-09')
    // Approved, with no payout chosen yet.
    lateClaim = await claimFor('otherTeacher', 50_000)
  })

  it('the preview works the month out and writes nothing', async () => {
    const r = await get<ApiPayrollRunDetail>('accountant', '/preview?month=2026-09')
    expect(r.status, JSON.stringify(r.body)).toBe(200)
    expect(r.body.run).toMatchObject({ id: null, status: 'none', month: '2026-09', monthDays: 30, workingDays: 26 })
    expect(r.body.rows).toHaveLength(4)
    expect(rowOf(r.body, 'teacher')).toMatchObject({ payslipId: null, lopHalfDays: 2, netPaise: rs(73_588) })
    expect(await q(`SELECT count(*)::int AS n FROM payroll_runs WHERE school_id = $1`, [p.h.a.id])).toEqual([{ n: 0 }])
    expect(await q(`SELECT count(*)::int AS n FROM salary_templates WHERE school_id = $1`, [p.h.a.id])).toEqual([
      { n: 5 },
    ])
    // A month that hasn't begun can't be previewed or run.
    expect((await get('accountant', '/preview?month=2026-10')).status).toBe(400)
    expect((await post('accountant', '/runs', { month: '2026-10' })).status).toBe(400)
    expect((await get('accountant', '/preview?month=2026-13')).status).toBe(400)
  })
})

describe('the run', () => {
  it('two people starting the same month at once get one run', async () => {
    const [a, b] = await Promise.all([
      post<ApiPayrollRun>('accountant', '/runs', { month: '2026-09' }),
      post<ApiPayrollRun>('admin', '/runs', { month: '2026-09' }),
    ])
    expect([a.status, b.status].sort()).toEqual([200, 201])
    expect(a.body.id).toBe(b.body.id)
    expect(a.body.status).toBe('draft')
    september = a.body
    expect(await q(`SELECT count(*)::int AS n FROM payroll_runs WHERE school_id = $1`, [p.h.a.id])).toEqual([{ n: 1 }])
    // Asking again answers with the same open run; the same key replays the same answer.
    const again = key()
    const first = await post<ApiPayrollRun>('accountant', '/runs', { month: '2026-09' }, again)
    const replay = await post<ApiPayrollRun>('accountant', '/runs', { month: '2026-09' }, again)
    expect(first.status).toBe(200)
    expect(replay.body).toEqual(first.body)
    expect(replay.headers.get('idempotent-replayed')).toBe('true')
    expect(await audits('payroll_run.create')).toHaveLength(1)
    const runs = await get<ApiPayrollRuns>('accountant', '/runs')
    expect(runs.body).toMatchObject({ today: '2026-09-28', currentMonth: '2026-09', nextMonth: null })
    expect(runs.body.runs).toHaveLength(1)
  })

  it('a draft has nothing to lock, and no bank sheet', async () => {
    const lock = await post<Refusal>('accountant', `/runs/${september.id}/lock`, {
      expectedDigest: NO_DIGEST,
      expectedNetPaise: 0,
      expectedHeadcount: 0,
    })
    expect(lock.status).toBe(409)
    expect(lock.body.error.details?.reason).toBe('not_calculated')
    expect((await bankFile('accountant', september.id!)).status).toBe(409)
    expect((await post<Refusal>('accountant', `/runs/${september.id}/publish`)).status).toBe(409)
  })

  it('calculating writes the payslips: loss of pay, the claim, and totals that are the sum of the rows', async () => {
    const r = await post<ApiPayrollRunDetail>('accountant', `/runs/${september.id}/calculate`)
    expect(r.status, JSON.stringify(r.body)).toBe(200)
    const { run, rows } = r.body
    expect(run).toMatchObject({ status: 'calculated', headcount: 4, asOf: '2026-09-28', workingDays: 26 })

    // T-001: one day's unpaid leave of 30 days, pro-rated line by line; PF at its cap; TDS as entered; the claim.
    const teacher = rowOf(r.body, 'teacher')
    expect(teacher).toMatchObject({
      monthDays: 30,
      paidHalfDays: 58,
      lopHalfDays: 2,
      basicPaise: rs(50_267),
      allowancesPaise: rs(26_681),
      reimbursementsPaise: 64_000,
      grossPaise: rs(77_588),
      pfPaise: rs(1_800),
      ptPaise: rs(200),
      tdsPaise: rs(2_000),
      otherPaise: 0,
      netPaise: rs(73_588),
      hasBank: true,
    })
    expect(teacher.lopDays).toEqual([{ date: '2026-09-22', halfDays: 2, source: 'unpaid_leave' }])
    expect(teacher.earnings.find((l) => l.code === 'claim')).toMatchObject({
      label: `Reimbursement ${teacherClaim.number}`,
    })
    // T-002: absent on a working day (one day lost); the Sunday is not.
    const other = rowOf(r.body, 'otherTeacher')
    expect(other).toMatchObject({ lopHalfDays: 2, grossPaise: rs(45_047), netPaise: rs(43_047) })
    expect(other.lopDays).toEqual([{ date: '2026-09-03', halfDays: 2, source: 'absent' }])
    expect(rowOf(r.body, 'principal')).toMatchObject({ lopHalfDays: 0, netPaise: rs(89_600) })
    // N-001: no bank account, flagged; everyone has working days with no attendance record, flagged.
    const admin = rowOf(r.body, 'admin')
    expect(admin).toMatchObject({ netPaise: rs(29_600), hasBank: false })
    expect(admin.exceptions.map((x) => x.code)).toEqual(['bank_missing', 'attendance_open'])
    expect(teacher.exceptions.map((x) => x.code)).toEqual(['attendance_open'])

    // Every row adds up, and the run is the sum of its rows: in the answer and in the database.
    for (const row of rows) {
      expect(sum([row], (x) => x.basicPaise + x.allowancesPaise + x.reimbursementsPaise)).toBe(row.grossPaise)
      expect(row.earnings.reduce((s, l) => s + l.amountPaise, 0)).toBe(row.grossPaise)
      expect(row.deductions.reduce((s, l) => s + l.amountPaise, 0)).toBe(row.deductionsPaise)
      expect(row.grossPaise - row.deductionsPaise).toBe(row.netPaise)
    }
    expect(run.grossPaise).toBe(sum(rows, (x) => x.grossPaise))
    expect(run.deductionsPaise).toBe(sum(rows, (x) => x.deductionsPaise))
    expect(run.netPaise).toBe(sum(rows, (x) => x.netPaise))
    expect(run.netPaise).toBe(rs(73_588 + 43_047 + 89_600 + 29_600))
    const [db] = await q<{ slips: number; net: string; lines: string }>(
      `SELECT (SELECT count(*)::int FROM payslips WHERE run_id = $1) AS slips,
              (SELECT sum(net_paise) FROM payslips WHERE run_id = $1) AS net,
              (SELECT sum(CASE kind WHEN 'earning' THEN amount_paise ELSE -amount_paise END) FROM payslip_lines WHERE run_id = $1) AS lines`,
      [september.id],
    )
    expect(db).toEqual({ slips: 4, net: String(run.netPaise), lines: String(run.netPaise) })
    // The register never carries an account number, sealed or not, nor the ids behind a line.
    const text = JSON.stringify(r.body)
    for (const number of Object.values(ACCOUNTS)) expect(text).not.toContain(number)
    expect(text).not.toMatch(/sealed|v1:|claimId|accountLast4/)
    september = run
  })

  it('calculating again replaces the payslips; it never adds to them', async () => {
    const r = await post<ApiPayrollRunDetail>('admin', `/runs/${september.id}/calculate`)
    expect(r.status).toBe(200)
    expect(r.body.run.netPaise).toBe(september.netPaise)
    expect(await q(`SELECT count(*)::int AS n FROM payslips WHERE run_id = $1`, [september.id])).toEqual([{ n: 4 }])
    expect(
      await q(`SELECT count(*)::int AS n FROM payslip_lines WHERE run_id = $1 AND claim_id IS NOT NULL`, [
        september.id,
      ]),
    ).toEqual([{ n: 1 }])
    const detail = await get<ApiPayrollRunDetail>('principal', `/runs/${september.id}`)
    expect(detail.status).toBe(200)
    expect(rowOf(detail.body, 'teacher').netPaise).toBe(rs(73_588))
  })

  it('pay is the payroll office’s to see: everyone else gets 403, and nobody sees a payslip before it is published', async () => {
    for (const who of ['teacher', 'otherTeacher', 'counsellor', 'frontOffice'] as const) {
      for (const path of [
        '/runs',
        `/runs/${september.id}`,
        '/preview?month=2026-09',
        '/loans',
        '/adjustments',
        `/payslips?staffId=${p.staffIds.teacher}`,
      ]) {
        expect((await get(who, path)).status, `${who} ${path}`).toBe(403)
      }
      expect((await post(who, '/runs', { month: '2026-09' })).status, who).toBe(403)
      expect((await post(who, `/runs/${september.id}/calculate`)).status, who).toBe(403)
      expect(
        (
          await post(who, `/runs/${september.id}/lock`, {
            expectedDigest: NO_DIGEST,
            expectedNetPaise: 1,
            expectedHeadcount: 1,
          })
        ).status,
        who,
      ).toBe(403)
      expect((await bankFile(who, september.id!)).status, who).toBe(403)
    }
    const parent = await p.asParent()
    expect((await parent.get(`${PAYROLL}/runs`)).status).toBe(403)
    expect((await parent.get(`${PAYROLL}/payslips/me`)).status).toBe(403)
    // The principal reads, and neither runs, locks nor exports.
    expect((await post('principal', `/runs/${september.id}/calculate`)).status).toBe(403)
    expect(
      (
        await post('principal', `/runs/${september.id}/lock`, {
          expectedDigest: NO_DIGEST,
          expectedNetPaise: 1,
          expectedHeadcount: 1,
        })
      ).status,
    ).toBe(403)
    expect((await bankFile('principal', september.id!)).status).toBe(403)
    // The teacher's own payslip exists in the open run, and is not theirs to see yet.
    const mine = await get<ApiMyPayslips>('teacher', '/payslips/me')
    expect(mine.status).toBe(200)
    expect(mine.body.items).toEqual([])
    const slipId = rowOf(
      (await get<ApiPayrollRunDetail>('accountant', `/runs/${september.id}`)).body,
      'teacher',
    ).payslipId
    expect((await get('teacher', `/payslips/${slipId}`)).status).toBe(403)
  })

  it('nothing is locked that isn’t exactly what was calculated and shown', async () => {
    let expected = { expectedDigest: september.digest!, expectedNetPaise: september.netPaise, expectedHeadcount: 4 }
    expect(expected.expectedDigest).toMatch(/^[0-9a-f]{64}$/)
    // Totals, or a calculation, other than the ones on screen: someone calculated again since.
    for (const other of [{ expectedNetPaise: september.netPaise + 100 }, { expectedDigest: NO_DIGEST }]) {
      const changed = await post<Refusal>('accountant', `/runs/${september.id}/lock`, { ...expected, ...other })
      expect(changed.status).toBe(409)
      expect(changed.body.error.details?.reason).toBe('changed')
    }
    // An absence recorded after the calculation: the figures are stale.
    await absent('principal', '2026-09-07')
    const stale = await post<Refusal>('accountant', `/runs/${september.id}/lock`, expected)
    expect(stale.status).toBe(409)
    expect(stale.body.error.details?.reason).toBe('stale')
    // So is a bank account changed since (the payslip would go to the old one).
    await q(`DELETE FROM staff_attendance WHERE school_id = $1 AND staff_id = $2 AND attendance_date = '2026-09-07'`, [
      p.h.a.id,
      p.staffIds.principal,
    ])
    const bank = await send('accountant', 'PUT', `/bank-accounts/${p.staffIds.principal}`, {
      holderName: 'Holder principal',
      bankName: 'Canara Bank',
      ifsc: 'CNRB0000417',
      accountNumber: ACCOUNTS.principal,
    })
    expect(bank.status).toBe(200)
    expect((await post<Refusal>('accountant', `/runs/${september.id}/lock`, expected)).body.error.details?.reason).toBe(
      'stale',
    )
    expect(await q(`SELECT status FROM payroll_runs WHERE id = $1`, [september.id])).toEqual([{ status: 'calculated' }])
    let again = await post<ApiPayrollRunDetail>('accountant', `/runs/${september.id}/calculate`)
    expect(again.body.run.netPaise).toBe(september.netPaise)
    // (the principal's account moved to another bank above: a different calculation)
    // Saving the very same account again is not a change: the calculation still stands...
    expect(again.body.run.digest).not.toBe(expected.expectedDigest)
    expected = { ...expected, expectedDigest: again.body.run.digest! }
    const holder = '=HYPERLINK("http://evil.example","Teacher Two")'
    const save = (accountNumber: string) =>
      send('accountant', 'PUT', `/bank-accounts/${p.staffIds.otherTeacher}`, {
        holderName: holder,
        bankName: 'State Bank of India',
        ifsc: 'SBIN0040512',
        accountNumber,
      })
    const sealedNow = async () =>
      (
        await q<{ account_sealed: string }>(`SELECT account_sealed FROM staff_bank_accounts WHERE staff_id = $1`, [
          p.staffIds.otherTeacher,
        ])
      )[0]!.account_sealed
    const sealedBefore = await sealedNow()
    expect((await save(ACCOUNTS.otherTeacher)).status).toBe(200)
    // (sealed afresh, under a new nonce, and still the same account)
    expect(await sealedNow()).not.toBe(sealedBefore)
    again = await post<ApiPayrollRunDetail>('accountant', `/runs/${september.id}/calculate`)
    expect(again.body.run.digest).toBe(expected.expectedDigest)
    // ...while another number is, even one that ends in the same four digits with the same holder, bank and IFSC:
    // locking would pay the old account.
    const sameEnding = `99999999${ACCOUNTS.otherTeacher.slice(-4)}`
    expect((await save(sameEnding)).status).toBe(200)
    expect((await post<Refusal>('accountant', `/runs/${september.id}/lock`, expected)).body.error.details?.reason).toBe(
      'stale',
    )
    expect((await save(ACCOUNTS.otherTeacher)).status).toBe(200)
    again = await post<ApiPayrollRunDetail>('accountant', `/runs/${september.id}/calculate`)
    expect(again.body.run.digest).toBe(expected.expectedDigest)
    september = again.body.run
    // A salary day outside the month and the one after is refused.
    expect(
      (await post('accountant', `/runs/${september.id}/lock`, { ...expected, payDate: '2026-12-01' })).status,
    ).toBe(400)
  })

  it('the bank sheet is made from a locked run only', async () => {
    const r = await bankFile('accountant', september.id!)
    expect(r.status).toBe(409)
    expect(await audits('payroll.bank_file.export')).toHaveLength(0)
  })

  it('two people locking at once lock it once', async () => {
    const body = { expectedDigest: september.digest!, expectedNetPaise: september.netPaise, expectedHeadcount: 4 }
    const [a, b] = await Promise.all([
      post<ApiPayrollRunDetail>('accountant', `/runs/${september.id}/lock`, body),
      post<ApiPayrollRunDetail>('admin', `/runs/${september.id}/lock`, body),
    ])
    expect([a.status, b.status].sort()).toEqual([200, 409])
    const won = a.status === 200 ? a : b
    const lost = a.status === 200 ? b : a
    expect(lost.body.error.details?.reason).toBe('payroll_locked')
    lockedSeptember = won.body
    expect(won.body.run).toMatchObject({
      status: 'locked',
      payDate: '2026-09-30',
      netPaise: september.netPaise,
      headcount: 4,
    })
    expect(sum(won.body.rows, (x) => x.netPaise)).toBe(won.body.run.netPaise)
    const audit = await audits('payroll_run.lock')
    expect(audit).toHaveLength(1)
    // Only what changed is recorded (the totals were recorded when it was calculated).
    expect(audit[0]!.after).toMatchObject({ status: 'locked', payDate: '2026-09-30' })
    expect((await audits('payroll_run.calculate')).at(-1)!.after).toBeTruthy()
    expect(audit[0]!.after.lockedBy).toBeTruthy()
  })
})

describe('a locked run never changes', () => {
  it('by the API: no calculating, discarding, or running the month again', async () => {
    for (const r of [
      await post<Refusal>('accountant', `/runs/${september.id}/calculate`),
      await send<Refusal>('accountant', 'DELETE', `/runs/${september.id}`),
      await post<Refusal>('accountant', '/runs', { month: '2026-09' }),
      await post<Refusal>('accountant', `/runs/${september.id}/lock`, {
        expectedDigest: september.digest!,
        expectedNetPaise: september.netPaise,
        expectedHeadcount: 4,
      }),
    ]) {
      expect(r.status, JSON.stringify(r.body)).toBe(409)
      expect(r.body.error.details?.reason).toBe('payroll_locked')
    }
    expect(await q(`SELECT count(*)::int AS n FROM payroll_runs WHERE school_id = $1`, [p.h.a.id])).toEqual([{ n: 1 }])
  })

  it('by SQL as the API’s own role: the run, its payslips and its lines refuse every write', async () => {
    const run = september.id!
    for (const [i, [statement, code]] of [
      [
        sql`UPDATE payroll_runs SET net_paise = net_paise + 100, gross_paise = gross_paise + 100 WHERE id = ${run}`,
        'PR002',
      ],
      [sql`UPDATE payroll_runs SET status = 'calculated' WHERE id = ${run}`, 'PR002'],
      [sql`UPDATE payroll_runs SET status = 'draft' WHERE id = ${run}`, 'PR002'],
      [sql`UPDATE payroll_runs SET pay_date = '2026-10-05' WHERE id = ${run}`, 'PR002'],
      [
        sql`UPDATE payroll_runs SET status = 'published', published_at = now(), published_by_name = 'x', net_paise = 1, gross_paise = 1 WHERE id = ${run}`,
        'PR002',
      ],
      [sql`DELETE FROM payroll_runs WHERE id = ${run}`, 'PR002'],
      [sql`DELETE FROM payslip_lines WHERE run_id = ${run}`, 'PR002'],
      [sql`DELETE FROM payslips WHERE run_id = ${run}`, 'PR002'],
      // No UPDATE is granted on payslips or their lines at all.
      [
        sql`UPDATE payslips SET net_paise = net_paise + 100, gross_paise = gross_paise + 100 WHERE run_id = ${run}`,
        '42501',
      ],
      [sql`UPDATE payslip_lines SET amount_paise = amount_paise + 100 WHERE run_id = ${run}`, '42501'],
      [
        sql`INSERT INTO payslip_lines (id, school_id, payslip_id, run_id, kind, code, label, amount_paise, sort)
            SELECT gen_random_uuid(), school_id, id, run_id, 'earning', 'bonus', 'Bonus', 100000, 99 FROM payslips WHERE run_id = ${run} LIMIT 1`,
        'PR002',
      ],
      // The purge flag alone is not enough: school A is live, its payroll is real pay.
      [
        [
          sql`SELECT set_config('app.payroll_purge', ${p.h.a.id}, true)`,
          sql`DELETE FROM payslip_lines WHERE run_id = ${run}`,
        ],
        'PR002',
      ],
      // A second run for the month, or an earlier month, can't be inserted either.
      [
        sql`INSERT INTO payroll_runs (id, school_id, month, month_days, created_by_name, created_at)
            VALUES (gen_random_uuid(), ${p.h.a.id}, '2026-09', 30, 'x', now())`,
        'PR001',
      ],
      [
        sql`INSERT INTO payroll_runs (id, school_id, month, month_days, created_by_name, created_at)
            VALUES (gen_random_uuid(), ${p.h.a.id}, '2026-08', 31, 'x', now())`,
        'PR001',
      ],
      // Nor a month that skips one.
      [
        sql`INSERT INTO payroll_runs (id, school_id, month, month_days, created_by_name, created_at)
            VALUES (gen_random_uuid(), ${p.h.a.id}, '2026-11', 30, 'x', now())`,
        'PR001',
      ],
      // The structures in force in the locked month are history.
      [sql`UPDATE staff_salary_structures SET basic_pay_paise = 1 WHERE staff_id = ${p.staffIds.teacher}`, 'PR002'],
      [sql`DELETE FROM staff_salary_structures WHERE staff_id = ${p.staffIds.teacher}`, 'PR002'],
      [
        sql`INSERT INTO staff_salary_structures (id, school_id, staff_id, effective_month, basic_pay_paise, created_by_name, created_at)
            VALUES (gen_random_uuid(), ${p.h.a.id}, ${p.staffIds.teacher}, '2026-09', 1, 'x', now())`,
        'PR002',
      ],
      [sql`UPDATE salary_template_versions SET components = '[]'::jsonb WHERE effective_month = '2000-01'`, 'PR002'],
      // The claim it pays can only be marked paid: not moved, not paid separately, not un-approved.
      [sql`UPDATE staff_claims SET payroll_month = '2026-10' WHERE id = ${teacherClaim.id}`, 'PR003'],
      [
        sql`UPDATE staff_claims SET status = 'paid', payout = 'separate', payroll_month = NULL, paid_on = '2026-09-28', paid_at = now(), paid_by_name = 'x' WHERE id = ${teacherClaim.id}`,
        'PR003',
      ],
      // And another claim can't be added to the locked month.
      [
        sql`UPDATE staff_claims SET payout = 'payroll', payroll_month = '2026-09', payout_set_at = now() WHERE id = ${lateClaim.id}`,
        'PR003',
      ],
    ].entries()) {
      expect(await asApp(statement as never), `statement ${i}`).toBe(code)
    }
    // Nothing moved.
    const after = await get<ApiPayrollRunDetail>('accountant', `/runs/${run}`)
    expect(after.body).toEqual(lockedSeptember)
  })

  it('by the owner or a superuser either, with triggers "disabled" or by TRUNCATE', async () => {
    for (const statement of [
      `UPDATE payroll_runs SET net_paise = net_paise + 100, gross_paise = gross_paise + 100 WHERE id = '${september.id}'`,
      `DELETE FROM payslip_lines WHERE run_id = '${september.id}'`,
      `DELETE FROM payslips WHERE run_id = '${september.id}'`,
      `UPDATE payslips SET net_paise = 0, gross_paise = 0, deductions_paise = 0 WHERE run_id = '${september.id}'`,
      `SET LOCAL ROLE migrator; DELETE FROM payslip_lines WHERE run_id = '${september.id}'`,
      `SET LOCAL session_replication_role = replica; DELETE FROM payslip_lines WHERE run_id = '${september.id}'`,
      `SET LOCAL session_replication_role = replica; UPDATE payroll_runs SET status = 'calculated' WHERE id = '${september.id}'`,
      `SELECT set_config('app.payroll_purge', '${p.h.a.id}', true); DELETE FROM payslips WHERE run_id = '${september.id}'`,
      `TRUNCATE payslip_lines CASCADE`,
      `TRUNCATE payroll_runs CASCADE`,
    ]) {
      const client = await p.h.db.pool.connect()
      try {
        await client.query('BEGIN')
        const error = await client.query(statement).catch((e: { code?: string }) => e)
        expect(['PR002', '23001'], statement).toContain((error as { code?: string }).code)
      } finally {
        await client.query('ROLLBACK')
        client.release()
      }
    }
  })

  it('what fed it can’t be rewritten: structures, and the claims it pays', async () => {
    const structure = await send<Refusal>('accountant', 'PUT', `/structures/${p.staffIds.teacher}`, {
      templateKey: 'tgt',
      effectiveMonth: '2026-09',
      basicPayPaise: rs(90_000),
    })
    expect(structure.status).toBe(409)
    expect(structure.body.error.details).toMatchObject({ reason: 'payroll_locked', earliestEffectiveMonth: '2026-10' })
    const template = await send<Refusal>('accountant', 'PUT', '/templates/tgt', {
      effectiveMonth: '2026-09',
      components: [],
    })
    expect(template.body.error.details?.reason).toBe('payroll_locked')
    // From October it is fine.
    const next = await assign('otherTeacher', {
      templateKey: 'tgt',
      effectiveMonth: '2026-10',
      basicPayPaise: rs(30_000),
    })
    expect(next.structure.current?.effectiveMonth).toBe('2026-04')
    const setup = await get<ApiSalarySetup>('accountant', '/structures')
    expect(setup.body.earliestEffectiveMonth).toBe('2026-10')

    const payouts = `/api/v1/hr/claims/${teacherClaim.id}/payout`
    for (const body of [{ method: 'separate' }, { method: 'payroll', payrollMonth: '2026-10' }]) {
      const r = await (await as('accountant')).post<Refusal>(payouts, body, key())
      expect(r.status, JSON.stringify(r.body)).toBe(409)
      expect(r.body.error.details?.reason).toBe('in_locked_payroll')
    }
    // A claim approved too late for September goes with a later month.
    const late = `/api/v1/hr/claims/${lateClaim.id}/payout`
    const refused = await (
      await as('accountant')
    ).post<Refusal>(late, { method: 'payroll', payrollMonth: '2026-09' }, key())
    expect(refused.status).toBe(409)
    expect(refused.body.error.details?.reason).toBe('payroll_locked')
    const october = await (
      await as('accountant')
    ).post<ApiClaim>(late, { method: 'payroll', payrollMonth: '2026-10' }, key())
    expect(october.status, JSON.stringify(october.body)).toBe(200)
    expect(await claimNow(teacherClaim.id)).toMatchObject({ status: 'approved', payroll_month: '2026-09' })
  })
})

describe('the bank transfer sheet', () => {
  it('is audited before it leaves, carries the full numbers as text, and adds up to the transfers', async () => {
    const file = await bankFile('accountant', september.id!)
    expect(file.status).toBe(200)
    expect(file.headers.get('content-type')).toBe('text/csv; charset=utf-8')
    expect(file.headers.get('content-disposition')).toBe(
      `attachment; filename="bank-transfers-${p.h.a.subdomain}-2026-09.csv"`,
    )
    expect(file.headers.get('cache-control')).toBe('no-store')
    expect(file.text.charCodeAt(0)).toBe(0xfeff)
    const lines = file.text.slice(1).split('\r\n').filter(Boolean)
    expect(lines[0]).toBe('Sl no,Employee ID,Beneficiary name,Account number,IFSC,Bank,Amount,Narration')
    // Three transfers (the admin has no account), in employee-id order: P-001, T-001, T-002.
    expect(lines[1]).toBe(
      `1,P-001,Holder principal,${ACCOUNTS.principal},CNRB0000417,Canara Bank,89600.00,Salary September 2026`,
    )
    expect(lines[2]).toBe(
      `2,T-001,Holder teacher,${ACCOUNTS.teacher},SBIN0040512,State Bank of India,73588.00,Salary September 2026`,
    )
    // A name that starts like a formula is written as text (a leading apostrophe), quoted.
    expect(lines[3]).toBe(
      `3,T-002,"'=HYPERLINK(""http://evil.example"",""Teacher Two"")",${ACCOUNTS.otherTeacher},SBIN0040512,State Bank of India,43047.00,Salary September 2026`,
    )
    expect(lines[4]).toBe('Total of 3 transfers,,,,,,206235.00,')
    expect(lines[5]).toBe(
      'Not in this sheet,N-001,Office Admin,No bank account on file,,,29600.00,Pay by cheque or cash',
    )
    expect(206_235 + 29_600).toBe(september.netPaise / 100)
    expect(file.headers.get('x-export-rows')).toBe('3')
    const audit = await audits('payroll.bank_file.export')
    expect(audit).toHaveLength(1)
    expect(audit[0]!.after).toMatchObject({ month: '2026-09', transfers: 3, totalRupees: 206_235, withoutDetails: 1 })
    for (const number of Object.values(ACCOUNTS)) expect(JSON.stringify(audit[0]!.after)).not.toContain(number)
  })

  it('pays the account as it was when the run was calculated, whatever is on file now', async () => {
    const changed = await send('accountant', 'PUT', `/bank-accounts/${p.staffIds.teacher}`, {
      holderName: 'Holder teacher',
      bankName: 'HDFC Bank',
      ifsc: 'HDFC0001234',
      accountNumber: '555566667777',
    })
    expect(changed.status).toBe(200)
    const file = await bankFile('accountant', september.id!)
    expect(file.text).toContain(ACCOUNTS.teacher)
    expect(file.text).not.toContain('555566667777')
    // Put back, for the months after.
    await send('accountant', 'PUT', `/bank-accounts/${p.staffIds.teacher}`, {
      holderName: 'Holder teacher',
      bankName: 'State Bank of India',
      ifsc: 'SBIN0040512',
      accountNumber: ACCOUNTS.teacher,
    })
  })
})

describe('publishing', () => {
  it('two clicks publish once: the payslips reach the staff and the claim is paid once, on salary day', async () => {
    const [a, b] = await Promise.all([
      post<ApiPayrollRun>('accountant', `/runs/${september.id}/publish`),
      post<ApiPayrollRun>('admin', `/runs/${september.id}/publish`),
    ])
    expect([a.status, b.status].sort()).toEqual([200, 409])
    const won = a.status === 200 ? a : b
    expect(won.body).toMatchObject({ status: 'published', publishedOn: '2026-09-28', netPaise: september.netPaise })
    expect((a.status === 200 ? b : a).body.error.details?.reason).toBe('already_published')
    expect(await claimNow(teacherClaim.id)).toEqual({ status: 'paid', paid_on: '2026-09-30', payroll_month: '2026-09' })
    // The claim set for October is untouched.
    expect(await claimNow(lateClaim.id)).toMatchObject({ status: 'approved', payroll_month: '2026-10' })
    const audit = await audits('payroll_run.payslips_published')
    expect(audit).toHaveLength(1)
    expect(audit[0]!.after).toMatchObject({ payslips: 4, claimsPaid: [teacherClaim.number] })
    // One bell item each for the four people with an account here: the month, never an amount.
    const notices = await q<{ title_vars: Record<string, string>; link: string }>(
      `SELECT title_vars, link FROM notifications WHERE school_id = $1 AND title_key = 'notice.payslip'`,
      [p.h.a.id],
    )
    expect(notices).toHaveLength(4)
    expect(notices[0]).toEqual({
      title_vars: { month: '2026-09', monthName: 'September 2026' },
      link: '/staff/me?tab=payslips',
    })
    expect(
      await q(`SELECT count(*)::int AS n FROM notifications WHERE school_id = $1 AND title_key = 'notice.claimPaid'`, [
        p.h.a.id,
      ]),
    ).toEqual([{ n: 1 }])
    // Published is the end: the payslips are as locked.
    expect((await get<ApiPayrollRunDetail>('accountant', `/runs/${september.id}`)).body.rows).toEqual(
      lockedSeptember.rows,
    )
    expect(
      await asApp(
        sql`UPDATE payroll_runs SET status = 'locked', published_at = NULL, published_by_name = NULL WHERE id = ${september.id}`,
      ),
    ).toBe('PR002')
    expect(
      await asApp(
        sql`UPDATE staff_claims SET status = 'approved', paid_on = NULL, paid_at = NULL, paid_by_name = NULL WHERE id = ${teacherClaim.id}`,
      ),
    ).toBe('PR003')
  })

  it('a person sees their own payslips, and only their own', async () => {
    const mine = await get<ApiMyPayslips>('teacher', '/payslips/me')
    expect(mine.status).toBe(200)
    expect(mine.body.items).toHaveLength(1)
    const slip = mine.body.items[0]!
    expect(slip).toMatchObject({
      month: '2026-09',
      runStatus: 'published',
      lopHalfDays: 2,
      grossPaise: rs(77_588),
      deductionsPaise: rs(4_000),
      netPaise: rs(73_588),
      paidOn: '2026-09-30',
      bank: { bankName: 'State Bank of India', accountLast4: '9012' },
    })
    expect(slip.staff).toMatchObject({ employeeId: 'T-001', joiningDate: '2024-06-01' })
    expect(
      slip.earnings.reduce((s, l) => s + l.amountPaise, 0) - slip.deductions.reduce((s, l) => s + l.amountPaise, 0),
    ).toBe(slip.netPaise)
    expect(JSON.stringify(mine.body)).not.toContain(ACCOUNTS.teacher)
    expect((await get<ApiPayslip>('teacher', `/payslips/${slip.id}`)).body).toEqual(slip)

    const others = await get<ApiMyPayslips>('otherTeacher', '/payslips/me')
    const theirs = others.body.items[0]!
    expect(theirs.netPaise).toBe(rs(43_047))
    // Someone else's payslip, or an id that is nobody's: 403 either way.
    expect((await get('teacher', `/payslips/${theirs.id}`)).status).toBe(403)
    expect((await get('teacher', '/payslips/019d4657-0000-7000-8000-000000000000')).status).toBe(403)
    expect((await get('teacher', `/payslips?staffId=${p.staffIds.otherTeacher}`)).status).toBe(403)
    expect((await get('counsellor', `/payslips/${theirs.id}`)).status).toBe(403)
    // The payroll office reads anyone's; the admin's own comes through /me like everyone's.
    expect((await get<ApiPayslip>('accountant', `/payslips/${theirs.id}`)).body.netPaise).toBe(rs(43_047))
    expect((await get<ApiPayslip>('principal', `/payslips/${theirs.id}`)).status).toBe(200)
    expect(
      (await get<{ items: ApiPayslip[] }>('accountant', `/payslips?staffId=${p.staffIds.teacher}`)).body.items,
    ).toHaveLength(1)
    expect((await get<ApiMyPayslips>('admin', '/payslips/me')).body.items[0]!.netPaise).toBe(rs(29_600))
    // The accountant here has no staff record: no payslips of their own.
    expect((await get('accountant', '/payslips/me')).status).toBe(403)
  })

  it('school B reaches none of it', async () => {
    const slipId = lockedSeptember.rows[0]!.payslipId
    expect((await get('adminB', `/runs/${september.id}`)).status).toBe(404)
    expect((await get<ApiPayrollRuns>('adminB', '/runs')).body.runs).toEqual([])
    expect([403, 404]).toContain((await get('adminB', `/payslips/${slipId}`)).status)
    expect(
      (await get<{ items: ApiPayslip[] }>('adminB', `/payslips?staffId=${p.staffIds.teacher}`)).body.items,
    ).toEqual([])
    expect((await bankFile('adminB', september.id!)).status).toBe(404)
    expect((await post('adminB', `/bank-accounts/${p.staffIds.teacher}/reveal`)).status).toBe(404)
    expect((await post('adminB', `/runs/${september.id}/publish`)).status).toBe(404)
    expect(
      (
        await send('adminB', 'PUT', `/structures/${p.staffIds.teacher}`, {
          templateKey: null,
          effectiveMonth: '2026-12',
        })
      ).status,
    ).toBe(404)
    expect((await get<{ items: ApiBankAccount[] }>('adminB', '/bank-accounts')).body.items).toEqual([])
    // As school B, by SQL: A's rows are not there to read or change.
    expect(await asApp(sql`DELETE FROM payslips WHERE run_id = ${september.id}`, p.h.b.id)).toBeNull()
    expect(await q(`SELECT count(*)::int AS n FROM payslips WHERE run_id = $1`, [september.id])).toEqual([{ n: 4 }])
  })
})

describe('the next run settles what a locked month got wrong', () => {
  let october: ApiPayrollRunDetail
  let adjustment: ApiAdjustment
  let loan: ApiLoan

  it('unpaid leave in a locked month can still be cancelled: the locked payslip stays, and the pay comes back next month', async () => {
    moveClock('2026-10-28T10:00:00+05:30')
    const cancelled = await (
      await as('principal')
    ).post<ApiStaffLeaveRequest>(
      `/api/v1/hr/leave/requests/${leave.id}/cancel`,
      { reason: 'Worked that day after all' },
      key(),
    )
    expect(cancelled.status, JSON.stringify(cancelled.body)).toBe(200)
    expect(cancelled.body.status).toBe('cancelled')
    // The trail says the month was locked and where the difference goes.
    expect((await audits('staff_leave.cancel')).at(-1)!.after).toMatchObject({
      lockedPayrollMonths: ['2026-09'],
      settledIn: 'a later payroll run',
    })
    // And an absence in September that the device only delivered in October.
    await absent('otherTeacher', '2026-09-04')
    // September's payslips are exactly as they were locked.
    expect((await get<ApiPayrollRunDetail>('accountant', `/runs/${september.id}`)).body.rows).toEqual(
      lockedSeptember.rows,
    )
  })

  it('loans, adjustments and their rules: never one’s own, an instalment within the loan, a start after the lock', async () => {
    const made = await post<ApiLoan>('accountant', '/loans', {
      staffId: p.staffIds.otherTeacher,
      kind: 'advance',
      description: 'Salary advance recovery',
      principalPaise: rs(3_000),
      instalmentPaise: rs(2_000),
      startMonth: '2026-10',
    })
    expect(made.status, JSON.stringify(made.body)).toBe(201)
    loan = made.body
    expect(loan).toMatchObject({ status: 'active', recoveredPaise: 0, outstandingPaise: rs(3_000) })
    const body = {
      staffId: p.staffIds.teacher,
      kind: 'loan',
      description: 'Loan',
      principalPaise: rs(1_000),
      instalmentPaise: rs(2_000),
      startMonth: '2026-10',
    }
    expect((await post('accountant', '/loans', body)).status).toBe(400)
    const locked = await post<Refusal>('accountant', '/loans', {
      ...body,
      instalmentPaise: rs(500),
      startMonth: '2026-09',
    })
    expect(locked.body.error.details?.reason).toBe('payroll_locked')
    const own = await post<Refusal>('admin', '/loans', { ...body, staffId: p.staffIds.admin, instalmentPaise: rs(500) })
    expect(own.status).toBe(403)

    const adj = await post<ApiAdjustment>('accountant', '/adjustments', {
      staffId: p.staffIds.principal,
      kind: 'earning',
      label: 'Exam duty, 2 days',
      amountPaise: rs(1_000),
      reason: 'Board exam invigilation on 12 and 13 October',
    })
    expect(adj.status, JSON.stringify(adj.body)).toBe(201)
    adjustment = adj.body
    expect(adjustment.status).toBe('pending')
    const ownAdj = await post<Refusal>('admin', '/adjustments', {
      staffId: p.staffIds.admin,
      kind: 'earning',
      label: 'Bonus',
      amountPaise: rs(50_000),
      reason: 'Because I can',
    })
    expect(ownAdj.status).toBe(403)
    expect(ownAdj.body.error.details?.reason).toBe('own_pay')
    expect(
      (
        await post('principal', '/adjustments', {
          staffId: p.staffIds.teacher,
          kind: 'earning',
          label: 'x',
          amountPaise: 100,
          reason: 'nope',
        })
      ).status,
    ).toBe(403)
  })

  it('October: the returned day, the recovered day, the loan, the adjustment and the late claim, each once', async () => {
    const runs = await get<ApiPayrollRuns>('accountant', '/runs')
    expect(runs.body).toMatchObject({ currentMonth: '2026-10', nextMonth: '2026-10' })
    const created = await post<ApiPayrollRun>('accountant', '/runs', { month: '2026-10' })
    expect(created.status).toBe(201)
    const r = await post<ApiPayrollRunDetail>('accountant', `/runs/${created.body.id}/calculate`)
    expect(r.status, JSON.stringify(r.body)).toBe(200)
    october = r.body

    // T-001: September's lost day is returned, to the rupee of what it took (₹79,600 − ₹76,948).
    const teacher = rowOf(october, 'teacher')
    const returned = teacher.earnings.find((l) => l.code === 'lop_trueup')
    expect(returned).toMatchObject({
      label: 'Loss of pay returned for September 2026 (1 day)',
      amountPaise: rs(2_652),
      forMonth: '2026-09',
      halfDays: -2,
    })
    expect(teacher).toMatchObject({ monthDays: 31, lopHalfDays: 0, grossPaise: rs(82_252), netPaise: rs(78_252) })
    expect(teacher.exceptions.map((x) => x.code)).toContain('lop_trueup')
    // September and October together are exactly two full months and the claim: nothing lost, nothing paid twice.
    expect(rs(73_588) + teacher.netPaise).toBe(rs(75_600) * 2 + 64_000)

    // T-002: a second September day is recovered (₹45,047 − ₹43,493), the advance's first instalment, the claim.
    const other = rowOf(october, 'otherTeacher')
    expect(other.deductions.find((l) => l.code === 'lop_trueup')).toMatchObject({
      label: 'Loss of pay for September 2026 (1 day)',
      amountPaise: rs(1_554),
      halfDays: 2,
    })
    expect(other.deductions.find((l) => l.code === 'loan')).toMatchObject({
      label: 'Salary advance recovery',
      amountPaise: rs(2_000),
    })
    expect(other.earnings.filter((l) => l.code === 'claim')).toHaveLength(1)
    expect(other).toMatchObject({
      reimbursementsPaise: 50_000,
      otherPaise: rs(3_554),
      netPaise: rs(46_600 + 500 - 2_000 - 1_554 - 2_000),
    })
    expect(other.exceptions.map((x) => x.code)).toEqual(expect.arrayContaining(['loan', 'lop_trueup']))

    const principal = rowOf(october, 'principal')
    expect(principal.earnings.find((l) => l.code === 'adjustment')).toMatchObject({
      label: 'Exam duty, 2 days',
      amountPaise: rs(1_000),
    })
    expect(principal.netPaise).toBe(rs(90_600))
    expect(october.run.netPaise).toBe(sum(october.rows, (x) => x.netPaise))
  })

  it('discarding an open run pays nothing: the claim, the adjustment and the loan wait for the next calculation', async () => {
    const id = october.run.id!
    const gone = await send<{ discarded: boolean }>('accountant', 'DELETE', `/runs/${id}`)
    expect(gone.status, JSON.stringify(gone.body)).toBe(200)
    expect(await q(`SELECT count(*)::int AS n FROM payroll_runs WHERE id = $1`, [id])).toEqual([{ n: 0 }])
    expect(await q(`SELECT count(*)::int AS n FROM payslip_lines WHERE run_id = $1`, [id])).toEqual([{ n: 0 }])
    expect(await claimNow(lateClaim.id)).toMatchObject({ status: 'approved', payroll_month: '2026-10' })
    expect(
      (await get<{ items: ApiAdjustment[] }>('accountant', '/adjustments?status=pending')).body.items,
    ).toHaveLength(1)
    expect((await get<{ items: ApiLoan[] }>('accountant', '/loans')).body.items[0]).toMatchObject({
      recoveredPaise: 0,
      outstandingPaise: rs(3_000),
    })
    expect(await audits('payroll_run.discard')).toHaveLength(1)

    // Started and calculated again: the same figures, each thing on a payslip once.
    const created = await post<ApiPayrollRun>('accountant', '/runs', { month: '2026-10' })
    expect(created.status).toBe(201)
    const again = await post<ApiPayrollRunDetail>('accountant', `/runs/${created.body.id}/calculate`)
    expect(again.body.run.netPaise).toBe(october.run.netPaise)
    expect(again.body.rows.map((x) => x.netPaise)).toEqual(october.rows.map((x) => x.netPaise))
    october = again.body
    // While the open run carries it, the adjustment can't be withdrawn from under it.
    const cancel = await post<Refusal>('accountant', `/adjustments/${adjustment.id}/cancel`, {
      reason: 'Entered twice',
    })
    expect(cancel.status).toBe(409)
    expect(cancel.body.error.details?.reason).toBe('in_open_run')
    // A November run can't be started while October is open.
    moveClock('2026-11-02T10:00:00+05:30')
    const early = await post<Refusal>('accountant', '/runs', { month: '2026-11' })
    expect(early.status).toBe(409)
    expect(early.body.error.details?.reason).toBe('run_open')
  })

  it('locking October applies the adjustment and takes the instalment; publishing pays the late claim once', async () => {
    const id = october.run.id!
    // The day moved on since the calculation: the figures didn't, so it still locks.
    const locked = await post<ApiPayrollRunDetail>('accountant', `/runs/${id}/lock`, {
      expectedDigest: october.run.digest!,
      expectedNetPaise: october.run.netPaise,
      expectedHeadcount: 4,
      payDate: '2026-11-02',
    })
    expect(locked.status, JSON.stringify(locked.body)).toBe(200)
    expect(locked.body.run).toMatchObject({ status: 'locked', payDate: '2026-11-02' })
    const adjustments = await get<{ items: ApiAdjustment[] }>('accountant', '/adjustments')
    expect(adjustments.body.items[0]).toMatchObject({ id: adjustment.id, status: 'applied', appliedMonth: '2026-10' })
    const cancel = await post<Refusal>('accountant', `/adjustments/${adjustment.id}/cancel`, { reason: 'Too late' })
    expect(cancel.body.error.details?.reason).toBe('already_closed')
    expect(
      await asApp(
        sql`UPDATE payroll_adjustments SET status = 'cancelled', applied_run_id = NULL, cancelled_at = now(), cancelled_by_name = 'x', cancel_reason = 'x' WHERE id = ${adjustment.id}`,
      ),
    ).toBe('PR002')
    expect(await asApp(sql`UPDATE staff_loans SET principal_paise = 100 WHERE id = ${loan.id}`)).toBe('42501')
    expect(await asApp(sql`UPDATE staff_loans SET status = 'active' WHERE id = ${loan.id}`)).toBe('PR001')
    expect(await asApp(sql`DELETE FROM staff_loans WHERE id = ${loan.id}`)).toBe('23001')
    expect((await get<{ items: ApiLoan[] }>('accountant', '/loans')).body.items[0]).toMatchObject({
      recoveredPaise: rs(2_000),
      outstandingPaise: rs(1_000),
      status: 'active',
    })
    const published = await post<ApiPayrollRun>('accountant', `/runs/${id}/publish`)
    expect(published.status).toBe(200)
    expect(await claimNow(lateClaim.id)).toEqual({ status: 'paid', paid_on: '2026-11-02', payroll_month: '2026-10' })
    expect(await claimNow(teacherClaim.id)).toEqual({ status: 'paid', paid_on: '2026-09-30', payroll_month: '2026-09' })
    expect((await get<ApiMyPayslips>('teacher', '/payslips/me')).body.items.map((s) => s.month)).toEqual([
      '2026-10',
      '2026-09',
    ])
  })

  it('November: nothing is settled, paid or applied a second time; the loan takes only what is left', async () => {
    moveClock('2026-11-28T10:00:00+05:30')
    const created = await post<ApiPayrollRun>('accountant', '/runs', { month: '2026-11' })
    expect(created.status, JSON.stringify(created.body)).toBe(201)
    const r = await post<ApiPayrollRunDetail>('accountant', `/runs/${created.body.id}/calculate`)
    expect(r.status, JSON.stringify(r.body)).toBe(200)
    const lines = r.body.rows.flatMap((row) => [...row.earnings, ...row.deductions])
    expect(lines.filter((l) => ['lop_trueup', 'claim', 'adjustment'].includes(l.code))).toEqual([])
    const other = rowOf(r.body, 'otherTeacher')
    expect(other.deductions.find((l) => l.code === 'loan')).toMatchObject({ amountPaise: rs(1_000) })
    // The template change scheduled for November is in force now: HRA 45% of ₹52,000.
    const teacher = rowOf(r.body, 'teacher')
    expect(teacher.earnings.find((l) => l.code === 'hra')).toMatchObject({ amountPaise: rs(23_400) })
    expect(teacher.netPaise).toBe(rs(78_200))
    // September and October stay as locked.
    expect((await get<ApiPayrollRunDetail>('accountant', `/runs/${september.id}`)).body.rows).toEqual(
      lockedSeptember.rows,
    )
    const all = await get<ApiPayrollRuns>('accountant', '/runs')
    expect(all.body.runs.map((x) => [x.month, x.status])).toEqual([
      ['2026-11', 'calculated'],
      ['2026-10', 'published'],
      ['2026-09', 'published'],
    ])
  })

  it('a run whose deductions exceed someone’s pay can’t be locked', async () => {
    const [run] = await q<{ id: string }>(`SELECT id FROM payroll_runs WHERE school_id = $1 AND month = '2026-11'`, [
      p.h.a.id,
    ])
    await post('accountant', '/adjustments', {
      staffId: p.staffIds.teacher,
      kind: 'deduction',
      label: 'Excess paid earlier',
      amountPaise: rs(200_000),
      reason: 'Recovery of an overpayment',
    })
    const again = await post<ApiPayrollRunDetail>('accountant', `/runs/${run!.id}/calculate`)
    const teacher = rowOf(again.body, 'teacher')
    expect(teacher.netPaise).toBeLessThan(0)
    expect(teacher.exceptions.map((x) => x.code)).toContain('negative_net')
    const lock = await post<Refusal>('accountant', `/runs/${run!.id}/lock`, {
      expectedDigest: again.body.run.digest!,
      expectedNetPaise: again.body.run.netPaise,
      expectedHeadcount: 4,
    })
    expect(lock.status).toBe(409)
    expect(lock.body.error.details?.reason).toBe('blocked')
    // The database agrees, whoever asks.
    expect(
      await asApp(
        sql`UPDATE payroll_runs SET status = 'locked', pay_date = '2026-11-30', locked_at = now(), locked_by_name = 'x' WHERE id = ${run!.id}`,
      ),
    ).toBe('PR001')
    expect(await q(`SELECT status FROM payroll_runs WHERE id = $1`, [run!.id])).toEqual([{ status: 'calculated' }])
  })
})

// School B, from nothing, for the cases school A's story doesn't reach. Its staff: P-001, T-001, T-002 and N-001 (the
// admin signed in, who can't set their own pay). TGT on ₹30,000 is ₹46,600 gross, ₹44,600 net.
describe('who a run does not pay, and what it still settles', () => {
  const staffB: Record<string, string> = {}
  const lockB = async (detail: ApiPayrollRunDetail) => {
    const r = await post<ApiPayrollRunDetail>('adminB', `/runs/${detail.run.id}/lock`, {
      expectedDigest: detail.run.digest!,
      expectedNetPaise: detail.run.netPaise,
      expectedHeadcount: detail.run.headcount,
    })
    expect(r.status, JSON.stringify(r.body)).toBe(200)
    return r.body
  }
  const runB = async (month: string) => {
    const created = await post<ApiPayrollRun>('adminB', '/runs', { month })
    expect(created.status, JSON.stringify(created.body)).toBe(201)
    const r = await post<ApiPayrollRunDetail>('adminB', `/runs/${created.body.id}/calculate`)
    expect(r.status, JSON.stringify(r.body)).toBe(200)
    return r.body
  }
  const rowB = (detail: ApiPayrollRunDetail, employeeId: string) =>
    detail.rows.find((r) => r.staff.employeeId === employeeId)
  const absentB = (employeeId: string, date: string) =>
    q(
      `INSERT INTO staff_attendance (school_id, staff_id, attendance_date, status, source, recorded_at)
       VALUES ($1, $2, $3, 'absent', 'device', now())`,
      [p.h.b.id, staffB[employeeId], date],
    )
  let claimId: string
  let november: ApiPayrollRunDetail

  it('someone with no structure is named on the run, stored with it, and their claim is neither paid nor in the way', async () => {
    for (const row of await q<{ id: string; employee_id: string }>(
      `SELECT id, employee_id FROM staff WHERE school_id = $1`,
      [p.h.b.id],
    )) {
      staffB[row.employee_id] = row.id
    }
    for (const [employeeId, templateKey, basic] of [
      ['T-001', 'tgt', 30_000],
      ['P-001', 'pgt', 60_000],
    ] as const) {
      const r = await send('adminB', 'PUT', `/structures/${staffB[employeeId]}`, {
        templateKey,
        effectiveMonth: '2026-11',
        basicPayPaise: rs(basic),
      })
      expect(r.status, JSON.stringify(r.body)).toBe(200)
    }
    // T-002 has an approved claim set for November, and no structure.
    const [claim] = await q<{ id: string }>(
      `INSERT INTO staff_claims (id, school_id, claim_no, staff_id, claim_type, amount_paise, expense_date, description,
                                 status, submitted_at, decided_at, decided_by_name, payout, payroll_month, payout_set_at)
       VALUES (gen_random_uuid(), $1, 901, $2, 'travel', 48000, '2026-11-10', 'Bus fare', 'approved', now(), now(),
               'Principal', 'payroll', '2026-11', now()) RETURNING id`,
      [p.h.b.id, staffB['T-002']],
    )
    claimId = claim!.id
    november = await runB('2026-11')
    expect(november.rows.map((r) => r.staff.employeeId).sort()).toEqual(['P-001', 'T-001'])
    expect(november.notOnPayroll.map((n) => [n.staff.employeeId, n.reason]).sort()).toEqual([
      ['N-001', 'no_structure'],
      ['T-002', 'no_structure'],
    ])
    expect(rowB(november, 'T-001')!.netPaise).toBe(rs(44_600))
    // The stored run remembers who it left out.
    const stored = await get<ApiPayrollRunDetail>('adminB', `/runs/${november.run.id}`)
    expect(stored.body.notOnPayroll).toEqual(november.notOnPayroll)
    november = await lockB(november)
    expect(november.notOnPayroll).toHaveLength(2)
    // Publishing pays the claims on the payslips and nothing else: T-002's stays approved, and can be moved.
    const published = await post<ApiPayrollRun>('adminB', `/runs/${november.run.id}/publish`)
    expect(published.status, JSON.stringify(published.body)).toBe(200)
    expect(await claimNow(claimId)).toMatchObject({ status: 'approved', payroll_month: '2026-11' })
    const moved = await (
      await as('adminB')
    ).post<ApiClaim>(`/api/v1/hr/claims/${claimId}/payout`, { method: 'payroll', payrollMonth: '2026-12' }, key())
    expect(moved.status, JSON.stringify(moved.body)).toBe(200)
  })

  it('months are run in order: none can be skipped', async () => {
    moveClock('2027-01-05T10:00:00+05:30')
    const skipped = await post<Refusal>('adminB', '/runs', { month: '2027-01' })
    expect(skipped.status).toBe(409)
    expect(skipped.body.error.details).toMatchObject({ reason: 'month_skipped', nextMonth: '2026-12' })
    expect((await get<ApiPayrollRuns>('adminB', '/runs')).body.nextMonth).toBe('2026-12')
  })

  it('someone who has left is not forgotten: pay owed is paid, and pay to recover is reported, never silently dropped', async () => {
    // T-001 left on 30 November (locked at the full month); the device then delivers an absence for the 30th.
    await q(`UPDATE staff SET status = 'left', last_working_day = '2026-11-30' WHERE id = $1`, [staffB['T-001']])
    await absentB('T-001', '2026-11-30')
    // T-002 gets a structure from December, joins on the 31st, and is recorded absent that day: a payslip of nothing.
    expect(
      (
        await send('adminB', 'PUT', `/structures/${staffB['T-002']}`, {
          templateKey: 'tgt',
          effectiveMonth: '2026-12',
          basicPayPaise: rs(30_000),
        })
      ).status,
    ).toBe(200)
    await q(`UPDATE staff SET joining_date = '2026-12-31' WHERE id = $1`, [staffB['T-002']])
    await absentB('T-002', '2026-12-31')
    let december = await runB('2026-12')
    // T-001 has no pay to recover a day from: no payslip, and the run says what is owed (₹46,600 − ₹45,047).
    expect(rowB(december, 'T-001')).toBeUndefined()
    expect(december.notOnPayroll.find((n) => n.staff.employeeId === 'T-001')).toMatchObject({
      reason: 'recovery_due',
      amountPaise: rs(1_553),
    })
    // T-002's claim, moved to December, is on a payslip that otherwise pays nothing.
    const joiner = rowB(december, 'T-002')!
    expect(joiner).toMatchObject({ paidHalfDays: 0, lopHalfDays: 2, grossPaise: 48_000, reimbursementsPaise: 48_000 })
    december = await lockB(december)
    expect((await post('adminB', `/runs/${december.run.id}/publish`)).status).toBe(200)
    expect(await claimNow(claimId)).toMatchObject({ status: 'paid', payroll_month: '2026-12' })

    // The absence of the 30th was a device fault, and so was T-002's on the 31st: both are removed.
    await q(`DELETE FROM staff_attendance WHERE school_id = $1 AND attendance_date IN ('2026-11-30', '2026-12-31')`, [
      p.h.b.id,
    ])
    moveClock('2027-01-28T10:00:00+05:30')
    const january = await runB('2027-01')
    // T-001: nothing to recover any more, nothing owed: not on the run at all.
    expect(rowB(january, 'T-001')).toBeUndefined()
    expect(january.notOnPayroll.find((n) => n.staff.employeeId === 'T-001')).toBeUndefined()
    // T-002: December paid nothing and had no earning lines; the day is still returned, from the structure the
    // payslip recorded (one day of 31: ₹968 + ₹387 + ₹97 + ₹52).
    const settled = rowB(january, 'T-002')!
    expect(settled.earnings.find((l) => l.code === 'lop_trueup')).toMatchObject({
      label: 'Loss of pay returned for December 2026 (1 day)',
      amountPaise: rs(1_504),
      forMonth: '2026-12',
    })
    // Prompt 30: the day returned is December's pay, so it carries December's provident fund by December's own rule
    // (12% of the ₹968 of basic returned is ₹116.16, to the rupee ₹116), which the locked month never took.
    expect(settled.deductions.find((l) => l.label === 'Provident fund for December 2026')).toMatchObject({
      code: 'pf',
      amountPaise: rs(116),
    })
    expect(settled.netPaise).toBe(rs(44_600 + 1_504 - 116))
  })

  it('a leaver who is owed pay gets a payslip for it', async () => {
    // P-001 leaves on 31 January; the January run is locked with a day's absence that is then corrected.
    await absentB('P-001', '2027-01-29')
    const [run] = await q<{ id: string }>(`SELECT id FROM payroll_runs WHERE school_id = $1 AND month = '2027-01'`, [
      p.h.b.id,
    ])
    const again = await post<ApiPayrollRunDetail>('adminB', `/runs/${run!.id}/calculate`)
    expect(rowB(again.body, 'P-001')!.lopHalfDays).toBe(2)
    await lockB(again.body)
    await q(`UPDATE staff SET status = 'left', last_working_day = '2027-01-31' WHERE id = $1`, [staffB['P-001']])
    await q(`DELETE FROM staff_attendance WHERE school_id = $1 AND staff_id = $2 AND attendance_date = '2027-01-29'`, [
      p.h.b.id,
      staffB['P-001'],
    ])
    moveClock('2027-02-26T10:00:00+05:30')
    const february = await runB('2027-02')
    const gone = rowB(february, 'P-001')!
    expect(gone).toMatchObject({ paidHalfDays: 0, lopHalfDays: 0 })
    expect(gone.earnings.map((l) => l.code)).toEqual(['lop_trueup'])
    expect(gone.netPaise).toBe(gone.earnings[0]!.amountPaise)
    expect(gone.netPaise).toBeGreaterThan(0)
    expect(gone.deductions).toEqual([])
  })

  it('a leaver’s balance is netted whole: never part paid while more is owed, and settled once', async () => {
    // P-001 (gone since 31 January) is owed January's day back, and a ₹5,000 deduction is recorded against them.
    const [run] = await q<{ id: string }>(`SELECT id FROM payroll_runs WHERE school_id = $1 AND month = '2027-02'`, [
      p.h.b.id,
    ])
    const before = rowB((await get<ApiPayrollRunDetail>('adminB', `/runs/${run!.id}`)).body, 'P-001')!
    const owed = before.netPaise
    const deduction = await post<ApiAdjustment>('adminB', '/adjustments', {
      staffId: staffB['P-001'],
      kind: 'deduction',
      label: 'Laptop not returned',
      amountPaise: rs(5_000),
      reason: 'School laptop kept after leaving',
    })
    expect(deduction.status, JSON.stringify(deduction.body)).toBe(201)
    let february = await post<ApiPayrollRunDetail>('adminB', `/runs/${run!.id}/calculate`)
    // Not paid the day while owing more: no payslip, and the whole shortfall reported.
    expect(rowB(february.body, 'P-001')).toBeUndefined()
    expect(february.body.notOnPayroll.find((n) => n.staff.employeeId === 'P-001')).toEqual({
      staff: expect.objectContaining({ employeeId: 'P-001' }),
      reason: 'recovery_due',
      amountPaise: rs(5_000) - owed,
    })
    // The office recovers the balance outside payroll and records it: the lines now net to nothing, and a payslip
    // records every one of them, so nothing is reported or settled again.
    const recovered = await post<ApiAdjustment>('adminB', '/adjustments', {
      staffId: staffB['P-001'],
      kind: 'earning',
      label: 'Recovered outside payroll',
      amountPaise: rs(5_000) - owed,
      reason: 'Paid by cheque on 20 February',
    })
    expect(recovered.status).toBe(201)
    february = await post<ApiPayrollRunDetail>('adminB', `/runs/${run!.id}/calculate`)
    const settled = rowB(february.body, 'P-001')!
    expect(settled.netPaise).toBe(0)
    expect(settled.earnings.map((l) => l.code).sort()).toEqual(['adjustment', 'lop_trueup'])
    expect(settled.deductions.map((l) => l.code)).toEqual(['adjustment'])
    expect(february.body.notOnPayroll.find((n) => n.staff.employeeId === 'P-001')).toBeUndefined()
  })

  it('a change of the working week never rewrites a locked month', async () => {
    // February is calculated on Monday to Saturday. T-002 is absent on Saturday the 6th: a day lost.
    await absentB('T-002', '2027-02-06')
    const [run] = await q<{ id: string }>(`SELECT id FROM payroll_runs WHERE school_id = $1 AND month = '2027-02'`, [
      p.h.b.id,
    ])
    const february = await post<ApiPayrollRunDetail>('adminB', `/runs/${run!.id}/calculate`)
    expect(rowB(february.body, 'T-002')!.lopHalfDays).toBe(2)
    await lockB(february.body)
    // P-001's zero payslip was locked with it: both adjustments are applied, once.
    expect((await get<{ items: ApiAdjustment[] }>('adminB', '/adjustments?status=pending')).body.items).toEqual([])
    // In March the school moves to Monday to Friday.
    await q(
      `INSERT INTO timetable_settings (school_id, academic_year_id, periods_per_day, bells, lunch_after, lunch_starts,
                                       lunch_ends, working_days)
       SELECT $1, y.id, 2, '[{"period":1,"startTime":"09:00","endTime":"09:45"},{"period":2,"startTime":"09:45","endTime":"10:30"}]'::jsonb,
              1, '11:00', '11:30', '{1,2,3,4,5}' FROM academic_years y WHERE y.school_id = $1 AND y.is_current
       ON CONFLICT (school_id, academic_year_id) DO UPDATE SET working_days = EXCLUDED.working_days`,
      [p.h.b.id],
    )
    moveClock('2027-03-29T10:00:00+05:30')
    const march = await runB('2027-03')
    expect(rowB(march, 'T-002')!.earnings.filter((l) => l.code === 'lop_trueup')).toEqual([])
    // P-001 is settled: not on the run, not reported.
    expect(rowB(march, 'P-001')).toBeUndefined()
    expect(march.notOnPayroll.filter((n) => n.staff.employeeId === 'P-001')).toEqual([])
    expect(march.run.workingDays).toBe(23)
  })
})
