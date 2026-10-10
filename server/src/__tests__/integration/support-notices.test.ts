// The public status page and maintenance notices (Prompt 33, BILL-6), end to end. The public endpoint must say only
// what the owner wrote for every school; a notice for some schools must reach those schools and nobody else; only the
// owner writes; and the database holds the same lines whatever the API does.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { PlatformNoticeDto, PlatformNoticeList, PublicNotice, PublicStatus, SchoolNotices } from '@shared/support'
import { Browser, createAuthHarness, type Harness } from './auth-harness'
import { pgCode } from './leak/leak-checks'
import { idem, platformPeople, staffSignIn, type PlatformPeople } from './platform-harness'

let h: Harness
let p: PlatformPeople
let adminA: Browser
let adminB: Browser

const NOTICES = '/api/platform/support/notices'
const MIN = 60_000
const HOUR = 60 * MIN

type Refusal = { error: { code: string; message: string } }

beforeAll(async () => {
  h = await createAuthHarness()
  p = await platformPeople(h)
  adminA = (await staffSignIn(h, h.a, 'N-001', ['admin'])).browser
  adminB = (await staffSignIn(h, h.b, 'N-001', ['admin'])).browser
}, 180_000)

afterAll(async () => {
  await h?.close()
}, 30_000)

// A new rate-limit window (and a new minute) for every test: the public endpoint allows 60 calls a minute per address,
// and every call in these tests comes from the same one.
beforeEach(() => {
  const now = h.runtime.clock.now().getTime()
  h.runtime.clock.set(new Date(Math.floor(now / MIN) * MIN + MIN + 5_000))
})

const at = (offsetMs: number) => new Date(h.runtime.clock.now().getTime() + offsetMs).toISOString()

const post = (who: Browser, body: Record<string, unknown>) =>
  who.post<PlatformNoticeDto & Refusal>(NOTICES, body, idem())
const update = (who: Browser, id: string, status: string, body = 'An update for everyone.') =>
  who.post<PlatformNoticeDto & Refusal>(`${NOTICES}/${id}/updates`, { status, body }, idem())

async function incident(overrides: Record<string, unknown> = {}) {
  const r = await post(p.owner, {
    kind: 'incident',
    title: 'Sign-in is slow',
    body: 'We are looking into slow sign-ins.',
    impact: 'degraded',
    audience: 'all',
    ...overrides,
  })
  expect(r.status, JSON.stringify(r.body)).toBe(201)
  return r.body
}

async function maintenance(startsIn: number, lasts: number, overrides: Record<string, unknown> = {}) {
  const r = await post(p.owner, {
    kind: 'maintenance',
    title: 'Database upgrade',
    body: 'The app may be unavailable for a few minutes.',
    startsAt: at(startsIn),
    endsAt: at(startsIn + lasts),
    audience: 'all',
    ...overrides,
  })
  expect(r.status, JSON.stringify(r.body)).toBe(201)
  return r.body
}

/** The public page, as someone with no cookie at all. */
async function publicPage() {
  const res = await h.app.request('/api/status')
  return { res, body: (await res.json()) as PublicStatus & Refusal }
}

const banners = async (who: Browser) => (await who.get<SchoolNotices>('/api/v1/notices')).body.notices.map((n) => n.id)

/** Finishes everything still open, so each test starts from "all systems operational". */
async function finishAll() {
  const list = await p.owner.get<PlatformNoticeList>(NOTICES)
  for (const n of list.body.notices) {
    if (['resolved', 'completed', 'cancelled'].includes(n.status)) continue
    const r = await update(p.owner, n.id, n.kind === 'incident' ? 'resolved' : 'cancelled', 'Closed.')
    expect(r.status, JSON.stringify(r.body)).toBe(200)
  }
}

/** One statement as app_user, with app.school_id set (or not), rolled back. */
async function asApp<T extends Record<string, unknown>>(
  schoolId: string | null,
  statement: string,
  values: unknown[] = [],
) {
  const client = await h.db.appPool.connect()
  try {
    await client.query('BEGIN')
    if (schoolId) await client.query(`SELECT set_config('app.school_id', $1, true)`, [schoolId])
    const result = await client.query<T>(statement, values).catch((e: unknown) => e)
    await client.query('ROLLBACK')
    return result as { rows: T[]; rowCount: number }
  } finally {
    client.release()
  }
}

