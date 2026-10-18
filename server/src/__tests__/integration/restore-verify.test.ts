// Prompt 37: the restore drill's checks pass on a faithful copy and catch each kind of damage a bad restore (or a
// tampered database) would show. The "copy" here is the test schema itself, compared with a snapshot of its own
// fingerprints taken as "the source"; each damage is done in a transaction that is rolled back afterwards.
import pg from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { readMigrationFiles } from '../../db/migration-files'
import { parseMigrations } from '../../db/migrator'
import { createDatabase } from '../../db/pool'
import { createPlatformDatabase } from '../../db/school-scope'
import type { SeedData } from '../../db/seed/data'
import { loadSchool } from '../../db/seed/load'
import { syntheticSchool } from '../../db/seed/synthetic'
import { verifyRestore } from '../../ops/restore/verify'
import { createTestSchema, TEST_DATABASE_URL, type TestDatabase } from './test-db'

let db: TestDatabase
/** A second superuser pool on the same schema, standing in for "the source" the copy is compared with. */
let source: pg.Pool
const migrations = parseMigrations(readMigrationFiles())

function withFees(data: SeedData): SeedData {
  return {
    ...data,
    fees: {
      accountsRaisedOn: '2026-04-01',
      structures: ['1', '2'].map((className) => ({
        year: '2026-27',
        className,
        heads: [{ name: 'Tuition', category: 'tuition' as const, amount: 30_000, frequency: 'annual' as const }],
        instalments: [
          { name: 'Term 1', dueDate: '2026-04-15' },
          { name: 'Term 2', dueDate: '2026-09-15' },
        ],
      })),
      routeFees: [],
      studentRoutes: [],
      oneTimeHeads: [],
      concessionRules: [],
      approvedConcessions: [],
      priorPayments: data.students.map((s) => ({
        key: `pay-${s.key}`,
        studentKey: s.key,
        date: '2026-04-10',
        amount: 15_000,
        mode: 'upi' as const,
        instalment: 'Term 1',
      })),
    },
  }
}

beforeAll(async () => {
  db = await createTestSchema()
  const app = createDatabase(db.appPool)
  const platform = createPlatformDatabase(db.platformPool)
  for (const key of ['verify-a', 'verify-b']) {
    await loadSchool(app, platform, withFees(syntheticSchool({ key, name: `Verify ${key}`, students: 6 })))
  }
  source = new pg.Pool({ connectionString: TEST_DATABASE_URL, max: 2, options: `-c search_path=${db.schema}` })
}, 120_000)

afterAll(async () => {
  await source?.end()
  await db?.drop()
}, 60_000)

// T a few minutes ahead: the fixtures were written moments ago, and the append-only tables are compared up to T minus
// COMMIT_MARGIN_MS (2 minutes).
const run = (over: Partial<Parameters<typeof verifyRestore>[0]> = {}) =>
  verifyRestore({
    owner: db.pool,
    app: db.appPool,
    source,
    migrations,
    exactCounts: true,
    restorePoint: new Date(Date.now() + 3 * 60_000),
    ...over,
  })

const byName = (report: Awaited<ReturnType<typeof verifyRestore>>) =>
  Object.fromEntries(report.checks.map((c) => [c.name, c]))

