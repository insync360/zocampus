// Where the seed CLI connects (src/db/seed/seed-settings.ts): the local URLs, or, through scripts/ops/seed-remote.sh,
// app_user and platform_app on RDS with IAM tokens the script minted into files (never a password in an error).
import { describe, expect, it } from 'vitest'
import { seedSettings, SeedSettingsError } from '../db/seed/seed-settings'

const remote = {
  SEED_DB_AUTH: 'password',
  DB_HOST: 'school-os-staging.cd2owigs0eeh.ap-south-1.rds.amazonaws.com',
  DB_PORT: '5432',
  DB_NAME: 'school_os',
  DB_SSL_CA: '/tmp/release/certs/rds-global-bundle.pem',
  DB_TUNNEL_HOST: '127.0.0.1',
  DB_TUNNEL_PORT: '15432',
  SEED_APP_DB_USER: 'app_user',
  SEED_APP_DB_PASSWORD_FILE: '/tmp/token/app_user',
  SEED_PLATFORM_DB_USER: 'platform_app',
  SEED_PLATFORM_DB_PASSWORD_FILE: '/tmp/token/platform_app',
}

describe('seedSettings', () => {
  it('uses DATABASE_URL and PLATFORM_DATABASE_URL locally', () => {
    expect(seedSettings({ DATABASE_URL: 'postgres://a@h/db', PLATFORM_DATABASE_URL: 'postgres://p@h/db' })).toEqual({
      app: { kind: 'url', url: 'postgres://a@h/db' },
      platform: { kind: 'url', url: 'postgres://p@h/db' },
      remote: false,
    })
    expect(() => seedSettings({ DATABASE_URL: 'postgres://a@h/db' })).toThrow(
      /DATABASE_URL and PLATFORM_DATABASE_URL must be set/,
    )
  })

  it('with SEED_DB_AUTH=password, signs each role in with its own token file, over verified TLS through the tunnel', () => {
    const common = {
      kind: 'password',
      host: remote.DB_HOST,
      port: 5432,
      database: 'school_os',
      caPath: remote.DB_SSL_CA,
      tunnel: { host: '127.0.0.1', port: 15432 },
    }
    expect(seedSettings({ ...remote, DATABASE_URL: 'postgres://ignored@h/db' })).toEqual({
      app: { ...common, user: 'app_user', password: { file: '/tmp/token/app_user' } },
      platform: { ...common, user: 'platform_app', password: { file: '/tmp/token/platform_app' } },
      remote: true,
    })
  })

  it('takes nothing else from the environment: a stray MIGRATION_DB_PASSWORD or AWS_REGION is not used', () => {
    const settings = seedSettings({ ...remote, MIGRATION_DB_PASSWORD: 'stray', MIGRATION_DB_USER: 'migrator' })
    expect(settings.app).toMatchObject({ user: 'app_user', password: { file: '/tmp/token/app_user' } })
  })

  it('names the seed variables (never values) in its errors', () => {
    const { SEED_PLATFORM_DB_PASSWORD_FILE: _file, ...noFile } = remote
    expect(() => seedSettings(noFile)).toThrow(SeedSettingsError)
    expect(() => seedSettings(noFile)).toThrow(/SEED_PLATFORM_DB_PASSWORD_FILE/)
    let message = ''
    try {
      seedSettings({ ...remote, SEED_APP_DB_USER: 'app user; drop', DB_HOST: 'not a host!' })
    } catch (error) {
      message = (error as Error).message
    }
    expect(message).toMatch(/SEED_APP_DB_USER/)
    expect(message).toMatch(/DB_HOST/)
    expect(message).not.toMatch(/MIGRATION_DB/)
    expect(message).not.toContain('drop')
    expect(() => seedSettings({ ...remote, SEED_DB_AUTH: 'iam' })).toThrow(/SEED_DB_AUTH must be "password"/)
  })
})
