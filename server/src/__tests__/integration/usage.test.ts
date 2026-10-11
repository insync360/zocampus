// Usage, cost and margin per school (Prompt 31; PRD BILL-1, BILL-2), end to end against Postgres: who may reach it
// (the platform team only; a school session and app_user are refused everywhere), the figures against message_log,
// IST month boundaries, the infrastructure split, the owner's cost entries (audited) and a closed month's immutability.
//
// The clock is the harness's: 10:00 IST on Friday 2 October 2026, so October is the open month and September has ended.
import { sql } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { UsageReport, UsageSchoolDetail } from '@shared/usage'
import { withPlatform, withSchool } from '../../db/school-scope'
import { loadSchool } from '../../db/seed/load'
import { syntheticSchool } from '../../db/seed/synthetic'
import { fixedClock } from '../../lib/clock'
import { uuidv7 } from '../../lib/uuid'
import { recordUsage, runUsageJob, usageJobInstant } from '../../platform/usage'
import { Browser, createAuthHarness, type Harness } from './auth-harness'
import { pgCode } from './leak/leak-checks'
import { idem, platformPeople, staffSignIn, type PlatformPeople } from './platform-harness'

let h: Harness
let p: PlatformPeople
let admin: Awaited<ReturnType<typeof staffSignIn>>
let big: string

type Failure = { error?: { code: string; message: string } }
const report = (who: Browser, month?: string) =>
  who.get<UsageReport & Failure>(`/api/platform/usage${month ? `?month=${month}` : ''}`)
const refresh = (who: Browser, month: string) =>
  who.post<UsageReport & Failure>('/api/platform/usage/refresh', { month }, idem())
const setCost = (who: Browser, body: Record<string, unknown>) =>
  who.request<UsageReport & Failure>('PUT', '/api/platform/usage/costs', body, idem())
const close = (who: Browser, month: string, confirm = month, acceptedWarnings?: string[]) =>
  who.post<UsageReport & { error?: { code: string; message: string; details?: { warnings?: string[] } } }>(
    '/api/platform/usage/close',
    { month, confirm, acceptedWarnings },
    idem(),
  )

let seq = 0
/** One message_log row, written as ground truth (the superuser), like the gateway's own rows. */
async function logMessage(
  schoolId: string,
  at: string,
  channel: 'sms' | 'whatsapp' | 'email' | 'push',
  costPaise: number,
  billedPaise: number,
  status = 'delivered',
) {
  const billed = billedPaise > 0
  await h.db.pool.query(
    `INSERT INTO message_log (id, school_id, created_at, channel, purpose, recipient_masked, status, provider,
                              provider_cost_paise, markup_pct, billed_paise)
     VALUES ($1, $2, $3, $4, $5, '••••2187', $6, 'test-provider', $7, $8, $9)`,
    [
      uuidv7(Date.parse(at) + ++seq),
      schoolId,
      at,
      channel,
      billed ? 'circular' : 'sign_in_code',
      status,
      costPaise,
      billed ? 20 : null,
      billedPaise,
    ],
  )
}

/** message_log's own sums for an IST month, straight from the table. */
async function logSums(month: string, schoolId?: string) {
  const { rows } = await h.db.pool.query<{ cost: string; billed: string; delivered: string }>(
    `SELECT coalesce(sum(provider_cost_paise), 0) AS cost, coalesce(sum(billed_paise), 0) AS billed,
            count(*) FILTER (WHERE status = 'delivered') AS delivered
       FROM message_log
      WHERE to_char(created_at AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM') = $1 AND ($2::uuid IS NULL OR school_id = $2)`,
    [month, schoolId ?? null],
  )
  return { cost: Number(rows[0]!.cost), billed: Number(rows[0]!.billed), delivered: Number(rows[0]!.delivered) }
}

const row = (r: UsageReport, schoolId: string) => r.schools.find((s) => s.schoolId === schoolId)!
const auditOf = async (action: string) =>
  (
    await h.db.pool.query<{ actor_id: string; before: unknown; after: unknown }>(
      `SELECT actor_id::text, before, after FROM platform_audit WHERE action = $1 ORDER BY occurred_at, id`,
      [action],
    )
  ).rows

