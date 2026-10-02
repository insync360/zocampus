import { describe, expect, it } from 'vitest'
import { ConfigError, loadConfig } from '../config'

const base = { DATABASE_URL: 'postgres://u:secret-password@localhost:5432/db' }

describe('loadConfig', () => {
  it('applies the defaults', () => {
    const config = loadConfig(base)
    expect(config).toEqual({
      nodeEnv: 'development',
      port: 3000,
      databaseUrl: base.DATABASE_URL,
      platformDatabaseUrl: undefined,
      logLevel: 'info',
      releaseSha: 'dev',
      sentryDsn: undefined,
      appOrigins: [],
      trustedProxyHops: 0,
    })
  })

  it('reads every variable', () => {
    const config = loadConfig({
      ...base,
      NODE_ENV: 'production',
      PORT: '8080',
      LOG_LEVEL: 'warn',
      RELEASE_SHA: 'a'.repeat(40),
      SENTRY_DSN: 'https://abc@o1.ingest.sentry.io/2',
      APP_ORIGINS: 'https://demo.schoolos.in, http://localhost:5173',
      TRUSTED_PROXY_HOPS: '2',
      PLATFORM_DATABASE_URL: 'postgres://platform_app@db.internal:5432/school_os',
    })
    expect(config).toMatchObject({
      platformDatabaseUrl: 'postgres://platform_app@db.internal:5432/school_os',
      nodeEnv: 'production',
      port: 8080,
      logLevel: 'warn',
      releaseSha: 'a'.repeat(40),
      sentryDsn: 'https://abc@o1.ingest.sentry.io/2',
      appOrigins: ['https://demo.schoolos.in', 'http://localhost:5173'],
      trustedProxyHops: 2,
    })
  })

  it('treats empty strings as unset, so an empty SENTRY_DSN= line disables Sentry', () => {
    const config = loadConfig({ ...base, SENTRY_DSN: '', RELEASE_SHA: '', APP_ORIGINS: '' })
    expect(config.sentryDsn).toBeUndefined()
    expect(config.releaseSha).toBe('dev')
    expect(config.appOrigins).toEqual([])
  })

  it('fails fast with every problem listed and no values echoed', () => {
    let error: unknown
    try {
      loadConfig({
        DATABASE_URL: 'mysql://u:secret-password@h/db',
        PORT: 'eighty',
        NODE_ENV: 'staging',
        APP_ORIGINS: 'https://ok.example, not a url, https://x.example/path',
      })
    } catch (e) {
      error = e
    }
    expect(error).toBeInstanceOf(ConfigError)
    const message = (error as Error).message
    expect(message).toMatch(/^Invalid configuration/)
    expect(message).toContain('DATABASE_URL')
    expect(message).toContain('PORT')
    expect(message).toContain('NODE_ENV')
    expect(message).toContain('APP_ORIGINS')
    expect(message).not.toContain('secret-password')
  })

  it('rejects a PLATFORM_DATABASE_URL that is not a postgres URL', () => {
    expect(() => loadConfig({ ...base, PLATFORM_DATABASE_URL: 'mysql://x@h/db' })).toThrow(/PLATFORM_DATABASE_URL/)
  })

  it('requires DATABASE_URL', () => {
    expect(() => loadConfig({})).toThrow(/DATABASE_URL/)
  })

  it('rejects an out-of-range port and an unknown log level', () => {
    expect(() => loadConfig({ ...base, PORT: '70000' })).toThrow(/PORT/)
    expect(() => loadConfig({ ...base, LOG_LEVEL: 'loud' })).toThrow(/LOG_LEVEL/)
  })
})