describe('the public status endpoint', { timeout: 120_000 }, () => {
  it('needs no sign-in, is cacheable, and says exactly what a notice for everyone says: nothing else', async () => {
    await finishAll()
    const quiet = await publicPage()
    expect(quiet.res.status).toBe(200)
    expect(quiet.res.headers.get('cache-control')).toBe('public, max-age=30')
    expect(quiet.res.headers.get('set-cookie')).toBeNull()
    expect(quiet.body.overall).toBe('operational')
    expect(quiet.body.current).toEqual([])

    const open = await incident()
    const forA = await incident({
      title: 'Fee receipts delayed for one school',
      body: 'Receipts are delayed.',
      audience: 'schools',
      schoolIds: [h.a.id],
    })
    const { res, body } = await publicPage()
    expect(res.status).toBe(200)
    expect(Object.keys(body).sort()).toEqual(['current', 'history', 'overall', 'upcoming', 'updatedAt'])
    expect(body.overall).toBe('degraded')
    expect(body.current.map((n) => n.id)).toEqual([open.id])
    const notice = body.current[0]!
    expect(Object.keys(notice).sort()).toEqual(
      ['endsAt', 'id', 'impact', 'kind', 'startsAt', 'status', 'title', 'updates'].sort(),
    )
    expect(Object.keys(notice.updates[0]!).sort()).toEqual(['at', 'body', 'status'])
    expect(notice).toMatchObject({ kind: 'incident', status: 'investigating', impact: 'degraded', endsAt: null })
    expect(notice.updates).toEqual([
      { status: 'investigating', body: 'We are looking into slow sign-ins.', at: expect.any(String) },
    ])

    // Nothing about any school, any person or the build; and the notice for one school is nowhere on it.
    const text = JSON.stringify(body)
    for (const school of [h.a, h.b, h.c]) {
      expect(text.includes(school.id), 'a school id').toBe(false)
      expect(text.includes(school.name), 'a school name').toBe(false)
      expect(text.includes(school.subdomain), 'a subdomain').toBe(false)
    }
    for (const word of [
      'Platform Owner',
      'owner@schoolos.test',
      p.ownerId,
      'release',
      'audience',
      'createdBy',
      forA.id,
    ]) {
      expect(text.includes(word), word).toBe(false)
    }
    expect(text).not.toContain('Fee receipts delayed')

    // An outage outranks a degradation; resolving both brings the page back.
    const down = await incident({ title: 'The app is not loading', impact: 'outage' })
    expect((await publicPage()).body.overall).toBe('outage')
    for (const n of [open, down, forA]) expect((await update(p.owner, n.id, 'resolved', 'Fixed.')).status).toBe(200)
    const after = await publicPage()
    expect(after.body.overall).toBe('operational')
    expect(after.body.current).toEqual([])
    const resolved = after.body.history.find((n) => n.id === open.id)!
    expect(resolved).toMatchObject({ status: 'resolved', endsAt: h.runtime.clock.now().toISOString() })
    expect(resolved.updates.map((u) => u.status)).toEqual(['resolved', 'investigating'])
    expect(after.body.history.some((n) => n.id === forA.id)).toBe(false)
  })

  it('history is the last 30 days only', async () => {
    const insert = async (title: string, daysAgo: number) => {
      const when = at(-daysAgo * 24 * HOUR)
      const { rows } = await h.db.pool.query<{ id: string }>(
        `INSERT INTO platform_notices (id, kind, title, status, impact, audience, starts_at, ends_at, created_by, created_at)
         VALUES (gen_random_uuid(), 'incident', $1, 'resolved', 'degraded', 'all', $2::timestamptz, $2::timestamptz, $3,
                 $2::timestamptz) RETURNING id`,
        [title, when, p.ownerId],
      )
      await h.db.pool.query(
        `INSERT INTO platform_notice_updates (id, notice_id, status, body, created_by, created_at)
         VALUES (gen_random_uuid(), $1, 'resolved', 'Fixed.', $2, $3::timestamptz)`,
        [rows[0]!.id, p.ownerId, when],
      )
      return rows[0]!.id
    }
    const recent = await insert('Recent trouble', 29)
    const old = await insert('Old trouble', 31)
    const ids = (await publicPage()).body.history.map((n) => n.id)
    expect(ids).toContain(recent)
    expect(ids).not.toContain(old)
  })

  it('is rate-limited per address: the 61st call in a minute gets 429 and a Retry-After', async () => {
    h.runtime.clock.set(new Date(Math.floor(h.runtime.clock.now().getTime() / MIN) * MIN + MIN + 20_000))
    for (let i = 0; i < 60; i++) expect((await h.app.request('/api/status')).status, `call ${i + 1}`).toBe(200)
    const refused = await h.app.request('/api/status')
    expect(refused.status).toBe(429)
    expect(refused.headers.get('retry-after')).toBe('40')
    expect(await refused.json()).toMatchObject({ error: { code: 'rate_limited' } })
  })
})