beforeAll(async () => {
  h = await createAuthHarness()
  p = await platformPeople(h)
  admin = await staffSignIn(h, h.a, 'N-001', ['admin'])
  big = (
    await loadSchool(
      h.appDb,
      h.platformDb,
      syntheticSchool({ key: 'usage-big', name: 'Usage Big School', students: 10, lifecycleState: 'setup' }),
    )
  ).schoolId
  // School A is a paying school (billing since 1 September); B's billing starts later this month; C is the demo school.
  await h.db.pool.query(
    `UPDATE schools SET plan = 'monthly', monthly_price_paise = 1000000, billing_starts_on = $2 WHERE id = $1`,
    [h.a.id, '2026-09-01'],
  )
  await h.db.pool.query(
    `UPDATE schools SET plan = 'monthly', monthly_price_paise = 1000000, billing_starts_on = $2 WHERE id = $1`,
    [h.b.id, '2026-10-20'],
  )
  await h.db.pool.query(`UPDATE schools SET is_demo = true WHERE id = $1`, [h.c.id])

  // September (IST) for A: the last second of the month counts, the first second of October doesn't.
  await logMessage(h.a.id, '2026-09-10T05:00:00.000Z', 'sms', 25, 30)
  await logMessage(h.a.id, '2026-09-30T18:29:59.000Z', 'whatsapp', 80, 96)
  // October (IST): A.
  await logMessage(h.a.id, '2026-09-30T18:30:00.000Z', 'sms', 25, 30)
  await logMessage(h.a.id, '2026-10-01T06:00:00.000Z', 'sms', 13, 16)
  await logMessage(h.a.id, '2026-10-01T06:00:01.000Z', 'sms', 25, 0) // a sign-in code: the platform's cost, never billed
  await logMessage(h.a.id, '2026-10-01T06:00:02.000Z', 'whatsapp', 80, 96)
  await logMessage(h.a.id, '2026-10-02T03:00:00.000Z', 'email', 1, 0)
  await logMessage(h.a.id, '2026-10-02T03:00:01.000Z', 'push', 0, 0)
  await logMessage(h.a.id, '2026-10-02T03:00:02.000Z', 'sms', 0, 0, 'suppressed_cap') // not sent: not counted
  await logMessage(h.a.id, '2026-10-02T03:00:03.000Z', 'sms', 0, 0, 'failed')
  // October: B and the big school.
  await logMessage(h.b.id, '2026-10-01T07:00:00.000Z', 'sms', 25, 30)
  await logMessage(big, '2026-10-02T02:00:00.000Z', 'whatsapp', 77, 92)
}, 120_000)

afterAll(async () => {
  await h?.close()
}, 30_000)

describe('who may reach it', () => {
  const calls = (b: Browser) => [
    b.get('/api/platform/usage'),
    b.get(`/api/platform/usage/schools/${h.a.id}`),
    b.post('/api/platform/usage/refresh', { month: '2026-10' }, idem()),
    b.request('PUT', '/api/platform/usage/costs', { month: '2026-10', category: 'aws', amountPaise: 1 }, idem()),
    b.post('/api/platform/usage/close', { month: '2026-09', confirm: '2026-09' }, idem()),
  ]

  it('nobody signed in, and a school admin, get 401 on every usage route, and nothing is written', async () => {
    const anonymous = new Browser(h.app)
    await anonymous.get('/api/platform/me')
    for (const browser of [anonymous, admin.browser]) {
      for (const reply of await Promise.all(calls(browser))) {
        expect(reply.status).toBe(401)
        expect(JSON.stringify(reply.body)).not.toContain('schools')
      }
    }
    const { rows } = await h.db.pool.query(
      `SELECT (SELECT count(*) FROM usage_daily)::int AS daily, (SELECT count(*) FROM platform_costs)::int AS costs,
              (SELECT count(*) FROM usage_months)::int AS closed`,
    )
    expect(rows[0]).toEqual({ daily: 0, costs: 0, closed: 0 })
  })

  it('the school API has no usage route at all', async () => {
    for (const path of ['/api/v1/usage', '/api/v1/platform/usage', '/api/v1/usage/schools']) {
      expect((await admin.browser.get(path)).status).toBe(404)
    }
  })

  it('app_user can’t read or write the usage tables, with or without a school, nor take the month lock', async () => {
    await withPlatform(h.platformDb, (tx) =>
      recordUsage(tx, { from: '2026-10-01', to: '2026-10-02', now: h.runtime.clock.now() }),
    )
    const statements = [
      sql`SELECT * FROM usage_daily`,
      sql`SELECT * FROM platform_costs`,
      sql`SELECT * FROM usage_months`,
      sql`INSERT INTO usage_daily (school_id, day, computed_at) VALUES (${h.a.id}, '2026-10-01', now())`,
      sql`UPDATE usage_daily SET sms_cost_paise = 0`,
      sql`DELETE FROM usage_daily`,
      sql`INSERT INTO platform_costs (month, category, amount_paise, updated_by, updated_at)
          VALUES ('2026-10-01', 'aws', 1, ${p.ownerId}, now())`,
      sql`UPDATE platform_costs SET amount_paise = 0`,
      sql`INSERT INTO usage_months (month, closed_at, closed_by) VALUES ('2026-08-01', now(), ${p.ownerId})`,
      sql`SELECT usage_month_lock('2026-10-01')`,
      sql`SELECT usage_month_assert_open('2026-10-01')`,
    ]
    for (const statement of statements) {
      const inSchool = await withSchool(h.appDb, h.a.id, ({ tx }) => tx.execute(statement)).catch((e: unknown) => e)
      expect(pgCode(inSchool)).toBe('42501')
      const noSchool = await h.appDb.execute(statement).catch((e: unknown) => e)
      expect(pgCode(noSchool)).toBe('42501')
    }
    // platform_app itself can't delete a day, a cost or a close.
    for (const statement of [
      sql`DELETE FROM usage_daily`,
      sql`DELETE FROM platform_costs`,
      sql`DELETE FROM usage_months`,
    ]) {
      const error = await withPlatform(h.platformDb, (tx) => tx.execute(statement)).catch((e: unknown) => e)
      expect(pgCode(error)).toBe('42501')
    }
  })

  it('support reads the report and may record usage again, but can’t enter a cost or close a month', async () => {
    expect((await report(p.support)).status).toBe(200)
    expect((await refresh(p.support, '2026-10')).status).toBe(200)
    expect((await p.support.get(`/api/platform/usage/schools/${h.a.id}`)).status).toBe(200)
    const cost = await setCost(p.support, { month: '2026-10', category: 'aws', amountPaise: 900_000 })
    expect(cost.status).toBe(403)
    expect((await close(p.support, '2026-09')).status).toBe(403)
    const { rows } = await h.db.pool.query('SELECT count(*)::int AS n FROM platform_costs')
    expect(rows[0].n).toBe(0)
    expect(await auditOf('usage.cost_changed')).toEqual([])
  })
})

