import { describe, expect, it } from 'vitest'
import { compareMigrations, parseMigrations } from '../db/migrator'
import { readMigrationFiles } from '../db/migration-files'

describe('parseMigrations', () => {
  it('orders migrations by number and fingerprints their SQL', () => {
    const migrations = parseMigrations([
      { filename: '0002_more.sql', sql: 'select 2;' },
      { filename: '0001_first.sql', sql: 'select 1;' },
    ])
    expect(migrations.map((m) => m.name)).toEqual(['0001_first', '0002_more'])
    expect(migrations[0]!.checksum).toMatch(/^[0-9a-f]{64}$/)
  })

  it('gives the same checksum whatever the line endings (Windows checkouts)', () => {
    const [lf] = parseMigrations([{ filename: '0001_a.sql', sql: 'select 1;\nselect 2;\n' }])
    const [crlf] = parseMigrations([{ filename: '0001_a.sql', sql: 'select 1;\r\nselect 2;\r\n' }])
    expect(crlf!.checksum).toBe(lf!.checksum)
  })

  it('rejects files that manage their own transaction, but allows plpgsql blocks', () => {
    expect(() => parseMigrations([{ filename: '0001_a.sql', sql: 'BEGIN;\nselect 1;\nCOMMIT;' }])).toThrow(
      /BEGIN\/COMMIT/,
    )
    expect(() =>
      parseMigrations([{ filename: '0001_a.sql', sql: 'DO $$\nBEGIN\n  PERFORM 1;\nEND;\n$$;' }]),
    ).not.toThrow()
  })

  it('rejects badly named or duplicate-numbered files', () => {
    expect(() => parseMigrations([{ filename: 'first.sql', sql: '' }])).toThrow(/NNNN_name\.sql/)
    expect(() => parseMigrations([{ filename: '0001_Upper.sql', sql: '' }])).toThrow(/NNNN_name\.sql/)
    expect(() =>
      parseMigrations([
        { filename: '0001_a.sql', sql: '' },
        { filename: '0001_b.sql', sql: '' },
      ]),
    ).toThrow(/0001/)
  })
})

describe('compareMigrations', () => {
  const known = parseMigrations([
    { filename: '0001_a.sql', sql: 'select 1;' },
    { filename: '0002_b.sql', sql: 'select 2;' },
  ])

  it('lists what is not applied yet', () => {
    expect(compareMigrations(known, [{ name: '0001_a', checksum: known[0]!.checksum }])).toEqual({
      pending: ['0002_b'],
      changed: [],
      unknown: [],
    })
  })

  it('flags an applied migration whose file was edited afterwards', () => {
    expect(compareMigrations(known, [{ name: '0001_a', checksum: 'x' }]).changed).toEqual(['0001_a'])
  })

  it('reports migrations the database has but this build does not (a rollback to an older build)', () => {
    const applied = [...known.map(({ name, checksum }) => ({ name, checksum })), { name: '0003_c', checksum: 'y' }]
    expect(compareMigrations(known, applied)).toEqual({ pending: [], changed: [], unknown: ['0003_c'] })
  })
})

describe('the repository migrations', () => {
  it('are well formed', () => {
    const migrations = parseMigrations(readMigrationFiles())
    expect(migrations[0]!.name).toBe('0001_infrastructure')
  })
})
