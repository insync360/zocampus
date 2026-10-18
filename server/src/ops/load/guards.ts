// The safety rules of the load-test tooling (Prompt 37), as pure functions so they are tested without a database:
// where the synthetic schools may be loaded (a local load database by default, staging only when asked for by name,
// production never) and which schools the tooling may touch (only ones flagged synthetic).
//
// A synthetic school is recognised three ways at once, and all three must hold before a row of it is written or
// deleted: its subdomain is loadtest-NN, its name starts with "LOADTEST ", and its settings carry
// { "synthetic": "load-test" }. It is never the demo school and never a training sandbox.
import type { DbSettings } from '../../db/connection'

export const SYNTHETIC_SUBDOMAIN = /^loadtest-[0-9]{2}$/
export const SYNTHETIC_NAME_PREFIX = 'LOADTEST '
export const SYNTHETIC_SETTING = 'load-test'
/** Sign-ins made for synthetic people: a reserved domain (RFC 2606) no real person can have. */
export const SYNTHETIC_EMAIL_DOMAIN = 'loadtest.invalid'
export const MAX_SYNTHETIC_SCHOOLS = 20

export type LoadTarget = 'local' | 'staging'

export class LoadGuardError extends Error {
  override name = 'LoadGuardError'
}

export interface TargetFacts {
  target: LoadTarget
  /** The app_user connection the tooling will use. */
  app: DbSettings
  /** The platform_app connection (the schools rows and the synthetic flag go through it). Same server and database. */
  platform: DbSettings
  /** True when seed-settings resolved an AWS database through the tunnel (SEED_DB_AUTH=password). */
  remote: boolean
  /** True when the server has the rds_iam role: it is an RDS instance. */
  onRds: boolean
  env: Record<string, string | undefined>
}

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]'])
/** A local load database is named for it, so a developer's working database is never filled with 12,000 students. */
export const LOCAL_DATABASE = /^school_os(_[a-z0-9]+)*_load$/
const STAGING_HOST = /^school-os-staging\.[a-z0-9]+\.ap-south-1\.rds\.amazonaws\.com$/

function urlParts(url: string): { host: string; database: string; port: string } {
  const parsed = new URL(url)
  if (parsed.searchParams.has('host')) throw new LoadGuardError('Refusing: a ?host= in the URL overrides its server.')
  return {
    host: parsed.hostname.toLowerCase(),
    database: decodeURIComponent(parsed.pathname.slice(1)),
    port: parsed.port || '5432',
  }
}

/**
 * Throws unless the connection is one the load tooling may write to. Production is refused whatever is passed: there
 * is no flag for it. Anything that merely looks like production (a name containing "prod") is refused too.
 */
export function assertTargetAllowed({ target, app, platform, remote, onRds, env }: TargetFacts): void {
  const appEnv = (env.APP_ENV ?? '').toLowerCase()
  const describe = (s: DbSettings) =>
    s.kind === 'url'
      ? urlParts(s.url)
      : { host: s.host.toLowerCase(), database: s.database, port: String(s.tunnel?.port ?? s.port) }
  const described = describe(app)
  const other = describe(platform)
  if (
    other.host !== described.host ||
    other.database !== described.database ||
    other.port !== described.port ||
    platform.kind !== app.kind
  ) {
    throw new LoadGuardError(
      'Refusing: the app_user and platform_app connections must name the same server and database ' +
        `(${described.host}/${described.database} and ${other.host}/${other.database}).`,
    )
  }
  const looksLikeProduction = [appEnv, described.host, described.database].some((value) => value.includes('prod'))
  if (looksLikeProduction) {
    throw new LoadGuardError('Refusing: this looks like production. The load tooling never runs against production.')
  }
  if (target === 'local') {
    if (remote || app.kind !== 'url') {
      throw new LoadGuardError('Refusing: --target local uses DATABASE_URL on this machine, not a tunnel to AWS.')
    }
    if (onRds) throw new LoadGuardError('Refusing: this database is on RDS (the rds_iam role exists), not local.')
    if (!LOCAL_HOSTS.has(described.host)) {
      throw new LoadGuardError(`Refusing: --target local needs a database on localhost, not ${described.host}.`)
    }
    if (!LOCAL_DATABASE.test(described.database)) {
      throw new LoadGuardError(
        `Refusing: the local load database must be named school_os_..._load (got ${described.database}). ` +
          'Create one and point DATABASE_URL, PLATFORM_DATABASE_URL and MIGRATION_DATABASE_URL at it.',
      )
    }
    return
  }
  // Staging: only through the operator's tunnel, only when the operator said so twice (the flag and the variable),
  // and only at staging's own database host.
  if (!remote || app.kind === 'url') {
    throw new LoadGuardError('Refusing: --target staging runs through scripts/load/staging-load.sh (the SSM tunnel).')
  }
  if (appEnv !== 'staging') throw new LoadGuardError('Refusing: --target staging needs APP_ENV=staging.')
  if (env.LOAD_TEST_CONFIRM !== 'staging') {
    throw new LoadGuardError("Refusing: --target staging needs LOAD_TEST_CONFIRM=staging (the owner's go-ahead).")
  }
  if (!STAGING_HOST.test(described.host)) {
    throw new LoadGuardError(`Refusing: ${described.host} is not the staging database host.`)
  }
}

export interface SchoolFacts {
  name: string
  subdomain: string
  isDemo: boolean
  isTraining: boolean
  lifecycleState: string
  settings: unknown
}

/** True when a school row carries all three synthetic marks and is neither the demo school nor a sandbox. */
export function isSyntheticSchool(school: SchoolFacts): boolean {
  const flag =
    school.settings && typeof school.settings === 'object'
      ? (school.settings as Record<string, unknown>).synthetic
      : undefined
  return (
    SYNTHETIC_SUBDOMAIN.test(school.subdomain) &&
    school.name.startsWith(SYNTHETIC_NAME_PREFIX) &&
    flag === SYNTHETIC_SETTING &&
    !school.isDemo &&
    !school.isTraining
  )
}

/**
 * Before loading school `subdomain`: nothing there yet is fine; a synthetic school there is fine (a re-run); anything
 * else at that address is somebody's school and stops the run.
 */
export function assertMayLoad(subdomain: string, existing: SchoolFacts | undefined): void {
  if (!SYNTHETIC_SUBDOMAIN.test(subdomain)) {
    throw new LoadGuardError(`Refusing: ${subdomain} is not a load-test address (loadtest-NN).`)
  }
  if (existing && !isSyntheticSchool(existing)) {
    throw new LoadGuardError(
      `Refusing: a school that is not flagged synthetic already has the address ${subdomain}. Nothing was changed.`,
    )
  }
}

/** Before deleting a school's rows (or opening sessions at it): it must be there and flagged synthetic. */
export function assertMayDelete(school: SchoolFacts | undefined, subdomain: string): asserts school is SchoolFacts {
  if (!school) throw new LoadGuardError(`No school at ${subdomain}: nothing to do.`)
  if (!isSyntheticSchool(school)) {
    throw new LoadGuardError(`Refusing: ${subdomain} is not flagged synthetic. Nothing was deleted.`)
  }
}

export function parseSchoolCount(value: string | undefined, fallback: number): number {
  if (value === undefined) return fallback
  const n = Number(value)
  if (value.trim() === '' || !Number.isInteger(n) || n < 1 || n > MAX_SYNTHETIC_SCHOOLS) {
    throw new LoadGuardError(`--schools must be a whole number from 1 to ${MAX_SYNTHETIC_SCHOOLS}.`)
  }
  return n
}
