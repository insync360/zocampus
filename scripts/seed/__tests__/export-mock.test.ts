// The committed demo-school seed must match the UI's mock data. Runs the export tool in --check mode with tsx (the
// tool needs the app's @/ alias, which Vitest deliberately doesn't have).
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const ROOT = fileURLToPath(new URL('../../..', import.meta.url))
const TSX = fileURLToPath(new URL('../../../node_modules/tsx/dist/cli.mjs', import.meta.url))

describe('scripts/seed/export-mock.ts', () => {
  it('the committed server/db/seed/aarambh.json matches src/mock', () => {
    const run = spawnSync(
      process.execPath,
      [TSX, '--tsconfig', 'scripts/seed/tsconfig.json', 'scripts/seed/export-mock.ts', '--check'],
      { cwd: ROOT, encoding: 'utf8' },
    )
    expect(run.status, run.stderr).toBe(0)
    expect(run.stdout).toContain('160 students, 299 guardians, 36 staff')
  }, 30_000)

  it('the server’s fee rules give all 160 demo accounts exactly the mock’s figures (Prompt 16)', () => {
    const run = spawnSync(
      process.execPath,
      [TSX, '--tsconfig', 'scripts/seed/tsconfig.json', 'scripts/seed/fee-figures.ts'],
      { cwd: ROOT, encoding: 'utf8' },
    )
    expect(run.status, run.stderr).toBe(0)
    expect(run.stdout).toContain('all 160 fee accounts match the mock')
  }, 30_000)

  it('holds the demo school the prompt expects', () => {
    const data = JSON.parse(readFileSync(new URL('../../../server/db/seed/aarambh.json', import.meta.url), 'utf8'))
    expect(data.school).toMatchObject({ name: 'Aarambh Public School', subdomain: 'aarambh', board: 'CBSE' })
    expect(data.students).toHaveLength(160)
    expect(data.guardians).toHaveLength(299)
    expect(data.staff).toHaveLength(36)
    // The four sample sections first, then the rest of the school on paper (Prompt 14).
    expect(data.sections.slice(0, 4).map((s: { key: string }) => s.key)).toEqual([
      'sec-10a',
      'sec-9b',
      'sec-8a',
      'sec-6b',
    ])
    expect(data.sections).toHaveLength(32)
    expect(data.sectionHeadcounts.map((h: { sectionKey: string }) => h.sectionKey)).not.toContain('sec-9c')
    // Fees (Prompt 16): Classes 1–10 this year and last, six routes, the sibling rule, Rahul's two payments.
    expect(data.fees.structures).toHaveLength(20)
    expect(data.fees.routeFees).toHaveLength(6)
    expect(data.fees.concessionRules.find((r: { key: string }) => r.key === 'sibling')).toMatchObject({
      kind: 'percent',
      value: 10,
      cap: 3000,
      automatic: 'sibling',
    })
    expect(data.fees.priorPayments.filter((p: { studentKey: string }) => p.studentKey === 'stu-rahul')).toMatchObject([
      { date: '2026-06-10', amount: 20000, mode: 'upi', instalment: 'Term 1' },
      { date: '2026-07-10', amount: 20000, mode: 'netbanking', instalment: 'Term 2' },
    ])
  })
})