describe('the month’s figures', () => {
  it('equal message_log’s sums for the IST month, per school and in total', async () => {
    const r = await refresh(p.owner, '2026-10')
    expect(r.status, JSON.stringify(r.body)).toBe(200)
    const october = r.body
    expect(october).toMatchObject({ month: '2026-10', status: 'open', reconciled: true, recordedThrough: '2026-10-02' })

    const all = await logSums('2026-10')
    expect(all).toEqual({ cost: 25 + 13 + 25 + 80 + 1 + 25 + 77, billed: 30 + 16 + 96 + 30 + 92, delivered: 8 })
    expect(october.totals.messagingCostPaise).toBe(all.cost)
    expect(october.totals.messagingBilledPaise).toBe(all.billed)
    expect(october.totals.messages).toBe(all.delivered)

    for (const id of [h.a.id, h.b.id, big]) {
      const sums = await logSums('2026-10', id)
      expect(row(october, id)).toMatchObject({
        messagingCostPaise: sums.cost,
        messagingBilledPaise: sums.billed,
        messages: sums.delivered,
        messageLog: { costPaise: sums.cost, billedPaise: sums.billed },
        reconciled: true,
      })
    }
    // By channel: a suppressed or failed message is not counted, a sign-in code costs but is never billed.
    expect(row(october, h.a.id).channels).toEqual({
      sms: { messages: 3, costPaise: 63, billedPaise: 46 },
      whatsapp: { messages: 1, costPaise: 80, billedPaise: 96 },
      email: { messages: 1, costPaise: 1, billedPaise: 0 },
      push: { messages: 1, costPaise: 0, billedPaise: 0 },
    })
  })

  it('a message belongs to the IST month it was sent in: 23:59:59 on the 30th is September, midnight is October', async () => {
    const september = (await refresh(p.owner, '2026-09')).body
    expect(row(september, h.a.id)).toMatchObject({ messages: 2, messagingCostPaise: 105, messagingBilledPaise: 126 })
    expect(row(september, h.a.id).channels.whatsapp).toEqual({ messages: 1, costPaise: 80, billedPaise: 96 })
    expect(september.totals.messagingCostPaise).toBe((await logSums('2026-09')).cost)
    const detail = await p.owner.get<UsageSchoolDetail>(`/api/platform/usage/schools/${h.a.id}?month=2026-09`)
    expect(detail.body.days.map((d) => [d.day, d.messagingCostPaise])).toEqual([
      ['2026-09-10', 25],
      ['2026-09-30', 80],
    ])
    const october = await p.owner.get<UsageSchoolDetail>(`/api/platform/usage/schools/${h.a.id}?month=2026-10`)
    expect(october.body.days.map((d) => [d.day, d.messagingCostPaise, d.messagingBilledPaise])).toEqual([
      ['2026-10-01', 25 + 13 + 25 + 80, 30 + 16 + 96],
      ['2026-10-02', 1, 0],
    ])
    expect(october.body).toMatchObject({ reconciled: true, messageLog: { costPaise: 144, billedPaise: 142 } })
  })

  it('the platform totals are the sums of the school rows', async () => {
    const r = (await report(p.owner, '2026-10')).body
    const add = (pick: (s: UsageReport['schools'][number]) => number) => r.schools.reduce((n, s) => n + pick(s), 0)
    expect(r.schools.map((s) => s.name)).toEqual([
      'Auth School A',
      'Auth School B',
      'Auth School C',
      'Usage Big School',
    ])
    for (const key of [
      'revenuePaise',
      'subscriptionPaise',
      'messagingRevenuePaise',
      'messagingCostPaise',
      'messagingBilledPaise',
      'infraSharePaise',
      'costPaise',
      'marginPaise',
      'messages',
    ] as const) {
      expect(r.totals[key], key).toBe(add((s) => s[key]))
    }
    expect(r.totals.marginPaise).toBe(r.totals.revenuePaise - r.totals.costPaise)
    expect(r.totals.schools).toBe(4)
    expect(r.totals.students).toBe(4 + 4 + 4 + 10)
  })

  it('counts subscription revenue only where billing has started: not the demo school, not before the billing date', async () => {
    const r = (await report(p.owner, '2026-10')).body
    expect(r.schools.map((s) => [s.name, s.billing, s.subscriptionPaise])).toEqual([
      ['Auth School A', 'billed', 1_000_000],
      ['Auth School B', 'not_started', 0],
      ['Auth School C', 'demo', 0],
      ['Usage Big School', 'not_started', 0],
    ])
    expect(row(r, h.a.id)).toMatchObject({
      revenuePaise: 1_000_000 + 142,
      facts: { day: '2026-10-02', students: 4, billable: true },
    })
    // B sent a billed SMS, but B isn't being billed yet: the amount shows as billed messaging and earns nothing.
    expect(row(r, h.b.id)).toMatchObject({
      messagingBilledPaise: 30,
      messagingRevenuePaise: 0,
      revenuePaise: 0,
      band: 'not_billed',
    })
    // September has no recorded facts (nothing ran then), so the report says so instead of inventing revenue.
    const september = (await report(p.owner, '2026-09')).body
    expect(row(september, h.a.id)).toMatchObject({ billing: 'no_facts', subscriptionPaise: 0, facts: null })
  })

  it('records who was active and what is stored, as counts only', async () => {
    const docStudent = await h.db.pool.query<{ id: string }>('SELECT id FROM students WHERE school_id = $1 LIMIT 1', [
      h.a.id,
    ])
    await h.db.pool.query(
      `INSERT INTO student_documents (id, school_id, student_id, doc_type, file_name, file_key, content_type, size_bytes, uploaded_at)
       VALUES ($1, $2, $3, 'Usage test paper', 'paper.pdf', 'schools/x/paper.pdf', 'application/pdf', 204800, now())`,
      [uuidv7(), h.a.id, docStudent.rows[0]!.id],
    )
    // Ground truth: the uploaded documents on file (the synthetic schools have no other kind of file).
    const stored = async (schoolId: string) => {
      const { rows } = await h.db.pool.query<{ bytes: string; n: number }>(
        `SELECT coalesce(sum(bytes), 0) AS bytes, count(*)::int AS n FROM (
           SELECT size_bytes AS bytes FROM student_documents WHERE school_id = $1 AND file_key IS NOT NULL
           UNION ALL SELECT size_bytes FROM staff_documents WHERE school_id = $1 AND file_key IS NOT NULL) f`,
        [schoolId],
      )
      return { storageBytes: Number(rows[0]!.bytes), storageFiles: rows[0]!.n }
    }
    const r = (await refresh(p.owner, '2026-10')).body
    const a = await stored(h.a.id)
    const b = await stored(h.b.id)
    expect(a.storageBytes - b.storageBytes).toBe(204_800)
    expect(a.storageFiles - b.storageFiles).toBe(1)
    // The admin signed in today at school A; nobody has at B.
    expect(row(r, h.a.id)).toMatchObject({ activeUsers: 1, facts: a })
    expect(row(r, h.b.id)).toMatchObject({ activeUsers: 0, facts: b })
    expect(r.totals.storageBytes).toBe(r.schools.reduce((n, s) => n + (s.facts?.storageBytes ?? 0), 0))
    // Nothing personal leaves: no names of people, phones, emails or user ids anywhere in the report.
    const text = JSON.stringify(r)
    expect(text).not.toContain(admin.userId)
    expect(text).not.toContain(admin.email)
    expect(text).not.toMatch(/••••|recipient|phone/i)
  })

  it('says when message_log has moved on, and matches it again once recorded', async () => {
    await logMessage(h.b.id, '2026-10-02T04:00:00.000Z', 'sms', 25, 30)
    const stale = (await report(p.owner, '2026-10')).body
    expect(stale.reconciled).toBe(false)
    expect(row(stale, h.b.id)).toMatchObject({
      reconciled: false,
      messagingCostPaise: 25,
      messageLog: { costPaise: 50, billedPaise: 60 },
    })
    expect(row(stale, h.a.id).reconciled).toBe(true)
    const fresh = (await refresh(p.owner, '2026-10')).body
    expect(fresh.reconciled).toBe(true)
    expect(row(fresh, h.b.id)).toMatchObject({ messagingCostPaise: 50, messagingBilledPaise: 60 })
    // Recording again with nothing new changes nothing.
    const again = (await refresh(p.owner, '2026-10')).body
    expect(again.totals).toEqual(fresh.totals)
  })

  it('refuses a month that hasn’t started, a malformed month and an unknown school', async () => {
    expect((await report(p.owner, '2026-11')).status).toBe(400)
    expect((await report(p.owner, '2026-13')).status).toBe(400)
    expect((await report(p.owner, 'october')).status).toBe(400)
    expect((await refresh(p.owner, '2026-11')).status).toBe(400)
    expect((await p.owner.get(`/api/platform/usage/schools/${uuidv7()}`)).status).toBe(404)
    expect((await p.owner.get('/api/platform/usage/schools/not-a-uuid')).status).toBe(400)
  })
})

