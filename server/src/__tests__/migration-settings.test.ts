// Which user the migrate step connects as (src/db/migration-settings.ts): never the app's IAM settings by accident,
// and never a password in an error message.
import { describe, expect, it } from 'vitest'
import { migrationSettings, MigrationSettingsError } from '../db/migration-settings'

const host = {
  DB_HOST: 'school-os-staging.cd2owigs0eeh.ap-south-1.rds.amazonaws.com',
  DB_NAME: 'school_os',
  DB_SSL_CA: '/tmp/release/certs/rds-global-bundle.pem',
  AWS_REGION: 'ap-south-1',
}

function messageOf(fn: () => unknown): string {
  try {
    fn()
  } catch (error) {
    return (error as Error).message
  }
  return ''
}

describe('migrationSettings', () => {
  it('uses TEST_DATABASE_URL with --test', () => {
    expect(migrationSettings({ TEST_DATABASE_URL: 'postgres://t@h/db', MIGRATION_DB_AUTH: 'iam' }, true)).toEqual({
      settings: { kind: 'url', url: 'postgres://t@h/db' },
      source: 'TEST_DATABASE_URL',
    })
    expect(() => migrationSettings({}, true)).toThrow(MigrationSettingsError)
  })

  it('uses MIGRATION_DATABASE_URL locally, and falls back to DATABASE_URL with a warning', () => {
    expect(migrationSettings({ MIGRATION_DATABASE_URL: 'postgres://m@h/db' }, false).settings).toEqual({
      kind: 'url',
      url: 'postgres://m@h/db',
    })
    const fallback = migrationSettings({ DATABASE_URL: 'postgres://a@h/db' }, false)
    expect(fallback.source).toBe('DATABASE_URL')
    expect(fallback.warning).toMatch(/MIGRATION_DATABASE_URL is not set/)
    expect(() => migrationSettings({}, false)).toThrow(/MIGRATION_DATABASE_URL is not set/)
  })

  it('never falls back to the API settings on AWS (DB_AUTH=iam)', () => {
    expect(() => migrationSettings({ DB_AUTH: 'iam', ...host, DB_USER: 'app_user' }, false)).toThrow(
      /no migration user/,
    )
  })

  it('signs in as migrator with IAM, through a tunnel, verifying TLS against DB_HOST', () => {
    const result = migrationSettings(
      {
        ...host,
        MIGRATION_DB_AUTH: 'iam',
        MIGRATION_DB_USER: 'migrator',
        DB_TUNNEL_HOST: '127.0.0.1',
        DB_TUNNEL_PORT: '15432',
      },
      false,
    )
    expect(result).toEqual({
      settings: {
        kind: 'iam',
        host: host.DB_HOST,
        port: 5432,
        database: 'school_os',
        user: 'migrator',
        caPath: host.DB_SSL_CA,
        region: 'ap-south-1',
        tunnel: { host: '127.0.0.1', port: 15432 },
      },
      source: 'MIGRATION_DB_AUTH=iam',
    })
  })

  it('takes the password from a file (re-minted IAM tokens), and wants exactly one of password and file', () => {
    const result = migrationSettings(
      { ...host, MIGRATION_DB_AUTH: 'password', MIGRATION_DB_USER: 'migrator', MIGRATION_DB_PASSWORD_FILE: '/t/token' },
      false,
    )
    expect(result.settings).toMatchObject({ kind: 'password', user: 'migrator', password: { file: '/t/token' } })
    expect(() =>
      migrationSettings(
        {
          ...host,
          MIGRATION_DB_AUTH: 'password',
          MIGRATION_DB_USER: 'migrator',
          MIGRATION_DB_PASSWORD: 'x',
          MIGRATION_DB_PASSWORD_FILE: '/t/token',
        },
        false,
      ),
    ).toThrow(/exactly one is required/)
  })

  it('takes the master password at run time for the first migration, and never echoes it', () => {
    const result = migrationSettings(
      { ...host, MIGRATION_DB_AUTH: 'password', MIGRATION_DB_USER: 'school_os_admin', MIGRATION_DB_PASSWORD: 'pw' },
      false,
    )
    expect(result.settings).toMatchObject({ kind: 'password', user: 'school_os_admin', password: 'pw' })

    const message = messageOf(() =>
      migrationSettings(
        { ...host, MIGRATION_DB_AUTH: 'iam', MIGRATION_DB_USER: 'migrator', MIGRATION_DB_PASSWORD: 'leak-me' },
        false,
      ),
    )
    expect(message).toContain('MIGRATION_DB_PASSWORD: must not be set with MIGRATION_DB_AUTH=iam')
    expect(message).not.toContain('leak-me')
  })

  it('lists every problem', () => {
    const message = messageOf(() =>
      migrationSettings({ MIGRATION_DB_AUTH: 'password', DB_TUNNEL_HOST: '127.0.0.1' }, false),
    )
    for (const name of ['MIGRATION_DB_USER', 'DB_HOST', 'DB_NAME', 'DB_SSL_CA']) expect(message).toContain(name)

    expect(() =>
      migrationSettings({ ...host, MIGRATION_DB_AUTH: 'password', MIGRATION_DB_USER: 'school_os_admin' }, false),
    ).toThrow(/MIGRATION_DB_PASSWORD or MIGRATION_DB_PASSWORD_FILE: exactly one is required/)
    expect(() =>
      migrationSettings(
        { ...host, MIGRATION_DB_AUTH: 'iam', MIGRATION_DB_USER: 'migrator', DB_TUNNEL_HOST: '127.0.0.1' },
        false,
      ),
    ).toThrow(/set both or neither/)
    expect(() =>
      migrationSettings({ ...host, AWS_REGION: '', MIGRATION_DB_AUTH: 'iam', MIGRATION_DB_USER: 'migrator' }, false),
    ).toThrow(/AWS_REGION: is required/)
  })
})
