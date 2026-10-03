// app.school_id is only ever set transaction-locally, by withSchool. A session-level SET (or set_config(..., false))
// would outlive its transaction and follow the pooled connection into later queries, so this scan forbids any other
// place in the server from setting it.
import { readdirSync, readFileSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const SRC = fileURLToPath(new URL('..', import.meta.url))
const ALLOWED = new Set(['db/school-scope.ts'])
// SET [SESSION|LOCAL] app.school_id, quoted ("app.school_id", "app"."school_id") or not, ALTER ... SET, set_config().
const SETS_SCHOOL =
  /\bSET\s+(SESSION\s+|LOCAL\s+)?"?app"?\s*\.\s*"?school_id\b|set_config\(\s*['"]app\.school_id['"]|\bRESET\s+"?app"?\s*\.\s*"?school_id/i

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) return entry.name === '__tests__' ? [] : sourceFiles(path)
    return entry.name.endsWith('.ts') ? [path] : []
  })
}

describe('app.school_id', () => {
  it('the scan catches every way of setting it', () => {
    for (const text of [
      'SET app.school_id = x',
      'set local app.school_id to x',
      'SET SESSION "app.school_id" = x',
      'SET "app"."school_id" = x',
      "SELECT set_config('app.school_id', $1, false)",
      'ALTER ROLE app_user SET app.school_id = x',
    ]) {
      expect(SETS_SCHOOL.test(text), text).toBe(true)
    }
    expect(SETS_SCHOOL.test("current_setting('app.school_id', true)")).toBe(false)
  })

  it('is set only by withSchool (src/db/school-scope.ts)', () => {
    const offenders = sourceFiles(SRC)
      .map((file) => relative(SRC, file).split('\\').join('/'))
      .filter((file) => !ALLOWED.has(file) && SETS_SCHOOL.test(readFileSync(join(SRC, file), 'utf8')))
    expect(offenders).toEqual([])
  })

  it('withSchool sets it for the transaction only', () => {
    const scope = readFileSync(join(SRC, 'db/school-scope.ts'), 'utf8')
    expect(scope).toContain("set_config('app.school_id', ${schoolId}, true)")
  })
})

// The transaction's actor (migration 0005) is read by the permission tables' RESTRICTIVE policies, so it gets the
// same treatment: only withSchool sets it, and the system actor (which may write a school's default permissions
// without a person) is used only where defaults are written.
const SETS_ACTOR = /\bSET\s+(SESSION\s+|LOCAL\s+)?"?app"?\s*\.\s*"?actor_|set_config\(\s*['"]app\.actor_/i
const SYSTEM_ACTOR_USERS = [/^db\/school-scope\.ts$/, /^db\/seed\//, /^permissions\/defaults\.ts$/]

describe('app.actor_id and app.actor_role', () => {
  it('are set only by withSchool', () => {
    expect(SETS_ACTOR.test("set_config('app.actor_role', $1, true)")).toBe(true)
    expect(SETS_ACTOR.test('SET LOCAL app.actor_id = x')).toBe(true)
    const offenders = sourceFiles(SRC)
      .map((file) => relative(SRC, file).split(sep).join('/'))
      .filter((file) => !ALLOWED.has(file) && SETS_ACTOR.test(readFileSync(join(SRC, file), 'utf8')))
    expect(offenders).toEqual([])
  })

  it('the system actor is used only to write defaults (the seed and src/permissions/defaults.ts)', () => {
    const offenders = sourceFiles(SRC)
      .map((file) => relative(SRC, file).split(sep).join('/'))
      .filter((file) => !SYSTEM_ACTOR_USERS.some((p) => p.test(file)))
      .filter((file) => /\bSYSTEM_ACTOR\b|role:\s*['"]system['"]/.test(readFileSync(join(SRC, file), 'utf8')))
    expect(offenders).toEqual([])
  })
})
