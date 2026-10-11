// Statutory deductions and exports (Prompt 30; PRD HR-5), end to end against Postgres: dated rules (the platform's
// defaults, a school's own, one dated in the future), identifiers (sealed, masked, never in a list, audited), TDS by
// hand per month, a month's figures equal to its register, every file made only from a locked run and audited before
// it leaves, the ECR passing its format check, exceptions listed and never dropped, a locked month that no rule,
// entry or SQL can change, pay returned for a locked month settled by that month's own rule, and school B never
// reaching A.
//
// School A (people harness; Karnataka): P-001 (principal, PGT ₹60,000), T-001 (teacher, TGT ₹52,000, TDS by hand),
// T-002 (the other teacher, TGT ₹30,000), N-001 (admin, Support on ₹12,000: full pay ₹19,600, under ESI). The
// accountant has no staff record. Monday to Saturday, no holidays. The clock starts on Monday 28 September 2026.
import { sql } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { ApiCompliance } from '@shared/dashboards'
import type { ApiPayrollRow, ApiPayrollRun, ApiPayrollRunDetail, ApiSalarySetup } from '@shared/payroll'
import {
  validateEcr,
  validateEcrArrear,
  type ApiForm16,
  type ApiStaffIdentifiers,
  type ApiStatutoryMonth,
  type ApiStatutoryRules,
  type ApiStatutorySettings,
  type ApiTdsMonth,
  type StatutoryExportBody,
} from '@shared/statutory'
import type { EpfRule } from '@shared/statutory-rules'
import { withSchool } from '../../db/school-scope'
import { Browser } from './auth-harness'
import { createPeopleHarness, PASSWORD, type PeopleHarness, type Person } from './people-harness'

let p: PeopleHarness

// Several of these tests are a whole month's work (sign in again after the clock moves, calculate, lock, download):
// on a machine running other suites against the same Postgres they pass the default 5 s without being wrong.
vi.setConfig({ testTimeout: 30_000 })

const rs = (rupees: number) => rupees * 100
const PAYROLL = '/api/v1/payroll'
type Refusal = { error: { code: string; message: string; details?: { reason?: string } & Record<string, unknown> } }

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
const post = async <T>(who: Person, path: string, body: unknown = {}) =>
  (await as(who)).post<T & Refusal>(`${PAYROLL}${path}`, body, key())
const put = async <T>(who: Person, path: string, body: unknown) =>
  (await as(who)).request<T & Refusal>('PUT', `${PAYROLL}${path}`, body, key())

const q = async <T extends Record<string, unknown>>(text: string, values: unknown[] = []) =>
  (await p.h.db.pool.query<T>(text, values)).rows

