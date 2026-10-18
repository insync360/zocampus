// Prompt 37: the load test's seed and cleanup, end to end against Postgres (small schools of the launch shape): the
// schools are flagged synthetic from their first write, cleanup empties them through row-level security and ends their
// sessions, and a school at a load-test address that is not flagged stops both, touching nothing.
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createDatabase, type Database } from '../../db/pool'
import { createPlatformDatabase, type PlatformDatabase } from '../../db/school-scope'
import { loadSchool, schoolIdFor } from '../../db/seed/load'
import { syntheticSchool } from '../../db/seed/synthetic'
import { LoadGuardError } from '../../ops/load/guards'
import { cleanup, seed, type Io, type LoadSeedOptions, type Manifest } from '../../ops/load/seed'
import { createTestSchema, type TestDatabase } from './test-db'

let db: TestDatabase
let app: Database
let platform: PlatformDatabase
const dir = mkdtempSync(join(tmpdir(), 'load-seed-'))
const lines: string[] = []
const io: Io = { out: (line) => void lines.push(line), env: {} }

const options = (over: Partial<LoadSeedOptions> = {}): LoadSeedOptions => ({
  command: 'seed',
  target: 'local',
  schools: 2,
  parents: 2,
  today: '2026-10-19',
  date: '2026-10-19',
  manifest: join(dir, 'manifest.json'),
  withFees: false,
  // One class: its three sections of 3 students (9), still 60 teachers.
  size: { classes: 1, studentsPerSection: 3, historyDays: 2 },
  ...over,
})

const count = async (sql: string, params: unknown[] = []) => Number((await db.pool.query(sql, params)).rows[0].n)

beforeAll(async () => {
  db = await createTestSchema()
  app = createDatabase(db.appPool)
  platform = createPlatformDatabase(db.platformPool)
}, 60_000)

afterAll(async () => {
  rmSync(dir, { recursive: true, force: true })
  await db?.drop()
}, 30_000)

describe('load seed', () => {
  it('loads flagged synthetic schools with signed-in people, and cleanup empties them and ends the sessions', async () => {
    expect(await seed(app, platform, options(), io)).toBe(0)
    const manifest = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8')) as Manifest
    expect(manifest.schools.map((s) => s.subdomain)).toEqual(['loadtest-01', 'loadtest-02'])
    // 60 teachers, principal, admin, accountant and 2 parents a school.
    expect(manifest.users).toHaveLength(2 * 65)
    expect(manifest.staffPassword).toEqual(expect.any(String))
    const flagged = await db.pool.query(
      `SELECT subdomain, settings ->> 'synthetic' AS flag FROM schools WHERE subdomain LIKE 'loadtest-%' ORDER BY 1`,
    )
    expect(flagged.rows).toEqual([
      { subdomain: 'loadtest-01', flag: 'load-test' },
      { subdomain: 'loadtest-02', flag: 'load-test' },
    ])
    const one = schoolIdFor('loadtest-01')
    expect(await count('SELECT count(*) AS n FROM students WHERE school_id = $1', [one])).toBe(9)
    expect(await count('SELECT count(*) AS n FROM sessions WHERE school_id = $1 AND revoked_at IS NULL', [one])).toBe(
      65,
    )

    // Re-running is safe: the loader upserts.
    expect(await seed(app, platform, options(), io)).toBe(0)

    expect(await cleanup(app, platform, options({ command: 'cleanup' }), io)).toBe(0)
    expect(await count('SELECT count(*) AS n FROM students WHERE school_id = $1', [one])).toBe(0)
    expect(await count('SELECT count(*) AS n FROM sessions WHERE school_id = $1 AND revoked_at IS NULL', [one])).toBe(0)
    expect(
      await count(`SELECT count(*) AS n FROM users WHERE email LIKE '%@loadtest.invalid' AND disabled_at IS NULL`),
    ).toBe(0)
    expect(lines.some((l) => /synthetic parent accounts disabled/.test(l))).toBe(true)
  }, 180_000)

  it('stops, touching nothing, when a school that is not flagged synthetic has a load-test address', async () => {
    // A school someone else made at loadtest-03 (no synthetic flag, its own name).
    await loadSchool(app, platform, syntheticSchool({ key: 'loadtest-03', name: 'Somebody Real', students: 2 }))
    const before = await count('SELECT count(*) AS n FROM students')
    await expect(seed(app, platform, options({ schools: 3 }), io)).rejects.toThrow(LoadGuardError)
    await expect(cleanup(app, platform, options({ command: 'cleanup' }), io)).rejects.toThrow(/not flagged synthetic/)
    expect(await count('SELECT count(*) AS n FROM students')).toBe(before)
    expect(await count('SELECT count(*) AS n FROM students WHERE school_id = $1', [schoolIdFor('loadtest-03')])).toBe(2)
  }, 120_000)
})