describe('planned maintenance: the status page and the banner in the app', { timeout: 120_000 }, () => {
  it('shows ahead on the status page, as a banner from 48 hours before, while in progress, and not once done', async () => {
    await finishAll()
    const far = await maintenance(72 * HOUR, 2 * HOUR, { title: 'Storage move' })
    expect(far).toMatchObject({ kind: 'maintenance', status: 'scheduled', impact: null, audience: 'all' })
    const soon = await maintenance(30 * MIN, HOUR)

    let page = (await publicPage()).body
    expect(page.overall).toBe('operational')
    expect(page.upcoming.map((n) => n.id).sort()).toEqual([far.id, soon.id].sort())
    expect(page.current).toEqual([])
    // Three days out: not a banner yet. Inside 48 hours: a banner, in every school.
    expect(await banners(adminA)).toEqual([soon.id])
    expect(await banners(adminB)).toEqual([soon.id])

    h.runtime.clock.advance(31 * MIN)
    expect((await update(p.owner, soon.id, 'in_progress', 'Maintenance has started.')).status).toBe(200)
    page = (await publicPage()).body
    expect(page.overall).toBe('maintenance')
    expect(page.current.map((n) => n.id)).toEqual([soon.id])
    expect(page.upcoming.map((n) => n.id)).toEqual([far.id])
    expect(await banners(adminA)).toEqual([soon.id])

    // Finished early: the window ends now, the banner goes, the page is back to normal with it in the history.
    const done = await update(p.owner, soon.id, 'completed', 'All done.')
    expect(done.body).toMatchObject({ status: 'completed', endsAt: h.runtime.clock.now().toISOString() })
    page = (await publicPage()).body
    expect(page.overall).toBe('operational')
    expect(page.current).toEqual([])
    expect(page.history[0]).toMatchObject({ id: soon.id, status: 'completed' })
    expect(await banners(adminA)).toEqual([])

    // A window that starts at once is in progress from the start; a cancelled one disappears.
    const now = await maintenance(-5 * MIN, HOUR, { title: 'Urgent restart' })
    expect(now.status).toBe('in_progress')
    expect(await banners(adminB)).toEqual([now.id])
    expect((await update(p.owner, far.id, 'cancelled', 'Not needed.')).status).toBe(200)
    expect((await publicPage()).body.upcoming).toEqual([])
    await finishAll()
  })

  it('a notice for school A is a banner in A only: never in B, never on the status page', async () => {
    await finishAll()
    const forA = await maintenance(HOUR, HOUR, {
      title: 'Import for one school',
      audience: 'schools',
      schoolIds: [h.a.id],
    })
    expect(forA.schools).toEqual([{ id: h.a.id, name: h.a.name }])
    const a = await adminA.get<SchoolNotices>('/api/v1/notices')
    expect(a.status).toBe(200)
    expect(a.body.notices.map((n) => n.id)).toEqual([forA.id])
    // What a school receives is the public shape: not who else it is for, not who wrote it.
    expect(Object.keys(a.body.notices[0]!).sort()).toEqual(
      ['endsAt', 'id', 'impact', 'kind', 'startsAt', 'status', 'title', 'updates'].sort(),
    )
    expect(await banners(adminB)).toEqual([])
    const page = (await publicPage()).body
    expect(JSON.stringify(page)).not.toContain(forA.id)
    expect(page.upcoming).toEqual([])

    // An incident for both A and B reaches both, and still not the public page or school C.
    const both = await incident({ title: 'Reports are slow', audience: 'schools', schoolIds: [h.a.id, h.b.id] })
    expect((await banners(adminA)).sort()).toEqual([forA.id, both.id].sort())
    expect(await banners(adminB)).toEqual([both.id])
    expect((await publicPage()).body).toMatchObject({ overall: 'operational', current: [] })
    const adminC = (await staffSignIn(h, h.c, 'N-001', ['admin'])).browser
    expect(await banners(adminC)).toEqual([])
    await finishAll()
  })

  it('the banners need a session; the public page needs none', async () => {
    const nobody = new Browser(h.app, h.a.subdomain)
    expect((await nobody.get('/api/v1/notices')).status).toBe(401)
    expect((await h.app.request('/api/status')).status).toBe(200)
  })
})

