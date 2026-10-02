// Migrations and the transaction helper against the Docker test database.
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createDatabase, withTransaction } from '../../db/pool'
import { readMigrationFiles } from '../../db/migration-files'
import { appliedMigrations, migrate, parseMigrations } from '../../db/migrator'
import { sql } from 'drizzle-orm'
import { createTestSchema, type TestDatabase } from './test-db'

let db: TestDatabase
beforeAll(async () => {
  db = await createTestSchema({ migrated: false })
})
afterAll(async () => {
  await db?.drop()
})

describe('migrate', () => {
  const migrations = parseMigrations(readMigrationFiles())

  it('applies every migration once, records it, and is a no-op the second time', async () => {
    const messages: string[] = []
    const first = await migrate(db.pool, migrations, (m) => messages.push(m))
    expect(first.applied).toEqual(migrations.map((m) => m.name))
    expect(messages).toContain('applied 0001_infrastructure')

    const second = await migrate(db.pool, migrations, () => {})
    expect(second.applied).toEqual([])

    const applied = await appliedMigrations(db.pool)
    expect(applied).toEqual(migrations.map(({ name, checksum }) => ({ name, checksum })))
  })

  it('created the tables in the target schema only', async () => {
    const { rows } = await db.pool.query<{ table_name: string }>(
      `SELECT table_name FROM information_schema.tables WHERE table_schema = $1 ORDER BY table_name`,
      [db.schema],
    )
    expect(rows.map((r) => r.table_name)).toEqual([
      'academic_years',
      'audit_log',
      'bell_periods',
      'classes',
      'enrolments',
      'guardians',
      'idempotency_keys',
      'rate_limit_counters',
      'schema_migrations',
      'schools',
      'sections',
      'staff',
      'staff_documents',
      'student_guardians',
      'students',
      'subjects',
    ])
  })

  it('refuses to run when an applied migration was edited', async () => {
    const edited = migrations.map((m, i) => (i === 0 ? { ...m, checksum: 'edited' } : m))
    await expect(migrate(db.pool, edited, () => {})).rejects.toThrow(/edited afterwards: 0001_infrastructure/)
  })

  it('rolls back a failing migration completely and records nothing', async () => {
    const broken = [
      ...migrations,
      ...parseMigrations([
        { filename: '9998_half.sql', sql: 'CREATE TABLE half_done (id int); SELECT * FROM no_such_table;' },
      ]),
    ]
    await expect(migrate(db.pool, broken, () => {})).rejects.toThrow(/9998_half failed and was rolled back/)
    const { rows } = await db.pool.query(`SELECT to_regclass('half_done') AS t`)
    expect(rows[0].t).toBeNull()
    expect((await appliedMigrations(db.pool)).map((m) => m.name)).not.toContain('9998_half')
  })

  it('serialises concurrent runs with an advisory lock', async () => {
    const extra = [
      ...migrations,
      ...parseMigrations([{ filename: '9999_counter.sql', sql: 'CREATE TABLE concurrent_once (id int);' }]),
    ]
    const results = await Promise.all([migrate(db.pool, extra, () => {}), migrate(db.pool, extra, () => {})])
    expect(results.map((r) => r.applied.length).sort()).toEqual([0, 1])
  })
})

describe('withTransaction', () => {
  it('commits on success and rolls back on error', async () => {
    const orm = createDatabase(db.pool)
    await db.pool.query('CREATE TABLE tx_probe (id int)')

    await withTransaction(orm, async (tx) => {
      await tx.execute(sql`INSERT INTO tx_probe VALUES (1)`)
    })
    await expect(
      withTransaction(orm, async (tx) => {
        await tx.execute(sql`INSERT INTO tx_probe VALUES (2)`)
        throw new Error('changed my mind')
      }),
    ).rejects.toThrow('changed my mind')

    const { rows } = await db.pool.query('SELECT id FROM tx_probe ORDER BY id')
    expect(rows).toEqual([{ id: 1 }])
  })
})