/** A statement as app_user inside a school: the SQLSTATE it fails with, or null. */
async function asApp(statement: ReturnType<typeof sql>, schoolId = p.h.a.id): Promise<string | null> {
  const error = await withSchool(p.h.appDb, schoolId, async ({ tx }) => {
    await tx.execute(statement)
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

async function file(who: Person, body: StatutoryExportBody) {
  const browser = await as(who)
  const res = await p.h.app.request(`${PAYROLL}/exports/statutory`, {
    method: 'POST',
    headers: {
      'x-school': browser.school!,
      cookie: [...browser.cookies].map(([k, v]) => `${k}=${v}`).join('; '),
      'x-csrf-token': browser.cookies.get('sos_csrf') ?? '',
      'content-type': 'application/json',
    },
    body: JSON.stringify(body),
  })
  const text = Buffer.from(await res.arrayBuffer()).toString('utf8')
  return {
    status: res.status,
    headers: res.headers,
    text,
    reason: res.status === 200 ? undefined : (JSON.parse(text) as Refusal).error.details?.reason,
  }
}

async function audits(action: string, schoolId = p.h.a.id) {
  return q<{ entity_id: string | null; before: Record<string, unknown> | null; after: Record<string, unknown> }>(
    `SELECT entity_id, before, after FROM audit_log WHERE school_id = $1 AND action = $2 ORDER BY occurred_at, id`,
    [schoolId, action],
  )
}

const rowOf = (detail: ApiPayrollRunDetail, who: Person): ApiPayrollRow => {
  const row = detail.rows.find((r) => r.staff.id === p.staffIds[who])
  if (!row) throw new Error(`no row for ${who}`)
  return row
}
const total = (detail: ApiPayrollRunDetail, pick: (r: ApiPayrollRow) => number) =>
  detail.rows.reduce((sum, r) => sum + pick(r), 0)

async function calculate(month: string, who: Person = 'accountant'): Promise<ApiPayrollRunDetail> {
  const run = await post<ApiPayrollRun>(who, '/runs', { month })
  expect([200, 201], JSON.stringify(run.body)).toContain(run.status)
  const detail = await post<ApiPayrollRunDetail>(who, `/runs/${run.body.id}/calculate`)
  expect(detail.status, JSON.stringify(detail.body)).toBe(200)
  return detail.body
}
const lockBody = (d: ApiPayrollRunDetail) => ({
  expectedDigest: d.run.digest,
  expectedNetPaise: d.run.netPaise,
  expectedHeadcount: d.run.headcount,
})
async function lock(detail: ApiPayrollRunDetail, who: Person = 'accountant'): Promise<ApiPayrollRunDetail> {
  const locked = await post<ApiPayrollRunDetail>(who, `/runs/${detail.run.id}/lock`, lockBody(detail))
  expect(locked.status, JSON.stringify(locked.body)).toBe(200)
  return locked.body
}
const month = async (m: string, who: Person = 'accountant') => {
  const r = await get<ApiStatutoryMonth>(who, `/statutory?month=${m}`)
  expect(r.status, JSON.stringify(r.body)).toBe(200)
  return r.body
}

const EPF_833: EpfRule = {
  enabled: true,
  employeeBp: 1200,
  employerBp: 1200,
  epsBp: 833,
  wageCeilingPaise: rs(15_000),
  wageCodes: ['basic'],
  rounding: 'nearest_rupee',
  dueDay: 15,
}

const IDS = {
  teacher: { pan: 'ABCPS1234K', uan: '100200300401' },
  otherTeacher: { uan: '100200300402' },
  admin: { uan: '100200300403', esiIp: '5100200304' },
} as const

let september: ApiPayrollRunDetail
let septemberFigures: ApiStatutoryMonth
/**
 * September as locked, once the principal's UAN is on file: every figure is the locked one; only what the ECR file
 * carries follows the identifiers as they stand (all four members now).
 */
const septemberLater = (): ApiStatutoryMonth => ({
  ...septemberFigures,
  epf: { ...septemberFigures.epf, inFile: { members: 4, employeePaise: septemberFigures.epf.employeePaise } },
})

beforeAll(async () => {
  p = await createPeopleHarness()
  moveClock('2026-09-28T10:00:00+05:30')
  for (const [who, body] of [
    ['teacher', { templateKey: 'tgt', basicPayPaise: rs(52_000), tdsMonthlyPaise: rs(2_000) }],
    ['otherTeacher', { templateKey: 'tgt', basicPayPaise: rs(30_000) }],
    ['principal', { templateKey: 'pgt', basicPayPaise: rs(60_000) }],
    ['admin', { templateKey: 'support', basicPayPaise: rs(12_000) }],
  ] as const) {
    const r = await put('accountant', `/structures/${p.staffIds[who]}`, { effectiveMonth: '2026-04', ...body })
    expect(r.status, JSON.stringify(r.body)).toBe(200)
  }
}, 120_000)

afterAll(async () => {
  await p?.close()
}, 30_000)

describe('the dated rules', () => {
  it('a school starts on the platform’s defaults: Prompt 30’s figures, in force from April 2026, the pension share unset', async () => {
    const r = await get<ApiStatutoryRules>('accountant', '/statutory/rules')
    expect(r.status).toBe(200)
    expect(r.body).toMatchObject({ month: '2026-09', state: 'Karnataka', earliestEffectiveMonth: null })
    expect(r.body.inForce.epf).toEqual({
      enabled: true,
      employeeBp: 1200,
      employerBp: 1200,
      epsBp: null,
      wageCeilingPaise: rs(15_000),
      wageCodes: ['basic'],
      rounding: 'nearest_rupee',
      dueDay: 15,
    })
    // ESI carries Prompt 30's figures and is switched OFF until the school says it is covered.
    expect(r.body.inForce.esi).toMatchObject({
      enabled: false,
      employeeBp: 75,
      employerBp: 325,
      wageCeilingPaise: rs(21_000),
    })
    expect(r.body.inForce.pt).toMatchObject({
      state: 'Karnataka',
      slabs: [
        { fromPaise: 0, amountPaise: 0 },
        { fromPaise: rs(25_000), amountPaise: rs(200) },
      ],
    })
    expect(r.body.origins).toEqual({
      epf: { origin: 'platform', effectiveMonth: '2026-04' },
      esi: { origin: 'platform', effectiveMonth: '2026-04' },
      pt: { origin: 'platform', effectiveMonth: '2026-04' },
    })
    // Every platform figure says where it came from.
    expect(r.body.versions.every((v) => v.origin === 'platform' && (v.note ?? '').includes('Prompt 30'))).toBe(true)
  })

  it('nothing is taken for ESI until the school switches it on: nobody is deducted on a guess', async () => {
    const before = (await get<ApiSalarySetup>('accountant', '/structures')).body
    const admin = before.staff.find((s) => s.staff.id === p.staffIds.admin)!.current!
    // Full pay ₹19,600 is under the ceiling, and still no ESI line.
    expect(admin.deductions.map((d) => d.code)).toEqual(['pf'])
    const on = await put<ApiStatutoryRules>('accountant', '/statutory/rules/esi', {
      effectiveMonth: '2026-04',
      rule: {
        enabled: true,
        employeeBp: 75,
        employerBp: 325,
        wageCeilingPaise: rs(21_000),
        rounding: 'up_rupee',
        dueDay: 15,
      },
      note: 'Registered with ESIC',
    })
    expect(on.status, JSON.stringify(on.body)).toBe(200)
    expect(on.body.origins.esi).toEqual({ origin: 'school', effectiveMonth: '2026-04' })
  })

  it('the structure preview takes PF, ESI and PT from the rules: ₹75,600 for Priya’s structure; ESI for the one under the ceiling', async () => {
    const setup = (await get<ApiSalarySetup>('accountant', '/structures')).body
    const of = (who: Person) => setup.staff.find((s) => s.staff.id === p.staffIds[who])!.current!
    expect(of('teacher').netPaise).toBe(rs(75_600))
    expect(of('admin').deductions.map((d) => [d.code, d.amountPaise])).toEqual([
      ['pf', rs(1_440)],
      ['esi', rs(147)],
    ])
    expect(setup.statutoryRules?.esi?.wageCeilingPaise).toBe(rs(21_000))
  })

  it('the payroll office enters the school’s own rule from a month; it is validated and audited; nobody else may', async () => {
    const body = { effectiveMonth: '2026-04', rule: EPF_833, note: 'Pension share as advised by the auditor' }
    for (const who of ['teacher', 'principal', 'counsellor', 'frontOffice'] as const) {
      expect((await put(who, '/statutory/rules/epf', body)).status, who).toBe(403)
    }
    expect((await (await p.asParent()).get(`${PAYROLL}/statutory/rules`)).status).toBe(403)
    expect((await get('teacher', '/statutory/rules')).status).toBe(403)
    // The principal reads the rules and changes none.
    expect((await get('principal', '/statutory/rules')).status).toBe(200)

    const bad = await put<Refusal>('accountant', '/statutory/rules/epf', { ...body, rule: { ...EPF_833, epsBp: 1300 } })
    expect(bad.status).toBe(400)
    expect(bad.body.error.message).toMatch(/pension share/)
    expect((await put('accountant', '/statutory/rules/epf', { ...body, rule: { ...EPF_833, extra: 1 } })).status).toBe(
      400,
    )
    expect((await put('accountant', '/statutory/rules/tds', body)).status).toBe(400)

    const saved = await put<ApiStatutoryRules>('accountant', '/statutory/rules/epf', body)
    expect(saved.status, JSON.stringify(saved.body)).toBe(200)
    expect(saved.body.inForce.epf?.epsBp).toBe(833)
    expect(saved.body.origins.epf).toEqual({ origin: 'school', effectiveMonth: '2026-04' })
    // The ESI rule above, and this one.
    const audit = await audits('statutory_rule.change')
    expect(audit).toHaveLength(2)
    expect(audit[1]!.after).toMatchObject({ kind: 'epf', effectiveMonth: '2026-04', rule: { epsBp: 833 } })
  })

  it('a professional tax rule is saved under the school’s own state, whatever is sent', async () => {
    const r = await put<ApiStatutoryRules>('accountant', '/statutory/rules/pt', {
      effectiveMonth: '2027-04',
      rule: { enabled: true, state: 'Goa', slabs: [{ fromPaise: 0, amountPaise: 0 }], dueDay: null },
    })
    expect(r.status, JSON.stringify(r.body)).toBe(200)
    expect(r.body.versions.find((v) => v.kind === 'pt' && v.origin === 'school')!.rule).toMatchObject({
      state: 'Karnataka',
    })
    // Nothing before April 2027 moves.
    expect(r.body.origins.pt).toEqual({ origin: 'platform', effectiveMonth: '2026-04' })
    await q(`DELETE FROM statutory_rules WHERE school_id = $1 AND kind = 'pt'`, [p.h.a.id])
  })

  it('the school’s registrations are entered, checked for format and audited', async () => {
    expect((await put('accountant', '/statutory/settings', { tan: 'not-a-tan', ptRegistration: null })).status).toBe(
      400,
    )
    expect((await put('teacher', '/statutory/settings', { tan: 'BLRA12345B', ptRegistration: null })).status).toBe(403)
    const r = await put<ApiStatutorySettings>('accountant', '/statutory/settings', {
      tan: 'BLRA12345B',
      ptRegistration: 'PTR-KA-0001',
    })
    expect(r.status).toBe(200)
    expect(r.body).toMatchObject({ state: 'Karnataka', tan: 'BLRA12345B', ptRegistration: 'PTR-KA-0001' })
    expect(await audits('statutory_settings.update')).toHaveLength(1)
  })
})

describe('identifiers', () => {
  it('HR enters a PAN, UAN and ESI IP number; each is checked for format, sealed, and never comes back', async () => {
    const bad = await put<Refusal>('accountant', `/statutory/identifiers/${p.staffIds.teacher}`, { pan: 'ABCDE12345' })
    expect(bad.status).toBe(400)
    expect((await put('accountant', `/statutory/identifiers/${p.staffIds.teacher}`, { uan: '12345' })).status).toBe(400)
    expect(
      (await put('accountant', `/statutory/identifiers/${p.staffIds.teacher}`, { esiIp: '12345678901' })).status,
    ).toBe(400)
    expect((await put('accountant', `/statutory/identifiers/${p.staffIds.teacher}`, {})).status).toBe(400)

    for (const [who, body] of Object.entries(IDS) as [Person, Record<string, string>][]) {
      const r = await put<ApiStaffIdentifiers>('accountant', `/statutory/identifiers/${p.staffIds[who]}`, body)
      expect(r.status, JSON.stringify(r.body)).toBe(200)
      // The answer is masked: no value in it.
      for (const value of Object.values(body)) expect(JSON.stringify(r.body)).not.toContain(value)
    }
    const saved = await put<ApiStaffIdentifiers>('accountant', `/statutory/identifiers/${p.staffIds.teacher}`, {
      esiIp: null,
    })
    expect(saved.body).toMatchObject({ panLast4: '234K', uanLast4: '0401', esiIpLast4: null })

    // In the database: sealed, with the last four characters, never the value.
    const stored = await q<Record<string, string | null>>(
      `SELECT pan_sealed, pan_last4, uan_sealed, uan_last4 FROM staff_statutory_ids WHERE staff_id = $1`,
      [p.staffIds.teacher],
    )
    expect(stored[0]).toMatchObject({ pan_last4: '234K', uan_last4: '0401' })
    expect(stored[0]!.pan_sealed).toMatch(/^v1:/)
    expect(JSON.stringify(stored)).not.toContain(IDS.teacher.pan)
    expect(JSON.stringify(stored)).not.toContain(IDS.teacher.uan)
    // The audit log records that they were set and their endings, never a value.
    const audit = await audits('staff_statutory_ids.update')
    expect(audit[0]!.after).toMatchObject({ taxNumberEnding: '234K', pfNumberEnding: '0401' })
    expect(JSON.stringify(audit)).not.toContain(IDS.teacher.pan)
    expect(JSON.stringify(audit)).not.toContain(IDS.teacher.uan)
  })

  it('the same number can’t be put on a second person', async () => {
    const r = await put<Refusal>('accountant', `/statutory/identifiers/${p.staffIds.principal}`, {
      uan: IDS.teacher.uan,
    })
    expect(r.status).toBe(409)
    expect(r.body.error.details?.reason).toBe('identifier_taken')
    // Saving a person's own number again is not a clash.
    expect(
      (await put('accountant', `/statutory/identifiers/${p.staffIds.teacher}`, { uan: IDS.teacher.uan })).status,
    ).toBe(200)
  })

  it('the list is masked and for the payroll office only; one value is shown by an audited reveal', async () => {
    const list = await get<{ items: ApiStaffIdentifiers[] }>('accountant', '/statutory/identifiers')
    expect(list.status).toBe(200)
    expect(list.body.items).toHaveLength(4)
    const text = JSON.stringify(list.body)
    for (const value of Object.values(IDS).flatMap((v) => Object.values(v))) expect(text).not.toContain(value)
    expect(list.body.items.find((i) => i.staff.id === p.staffIds.principal)).toMatchObject({
      panLast4: null,
      uanLast4: null,
    })
    // The principal reads payroll, and never identifiers; a teacher, the front office and a parent nothing at all.
    for (const who of ['principal', 'teacher', 'counsellor', 'frontOffice'] as const) {
      expect((await get(who, '/statutory/identifiers')).status, who).toBe(403)
      expect(
        (await post(who, `/statutory/identifiers/${p.staffIds.teacher}/reveal`, { field: 'pan' })).status,
        who,
      ).toBe(403)
    }
    expect((await (await p.asParent()).get(`${PAYROLL}/statutory/identifiers`)).status).toBe(403)

    const shown = await post<{ value: string }>('accountant', `/statutory/identifiers/${p.staffIds.teacher}/reveal`, {
      field: 'pan',
    })
    expect(shown.status).toBe(200)
    expect(shown.body.value).toBe(IDS.teacher.pan)
    const audit = await audits('staff_statutory_ids.reveal')
    expect(audit).toHaveLength(1)
    expect(audit[0]).toMatchObject({ entity_id: p.staffIds.teacher, after: { shown: 'full PAN' } })
    expect(JSON.stringify(audit)).not.toContain(IDS.teacher.pan)
    // Nothing on file: 404, and no audit entry claims a value was shown.
    expect(
      (await post('accountant', `/statutory/identifiers/${p.staffIds.principal}/reveal`, { field: 'uan' })).status,
    ).toBe(404)
    expect(await audits('staff_statutory_ids.reveal')).toHaveLength(1)
  })

  it('a sealed value moved to another person or another field opens for nobody', async () => {
    const [row] = await q<{ pan_sealed: string; uan_sealed: string }>(
      `SELECT pan_sealed, uan_sealed FROM staff_statutory_ids WHERE staff_id = $1`,
      [p.staffIds.teacher],
    )
    await q(
      `INSERT INTO staff_statutory_ids (school_id, staff_id, uan_sealed, uan_last4, uan_fingerprint)
       VALUES ($1, $2, $3, '0401', repeat('e', 64))`,
      [p.h.a.id, p.staffIds.principal, row!.uan_sealed],
    )
    const moved = await post('accountant', `/statutory/identifiers/${p.staffIds.principal}/reveal`, { field: 'uan' })
    expect(moved.status).toBe(503)
    // The teacher's own PAN put in the teacher's own UAN column: the wrong field.
    await q(`UPDATE staff_statutory_ids SET uan_sealed = $2 WHERE staff_id = $1`, [
      p.staffIds.principal,
      row!.pan_sealed,
    ])
    expect(
      (await post('accountant', `/statutory/identifiers/${p.staffIds.principal}/reveal`, { field: 'uan' })).status,
    ).toBe(503)
    expect(await audits('staff_statutory_ids.reveal')).toHaveLength(1)
    await q(
      `UPDATE staff_statutory_ids SET uan_sealed = NULL, uan_last4 = NULL, uan_fingerprint = NULL WHERE staff_id = $1`,
      [p.staffIds.principal],
    )
  })
})

/** One connection of the superuser pool, for a transaction that sets a transaction-local setting. */
async function withAdmin(fn: (client: import('pg').PoolClient) => Promise<void>) {
  const client = await p.h.db.pool.connect()
  try {
    await fn(client)
  } finally {
    client.release()
  }
}

describe('TDS by hand, per person per month', () => {
  it('an entry for the month replaces the structure’s standing amount; nobody enters their own', async () => {
    const before = await get<ApiTdsMonth>('accountant', '/statutory/tds?month=2026-09')
    expect(before.body.editable).toBe(true)
    expect(before.body.rows.find((r) => r.staff.id === p.staffIds.teacher)).toMatchObject({
      standingPaise: rs(2_000),
      enteredPaise: null,
      amountPaise: rs(2_000),
    })
    const r = await put<ApiTdsMonth>('accountant', `/statutory/tds/${p.staffIds.teacher}`, {
      month: '2026-09',
      amountPaise: rs(2_500),
      note: 'Revised declaration',
    })
    expect(r.status, JSON.stringify(r.body)).toBe(200)
    expect(r.body.rows.find((x) => x.staff.id === p.staffIds.teacher)).toMatchObject({
      enteredPaise: rs(2_500),
      amountPaise: rs(2_500),
    })
    // Another month still takes the standing amount.
    const october = await get<ApiTdsMonth>('accountant', '/statutory/tds?month=2026-10')
    expect(october.body.rows.find((x) => x.staff.id === p.staffIds.teacher)!.amountPaise).toBe(rs(2_000))
    const own = await put<Refusal>('admin', `/statutory/tds/${p.staffIds.admin}`, { month: '2026-09', amountPaise: 0 })
    expect(own.status).toBe(403)
    expect(own.body.error.details?.reason).toBe('own_pay')
    for (const who of ['teacher', 'principal'] as const) {
      expect(
        (await put(who, `/statutory/tds/${p.staffIds.otherTeacher}`, { month: '2026-09', amountPaise: 0 })).status,
      ).toBe(403)
    }
    expect((await audits('staff_tds.enter'))[0]!.after).toMatchObject({ month: '2026-09', tdsRupees: 2_500 })
  })
})

describe('a month under the rules', () => {
  it('September is worked out by the dated rules; the admin lost a day, and is under ESI', async () => {
    // Monday 21 September: N-001 recorded absent.
    await q(
      `INSERT INTO staff_attendance (school_id, staff_id, attendance_date, status, source, recorded_at)
       VALUES ($1, $2, '2026-09-21', 'absent', 'device', now())`,
      [p.h.a.id, p.staffIds.admin],
    )
    september = await calculate('2026-09')
    expect(rowOf(september, 'teacher')).toMatchObject({
      pfPaise: rs(1_800),
      esiPaise: 0,
      ptPaise: rs(200),
      tdsPaise: rs(2_500),
    })
    expect(rowOf(september, 'teacher').netPaise).toBe(rs(79_600 - 1_800 - 200 - 2_500))
    expect(rowOf(september, 'principal')).toMatchObject({ pfPaise: rs(1_800), ptPaise: rs(200), tdsPaise: 0 })
    // 29 of 30 days: basic ₹11,600, gross ₹18,947. PF 12% = ₹1,392; ESI 0.75% = ₹142.10, up to ₹143; PT: below ₹25,000.
    expect(rowOf(september, 'admin')).toMatchObject({
      basicPaise: rs(11_600),
      grossPaise: rs(18_947),
      pfPaise: rs(1_392),
      esiPaise: rs(143),
      ptPaise: 0,
    })
  })

  it('a calculated month shows provisional figures and no file', async () => {
    const m = await month('2026-09')
    expect(m.state).toBe('provisional')
    expect(m.blocked.epf_ecr).toMatch(/Lock the payroll run first/)
    const refused = await file('accountant', { kind: 'epf_ecr', runId: september.run.id! })
    expect(refused.status).toBe(409)
    expect(refused.reason).toBe('not_locked')
    for (const kind of ['esi', 'pt', 'tds', 'register', 'tally'] as const) {
      expect((await file('accountant', { kind, runId: september.run.id! })).reason, kind).toBe('not_locked')
    }
    expect(await audits('payroll.statutory.export')).toHaveLength(0)
  })

  it('locked, its figures are the register’s columns, with the employer’s share apart', async () => {
    september = await lock(september)
    septemberFigures = await month('2026-09')
    const m = septemberFigures
    expect(m.state).toBe('final')
    expect(m.months).toEqual(['2026-09'])
    expect(m.epf.employeePaise).toBe(total(september, (r) => r.pfPaise))
    expect(m.esi.employeePaise).toBe(total(september, (r) => r.esiPaise))
    expect(m.pt.amountPaise).toBe(total(september, (r) => r.ptPaise))
    expect(m.tds.amountPaise).toBe(total(september, (r) => r.tdsPaise))
    expect(m.epf).toMatchObject({
      members: 4,
      wagesPaise: rs(15_000 * 3 + 11_600),
      employeePaise: rs(1_800 * 3 + 1_392),
      // 8.33% of ₹15,000 is ₹1,250 (three people); of ₹11,600 it is ₹966.28 → ₹966.
      employerEpsPaise: rs(1_250 * 3 + 966),
      employerEpfPaise: rs(550 * 3 + 426),
      dueOn: '2026-10-15',
    })
    expect(m.epf.employerPaise).toBe(m.epf.employeePaise)
    expect(m.esi).toMatchObject({ members: 1, wagesPaise: rs(18_947), employeePaise: rs(143), employerPaise: rs(616) })
    expect(m.pt).toMatchObject({
      members: 3,
      amountPaise: rs(600),
      state: 'Karnataka',
      dueOn: '2026-10-20',
      slabs: [
        { fromPaise: 0, amountPaise: 0, members: 1, totalPaise: 0 },
        { fromPaise: rs(25_000), amountPaise: rs(200), members: 3, totalPaise: rs(600) },
      ],
    })
    expect(m.tds).toEqual({ members: 1, amountPaise: rs(2_500) })
    expect(m.rules.epf?.epsBp).toBe(833)
    expect(m.origins.epf).toEqual({ origin: 'school', effectiveMonth: '2026-04' })
    // The principal has no UAN: an exception, by name, and nothing else is missing.
    expect(m.exceptions.map((x) => [x.file, x.code, x.staff?.id])).toEqual([
      ['epf_ecr', 'uan_missing', p.staffIds.principal],
    ])
    expect(m.blocked).toEqual({})
    // The employer's share never reduced anyone's pay.
    expect(september.run.deductionsPaise).toBe(total(september, (r) => r.deductionsPaise))
  })

  it('a teacher, the front office and a parent see none of it; the principal reads the figures only', async () => {
    for (const who of ['teacher', 'otherTeacher', 'counsellor', 'frontOffice'] as const) {
      expect((await get(who, '/statutory?month=2026-09')).status, who).toBe(403)
      expect((await get(who, '/statutory/tds?month=2026-09')).status, who).toBe(403)
      expect((await get(who, '/statutory/form16')).status, who).toBe(403)
      expect((await file(who, { kind: 'epf_ecr', runId: september.run.id! })).status, who).toBe(403)
    }
    const parent = await p.asParent()
    expect((await parent.get(`${PAYROLL}/statutory?month=2026-09`)).status).toBe(403)
    const principal = await get<ApiStatutoryMonth>('principal', '/statutory?month=2026-09')
    expect(principal.status).toBe(200)
    expect(JSON.stringify(principal.body)).not.toContain(IDS.teacher.uan)
    expect((await file('principal', { kind: 'tds', runId: september.run.id! })).status).toBe(403)
    expect(await audits('payroll.statutory.export')).toHaveLength(0)
  })
})

describe('the files of a locked month', () => {
  it('the ECR passes the format check; the member without a UAN is left out of it and counted, not dropped silently', async () => {
    const ecr = await file('accountant', { kind: 'epf_ecr', runId: september.run.id! })
    expect(ecr.status, ecr.text).toBe(200)
    expect(ecr.headers.get('content-disposition')).toContain('epf-ecr-')
    expect(ecr.headers.get('x-export-rows')).toBe('3')
    expect(ecr.headers.get('x-export-exceptions')).toBe('1')
    expect(ecr.headers.get('cache-control')).toBe('no-store')
    // The month's figures say what the file carries: 3 of the 4 members, and their share (the one with no UAN is
    // in the month's total and not in the file), so the screen can say it beside the download.
    expect(septemberFigures.epf.members).toBe(4)
    expect(septemberFigures.epf.inFile).toEqual({ members: 3, employeePaise: rs(1_800 * 2 + 1_392) })
    expect(septemberFigures.esi.inFile).toEqual({ members: 1, employeePaise: rs(143) })
    expect(validateEcr(ecr.text, septemberFigures.rules.epf!)).toEqual([])
    const lines = ecr.text.trimEnd().split('\r\n')
    expect(lines).toHaveLength(3)
    expect(
      lines
        .find((l) => l.startsWith(IDS.teacher.uan))!
        .split('#~#')
        .slice(2),
    ).toEqual(['79600', '15000', '15000', '15000', '1800', '1250', '550', '0', '0'])
    // The admin's day of loss of pay: NCP 1, wages as paid.
    expect(
      lines
        .find((l) => l.startsWith(IDS.admin.uan))!
        .split('#~#')
        .slice(2),
    ).toEqual(['18947', '11600', '11600', '11600', '1392', '966', '426', '1', '0'])
    // Audited before it left: what it is, how many, what it carries; never a UAN.
    const audit = await audits('payroll.statutory.export')
    expect(audit).toHaveLength(1)
    expect(audit[0]!.after).toMatchObject({
      kind: 'epf_ecr',
      period: 'September 2026',
      rows: 3,
      exceptions: 1,
      contains: 'full UAN',
      totalRupees: (1_800 * 3 + 1_392) * 2 - 1_800 * 2,
    })
    expect(JSON.stringify(audit)).not.toContain(IDS.teacher.uan)
  })

  it('once the missing UAN is entered the member is in the file: identifiers are read as they stand, figures as locked', async () => {
    expect(
      (await put('accountant', `/statutory/identifiers/${p.staffIds.principal}`, { uan: '100200300404' })).status,
    ).toBe(200)
    const ecr = await file('accountant', { kind: 'epf_ecr', runId: september.run.id! })
    expect(ecr.headers.get('x-export-rows')).toBe('4')
    expect(ecr.headers.get('x-export-exceptions')).toBe('0')
    expect(validateEcr(ecr.text, septemberFigures.rules.epf!)).toEqual([])
    expect((await month('2026-09')).exceptions).toEqual([])
  })

  it('ESI, professional tax and TDS: each from the locked rows, with its identifiers and its exceptions', async () => {
    const esi = await file('accountant', { kind: 'esi', runId: september.run.id! })
    expect(esi.status, esi.text).toBe(200)
    expect(esi.text).toContain(`${IDS.admin.esiIp},`)
    // 29 of the 30 days were paid.
    expect(esi.text).toContain(',29,18947,0,,143.00,616.00\r\n')
    expect(esi.text).toContain('Total of 1 insured person,,,18947,,,143.00,616.00\r\n')

    const pt = await file('accountant', { kind: 'pt', runId: september.run.id! })
    expect(pt.status, pt.text).toBe(200)
    expect(pt.text).toContain('State,Karnataka\r\n')
    expect(pt.text).toContain('Registration,PTR-KA-0001\r\n')
    expect(pt.text).toContain('Total of 3 rows,,,,600.00,\r\n')
    expect(pt.text).toContain(',25000.00,200.00,3,600.00\r\n')

    const tds = await file('accountant', { kind: 'tds', runId: september.run.id! })
    expect(tds.status, tds.text).toBe(200)
    expect(tds.text).toContain('TAN,BLRA12345B\r\n')
    expect(tds.text).toContain(`1,${IDS.teacher.pan},T-001,`)
    expect(tds.text).toContain('Total of 1 row,,,,,,79600.00,2500.00\r\n')

    const audit = await audits('payroll.statutory.export')
    expect(audit.map((a) => [a.after.kind, a.after.contains])).toEqual([
      ['epf_ecr', 'full UAN'],
      ['epf_ecr', 'full UAN'],
      ['esi', 'full ESI insured-person numbers'],
      ['pt', 'no identifiers'],
      ['tds', 'full PAN'],
    ])
    expect(JSON.stringify(audit)).not.toContain(IDS.teacher.pan)
    expect(JSON.stringify(audit)).not.toContain(IDS.admin.esiIp)
  })

  it('a person whose PAN is missing stays in the TDS file, marked, and is an exception', async () => {
    await withAdmin(async (client) => {
      await client.query(
        `UPDATE staff_statutory_ids SET pan_sealed = NULL, pan_last4 = NULL, pan_fingerprint = NULL WHERE staff_id = $1`,
        [p.staffIds.teacher],
      )
    })
    const tds = await file('accountant', { kind: 'tds', runId: september.run.id! })
    expect(tds.text).toContain('1,PAN not on file,T-001,')
    expect(tds.headers.get('x-export-exceptions')).toBe('1')
    expect((await month('2026-09')).exceptions.map((x) => x.code)).toEqual(['pan_missing'])
    const form16 = await get<ApiForm16>('accountant', '/statutory/form16?fy=2026-27')
    expect(form16.body.rows.find((r) => r.staff.id === p.staffIds.teacher)).toMatchObject({ status: 'pan_missing' })
    expect(
      (await put('accountant', `/statutory/identifiers/${p.staffIds.teacher}`, { pan: IDS.teacher.pan })).status,
    ).toBe(200)
  })

  it('Form 16 and Form 24Q data come from the year’s locked months', async () => {
    const list = await get<ApiForm16>('accountant', '/statutory/form16')
    expect(list.body).toMatchObject({ fy: '2026-27', years: ['2026-27'], monthsCovered: ['2026-09'] })
    expect(list.body.rows.map((r) => [r.staff.employeeId, r.status]).sort()).toEqual([
      ['N-001', 'not_required'],
      ['P-001', 'not_required'],
      ['T-001', 'ready'],
      ['T-002', 'not_required'],
    ])
    expect(JSON.stringify(list.body)).not.toContain(IDS.teacher.pan)
    const form16 = await file('accountant', { kind: 'form16', fy: '2026-27' })
    expect(form16.status, form16.text).toBe(200)
    expect(form16.text).toContain('Locked payroll months covered,September 2026\r\n')
    expect(form16.text).toContain(
      `1,${IDS.teacher.pan},T-001,${list.body.rows.find((r) => r.staff.employeeId === 'T-001')!.staff.name},September 2026,September 2026,1,79600.00,1800.00,200.00,0.00,79600.00,0.00,0.00,0.00,2500.00,0.00,0.00,2500.00\r\n`,
    )
    // The file ends with its totals row, and is named for the year.
    expect(form16.text).toContain(
      'Total of 1 person,,,,,,,79600.00,1800.00,200.00,0.00,79600.00,0.00,0.00,0.00,2500.00,0.00,0.00,2500.00\r\n',
    )
    expect(form16.headers.get('content-disposition')).toMatch(/form-16-data-[a-z0-9-]+-2026-27\.csv"$/)
    // One person's file carries their employee id in its name (never the PAN), so it can't be taken for everyone's.
    const mine = await file('accountant', { kind: 'form16', fy: '2026-27', staffId: p.staffIds.teacher })
    expect(mine.status, mine.text).toBe(200)
    expect(mine.headers.get('content-disposition')).toMatch(/form-16-data-[a-z0-9-]+-2026-27-T-001\.csv"$/)
    expect(mine.headers.get('content-disposition')).not.toContain(IDS.teacher.pan)
    const one = await file('accountant', { kind: 'form16', fy: '2026-27', staffId: p.staffIds.principal })
    expect(one.reason).toBe('nothing_to_file')
    const q2 = await file('accountant', { kind: 'form24q', fy: '2026-27', quarter: 2 })
    expect(q2.status, q2.text).toBe(200)
    expect(q2.text).toContain('Form 24Q data')
    expect(q2.text).toContain(`1,${IDS.teacher.pan},T-001,`)
    expect((await file('accountant', { kind: 'form24q', fy: '2026-27', quarter: 3 })).reason).toBe('nothing_to_file')
    expect((await file('accountant', { kind: 'form24q', fy: '2026-27' })).status).toBe(400)
    expect((await file('accountant', { kind: 'form16', fy: '2026-28' })).status).toBe(400)
  })

  it('the register carries the statutory columns, and the Tally journal balances with the employer’s share', async () => {
    const register = await file('accountant', { kind: 'register', runId: september.run.id! })
    expect(register.status, register.text).toBe(200)
    expect(register.text).toContain(',PF wages,Employer EPS,Employer EPF,ESI wages,Employer ESI\r\n')
    expect(register.text).toContain(
      `Total of 4 staff,,,,,,${[
        total(september, (r) => r.basicPaise),
        total(september, (r) => r.allowancesPaise),
        0,
        september.run.grossPaise,
        septemberFigures.epf.employeePaise,
        rs(143),
        rs(600),
        rs(2_500),
        0,
        september.run.deductionsPaise,
        september.run.netPaise,
        septemberFigures.epf.wagesPaise,
        septemberFigures.epf.employerEpsPaise,
        septemberFigures.epf.employerEpfPaise,
        rs(18_947),
        rs(616),
      ]
        .map((v) => (v / 100).toFixed(2))
        .join(',')}\r\n`,
    )
    const tally = await file('accountant', { kind: 'tally', runId: september.run.id! })
    expect(tally.status, tally.text).toBe(200)
    const amounts = [...tally.text.matchAll(/<AMOUNT>(-?\d+\.\d\d)<\/AMOUNT>/g)].map((m) =>
      Math.round(Number(m[1]) * 100),
    )
    expect(amounts.reduce((sum, a) => sum + a, 0)).toBe(0)
    expect(tally.text).toContain(`<AMOUNT>${(september.run.netPaise / 100).toFixed(2)}</AMOUNT>`)
    expect(tally.text).toContain(`<AMOUNT>-${(septemberFigures.epf.employerPaise / 100).toFixed(2)}</AMOUNT>`)
    expect(tally.text).toContain(`REMOTEID="zocampus-payroll-${september.run.id}"`)
  })

  it('a bad request is refused before anything is read or audited', async () => {
    const before = (await audits('payroll.statutory.export')).length
    expect((await file('accountant', { kind: 'epf_ecr' })).status).toBe(400)
    expect((await file('accountant', { kind: 'nope' as never, runId: september.run.id! })).status).toBe(400)
    expect((await file('accountant', { kind: 'esi', runId: '019d4657-0000-7000-8000-000000000000' })).status).toBe(404)
    expect(await audits('payroll.statutory.export')).toHaveLength(before)
  })
})

describe('a locked month never changes', () => {
  it('no rule can take effect in it, and no TDS entry can be made for it', async () => {
    const rule = await put<Refusal>('accountant', '/statutory/rules/epf', {
      effectiveMonth: '2026-09',
      rule: { ...EPF_833, employeeBp: 1000 },
    })
    expect(rule.status).toBe(409)
    expect(rule.body.error.details).toMatchObject({ reason: 'payroll_locked', earliestEffectiveMonth: '2026-10' })
    const tds = await put<Refusal>('accountant', `/statutory/tds/${p.staffIds.teacher}`, {
      month: '2026-09',
      amountPaise: 0,
    })
    expect(tds.status).toBe(409)
    expect(tds.body.error.details?.reason).toBe('payroll_locked')
    expect((await get<ApiTdsMonth>('accountant', '/statutory/tds?month=2026-09')).body.editable).toBe(false)
    expect((await get<ApiStatutoryRules>('accountant', '/statutory/rules')).body.earliestEffectiveMonth).toBe('2026-10')
  })

  it('by SQL, as the API’s own role and as the owner: the statutory rows, the rule and the entry are frozen', async () => {
    const run = september.run.id!
    // app_user has no UPDATE on the rows at all; an insert or delete meets the freeze.
    expect(await asApp(sql`UPDATE payslip_statutory SET pf_employee_paise = 0 WHERE run_id = ${run}`)).toBe('42501')
    expect(await asApp(sql`DELETE FROM payslip_statutory WHERE run_id = ${run}`)).toBe('PR002')
    expect(
      await asApp(sql`
        INSERT INTO payslip_statutory (id, school_id, payslip_id, run_id, staff_id, for_month, own, pf_applies,
                                       esi_applies, pt_applies, gross_wages_paise, pf_wages_paise, eps_wages_paise,
                                       edli_wages_paise, pf_employee_paise, eps_employer_paise, epf_employer_paise,
                                       esi_wages_paise, esi_employee_paise, esi_employer_paise, pt_paise)
        SELECT gen_random_uuid(), school_id, payslip_id, run_id, staff_id, '2026-08', false, true, false, false,
               0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0
          FROM payslip_statutory WHERE run_id = ${run} LIMIT 1`),
    ).toBe('PR002')
    expect(await asApp(sql`UPDATE statutory_rules SET rule = '{}'::jsonb WHERE effective_month = '2026-04'`)).toBe(
      'PR002',
    )
    expect(await asApp(sql`DELETE FROM statutory_rules WHERE effective_month = '2026-04'`)).toBe('PR002')
    expect(await asApp(sql`UPDATE staff_tds_entries SET amount_paise = 0 WHERE month = '2026-09'`)).toBe('PR002')
    expect(await asApp(sql`UPDATE payroll_runs SET statutory = NULL WHERE id = ${run}`)).toBe('PR002')
    // The platform's defaults are read-only to a school, and append-only to everyone.
    expect(await asApp(sql`UPDATE platform_statutory_rules SET rule = '{}'::jsonb`)).toBe('42501')
    expect(
      await asApp(sql`INSERT INTO platform_statutory_rules (id, kind, effective_month, rule, source)
                           VALUES (gen_random_uuid(), 'esi', '2020-01', '{}'::jsonb, 'x')`),
    ).toBe('42501')
    await expect(p.h.db.pool.query(`UPDATE platform_statutory_rules SET source = 'edited'`)).rejects.toThrow(
      /append-only/,
    )
    await expect(p.h.db.pool.query(`DELETE FROM platform_statutory_rules`)).rejects.toThrow(/append-only/)
    await expect(p.h.db.pool.query(`TRUNCATE payslip_statutory`)).rejects.toThrow(/TRUNCATE is not allowed/)
    // The owner too: a locked run's rows take no update and no delete.
    await expect(
      p.h.db.pool.query(`UPDATE payslip_statutory SET pt_paise = 0 WHERE run_id = $1`, [run]),
    ).rejects.toThrow(/written once|locked/)
    await expect(p.h.db.pool.query(`DELETE FROM payslip_statutory WHERE run_id = $1`, [run])).rejects.toThrow(/locked/)
  })

  it('a rule dated in the future, the school’s or the platform’s, changes nothing in it', async () => {
    const future = await put<ApiStatutoryRules>('accountant', '/statutory/rules/epf', {
      effectiveMonth: '2026-11',
      rule: { ...EPF_833, employeeBp: 1000, employerBp: 1000 },
      note: 'A change announced for November',
    })
    expect(future.status, JSON.stringify(future.body)).toBe(200)
    // In force now is still September's rule; the change is on record for November.
    expect(future.body.inForce.epf?.employeeBp).toBe(1200)
    await p.h.db.pool.query(
      `INSERT INTO platform_statutory_rules (id, kind, state, effective_month, rule, source)
       VALUES (gen_random_uuid(), 'esi', NULL, '2027-01',
               '{"enabled": true, "employeeBp": 100, "employerBp": 400, "wageCeilingPaise": 2500000,
                 "rounding": "up_rupee", "dueDay": 15}'::jsonb, 'Test: a later platform default')`,
    )
    expect(await month('2026-09')).toEqual({ ...septemberLater(), exceptions: [] })
    const again = await get<ApiPayrollRunDetail>('accountant', `/runs/${september.run.id}`)
    expect(again.body.rows).toEqual(september.rows)
    const ecr = await file('accountant', { kind: 'epf_ecr', runId: september.run.id! })
    expect(validateEcr(ecr.text, EPF_833)).toEqual([])
  })
})

describe('later months', () => {
  let october: ApiPayrollRunDetail

  it('an open run recalculated picks up the rule dated for its month; the lock refuses figures worked out before it', async () => {
    moveClock('2026-10-28T10:00:00+05:30')
    october = await calculate('2026-10')
    expect(rowOf(october, 'teacher')).toMatchObject({ pfPaise: rs(1_800), tdsPaise: rs(2_000) })
    // The school is told to use 11% from October.
    const changed = await put<ApiStatutoryRules>('accountant', '/statutory/rules/epf', {
      effectiveMonth: '2026-10',
      rule: { ...EPF_833, employeeBp: 1100, employerBp: 1100 },
    })
    expect(changed.status, JSON.stringify(changed.body)).toBe(200)
    const stale = await post<Refusal>('accountant', `/runs/${october.run.id}/lock`, lockBody(october))
    expect(stale.status).toBe(409)
    expect(stale.body.error.details?.reason).toBe('stale')
    october = await calculate('2026-10')
    expect(rowOf(october, 'teacher').pfPaise).toBe(rs(1_650))
    expect((await month('2026-10')).rules.epf?.employeeBp).toBe(1100)
    // September, locked, is still at 12%.
    expect((await month('2026-09')).epf.employeePaise).toBe(septemberFigures.epf.employeePaise)
  })

  it('a TDS entry made after calculating makes the run stale too', async () => {
    const r = await put('accountant', `/statutory/tds/${p.staffIds.teacher}`, {
      month: '2026-10',
      amountPaise: rs(3_000),
    })
    expect(r.status).toBe(200)
    const stale = await post<Refusal>('accountant', `/runs/${october.run.id}/lock`, lockBody(october))
    expect(stale.body.error.details?.reason).toBe('stale')
    // Removing the entry puts the standing amount back.
    expect(
      (await put('accountant', `/statutory/tds/${p.staffIds.teacher}`, { month: '2026-10', amountPaise: null })).status,
    ).toBe(200)
  })

  it('pay returned for September carries September’s contributions by September’s own rule, not October’s', async () => {
    // The absence of the 21st was a device fault: the day comes back in October's run.
    await q(`DELETE FROM staff_attendance WHERE school_id = $1 AND attendance_date = '2026-09-21'`, [p.h.a.id])
    // (A little TDS for N-001 this month, so the year's Form 16 data has a row for them below.)
    expect(
      (await put('accountant', `/statutory/tds/${p.staffIds.admin}`, { month: '2026-10', amountPaise: rs(100) }))
        .status,
    ).toBe(200)
    october = await calculate('2026-10')
    const admin = rowOf(october, 'admin')
    expect(admin.earnings.find((l) => l.code === 'lop_trueup')).toMatchObject({
      forMonth: '2026-09',
      amountPaise: rs(653),
    })
    expect(
      admin.deductions.filter((l) => ['pf', 'esi', 'pt'].includes(l.code)).map((l) => [l.label, l.amountPaise]),
    ).toEqual([
      // October's own, at October's 11% of ₹12,000.
      ['Provident fund', rs(1_320)],
      ['ESI', rs(147)],
      // September's: 12% of the full ₹12,000 is ₹1,440, less the ₹1,392 the locked month took. (At October's 11% it
      // would have been ₹44.) ESI: ₹147 less ₹143.
      ['Provident fund for September 2026', rs(48)],
      ['ESI for September 2026', rs(4)],
    ])
    october = await lock(october)
    const m = await month('2026-10')
    expect(m.epf.employeePaise).toBe(total(october, (r) => r.pfPaise))
    expect(m.esi.employeePaise).toBe(total(october, (r) => r.esiPaise))
    expect(m.arrears).toEqual([
      // Employer: EPS ₹1,000 − ₹966, EPF ₹440 − ₹426, ESI ₹637 − ₹616.
      { forMonth: '2026-09', members: 1, employeePaise: rs(48 + 4), employerPaise: rs(34 + 14 + 21) },
    ])
    expect(m.exceptions.find((x) => x.code === 'arrears')?.detail).toMatch(/September 2026/)
    // September's own record has not moved (the list of months with files has one more).
    expect(await month('2026-09')).toEqual({ ...septemberLater(), exceptions: [], months: ['2026-10', '2026-09'] })
  })

  it('October’s ECR holds October only; September’s arrears are their own file, checked by September’s rule', async () => {
    const ecr = await file('accountant', { kind: 'epf_ecr', runId: october.run.id! })
    expect(ecr.status, ecr.text).toBe(200)
    expect(validateEcr(ecr.text, { ...EPF_833, employeeBp: 1100, employerBp: 1100 })).toEqual([])
    expect(
      ecr.text
        .split('\r\n')
        .find((l) => l.startsWith(IDS.admin.uan))!
        .split('#~#')
        .slice(3, 9),
    ).toEqual(['12000', '12000', '12000', '1320', '1000', '320'])
    const arrears = await file('accountant', { kind: 'epf_ecr', runId: october.run.id!, forMonth: '2026-09' })
    expect(arrears.status, arrears.text).toBe(200)
    expect(arrears.headers.get('content-disposition')).toContain('epf-arrear-ecr-')
    // The arrear layout: wages added (EPF, EPS, EDLI), EE share, ER share, pension share.
    expect(arrears.text.trimEnd().split('#~#').slice(2)).toEqual(['400', '400', '400', '48', '14', '34'])
    // Form 16's provident fund is everything the payslips took, the arrears line included, and its salary paid
    // leaves out nothing but reimbursements: September ₹1,392 + October ₹1,320 + ₹48 for September.
    const form16 = await file('accountant', { kind: 'form16', fy: '2026-27', staffId: p.staffIds.admin })
    expect(form16.status, form16.text).toBe(200)
    expect(form16.text).toContain(',September 2026,October 2026,2,39200.00,2760.00,0.00,')
    expect(validateEcrArrear(arrears.text, EPF_833)).toEqual([])
    const esi = await file('accountant', { kind: 'esi', runId: october.run.id! })
    expect(esi.text).toContain('Arrears for September 2026,653,,,4.00,21.00\r\n')
    expect((await file('accountant', { kind: 'epf_ecr', runId: october.run.id!, forMonth: '2026-10' })).status).toBe(
      400,
    )
  })

  it('what was settled is settled once: November adds nothing more for September, and takes November’s 10%', async () => {
    moveClock('2026-11-28T10:00:00+05:30')
    // A travel claim of the teacher's, repaid with November's salary: on the payslip, and not salary.
    const made = await (
      await as('teacher')
    ).post<{ id: string }>(
      '/api/v1/hr/claims',
      { type: 'travel', amountPaise: rs(480), expenseDate: '2026-11-20', description: 'Auto fare to the olympiad' },
      key(),
    )
    expect(made.status, JSON.stringify(made.body)).toBe(201)
    for (const [who, path, body] of [
      ['principal', 'decision', { decision: 'approved' }],
      ['accountant', 'payout', { method: 'payroll', payrollMonth: '2026-11' }],
    ] as const) {
      const r = await (await as(who)).post(`/api/v1/hr/claims/${made.body.id}/${path}`, body, key())
      expect(r.status, JSON.stringify(r.body)).toBe(200)
    }
    const november = await calculate('2026-11')
    expect(rowOf(november, 'teacher')).toMatchObject({ reimbursementsPaise: rs(480), grossPaise: rs(80_080) })
    expect(rowOf(november, 'admin').deductions.map((l) => l.label)).toEqual(['Provident fund', 'ESI'])
    expect(rowOf(november, 'teacher').pfPaise).toBe(rs(1_500))
    expect(rowOf(november, 'admin').pfPaise).toBe(rs(1_200))
    const locked = await lock(november)
    expect((await month('2026-11')).arrears).toEqual([])
    // "Amount paid" on the TDS files is salary: the ₹480 reimbursement is left out (₹79,600, not ₹80,080).
    const tds = await file('accountant', { kind: 'tds', runId: locked.run.id! })
    expect(tds.text).toContain(',November 2026,30/11/2026,79600.00,2000.00\r\n')
    const q3 = await file('accountant', { kind: 'form24q', fy: '2026-27', quarter: 3 })
    expect(q3.text).toContain(',November 2026,30/11/2026,79600.00,2000.00\r\n')
    const teacher16 = (await get<ApiForm16>('accountant', '/statutory/form16')).body.rows.find(
      (r) => r.staff.id === p.staffIds.teacher,
    )!
    expect(teacher16).toMatchObject({ months: 3, grossPaise: rs(79_600 * 3), tdsPaise: rs(2_500 + 2_000 + 2_000) })
    expect((await get<ApiForm16>('accountant', '/statutory/form16')).body.monthsCovered).toEqual([
      '2026-09',
      '2026-10',
      '2026-11',
    ])
  })

  it('the compliance page reads the latest locked month', async () => {
    const c = await (await as('accountant')).get<ApiCompliance>('/api/v1/compliance')
    expect(c.status).toBe(200)
    const check = (id: string) => c.body.checks.find((x) => x.filing === 'payroll-filings' && x.id === id)!
    expect(check('payroll')).toMatchObject({
      status: 'complete',
      detail: 'November 2026 is the latest locked payroll month.',
    })
    expect(check('epf')).toMatchObject({ status: 'complete' })
    expect(check('epf').detail).toMatch(/for 4 members, employee and employer share\.$/)
    expect(check('esi').status).toBe('complete')
    expect(check('tds').detail).toBe('₹2,000 for 1 person.')
    // A teacher's role reads no payroll figure there.
    const hidden = await (await as('teacher')).get<ApiCompliance>('/api/v1/compliance')
    if (hidden.status === 200) {
      expect(hidden.body.checks.find((x) => x.filing === 'payroll-filings')!.detail).toBe('Not shown for your role.')
    } else expect(hidden.status).toBe(403)
  })
})

describe('school B', () => {
  it('never reaches school A’s figures, identifiers or files, and has none of A’s rules', async () => {
    const rules = await get<ApiStatutoryRules>('adminB', '/statutory/rules')
    expect(rules.status).toBe(200)
    expect(rules.body.versions.every((v) => v.origin === 'platform')).toBe(true)
    expect(rules.body.inForce.epf?.epsBp).toBeNull()
    const ids = await get<{ items: ApiStaffIdentifiers[] }>('adminB', '/statutory/identifiers')
    expect(ids.body.items.every((i) => i.panLast4 === null && i.uanLast4 === null)).toBe(true)
    expect((await month('2026-09', 'adminB')).state).toBe('not_run')
    expect((await file('adminB', { kind: 'epf_ecr', runId: september.run.id! })).status).toBe(404)
    expect((await file('adminB', { kind: 'tally', runId: september.run.id! })).status).toBe(404)
    expect((await post('adminB', `/statutory/identifiers/${p.staffIds.teacher}/reveal`, { field: 'pan' })).status).toBe(
      404,
    )
    expect((await put('adminB', `/statutory/identifiers/${p.staffIds.teacher}`, { pan: 'ZZZPZ9999Z' })).status).toBe(
      404,
    )
    expect(
      (await put('adminB', `/statutory/tds/${p.staffIds.teacher}`, { month: '2026-12', amountPaise: 0 })).status,
    ).toBe(404)
    // The same UAN in another school is that school's own business: no clash across schools, and nothing learnt.
    const { rows } = await p.h.db.pool.query<{ id: string }>(
      `SELECT id FROM staff WHERE school_id = $1 AND employee_id = 'T-001'`,
      [p.h.b.id],
    )
    expect((await put('adminB', `/statutory/identifiers/${rows[0]!.id}`, { uan: IDS.teacher.uan })).status).toBe(200)
    expect(await asApp(sql`SELECT 1 FROM payslip_statutory`, p.h.b.id)).toBeNull()
    const seen = await withSchool(p.h.appDb, p.h.b.id, async ({ tx }) => {
      const a = await tx.execute(sql`SELECT count(*)::int AS n FROM payslip_statutory`)
      const b = await tx.execute(sql`SELECT count(*)::int AS n FROM statutory_rules`)
      const c = await tx.execute(sql`SELECT count(*)::int AS n FROM staff_tds_entries`)
      return [a.rows[0]!.n, b.rows[0]!.n, c.rows[0]!.n]
    })
    expect(seen).toEqual([0, 0, 0])
  })

  it('on the platform’s defaults alone a month has its figures, and no ECR until the pension share is entered', async () => {
    const { rows } = await p.h.db.pool.query<{ id: string }>(
      `SELECT id FROM staff WHERE school_id = $1 AND employee_id = 'T-001'`,
      [p.h.b.id],
    )
    moveClock('2026-09-28T10:00:00+05:30')
    expect(
      (
        await put('adminB', `/structures/${rows[0]!.id}`, {
          templateKey: 'tgt',
          effectiveMonth: '2026-04',
          basicPayPaise: rs(40_000),
        })
      ).status,
    ).toBe(200)
    // The school moves to a state with no slabs on School OS: a structure that carries professional tax can't be
    // locked with none taken. The school enters its slabs, or says professional tax does not apply.
    // Its own Karnataka slabs, entered while it was in Karnataka, are not Goa's: they are not applied either.
    const own = await put<ApiStatutoryRules>('adminB', '/statutory/rules/pt', {
      effectiveMonth: '2026-04',
      rule: {
        enabled: true,
        slabs: [
          { fromPaise: 0, amountPaise: 0 },
          { fromPaise: rs(25_000), amountPaise: rs(200) },
        ],
        dueDay: 20,
      },
    })
    expect(own.status, JSON.stringify(own.body)).toBe(200)
    expect(own.body.origins.pt).toEqual({ origin: 'school', effectiveMonth: '2026-04' })
    await q(`UPDATE schools SET state = 'Goa' WHERE id = $1`, [p.h.b.id])
    expect((await get<ApiStatutoryRules>('adminB', '/statutory/rules')).body).toMatchObject({
      state: 'Goa',
      inForce: { pt: null },
    })
    const noSlab = await calculate('2026-09', 'adminB')
    expect(noSlab.rows[0]).toMatchObject({ ptPaise: 0, pfPaise: rs(1_800) })
    expect(noSlab.rows[0]!.exceptions.map((x) => x.code)).toContain('statutory_rule_missing')
    const refused = await post<Refusal>('adminB', `/runs/${noSlab.run.id}/lock`, lockBody(noSlab))
    expect(refused.status).toBe(409)
    expect(refused.body.error.details?.reason).toBe('blocked')
    expect(refused.body.error.message).toMatch(/statutory rule is missing/)
    await q(`UPDATE schools SET state = 'Karnataka' WHERE id = $1`, [p.h.b.id])
    const run = await lock(await calculate('2026-09', 'adminB'), 'adminB')
    expect(run.rows[0]!.ptPaise).toBe(rs(200))
    const m = await month('2026-09', 'adminB')
    expect(m.state).toBe('final')
    // The whole employer share is shown as provident fund: no split was entered.
    expect(m.epf).toMatchObject({
      members: 1,
      employeePaise: rs(1_800),
      employerEpsPaise: 0,
      employerEpfPaise: rs(1_800),
    })
    expect(m.blocked.epf_ecr).toMatch(/pension \(EPS\) share/)
    const ecr = await file('adminB', { kind: 'epf_ecr', runId: run.run.id! })
    expect(ecr.status).toBe(409)
    expect(await audits('payroll.statutory.export', p.h.b.id)).toHaveLength(0)
    // The files that need no split are there.
    expect((await file('adminB', { kind: 'pt', runId: run.run.id! })).status).toBe(200)
    expect((await file('adminB', { kind: 'tally', runId: run.run.id! })).status).toBe(200)
  })
})