describe('only the platform owner writes notices', { timeout: 120_000 }, () => {
  it('support reads but can’t post or update; a school session is nobody here; every write is audited', async () => {
    await finishAll()
    const body = {
      kind: 'incident',
      title: 'Messages delayed',
      body: 'Looking into it.',
      impact: 'degraded',
      audience: 'all',
    }
    const refused = await post(p.support, body)
    expect(refused.status).toBe(403)
    expect((await post(adminA, body)).status).toBe(401)
    expect((await adminA.get(NOTICES)).status).toBe(401)
    expect((await new Browser(h.app).get(NOTICES)).status).toBe(401)

    const made = await incident({ title: 'Messages delayed' })
    expect((await update(p.support, made.id, 'resolved')).status).toBe(403)
    expect((await update(adminA, made.id, 'resolved')).status).toBe(401)
    const list = await p.support.get<PlatformNoticeList>(NOTICES)
    expect(list.status).toBe(200)
    expect(list.body.notices.find((n) => n.id === made.id)).toMatchObject({
      status: 'investigating',
      createdBy: 'Platform Owner',
      audience: 'all',
      schools: [],
    })
    expect((await update(p.owner, made.id, 'identified', 'We found the cause.')).status).toBe(200)
    expect((await update(p.owner, made.id, 'resolved', 'Fixed.')).status).toBe(200)

    const { rows } = await h.db.pool.query<{ action: string; actor_id: string; after: Record<string, unknown> }>(
      `SELECT action, actor_id, after FROM platform_audit WHERE entity_type = 'platform_notice' AND entity_id = $1
        ORDER BY occurred_at, id`,
      [made.id],
    )
    expect(rows.map((r) => [r.action, r.after.status])).toEqual([
      ['notice.created', 'investigating'],
      ['notice.updated', 'identified'],
      ['notice.updated', 'resolved'],
    ])
    expect(rows.every((r) => r.actor_id === p.ownerId)).toBe(true)
    expect(rows[0]!.after).toEqual({
      kind: 'incident',
      title: 'Messages delayed',
      status: 'investigating',
      audience: 'all',
      schools: 0,
    })
    // The refused attempts wrote nothing.
    expect(
      (await h.db.pool.query(`SELECT count(*)::int AS n FROM platform_notices WHERE title = 'Messages delayed'`))
        .rows[0].n,
    ).toBe(1)
  })

  it('refuses what makes no sense: a bad window, the wrong status for the kind, a finished notice', async () => {
    await finishAll()
    const m = { kind: 'maintenance', title: 'Upgrade', body: 'Brief downtime.', audience: 'all' }
    const bad: Record<string, unknown>[] = [
      { ...m }, // no window
      { ...m, startsAt: at(2 * HOUR), endsAt: at(HOUR) }, // ends before it starts
      { ...m, startsAt: at(-2 * HOUR), endsAt: at(-HOUR) }, // already over
      { ...m, startsAt: at(HOUR), endsAt: at(2 * HOUR), impact: 'outage' }, // maintenance has no impact
      { ...m, startsAt: 'tomorrow', endsAt: at(2 * HOUR) },
      { kind: 'incident', title: 'X', body: 'Y', audience: 'all' }, // no impact
      { kind: 'incident', title: 'X', body: 'Y', impact: 'degraded', audience: 'all', startsAt: at(HOUR) },
      { kind: 'incident', title: 'X', body: 'Y', impact: 'degraded', audience: 'schools' }, // names no school
      { kind: 'incident', title: 'X', body: 'Y', impact: 'degraded', audience: 'all', schoolIds: [h.a.id] },
      {
        kind: 'incident',
        title: 'X',
        body: 'Y',
        impact: 'degraded',
        audience: 'schools',
        schoolIds: ['00000000-0000-4000-8000-00000000dead'],
      },
      { kind: 'incident', title: '  ', body: 'Y', impact: 'degraded', audience: 'all' },
      { kind: 'incident', title: 'X', body: 'Y', impact: 'degraded', audience: 'everyone' },
      { kind: 'incident', title: 'X', body: 'Y', impact: 'degraded', audience: 'all', createdBy: p.ownerId },
    ]
    for (const body of bad) expect((await post(p.owner, body)).status, JSON.stringify(body)).toBe(400)
    expect((await publicPage()).body).toMatchObject({ current: [], upcoming: [] })

    const open = await incident()
    expect((await update(p.owner, open.id, 'completed')).status).toBe(400) // a maintenance status
    expect((await update(p.owner, open.id, 'nonsense')).status).toBe(400)
    expect((await update(p.owner, open.id, 'resolved', '')).status).toBe(400)
    expect((await update(p.owner, '00000000-0000-4000-8000-00000000dead', 'resolved')).status).toBe(404)
    expect((await update(p.owner, open.id, 'resolved')).status).toBe(200)
    expect((await update(p.owner, open.id, 'monitoring')).status).toBe(409) // finished

    const ahead = await maintenance(2 * HOUR, HOUR)
    expect((await update(p.owner, ahead.id, 'resolved')).status).toBe(400) // an incident status
    expect((await update(p.owner, ahead.id, 'completed')).status).toBe(409) // not started: cancel it instead
    expect((await update(p.owner, ahead.id, 'cancelled')).status).toBe(200)
  })
})

