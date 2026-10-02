// Runs scripts/deploy/blackout-check.mjs as the deploy workflows do (a child process) and checks its exit code.
// Exit codes: 0 = deploy allowed, 1 = inside a blackout, 2 = bad input.
import { spawnSync } from 'node:child_process'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const SCRIPT = fileURLToPath(new URL('../blackout-check.mjs', import.meta.url))
const REAL_DATES_FILE = fileURLToPath(new URL('../../../infra/blackout-dates.txt', import.meta.url))

const dir = mkdtempSync(join(tmpdir(), 'blackout-'))
const EMPTY_DATES = join(dir, 'empty.txt')
writeFileSync(EMPTY_DATES, '# no dates\n')
const LISTED_DATES = join(dir, 'listed.txt')
writeFileSync(LISTED_DATES, '# Fee due date\n2026-11-10\n\n  2027-03-15   # results day\n')

function run(...args: string[]) {
  const result = spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8' })
  return { code: result.status, out: `${result.stdout}${result.stderr}` }
}

// 2026-10-05 is a Monday; 2026-10-04 is a Sunday; 2026-10-10 is a Saturday. Times are written in IST (+05:30).
describe('blackout-check: the 07:30–10:00 IST school-day window', () => {
  it('allows 07:29 IST on a Monday', () => {
    expect(run('--now', '2026-10-05T07:29:59+05:30', '--dates-file', EMPTY_DATES).code).toBe(0)
  })

  it('blocks 07:30 IST on a Monday', () => {
    const { code, out } = run('--now', '2026-10-05T07:30:00+05:30', '--dates-file', EMPTY_DATES)
    expect(code).toBe(1)
    expect(out).toContain('07:30')
  })

  it('blocks 09:59 IST on a Saturday', () => {
    expect(run('--now', '2026-10-10T09:59:59+05:30', '--dates-file', EMPTY_DATES).code).toBe(1)
  })

  it('allows 10:00 IST on a Monday', () => {
    expect(run('--now', '2026-10-05T10:00:00+05:30', '--dates-file', EMPTY_DATES).code).toBe(0)
  })

  it('allows 08:00 IST on a Sunday', () => {
    expect(run('--now', '2026-10-04T08:00:00+05:30', '--dates-file', EMPTY_DATES).code).toBe(0)
  })

  it('converts from UTC: 02:00Z is 07:30 IST and blocked', () => {
    expect(run('--now', '2026-10-05T02:00:00Z', '--dates-file', EMPTY_DATES).code).toBe(1)
  })

  it('uses the IST date, not the UTC date: 2026-10-04T19:00Z is Monday 00:30 IST and allowed', () => {
    expect(run('--now', '2026-10-04T19:00:00Z', '--dates-file', LISTED_DATES).code).toBe(0)
  })
})

describe('blackout-check: dates listed in the blackout file', () => {
  it('blocks the whole IST day of a listed date, even outside the morning window', () => {
    const { code, out } = run('--now', '2026-11-10T16:00:00+05:30', '--dates-file', LISTED_DATES)
    expect(code).toBe(1)
    expect(out).toContain('2026-11-10')
  })

  it('blocks a listed date written with surrounding spaces and a trailing comment', () => {
    expect(run('--now', '2027-03-15T22:00:00+05:30', '--dates-file', LISTED_DATES).code).toBe(1)
  })

  it('blocks a listed date given in UTC that falls on that IST day (2026-11-09T19:00Z = 10 Nov 00:30 IST)', () => {
    expect(run('--now', '2026-11-09T19:00:00Z', '--dates-file', LISTED_DATES).code).toBe(1)
  })

  it('allows the day after a listed date', () => {
    expect(run('--now', '2026-11-11T16:00:00+05:30', '--dates-file', LISTED_DATES).code).toBe(0)
  })

  it('rejects a malformed line instead of silently ignoring it', () => {
    const bad = join(dir, 'bad.txt')
    writeFileSync(bad, '2026-13-01\n')
    const { code, out } = run('--now', '2026-10-04T08:00:00+05:30', '--dates-file', bad)
    expect(code).toBe(2)
    expect(out).toContain('line 1')
  })

  it('reads infra/blackout-dates.txt by default, which is valid and lists no dates yet', () => {
    expect(run('--now', '2026-10-04T08:00:00+05:30').code).toBe(0)
    expect(run('--now', '2026-10-05T12:00:00+05:30', '--dates-file', REAL_DATES_FILE).code).toBe(0)
  })
})

describe('blackout-check: emergency override and bad input', () => {
  it('passes inside a blackout with --override and logs a warning with the reason', () => {
    const { code, out } = run(
      '--now',
      '2026-10-05T08:00:00+05:30',
      '--dates-file',
      EMPTY_DATES,
      '--override',
      'fee page down',
    )
    expect(code).toBe(0)
    expect(out).toContain('::warning')
    expect(out).toContain('fee page down')
  })

  it('passes a listed date with --override', () => {
    expect(run('--now', '2026-11-10T16:00:00+05:30', '--dates-file', LISTED_DATES, '--override', 'hotfix').code).toBe(0)
  })

  it('refuses an empty override reason', () => {
    expect(run('--now', '2026-10-05T08:00:00+05:30', '--dates-file', EMPTY_DATES, '--override', '  ').code).toBe(2)
  })

  it('refuses an unparseable --now', () => {
    expect(run('--now', 'yesterday', '--dates-file', EMPTY_DATES).code).toBe(2)
  })

  it('refuses a --now without a time zone, which would be read in the runner local time', () => {
    expect(run('--now', '2026-10-05T08:00:00', '--dates-file', EMPTY_DATES).code).toBe(2)
  })

  it('refuses an unknown flag', () => {
    expect(run('--nwo', '2026-10-05T08:00:00Z').code).toBe(2)
  })

  it('fails when the dates file is missing', () => {
    expect(run('--now', '2026-10-04T08:00:00+05:30', '--dates-file', join(dir, 'missing.txt')).code).toBe(2)
  })
})
