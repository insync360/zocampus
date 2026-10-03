// Jobs are only ever put on a queue through src/jobs/enqueue.ts, which takes the school from a SchoolScope and allows
// ids-only payloads. These scans fail if other server code could reach pg-boss to send a job:
// - pg-boss may be imported only in src/jobs/** and src/db/jobs-schema.ts (the migrate step);
// - the running instance (jobs.boss()) may be used only there too;
// - nothing but enqueue.ts may send or publish (in any spelling: aliasing, element access) or write job tables in SQL.
import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const SRC = fileURLToPath(new URL('..', import.meta.url))

const PG_BOSS_ALLOWED = (file: string) => file.startsWith('jobs/') || file === 'db/jobs-schema.ts'
const SEND_ALLOWED = new Set(['jobs/enqueue.ts'])

const IMPORTS_PG_BOSS = /\bfrom\s+['"]pg-boss['"]|\brequire\(\s*['"]pg-boss['"]\s*\)|\bimport\(\s*['"]pg-boss['"]\s*\)/
const USES_INSTANCE = /\.boss\s*\(\s*\)|\bgetBoss\s*\(/
// Any property access to a send-like method (call or not, so aliasing counts), element access, the Drizzle adapter,
// or SQL naming a job table.
const SENDS_JOBS = new RegExp(
  [
    String.raw`\.\s*(send|sendAfter|sendThrottled|sendDebounced|publish)\b`,
    String.raw`\[\s*['"\x60](send|sendAfter|sendThrottled|sendDebounced|publish|insert)['"\x60]\s*\]`,
    String.raw`\b(boss|pgBoss|instance|queue)\b[\w.()!?\s]{0,40}\.\s*insert\s*\(`,
    String.raw`\{[^{}]*\b(send|sendAfter|sendThrottled|sendDebounced|publish)\b[^{}]*\}\s*=`, // destructuring
    String.raw`\bfromDrizzle\s*\(`,
    String.raw`\bjob_common\b`,
    String.raw`INSERT\s+INTO\s+[\w."$\x7b\x7d]*\bjob\b`,
  ].join('|'),
  'i',
)

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) return entry.name === '__tests__' ? [] : sourceFiles(path)
    return entry.name.endsWith('.ts') ? [path] : []
  })
}

const files = () =>
  sourceFiles(SRC).map((file) => ({
    name: relative(SRC, file).split('\\').join('/'),
    text: readFileSync(file, 'utf8'),
  }))

describe('enqueueing jobs', () => {
  it('the scans recognise the ways a job could be sent', () => {
    for (const text of [
      'await boss.send(queue, data)',
      'await pgBoss.send(queue, data)',
      'const send = boss.send; await send(q, d)', // aliasing
      'const { send } = instance', // destructuring
      'getBoss().send(q, d)',
      "boss['send'](q, d)",
      'boss[`publish`](event, d)',
      'await boss.publish(event, d)',
      'this.boss.insert([job])',
      'jobs.boss()!.sendAfter(q, d, {}, 60)',
      "boss.send('q', d, { db: fromDrizzle(tx, sql) })",
      'INSERT INTO pgboss.job (name, data) VALUES',
      'INSERT INTO pgboss.job_common (name, data) VALUES',
      'INSERT INTO ${schema}.job_common SELECT',
    ]) {
      expect(SENDS_JOBS.test(text) || USES_INSTANCE.test(text), text).toBe(true)
    }
    expect(SENDS_JOBS.test('await tx.insert(students).values(rows)')).toBe(false)
    expect(SENDS_JOBS.test('c.json({ sent: true })')).toBe(false)
    for (const text of [
      "import { PgBoss } from 'pg-boss'",
      "const b = await import('pg-boss')",
      "require('pg-boss')",
    ]) {
      expect(IMPORTS_PG_BOSS.test(text), text).toBe(true)
    }
    expect(USES_INSTANCE.test('deps.jobs.boss()!.getQueues()')).toBe(true)
  })

  it('pg-boss is imported only in src/jobs/** and src/db/jobs-schema.ts', () => {
    expect(
      files()
        .filter((f) => !PG_BOSS_ALLOWED(f.name) && IMPORTS_PG_BOSS.test(f.text))
        .map((f) => f.name),
    ).toEqual([])
  })

  it('the running pg-boss instance is used only there', () => {
    expect(
      files()
        .filter((f) => !PG_BOSS_ALLOWED(f.name) && USES_INSTANCE.test(f.text))
        .map((f) => f.name),
    ).toEqual([])
  })

  it('jobs are sent only by src/jobs/enqueue.ts', () => {
    const offenders = files().filter(
      (f) => !SEND_ALLOWED.has(f.name) && f.name !== 'db/jobs-schema.ts' && SENDS_JOBS.test(f.text),
    )
    expect(offenders.map((f) => f.name)).toEqual([])
    // jobs-schema.ts only names job_common in its table-name pattern; it never sends.
    const schema = files().find((f) => f.name === 'db/jobs-schema.ts')!
    expect(/\.\s*(send|sendAfter|sendThrottled|sendDebounced|publish)\b|fromDrizzle/.test(schema.text)).toBe(false)
  })
})
