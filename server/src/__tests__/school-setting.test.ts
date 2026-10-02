// app.school_id is only ever set transaction-locally, by withSchool. A session-level SET (or set_config(..., false))
// would outlive its transaction and follow the pooled connection into later queries, so this scan forbids any other
// place in the server from setting it.
import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const SRC = fileURLToPath(new URL('..', import.meta.url))
const ALLOWED = new Set(['db/school-scope.ts'])
const SETS_SCHOOL = /\bSET\s+(SESSION\s+|LOCAL\s+)?app\.school_id\b|set_config\(\s*'app\.school_id'/i

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) return entry.name === '__tests__' ? [] : sourceFiles(path)
    return entry.name.endsWith('.ts') ? [path] : []
  })
}

describe('app.school_id', () => {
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
