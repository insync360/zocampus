// Prompt 37: where the load tooling may run and which schools it may touch.
import { describe, expect, it } from 'vitest'
import type { DbSettings } from '../db/connection'
import {
  assertMayDelete,
  assertMayLoad,
  assertTargetAllowed,
  isSyntheticSchool,
  LoadGuardError,
  parseSchoolCount,
  type SchoolFacts,
  type TargetFacts,
} from '../ops/load/guards'

const url = (database: string, host = 'localhost'): DbSettings => ({
  kind: 'url',
  url: `postgres://app_user:pw@${host}:5432/${database}`,
})
const rds = (host: string): DbSettings => ({
  kind: 'password',
  host,
  port: 5432,
  database: 'school_os',
  user: 'app_user',
  caPath: 'ca.pem',
  password: { file: 'token' },
  tunnel: { host: '127.0.0.1', port: 15432 },
})
const STAGING = 'school-os-staging.cabc123xyz.ap-south-1.rds.amazonaws.com'
const PRODUCTION = 'school-os-production.cabc123xyz.ap-south-1.rds.amazonaws.com'
const local = (over: Partial<TargetFacts> = {}): TargetFacts => ({
  target: 'local',
  app: url('school_os_p37_load'),
  platform: url('school_os_p37_load'),
  remote: false,
  onRds: false,
  env: {},
  ...over,
})
const staging = (over: Partial<TargetFacts> = {}): TargetFacts => ({
  target: 'staging',
  app: rds(STAGING),
  platform: rds(STAGING),
  remote: true,
  onRds: true,
  env: { APP_ENV: 'staging', LOAD_TEST_CONFIRM: 'staging' },
  ...over,
})

describe('assertTargetAllowed: local', () => {
  it('allows a local database named for load tests', () => {
    expect(() => assertTargetAllowed(local())).not.toThrow()
    expect(() =>
      assertTargetAllowed(
        local({ app: url('school_os_load', '127.0.0.1'), platform: url('school_os_load', '127.0.0.1') }),
      ),
    ).not.toThrow()
  })

  it("refuses a developer's working database, the test database and any other name", () => {
    for (const name of ['school_os', 'school_os_p37', 'school_os_test', 'school_os_p37_test', 'load', 'x_load']) {
      expect(() => assertTargetAllowed(local({ app: url(name), platform: url(name) }))).toThrow(
        /must be named school_os_..._load/,
      )
    }
  })

  it('refuses a database that is not on this machine', () => {
    expect(() =>
      assertTargetAllowed(
        local({ app: url('school_os_load', 'db.example.com'), platform: url('school_os_load', 'db.example.com') }),
      ),
    ).toThrow(/localhost/)
    expect(() =>
      assertTargetAllowed(local({ app: url('school_os_load', STAGING), platform: url('school_os_load', STAGING) })),
    ).toThrow(/localhost/)
  })

  it('refuses RDS and the tunnel even when the name fits', () => {
    expect(() => assertTargetAllowed(local({ onRds: true }))).toThrow(/RDS/)
    expect(() => assertTargetAllowed(local({ remote: true }))).toThrow(/not a tunnel/)
    expect(() => assertTargetAllowed(local({ app: rds(STAGING), platform: rds(STAGING), remote: true }))).toThrow(
      /not a tunnel/,
    )
  })
})

describe('assertTargetAllowed: both connections', () => {
  it("refuses a platform connection to another database (a developer's own, say)", () => {
    expect(() => assertTargetAllowed(local({ platform: url('school_os_p37') }))).toThrow(/same server and database/)
    expect(() => assertTargetAllowed(local({ platform: url('school_os_p37_load', 'db.example.com') }))).toThrow(
      /same server and database/,
    )
    expect(() => assertTargetAllowed(staging({ platform: rds(PRODUCTION) }))).toThrow(/same server and database/)
    const otherPort: DbSettings = { kind: 'url', url: 'postgres://platform_app:pw@localhost:5433/school_os_p37_load' }
    expect(() => assertTargetAllowed(local({ platform: otherPort }))).toThrow(/same server and database/)
    const hostOverride: DbSettings = {
      kind: 'url',
      url: 'postgres://app_user:pw@localhost/school_os_load?host=10.0.0.5',
    }
    expect(() => assertTargetAllowed(local({ app: hostOverride, platform: hostOverride }))).toThrow(/overrides/)
  })
})