describe('the platform’s costs', () => {
  it('only the owner enters them; each change is audited with before and after; the margin moves with them', async () => {
    const before = (await report(p.owner, '2026-10')).body
    expect(before.costs.map((c) => [c.category, c.source, c.amountPaise])).toEqual([
      ['aws', 'none', 0],
      ['other', 'none', 0],
    ])
    expect(before.infraTotalPaise).toBe(0)

    const first = await setCost(p.owner, {
      month: '2026-10',
      category: 'aws',
      amountPaise: 1_100_000,
      note: 'October AWS invoice',
    })
    expect(first.status, JSON.stringify(first.body)).toBe(200)
    expect(first.body.costs[0]).toMatchObject({
      category: 'aws',
      source: 'entered',
      amountPaise: 1_100_000,
      enteredFor: '2026-10',
      note: 'October AWS invoice',
      updatedBy: 'Platform Owner',
    })
    // ₹11,000 across 22 students: ₹500 a student.
    expect(first.body.schools.map((s) => s.infraSharePaise)).toEqual([200_000, 200_000, 200_000, 500_000])
    expect(first.body.totals.infraSharePaise).toBe(1_100_000)
    expect(first.body.infraUnallocatedPaise).toBe(0)
    expect(first.body.allocationBasis).toBe('students')
    expect(first.body.totals.marginPaise).toBe(before.totals.marginPaise - 1_100_000)
    // School A: ₹10,000 + ₹1.42 billed − ₹1.44 messages − ₹2,000 infrastructure.
    expect(row(first.body, h.a.id)).toMatchObject({
      revenuePaise: 1_000_142,
      costPaise: 200_144,
      marginPaise: 799_998,
      marginBp: 7999,
      band: 'below_target',
    })
    expect(row(first.body, h.c.id)).toMatchObject({
      revenuePaise: 0,
      marginPaise: -200_000,
      marginBp: null,
      band: 'not_billed',
    })

    const second = await setCost(p.owner, { month: '2026-10', category: 'aws', amountPaise: 1_100_001 })
    expect(second.body.totals.infraSharePaise).toBe(1_100_001)
    expect(second.body.schools.reduce((n, s) => n + s.infraSharePaise, 0)).toBe(1_100_001)
    // The same amount again is not a change.
    await setCost(p.owner, { month: '2026-10', category: 'aws', amountPaise: 1_100_001 })
    await setCost(p.owner, { month: '2026-10', category: 'other', amountPaise: 30_000 })

    expect(await auditOf('usage.cost_changed')).toEqual([
      {
        actor_id: p.ownerId,
        before: null,
        after: { month: '2026-10', category: 'aws', amountPaise: 1_100_000, note: 'October AWS invoice' },
      },
      {
        actor_id: p.ownerId,
        before: { month: '2026-10', category: 'aws', amountPaise: 1_100_000, note: 'October AWS invoice' },
        after: { month: '2026-10', category: 'aws', amountPaise: 1_100_001, note: null },
      },
      {
        actor_id: p.ownerId,
        before: null,
        after: { month: '2026-10', category: 'other', amountPaise: 30_000, note: null },
      },
    ])
    expect((await report(p.owner, '2026-10')).body.infraTotalPaise).toBe(1_130_001)
  })

  it('refuses amounts that aren’t whole paise in range, unknown categories and months that haven’t started', async () => {
    for (const body of [
      { month: '2026-10', category: 'aws', amountPaise: -1 },
      { month: '2026-10', category: 'aws', amountPaise: 10.5 },
      { month: '2026-10', category: 'aws', amountPaise: 1_000_000_001 },
      { month: '2026-10', category: 'aws', amountPaise: '1000' },
      { month: '2026-10', category: 'salaries', amountPaise: 100 },
      { month: '2026-11', category: 'aws', amountPaise: 100 },
      { month: '2024-09', category: 'aws', amountPaise: 100 }, // more than 24 months back: a mistyped year
      { month: '2026-10', category: 'aws', amountPaise: 100, schoolId: h.a.id },
    ]) {
      expect((await setCost(p.owner, body)).status, JSON.stringify(body)).toBe(400)
    }
    expect((await report(p.owner, '2026-10')).body.infraTotalPaise).toBe(1_130_001)
  })

  it('a month with nothing entered uses the latest earlier month’s amount, and says so', async () => {
    await setCost(p.owner, { month: '2026-08', category: 'aws', amountPaise: 900_000, note: 'August AWS invoice' })
    const september = (await report(p.owner, '2026-09')).body
    expect(september.costs).toMatchObject([
      { category: 'aws', source: 'carried', amountPaise: 900_000, enteredFor: '2026-08' },
      { category: 'other', source: 'none', amountPaise: 0 },
    ])
    // October keeps its own entry; August's doesn't reach back to July.
    expect((await report(p.owner, '2026-10')).body.costs[0]).toMatchObject({
      source: 'entered',
      amountPaise: 1_100_001,
    })
    expect((await report(p.owner, '2026-07')).body.costs[0]).toMatchObject({ source: 'none', amountPaise: 0 })
    expect((await report(p.owner, '2026-10')).body.months).toEqual(['2026-10', '2026-09', '2026-08'])
  })
})

