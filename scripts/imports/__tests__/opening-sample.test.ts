// The opening-balance sample (Prompt 16; docs/backend/import-samples/opening-balances-with-errors.csv) fails the dry
// run on exactly its deliberate rows against the demo school, as the browser check expects.
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { matchColumns } from '../../../shared/import-rules'
import { validateOpeningBalanceRows } from '../../../shared/opening-balance-rules'

const root = new URL('../../../', import.meta.url)

/** The sample's CSV (quoted cells may hold commas; no line breaks inside cells). */
function parseCsv(text: string): string[][] {
  return text
    .split(/\r?\n/)
    .filter((line) => line !== '')
    .map((line) =>
      [...line.matchAll(/("(?:[^"]|"")*"|[^,]*)(,|$)/g)]
        .slice(0, -1)
        .map((m) => m[1]!.replace(/^"|"$/g, '').replace(/""/g, '"')),
    )
}

describe('the opening-balance sample sheet', () => {
  it('3 new (one an advance), errors on rows 5 (name), 6 (no such student), 7 (₹0) and 8 (a date after today)', () => {
    const bytes = readFileSync(new URL('docs/backend/import-samples/opening-balances-with-errors.csv', root))
    const [headers, ...data] = parseCsv(bytes.toString('utf8'))
    const { mapping, ignored } = matchColumns('opening_balances', headers!)
    expect(ignored).toEqual([])
    const demo = JSON.parse(readFileSync(new URL('server/db/seed/aarambh.json', root), 'utf8')) as {
      students: { key: string; admissionNo: string; firstName: string; lastName: string }[]
    }
    const results = validateOpeningBalanceRows(
      data.map((cells, i) => ({
        rowNo: i + 2,
        cells: Object.fromEntries(
          Object.entries(mapping).flatMap(([field, col]) => (col === null ? [] : [[field, cells[col] ?? '']])),
        ),
      })),
      {
        today: '2026-10-03',
        yearLabel: '2026-27',
        students: demo.students.map((s) => ({
          id: s.key,
          admissionNo: s.admissionNo,
          name: `${s.firstName} ${s.lastName}`,
          accountId: `acc-${s.key}`,
          opening: null,
        })),
      },
    )
    expect(results.map((r) => [r.rowNo, r.status, r.errors.map((e) => e.field)])).toEqual([
      [2, 'new', []],
      [3, 'new', []],
      [4, 'new', []],
      [5, 'error', ['studentName']],
      [6, 'error', ['admissionNo']],
      [7, 'error', ['amount']],
      [8, 'error', ['asOf']],
    ])
    expect(results.filter((r) => r.status === 'new').map((r) => r.record!.amountPaise)).toEqual([
      450_000, -120_000, 250_000,
    ])
  })
})
