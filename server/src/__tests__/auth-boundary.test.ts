// The identity tables (users, user_credentials, sessions, app_refresh_tokens, otp_challenges, auth_lockouts) have no row-level security:
// sign-in reads them before any school is known. In exchange, only sign-in code may touch them. This scan fails if
// anything outside src/auth/**, the table definitions and the seed (with the load test's synthetic-school seed,
// src/ops/load, which never runs in the API: it opens and ends synthetic people's sessions) reaches them: by
// importing their Drizzle tables, through Drizzle's relational API, or by naming them in SQL.
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const SRC = fileURLToPath(new URL('..', import.meta.url))
const ALLOWED = [
  /^auth\//,
  /^db\/auth-schema\.ts$/,
  /^db\/schema\.ts$/,
  /^db\/seed\//,
  /^ops\/load\/seed\.ts$/,
  /^__tests__\//,
]

const TABLES = ['users', 'user_credentials', 'sessions', 'app_refresh_tokens', 'otp_challenges', 'auth_lockouts']
const DRIZZLE = ['users', 'userCredentials', 'sessions', 'appRefreshTokens', 'otpChallenges', 'authLockouts']

const IMPORTS = new RegExp(
  String.raw`import\s*\{[^}]*\b(${DRIZZLE.join('|')})\b[^}]*\}\s*from\s*['"][^'"]*auth-schema['"]`,
)
const RELATIONAL = new RegExp(String.raw`\.query\.(${DRIZZLE.join('|')})\b`)
const SQL_NAME = new RegExp(String.raw`\b(FROM|JOIN|INTO|UPDATE|TABLE)\s+"?(${TABLES.join('|')})\b`, 'i')

export function reachesIdentityTables(source: string): boolean {
  return IMPORTS.test(source) || RELATIONAL.test(source) || SQL_NAME.test(source)
}

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name)
    return statSync(path).isDirectory() ? files(path) : path.endsWith('.ts') ? [path] : []
  })
}

describe('the identity tables', () => {
  it('the scan recognises each way in', () => {
    expect(reachesIdentityTables(`import { users } from '../db/auth-schema'`)).toBe(true)
    expect(reachesIdentityTables(`import { platformUsers, sessions } from '../db/auth-schema'`)).toBe(true)
    expect(reachesIdentityTables(`db.query.userCredentials.findMany()`)).toBe(true)
    expect(reachesIdentityTables('sql`SELECT phone FROM users`')).toBe(true)
    expect(reachesIdentityTables('sql`select * from otp_challenges`')).toBe(true)
    expect(reachesIdentityTables(`import { appRefreshTokens } from '../db/auth-schema'`)).toBe(true)
    expect(reachesIdentityTables('sql`UPDATE app_refresh_tokens SET used_at = now()`')).toBe(true)
    expect(reachesIdentityTables(`import { userRoles } from '../db/auth-schema'`)).toBe(false)
    expect(reachesIdentityTables(`// the users of this screen`)).toBe(false)
  })

  it('are reached only from src/auth/**, the schema and the seed', () => {
    const offenders = files(SRC)
      .map((path) => relative(SRC, path).split(sep).join('/'))
      .filter((path) => !ALLOWED.some((pattern) => pattern.test(path)))
      .filter((path) => reachesIdentityTables(readFileSync(join(SRC, path), 'utf8')))
    expect(offenders).toEqual([])
  })
})
