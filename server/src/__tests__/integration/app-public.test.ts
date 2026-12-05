// The native app's two public endpoints (Phase 0), on the API host without a school:
//   GET /api/v1/schools/lookup?q=   find your school: name, town and subdomain of matching UAT/Handover/Live schools
//   GET /api/v1/app/config          the lowest app build still allowed
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { AppConfig, SchoolLookupResult } from '@shared/app-auth'
import { uuidv7 } from '../../lib/uuid'
import { TEST_NOW } from '../helpers'
import { API_HOST, appCall } from './app-client'
import { createAuthHarness, DAY_MS, type Harness } from './auth-harness'

let h: Harness

/** A bare school row in a given state (as the superuser, with triggers off: only the row matters here). */
async function school(name: string, subdomain: string, state: string, city: string | null = 'Mysuru') {
  const client = await h.db.pool.connect()
  try {
    await client.query('BEGIN')
    await client.query('SET LOCAL session_replication_role = replica')
    await client.query(`INSERT INTO schools (id, name, subdomain, lifecycle_state, city) VALUES ($1, $2, $3, $4, $5)`, [
      uuidv7(),
      name,
      subdomain,
      state,
      city,
    ])
    await client.query('COMMIT')
  } catch (error) {
    await client.query('ROLLBACK')
    throw error
  } finally {
    client.release()
  }
}

beforeAll(async () => {
  h = await createAuthHarness({ env: { APP_API_HOST: API_HOST, APP_MIN_VERSION_CODE: '7' } })
  await school('Greenwood High School', 'greenwood', 'live', 'Bengaluru')
  await school('St. Greenwood Academy', 'stgreen', 'uat', null)
  await school('Greenfield Handover School', 'gfield', 'handover')
  await school('Hidden Draft Hollow', 'hidden-draft', 'draft')
  await school('Hidden Setup Hollow', 'hidden-setup', 'setup')
  await school('Hidden Suspended Hollow', 'hidden-suspended', 'suspended')
  await school('Hidden Offboarded Hollow', 'hidden-offboarded', 'offboarded')
  for (let i = 1; i <= 12; i++) await school(`Many Oaks School ${String(i).padStart(2, '0')}`, `oaks-${i}`, 'live')
}, 90_000)

afterAll(async () => {
  await h?.close()
}, 30_000)

let era = 0
beforeEach(() => {
  era += 1
  h.runtime.clock.set(Date.parse(TEST_NOW) + era * 1000 * DAY_MS)
})

const lookup = (q: string) =>
  appCall<SchoolLookupResult>(h.app, 'GET', `/api/v1/schools/lookup?q=${encodeURIComponent(q)}`, { deviceId: null })

describe('school lookup', () => {
  it('lookup finds live school by name prefix', async () => {
    const res = await lookup('green')
    expect(res.status).toBe(200)
    expect(SchoolLookupResult.parse(res.body).schools.map((s) => s.subdomain)).toContain('greenwood')
    expect(res.body.schools.find((s) => s.subdomain === 'greenwood')).toEqual({
      name: 'Greenwood High School',
      town: 'Bengaluru',
      subdomain: 'greenwood',
    })
  })

  it('matches a word inside the name, case-insensitively, and lists UAT and Handover schools', async () => {
    const res = await lookup('GREENWOOD')
    // By name: Greenwood High School, then St. Greenwood Academy.
    expect(res.body.schools.map((s) => s.subdomain)).toEqual(['greenwood', 'stgreen'])
    expect(res.body.schools.find((s) => s.subdomain === 'stgreen')?.town).toBeNull()
    expect((await lookup('handover')).body.schools.map((s) => s.subdomain)).toEqual(['gfield'])
  })

  it('lookup finds by subdomain', async () => {
    expect((await lookup('gfie')).body.schools.map((s) => s.subdomain)).toEqual(['gfield'])
  })

  it('lookup hides draft, setup, suspended and offboarded schools', async () => {
    for (const q of ['hidden', 'hollow', 'hidden-draft', 'hidden-setup', 'hidden-suspended', 'hidden-offboarded']) {
      const res = await lookup(q)
      expect(res.status).toBe(200)
      expect(res.body.schools, q).toEqual([])
    }
  })

  it('lookup needs 3 characters', async () => {
    expect((await lookup('gr')).status).toBe(400)
    expect((await lookup('  gr  ')).status).toBe(400)
    expect((await appCall(h.app, 'GET', '/api/v1/schools/lookup', { deviceId: null })).status).toBe(400)
    expect((await lookup('x'.repeat(61))).status).toBe(400)
  })

  it('lookup returns at most 10, ordered by name', async () => {
    const res = await lookup('many oaks')
    const names = res.body.schools.map((s) => s.name)
    expect(names).toHaveLength(10)
    expect(names).toEqual([...names].sort())
    expect(names[0]).toBe('Many Oaks School 01')
  })

  it('lookup returns only name, town, subdomain', async () => {
    const res = await lookup('school')
    expect(res.body.schools.length).toBeGreaterThan(0)
    for (const s of res.body.schools) expect(Object.keys(s).sort()).toEqual(['name', 'subdomain', 'town'])
  })

  it('treats LIKE wildcards as plain characters', async () => {
    expect((await lookup('%%%')).body.schools).toEqual([])
    expect((await lookup('___')).body.schools).toEqual([])
  })

  it('lookup is rate limited', async () => {
    for (let i = 0; i < 30; i++) expect((await lookup('green')).status).toBe(200)
    const limited = await lookup('green')
    expect(limited.status).toBe(429)
    expect(limited.body).toMatchObject({ error: { code: 'rate_limited' } })
  }, 30_000)

  it('is served on the API host only', async () => {
    const res = await appCall(h.app, 'GET', '/api/v1/schools/lookup?q=green', { host: 'auth-a.localhost' })
    expect(res.status).toBe(404)
  })
})

describe('app config', () => {
  it('app config returns minVersionCode', async () => {
    const res = await appCall<AppConfig>(h.app, 'GET', '/api/v1/app/config', { deviceId: null })
    expect(res.status).toBe(200)
    expect(AppConfig.parse(res.body)).toEqual({ minVersionCode: 7 })
    expect(Object.keys(res.body)).toEqual(['minVersionCode'])
  })

  it('is served on the API host only', async () => {
    expect((await appCall(h.app, 'GET', '/api/v1/app/config', { host: 'auth-a.localhost' })).status).toBe(404)
  })
})
