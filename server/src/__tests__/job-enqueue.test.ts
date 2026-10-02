// Jobs are only ever put on a queue through src/jobs/enqueue.ts, which takes the school from a SchoolScope and allows
// ids-only payloads. This scan fails if any other server code sends or inserts pg-boss jobs.
import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const SRC = fileURLToPath(new URL('..', import.meta.url))
const ALLOWED = new Set(['jobs/enqueue.ts'])
// boss.send(...), instance.sendAfter(...), this.boss.insert(...), fromDrizzle(...), or raw SQL into a job table.
const SENDS_JOBS =
  /\b(boss|instance|queue)\b[\w.()!?\s]{0,40}\.(send|sendAfter|sendThrottled|sendDebounced|insert)\s*\(|\bfromDrizzle\s*\(|INSERT\s+INTO\s+[\w."${}]*\bjob\b/i

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) return entry.name === '__tests__' ? [] : sourceFiles(path)
    return entry.name.endsWith('.ts') ? [path] : []
  })
}

describe('enqueueing jobs', () => {
  it('the scan recognises the ways a job could be sent', () => {
    for (const text of [
      'await boss.send(queue, data)',
      'this.boss.insert([job])',
      'jobs.boss()!.sendAfter(q, d, {}, 60)',
      "boss.send('q', d, { db: fromDrizzle(tx, sql) })",
      'INSERT INTO pgboss.job (name, data) VALUES',
    ]) {
      expect(SENDS_JOBS.test(text), text).toBe(true)
    }
    expect(SENDS_JOBS.test('await tx.insert(students).values(rows)')).toBe(false)
  })

  it('happens only in src/jobs/enqueue.ts', () => {
    const offenders = sourceFiles(SRC)
      .map((file) => relative(SRC, file).split('\\').join('/'))
      .filter((file) => !ALLOWED.has(file) && SENDS_JOBS.test(readFileSync(join(SRC, file), 'utf8')))
    expect(offenders).toEqual([])
  })
})