describe('the daily job', () => {
  it('records today’s facts and leaves an earlier day’s facts as they were', async () => {
    const log = h.runtime.deps.log
    // A run that starts late, at 01:00 IST on the 3rd, still records the day that has just ended.
    const clock = fixedClock('2026-10-02T19:30:00.000Z')
    expect(usageJobInstant(new Date('2026-10-02T18:25:00.000Z')).toISOString()).toBe('2026-10-02T18:25:00.000Z')
    expect(usageJobInstant(clock.now()).toISOString()).toBe('2026-10-02T18:29:59.000Z')
    expect(usageJobInstant(new Date('2026-10-03T00:30:00.000Z')).toISOString()).toBe('2026-10-03T00:30:00.000Z')
    expect(await runUsageJob({ platformDb: undefined, clock, log })).toEqual({ skipped: 1 })
    await runUsageJob({ platformDb: h.platformDb, clock, log })
    const facts = async () =>
      (
        await h.db.pool.query<{ day: string; students: number | null; snapshot_at: Date | null }>(
          `SELECT day::text, students, snapshot_at FROM usage_daily WHERE school_id = $1 AND day >= '2026-10-01' ORDER BY day`,
          [big],
        )
      ).rows
    const second = await facts()
    expect(second.map((r) => [r.day, r.students])).toEqual([['2026-10-02', 10]])

    // The next night two students have left: 3 October records 8, and 2 October still says 10.
    await h.db.pool.query(
      `UPDATE students SET status = 'withdrawn' WHERE id IN (SELECT id FROM students WHERE school_id = $1 ORDER BY id LIMIT 2)`,
      [big],
    )
    await runUsageJob({ platformDb: h.platformDb, clock: fixedClock('2026-10-03T18:25:00.000Z'), log })
    const third = await facts()
    expect(third.map((r) => [r.day, r.students])).toEqual([
      ['2026-10-02', 10],
      ['2026-10-03', 8],
    ])
    expect(third[0]!.snapshot_at).toEqual(second[0]!.snapshot_at)
    await h.db.pool.query(`UPDATE students SET status = 'active' WHERE school_id = $1`, [big])
    // The harness clock is still 2 October: put the day's row back for the tests that follow.
    await h.db.pool.query(`DELETE FROM usage_daily WHERE day = '2026-10-03'`)
  })

  it('an offboarded school gets no more facts', async () => {
    const gone = (
      await loadSchool(
        h.appDb,
        h.platformDb,
        syntheticSchool({ key: 'usage-gone', name: 'Usage Gone School', students: 2, lifecycleState: 'setup' }),
      )
    ).schoolId
    await h.db.pool.query(`UPDATE schools SET lifecycle_state = 'offboarded' WHERE id = $1`, [gone])
    await refresh(p.owner, '2026-10')
    const { rows } = await h.db.pool.query('SELECT count(*)::int AS n FROM usage_daily WHERE school_id = $1', [gone])
    expect(rows[0].n).toBe(0)
  })
})

