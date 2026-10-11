// The first platform owner (task platform-owner-bootstrap), the parts that need no database: the seed's guard that
// keeps the demo owner local, the ops command's arguments and settings, and the link's shape. The database side
// (issuing, one-time use, expiry, reissue, the enrolment itself, audit and logs) is integration/platform-enrolment.test.ts.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { enrolmentLink, maskEmail } from '../auth/platform-owner'
import { demoPlatformOwnerAllowed, SeedRefusedError } from '../db/seed/demo'
import { ownerSettings, parseOwnerArgs, UsageError } from '../ops/platform-owner'

const pw = 'demo-platform-local-only'

describe('demoPlatformOwnerAllowed: the demo platform owner is local only', () => {
  const local = { nodeEnv: 'development', appEnv: undefined, onRds: false, remote: false, password: pw }

  it('allows local development and tests with a password, and does nothing without one', () => {
    expect(demoPlatformOwnerAllowed(local)).toBe(true)
    expect(demoPlatformOwnerAllowed({ ...local, nodeEnv: 'test' })).toBe(true)
    expect(demoPlatformOwnerAllowed({ ...local, appEnv: '' })).toBe(true)
    // No password: no owner, wherever it runs (the seed of a real environment goes on without one).
    for (const env of ['staging', 'production']) {
      expect(
        demoPlatformOwnerAllowed({
          nodeEnv: 'production',
          appEnv: env,
          onRds: true,
          remote: true,
          password: undefined,
        }),
      ).toBe(false)
    }
  })

  it('stops the seed when a password is set anywhere but a local database', () => {
    for (const unsafe of [
      { ...local, appEnv: 'staging' },
      { ...local, appEnv: 'production' },
      { ...local, onRds: true },
      { ...local, remote: true },
      { ...local, nodeEnv: 'production' },
      { ...local, nodeEnv: undefined },
      { nodeEnv: 'production', appEnv: 'staging', onRds: true, remote: true, password: pw },
    ]) {
      expect(() => demoPlatformOwnerAllowed(unsafe), JSON.stringify(unsafe)).toThrow(SeedRefusedError)
    }
  })

  it('the seed decides before loading anything, and creates a platform user only behind the guard', () => {
    const source = readFileSync(join(import.meta.dirname, '..', 'db', 'seed', 'seed-cli.ts'), 'utf8')
    const guard = source.indexOf('demoPlatformOwnerAllowed({')
    const load = source.indexOf('await loadSchool(')
    expect(guard).toBeGreaterThan(0)
    expect(guard).toBeLessThan(load)
    // Two call sites (the owner, and Prompt 33's local support user), both inside `if (demoOwner && platformPassword)`;
    // the support user is behind the local-machine guard as well.
    expect(source.match(/seedPlatformUser\(/g)).toHaveLength(2)
    const guarded = source.slice(source.indexOf('if (demoOwner && platformPassword)'))
    expect(guarded.match(/seedPlatformUser\(/g)).toHaveLength(2)
    const support = guarded.indexOf("role: 'support'")
    expect(support).toBeGreaterThan(guarded.indexOf('if (usageDemoAllowed({'))
  })
})

describe('parseOwnerArgs', () => {
  it('reads --email, --name and --reissue', () => {
    expect(parseOwnerArgs(['--email', 'a@b.in'])).toEqual({ email: 'a@b.in', name: undefined, reissue: false })
    expect(parseOwnerArgs(['--reissue', '--name', 'Ganesh P', '--email', 'a@b.in'])).toEqual({
      email: 'a@b.in',
      name: 'Ganesh P',
      reissue: true,
    })
  })

  it('refuses a missing or bad email, a flag without its value and anything unknown', () => {
    for (const argv of [[], ['--email'], ['--email', '--reissue'], ['--email', 'nope'], ['--email', 'a@b.in', '-x']]) {
      expect(() => parseOwnerArgs(argv), argv.join(' ')).toThrow(UsageError)
    }
  })
})

describe('ownerSettings', () => {
  const remote = {
    OPS_DB_AUTH: 'password',
    OPS_PLATFORM_DB_USER: 'platform_app',
    OPS_PLATFORM_DB_PASSWORD_FILE: __filename,
    DB_HOST: 'school-os-staging.abc.ap-south-1.rds.amazonaws.com',
    DB_PORT: '5432',
    DB_NAME: 'school_os',
    DB_SSL_CA: __filename,
    DB_TUNNEL_HOST: '127.0.0.1',
    DB_TUNNEL_PORT: '15432',
    NODE_ENV: 'production',
    APP_ENV: 'staging',
    APP_BASE_URL: 'https://d111.cloudfront.net',
  }

  it('locally: PLATFORM_DATABASE_URL, and the link on APP_BASE_URL or the first app origin', () => {
    const url = 'postgres://platform_app:x@localhost:5432/school_os'
    expect(ownerSettings({ PLATFORM_DATABASE_URL: url, APP_BASE_URL: 'http://localhost:5195' })).toEqual({
      platform: { kind: 'url', url },
      remote: false,
      origin: 'http://localhost:5195',
    })
    expect(
      ownerSettings({ PLATFORM_DATABASE_URL: url, APP_ORIGINS: 'http://localhost:5195,http://localhost:5199' }).origin,
    ).toBe('http://localhost:5195')
    expect(ownerSettings({ PLATFORM_DATABASE_URL: url }).origin).toBe('http://localhost:5173')
    expect(() => ownerSettings({})).toThrow(/PLATFORM_DATABASE_URL/)
  })

  it('through the tunnel: platform_app with its token file, https APP_BASE_URL and APP_ENV required', () => {
    const settings = ownerSettings(remote)
    expect(settings.remote).toBe(true)
    expect(settings.origin).toBe('https://d111.cloudfront.net')
    expect(settings.platform).toMatchObject({ kind: 'password' })
    expect(() => ownerSettings({ ...remote, APP_BASE_URL: 'http://d111.cloudfront.net' })).toThrow(/https/)
    expect(() => ownerSettings({ ...remote, APP_BASE_URL: '' })).toThrow(/APP_BASE_URL is required/)
    expect(() => ownerSettings({ ...remote, APP_BASE_URL: 'https://x.in/path' })).toThrow(/no path/)
    expect(() => ownerSettings({ ...remote, APP_ENV: 'dev' })).toThrow(/APP_ENV/)
    expect(() => ownerSettings({ ...remote, OPS_PLATFORM_DB_PASSWORD_FILE: '' })).toThrow(
      /OPS_PLATFORM_DB_PASSWORD_FILE/,
    )
    expect(() => ownerSettings({ ...remote, OPS_DB_AUTH: 'iam' })).toThrow(/OPS_DB_AUTH/)
    // A stray local URL never wins over the tunnel.
    expect(ownerSettings({ ...remote, PLATFORM_DATABASE_URL: 'postgres://local' }).platform.kind).toBe('password')
  })
})

describe('the link and the masked email', () => {
  it('puts the token in the fragment of /platform/enrol', () => {
    expect(enrolmentLink('https://app.zocampus.in/', 'T'.repeat(43))).toBe(
      `https://app.zocampus.in/platform/enrol#token=${'T'.repeat(43)}`,
    )
  })

  it('masks all but the first letter of the address', () => {
    expect(maskEmail('ganesh@zocampus.in')).toBe('g***@zocampus.in')
  })
})