describe('verifyRestore', () => {
  it('passes every check on a faithful copy', async () => {
    const report = await run()
    expect(report.checks.filter((c) => !c.ok)).toEqual([])
    expect(byName(report)['ledger up to T']!.detail).toMatch(/24 rows in 2 school\(s\), identical/)
    expect(byName(report)['isolation probe']).toMatchObject({
      ok: true,
      detail: expect.stringContaining('6 own students'),
    })
    expect(report.ok).toBe(true)
  })

  it('catches a missing migration and a changed one', async () => {
    const [last] = (
      await db.pool.query<{ name: string; checksum: string }>(
        'SELECT name, checksum FROM schema_migrations ORDER BY name DESC LIMIT 1',
      )
    ).rows
    await db.pool.query('DELETE FROM schema_migrations WHERE name = $1', [last!.name])
    try {
      const report = await run()
      expect(byName(report).migrations).toMatchObject({ ok: false, detail: expect.stringContaining('1 missing') })
      expect(report.ok).toBe(false)
    } finally {
      await db.pool.query('INSERT INTO schema_migrations (name, checksum) VALUES ($1, $2)', [
        last!.name,
        last!.checksum,
      ])
    }
    await db.pool.query(`UPDATE schema_migrations SET checksum = 'tampered' WHERE name = $1`, [last!.name])
    try {
      expect(byName(await run()).migrations).toMatchObject({ ok: false, detail: expect.stringContaining('1 changed') })
    } finally {
      await db.pool.query('UPDATE schema_migrations SET checksum = $2 WHERE name = $1', [last!.name, last!.checksum])
    }
  })

  it('catches row-level security switched off, and the leak it lets through', async () => {
    await db.pool.query('ALTER TABLE students NO FORCE ROW LEVEL SECURITY')
    await db.pool.query('ALTER TABLE students DISABLE ROW LEVEL SECURITY')
    try {
      const report = byName(await run())
      expect(report['row-level security']).toMatchObject({ ok: false, detail: expect.stringContaining('students') })
      expect(report['isolation probe']).toMatchObject({ ok: false, detail: expect.stringContaining('students') })
    } finally {
      await db.pool.query('ALTER TABLE students ENABLE ROW LEVEL SECURITY')
      await db.pool.query('ALTER TABLE students FORCE ROW LEVEL SECURITY')
    }
    expect((await run()).ok).toBe(true)
  })

  it('catches ledger entries missing from the copy (the source still has them)', async () => {
    // A copy missing rows: delete in a transaction the copy's checks see, then roll back. The source pool reads
    // committed data, so it still sees every entry.
    const client = await db.pool.connect()
    try {
      await client.query('BEGIN')
      await client.query('ALTER TABLE ledger_entries DISABLE TRIGGER ledger_entries_no_delete')
      await client.query(
        // The oldest two: missing newest rows would only move the copy's restore point (that is the recovery-point
        // check's business); rows missing from the middle of an append-only ledger are damage.
        `DELETE FROM ledger_entries WHERE id IN (SELECT id FROM ledger_entries ORDER BY created_at, entry_no LIMIT 2)`,
      )
      const owner = { query: client.query.bind(client), connect: () => db.pool.connect() } as unknown as pg.Pool
      const report = byName(await run({ owner }))
      expect(report['ledger up to T']).toMatchObject({ ok: false, detail: expect.stringContaining('differs') })
      expect(report['row counts']).toMatchObject({ ok: false, detail: expect.stringContaining('ledger_entries') })
    } finally {
      await client.query('ROLLBACK')
      client.release()
    }
  })

  it('catches a table emptied by a bad restore', async () => {
    const client = await db.pool.connect()
    try {
      await client.query('BEGIN')
      await client.query('DELETE FROM student_notes')
      const owner = { query: client.query.bind(client), connect: () => db.pool.connect() } as unknown as pg.Pool
      const report = byName(await run({ owner }))
      expect(report['row counts']).toMatchObject({ ok: false, detail: expect.stringContaining('student_notes') })
    } finally {
      await client.query('ROLLBACK')
      client.release()
    }
  })

  it('measures lost data against the source: a quiet database passes, a copy missing recent writes fails', async () => {
    // A write ten minutes ahead in the source: a register submitted then (committed, so the source sees it).
    const { rows } = await db.pool.query<{ id: string; at: Date }>(
      `INSERT INTO attendance_registers
         (id, school_id, section_id, register_date, period, submitted_by_staff_id, submitted_by_name, submitted_at)
       SELECT gen_random_uuid(), s.school_id, s.id, '2026-06-01', NULL, st.id, 'Recovery test',
              now() + interval '10 minutes'
         FROM sections s JOIN staff st ON st.school_id = s.school_id ORDER BY s.id, st.id LIMIT 1
       RETURNING id, submitted_at AS at`,
    )
    const { id, at } = rows[0]!
    // A quiet database: T an hour after the last write, the copy has everything: nothing lost.
    const quiet = byName(await run({ restorePoint: new Date(at.getTime() + 60 * 60_000) }))
    expect(quiet['recovery point']).toMatchObject({ ok: true, detail: expect.stringContaining('0.0 min behind') })
    // A copy that lacks that write (removed in a transaction only the copy's view sees): about 10 minutes lost.
    const client = await db.pool.connect()
    try {
      await client.query('BEGIN')
      await client.query('DELETE FROM attendance_registers WHERE id = $1', [id])
      const owner = { query: client.query.bind(client), connect: () => db.pool.connect() } as unknown as pg.Pool
      const behind = byName(await run({ owner, restorePoint: new Date(at.getTime() + 60_000), exactCounts: false }))
      expect(behind['recovery point']).toMatchObject({ ok: false, detail: expect.stringContaining('allowed 5') })
    } finally {
      await client.query('ROLLBACK')
      client.release()
    }
    // T before that write: the copy is complete up to T.
    const before = byName(await run({ restorePoint: new Date(at.getTime() - 9 * 60_000) }))
    expect(before['recovery point']!.ok).toBe(true)
  })

  it('compares the append-only tables only up to two minutes before T (transactions in flight at T)', async () => {
    const report = byName(await run({ restorePoint: new Date(Date.now() - 60_000) }))
    // Everything was written within the last minute or so: nothing is old enough to compare yet, on either side.
    expect(report['ledger up to T']).toMatchObject({ ok: true, detail: expect.stringContaining('0 rows') })
  })

  it('has no recovery-point check without a source to measure against', async () => {
    expect(byName(await run({ source: undefined }))['recovery point']).toBeUndefined()
  })

  it('reads through RLS as app_user, so a probe that cannot sign in fails instead of passing', async () => {
    const broken = new pg.Pool({ connectionString: TEST_DATABASE_URL.replace(/\/\/[^@]+@/, '//nobody:wrong@'), max: 1 })
    try {
      const report = byName(await run({ app: broken }))
      expect(report['isolation probe']).toMatchObject({ ok: false, detail: expect.stringContaining('could not run') })
    } finally {
      await broken.end()
    }
  })

  it('never writes', async () => {
    const before = await db.pool.query('SELECT count(*) FROM audit_log')
    await run()
    const after = await db.pool.query('SELECT count(*) FROM audit_log')
    expect(after.rows[0]).toEqual(before.rows[0])
  })
})