describe('closing a month', () => {
  it('needs the owner, a month that has ended, the month typed again and an AWS cost', async () => {
    expect((await close(p.owner, '2026-10')).status).toBe(409) // October hasn't ended
    expect((await close(p.owner, '2026-09', '2026-08')).status).toBe(400)
    expect((await close(p.owner, '2026-07')).status).toBe(409) // nothing was ever entered for July or before
    expect((await report(p.owner, '2026-10')).body).toMatchObject({
      monthEnded: false,
      closeBlockers: ['The month has not ended yet.'],
    })
    expect((await report(p.owner, '2026-07')).body.closeBlockers).toEqual(['Enter the AWS bill for the month first.'])
    const september = (await report(p.owner, '2026-09')).body
    expect(september).toMatchObject({ status: 'open', monthEnded: true, closeBlockers: [] })
    // What closing would fix for good: the carried AWS amount, the cost never entered, the school with no facts.
    expect(september.closeWarnings).toHaveLength(3)
    expect(september.closeWarnings[0]).toContain(
      'AWS bill: nothing was entered for this month. The ₹9,000.00 carried forward from 2026-08',
    )
    expect(september.closeWarnings[1]).toContain('Other running costs: never entered')
    // School A's billing began on 1 September, but nothing recorded its facts in September.
    expect(september.closeWarnings[2]).toContain('Billing has started for Auth School A, but')
    // Without accepting them, nothing is closed.
    const refused = await close(p.owner, '2026-09')
    expect(refused.status).toBe(409)
    expect(refused.body.error?.details?.warnings).toHaveLength(3)
    const { rows } = await h.db.pool.query('SELECT count(*)::int AS n FROM usage_months')
    expect(rows[0].n).toBe(0)
  })

  it('freezes the month: a last rebuild from message_log, the carried cost fixed, then nothing changes it again', async () => {
    // A September message nobody has recorded yet: the close picks it up.
    await logMessage(h.a.id, '2026-09-20T05:00:00.000Z', 'sms', 25, 30)
    // Accepting a list that is not the one the server finds (here: the September message above changed nothing, but a
    // stale or made-up list must not pass) is refused with the current list.
    const current = (await report(p.owner, '2026-09')).body.closeWarnings
    const stale = await close(p.owner, '2026-09', '2026-09', [...current.slice(0, 2), 'something else'])
    expect(stale.status).toBe(409)
    expect(stale.body.error?.details?.warnings).toEqual(current)
    const closed = await close(p.owner, '2026-09', '2026-09', current)
    expect(closed.status, JSON.stringify(closed.body)).toBe(200)
    expect(closed.body).toMatchObject({
      status: 'closed',
      closedBy: 'Platform Owner',
      reconciled: true,
      closeBlockers: [],
      closeWarnings: [],
    })
    // Every category now has September's own row: the carried AWS amount, and ₹0 for the one never entered.
    expect(closed.body.costs[1]).toMatchObject({
      category: 'other',
      source: 'entered',
      amountPaise: 0,
      note: 'Never entered: fixed at ₹0 when the month was closed',
    })
    expect(closed.body.loggedAfterClose).toEqual({ schools: 0, messages: 0, costPaise: 0, billedPaise: 0 })
    expect(row(closed.body, h.a.id)).toMatchObject({ messages: 3, messagingCostPaise: 130, messagingBilledPaise: 156 })
    expect(closed.body.costs[0]).toMatchObject({ source: 'carried', amountPaise: 900_000, enteredFor: '2026-08' })
    expect(await auditOf('usage.month_closed')).toEqual([
      {
        actor_id: p.ownerId,
        before: null,
        after: {
          month: '2026-09',
          schools: 1,
          revenuePaise: 0,
          costPaise: 900_130,
          marginPaise: -900_130,
          infraPaise: 900_000,
          schoolsWithoutFacts: 1,
          acceptedWarnings: 3,
        },
      },
    ])
    const frozen = closed.body.totals

    // Closing again is a no-op; later writes are refused or change nothing.
    expect((await close(p.owner, '2026-09')).status).toBe(200)
    expect(await auditOf('usage.month_closed')).toHaveLength(1)
    expect((await refresh(p.owner, '2026-09')).status).toBe(409)
    expect((await refresh(p.support, '2026-09')).status).toBe(409)
    expect((await setCost(p.owner, { month: '2026-09', category: 'aws', amountPaise: 1 })).status).toBe(409)
    // The earlier month the amount was carried from can still be corrected; September keeps what it closed with.
    await setCost(p.owner, { month: '2026-08', category: 'aws', amountPaise: 950_000 })
    // ... and a cost first entered for an earlier month afterwards doesn't reach into the closed one either.
    expect((await setCost(p.owner, { month: '2026-08', category: 'other', amountPaise: 50_000 })).status).toBe(200)
    // A late message_log row for a school the month was closed without doesn't add it to the closed report.
    await logMessage(h.b.id, '2026-09-26T05:00:00.000Z', 'sms', 25, 30)
    // A late message_log row for September, and the nightly job: the closed month keeps its figures and says the log
    // has moved on.
    await logMessage(h.a.id, '2026-09-25T05:00:00.000Z', 'sms', 25, 30)
    await runUsageJob({
      platformDb: h.platformDb,
      clock: fixedClock('2026-10-02T18:25:00.000Z'),
      log: h.runtime.deps.log,
    })
    const after = (await report(p.owner, '2026-09')).body
    expect(after.totals).toEqual(frozen)
    expect(after.schools.map((s) => s.name)).toEqual(['Auth School A'])
    // ... but it is not hidden: the page says what was logged outside the closed figures.
    expect(after.loggedAfterClose).toEqual({ schools: 1, messages: 1, costPaise: 25, billedPaise: 30 })
    expect(after.infraTotalPaise).toBe(900_000)
    expect(after.costs.map((c) => [c.category, c.source, c.amountPaise])).toEqual([
      ['aws', 'carried', 900_000],
      ['other', 'entered', 0],
    ])
    expect(after.reconciled).toBe(false)
    expect(after.status).toBe('closed')
  })

  it('the database itself refuses any write to a closed month, whoever asks', async () => {
    const asPlatform = (statement: ReturnType<typeof sql>) =>
      withPlatform(h.platformDb, (tx) => tx.execute(statement)).catch((e: unknown) => e)
    for (const statement of [
      sql`UPDATE usage_daily SET sms_cost_paise = 0 WHERE day = '2026-09-10'`,
      sql`INSERT INTO usage_daily (school_id, day, computed_at) VALUES (${h.b.id}, '2026-09-11', now())`,
      sql`UPDATE usage_daily SET day = '2026-09-12' WHERE day = '2026-10-01' AND school_id = ${h.b.id}`,
      sql`UPDATE platform_costs SET amount_paise = 1 WHERE month = '2026-09-01'`,
      sql`INSERT INTO platform_costs (month, category, amount_paise, updated_by, updated_at)
          VALUES ('2026-09-01', 'other', 1, ${p.ownerId}, now())`,
    ]) {
      expect(pgCode(await asPlatform(statement))).toBe('UM001')
    }
    // Even the owner of the tables (the superuser here) can't change or reopen it.
    const asAdmin = (text: string) => h.db.pool.query(text).catch((e: unknown) => e)
    expect(pgCode(await asAdmin(`UPDATE usage_daily SET sms_cost_paise = 0 WHERE day = '2026-09-10'`))).toBe('UM001')
    expect(pgCode(await asAdmin(`DELETE FROM usage_daily WHERE day = '2026-09-10'`))).toBe('UM001')
    expect(pgCode(await asAdmin(`DELETE FROM usage_months`))).toBe('23001')
    expect(pgCode(await asAdmin(`UPDATE usage_months SET month = '2026-01-01'`))).toBe('23001')
    // Prompt 32: invoices reference the closed month, so Postgres refuses this TRUNCATE before the trigger can.
    expect(['23001', '0A000']).toContain(pgCode(await asAdmin(`TRUNCATE usage_months`)))
    expect(pgCode(await asAdmin(`TRUNCATE usage_daily`))).toBe('23001')
    // October is still open.
    expect((await refresh(p.owner, '2026-10')).status).toBe(200)
  })
})