describe('assertTargetAllowed: staging', () => {
  it('allows staging only through the tunnel, with APP_ENV and the confirmation', () => {
    expect(() => assertTargetAllowed(staging())).not.toThrow()
  })

  it('refuses without the confirmation, or with any other value of it', () => {
    expect(() => assertTargetAllowed(staging({ env: { APP_ENV: 'staging' } }))).toThrow(/LOAD_TEST_CONFIRM/)
    expect(() => assertTargetAllowed(staging({ env: { APP_ENV: 'staging', LOAD_TEST_CONFIRM: 'yes' } }))).toThrow(
      /LOAD_TEST_CONFIRM/,
    )
  })

  it("refuses a URL connection and a host that is not staging's", () => {
    expect(() =>
      assertTargetAllowed(staging({ app: url('school_os_load'), platform: url('school_os_load'), remote: false })),
    ).toThrow(/tunnel/)
    expect(() => assertTargetAllowed(staging({ app: rds('db.example.com'), platform: rds('db.example.com') }))).toThrow(
      /not the staging database host/,
    )
    expect(() => assertTargetAllowed(staging({ env: { LOAD_TEST_CONFIRM: 'staging' } }))).toThrow(/APP_ENV=staging/)
  })
})

describe('assertTargetAllowed: production', () => {
  it('is refused under every target and every flag', () => {
    const attempts: TargetFacts[] = [
      staging({ app: rds(PRODUCTION), platform: rds(PRODUCTION) }),
      staging({
        app: rds(PRODUCTION),
        platform: rds(PRODUCTION),
        env: { APP_ENV: 'production', LOAD_TEST_CONFIRM: 'staging' },
      }),
      staging({ env: { APP_ENV: 'production', LOAD_TEST_CONFIRM: 'staging' } }),
      staging({ env: { APP_ENV: 'Production', LOAD_TEST_CONFIRM: 'production' } }),
      local({ app: rds(PRODUCTION), platform: rds(PRODUCTION), remote: true }),
      local({ env: { APP_ENV: 'production' } }),
      local({ app: url('school_os_prod_load'), platform: url('school_os_prod_load') }),
      local({ app: url('school_os_load', 'prod-db.internal'), platform: url('school_os_load', 'prod-db.internal') }),
    ]
    for (const facts of attempts) {
      expect(() => assertTargetAllowed(facts)).toThrow(/production/)
      expect(() => assertTargetAllowed(facts)).toThrow(LoadGuardError)
    }
  })
})

const synthetic: SchoolFacts = {
  name: 'LOADTEST School 01',
  subdomain: 'loadtest-01',
  isDemo: false,
  isTraining: false,
  lifecycleState: 'setup',
  settings: { synthetic: 'load-test' },
}

describe('synthetic schools', () => {
  it('needs the address, the name and the flag together', () => {
    expect(isSyntheticSchool(synthetic)).toBe(true)
    expect(isSyntheticSchool({ ...synthetic, subdomain: 'aarambh' })).toBe(false)
    expect(isSyntheticSchool({ ...synthetic, subdomain: 'loadtest-1' })).toBe(false)
    expect(isSyntheticSchool({ ...synthetic, subdomain: 'loadtest-01x' })).toBe(false)
    expect(isSyntheticSchool({ ...synthetic, name: 'Loadtest Public School' })).toBe(false)
    expect(isSyntheticSchool({ ...synthetic, settings: {} })).toBe(false)
    expect(isSyntheticSchool({ ...synthetic, settings: null })).toBe(false)
    expect(isSyntheticSchool({ ...synthetic, settings: { synthetic: true } })).toBe(false)
  })

  it('is never the demo school or a training sandbox', () => {
    expect(isSyntheticSchool({ ...synthetic, isDemo: true })).toBe(false)
    expect(isSyntheticSchool({ ...synthetic, isTraining: true })).toBe(false)
  })

  it('loads only at a load-test address that is free or already synthetic', () => {
    expect(() => assertMayLoad('loadtest-01', undefined)).not.toThrow()
    expect(() => assertMayLoad('loadtest-01', synthetic)).not.toThrow()
    expect(() => assertMayLoad('aarambh', undefined)).toThrow(/not a load-test address/)
    // A real school that somehow took the address: untouched.
    expect(() => assertMayLoad('loadtest-01', { ...synthetic, settings: {} })).toThrow(/not flagged synthetic/)
    expect(() => assertMayLoad('loadtest-01', { ...synthetic, name: 'St Mary School' })).toThrow(
      /not flagged synthetic/,
    )
  })

  it('deletes only a school that is there and flagged', () => {
    expect(() => assertMayDelete(synthetic, 'loadtest-01')).not.toThrow()
    expect(() => assertMayDelete(undefined, 'loadtest-01')).toThrow(/nothing to do/)
    expect(() => assertMayDelete({ ...synthetic, settings: {} }, 'loadtest-01')).toThrow(/Nothing was deleted/)
    expect(() => assertMayDelete({ ...synthetic, isDemo: true }, 'loadtest-01')).toThrow(/Nothing was deleted/)
  })
})

describe('parseSchoolCount', () => {
  it('takes 1 to 20', () => {
    expect(parseSchoolCount(undefined, 10)).toBe(10)
    expect(parseSchoolCount('3', 10)).toBe(3)
    for (const bad of ['0', '21', '2.5', 'ten', '-1', '']) expect(() => parseSchoolCount(bad, 10)).toThrow(/1 to 20/)
  })
})
