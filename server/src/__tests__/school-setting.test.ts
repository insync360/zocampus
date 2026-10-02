// app.school_id is only ever set transaction-locally, by withSchool. A session-level SET (or set_config(..., false))
// would outlive its transaction and follow the pooled connection into later queries, so this scan forbids any other
// place in the server from setting it.
import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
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