describe('the database draws the same lines', { timeout: 120_000 }, () => {
  it('app_user sees only notices for everyone or for its own school, and writes none of the three tables', async () => {
    await finishAll()
    const everyone = await incident({ title: 'For everyone' })
    const onlyA = await incident({ title: 'For A', audience: 'schools', schoolIds: [h.a.id] })
    const onlyB = await incident({ title: 'For B', audience: 'schools', schoolIds: [h.b.id] })
    const mine = [everyone.id, onlyA.id, onlyB.id]
    const seen = async (schoolId: string | null, table: string, column: string) =>
      (
        await asApp<{ id: string }>(
          schoolId,
          `SELECT ${column}::text AS id FROM ${table} WHERE ${column} = ANY($1::uuid[])`,
          [mine],
        )
      ).rows
        .map((r) => r.id)
        .sort()
    // No school set (the public page's connection): notices for everyone, and their updates, only.
    expect(await seen(null, 'platform_notices', 'id')).toEqual([everyone.id])
    expect(await seen(null, 'platform_notice_updates', 'notice_id')).toEqual([everyone.id])
    expect(await seen(null, 'platform_notice_schools', 'notice_id')).toEqual([])
    // School A: everyone's and its own; never B's, and never the row that says B is named.
    expect(await seen(h.a.id, 'platform_notices', 'id')).toEqual([everyone.id, onlyA.id].sort())
    expect(await seen(h.a.id, 'platform_notice_updates', 'notice_id')).toEqual([everyone.id, onlyA.id].sort())
    expect(await seen(h.a.id, 'platform_notice_schools', 'notice_id')).toEqual([onlyA.id])
    expect(await seen(h.b.id, 'platform_notices', 'id')).toEqual([everyone.id, onlyB.id].sort())
    expect(await seen(h.c.id, 'platform_notices', 'id')).toEqual([everyone.id])

    // No write of any kind, with a school set or without.
    const writes = [
      `INSERT INTO platform_notices (id, kind, title, status, impact, audience, starts_at, created_by, created_at)
       VALUES (gen_random_uuid(), 'incident', 'Forged', 'investigating', 'outage', 'all', now(), '${p.ownerId}', now())`,
      `UPDATE platform_notices SET status = 'resolved'`,
      `UPDATE platform_notices SET audience = 'all'`,
      `DELETE FROM platform_notices`,
      `INSERT INTO platform_notice_updates (id, notice_id, status, body, created_by, created_at)
       VALUES (gen_random_uuid(), '${everyone.id}', 'resolved', 'Forged', '${p.ownerId}', now())`,
      `UPDATE platform_notice_updates SET body = 'Changed'`,
      `DELETE FROM platform_notice_updates`,
      `INSERT INTO platform_notice_schools (school_id, notice_id) VALUES ('${h.a.id}', '${onlyB.id}')`,
      `UPDATE platform_notice_schools SET school_id = '${h.a.id}'`,
      `DELETE FROM platform_notice_schools`,
    ]
    for (const schoolId of [null, h.a.id]) {
      for (const statement of writes) {
        expect(pgCode(await asApp(schoolId, statement)), `${schoolId ? 'school A' : 'no school'}: ${statement}`).toBe(
          '42501',
        )
      }
    }
    // What was said stays said, even for the platform's own connection.
    const rewrite = await h.db.platformPool
      .query(`UPDATE platform_notice_updates SET body = 'Rewritten' WHERE notice_id = $1`, [everyone.id])
      .catch((e: unknown) => e)
    expect(pgCode(rewrite)).toMatch(/^(42501|23001)$/)
    const notices: PublicNotice[] = (await publicPage()).body.current
    expect(notices.map((n) => n.id)).toEqual([everyone.id])
    await finishAll()
  })
})
