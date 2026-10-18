// app.school_id is only ever set transaction-locally, by withSchool. A session-level SET (or set_config(..., false))
// would outlive its transaction and follow the pooled connection into later queries, so this scan forbids any other
// place in the server from setting it.
import { readdirSync, readFileSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const SRC = fileURLToPath(new URL('..', import.meta.url))
// ops/restore/verify.ts: the restore drill's isolation probe, on a restored copy, as app_user: set_config(..., true)
// inside its own read-only transaction, rolled back (Prompt 37). It never runs in the API.
const ALLOWED = new Set(['db/school-scope.ts', 'ops/restore/verify.ts'])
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
// same treatment: only withSchool sets it.
const SETS_ACTOR = /\bSET\s+(SESSION\s+|LOCAL\s+)?"?app"?\s*\.\s*"?actor_|set_config\(\s*['"]app\.actor_/i

describe('app.actor_id and app.actor_role', () => {
  it('are set only by withSchool', () => {
    expect(SETS_ACTOR.test("set_config('app.actor_role', $1, true)")).toBe(true)
    expect(SETS_ACTOR.test('SET LOCAL app.actor_id = x')).toBe(true)
    const offenders = sourceFiles(SRC)
      .map((file) => relative(SRC, file).split(sep).join('/'))
      .filter((file) => !ALLOWED.has(file) && SETS_ACTOR.test(readFileSync(join(SRC, file), 'utf8')))
    expect(offenders).toEqual([])
  })
})

// The fee ledger's one bypass (migration 0017): app.ledger_purge lets a transaction delete a demo, training or draft
// school's ledger wholesale. Only the seed's reset (src/db/seed/load.ts deleteSchoolRows, which the demo reset uses)
// sets it, transaction-locally; reset_training_sandbox sets it inside the database.
const SETS_PURGE =
  /\bSET\s+(SESSION\s+|LOCAL\s+)?"?app"?\s*\.\s*"?ledger_purge\b|set_config\(\s*['"]app\.ledger_purge['"]/i

// The exam records' bypass and the moderation context (migration 0026). app.exam_purge lets a transaction delete a
// demo, training or draft school's published marks, moderation trail and report cards: only the seed's reset sets it
// (reset_training_sandbox sets it inside the database). app.marks_moderation lets a transaction change a locked
// paper's marks, each change recorded with it: only the moderation write sets it.
const setsSetting = (name: string) =>
  new RegExp(
    String.raw`\bSET\s+(SESSION\s+|LOCAL\s+)?"?app"?\s*\.\s*"?${name}\b|set_config\(\s*['"]app\.${name}['"]`,
    'i',
  )

describe('app.exam_purge and app.marks_moderation', () => {
  const filesSetting = (name: string) =>
    sourceFiles(SRC)
      .map((file) => relative(SRC, file).split(sep).join('/'))
      .filter((file) => setsSetting(name).test(readFileSync(join(SRC, file), 'utf8')))
  const callsOf = (source: string, name: string) =>
    source.match(new RegExp(String.raw`set_config\('app\.${name}'[^)]*\)`, 'g')) ?? []

  it('the scan catches setting them', () => {
    expect(setsSetting('exam_purge').test("SELECT set_config('app.exam_purge', ${schoolId}, true)")).toBe(true)
    expect(setsSetting('marks_moderation').test('SET LOCAL app.marks_moderation = x')).toBe(true)
    expect(setsSetting('exam_purge').test("current_setting('app.exam_purge', true)")).toBe(false)
  })

  it('app.exam_purge is set only by the seed’s reset, for the transaction only, and cleared after', () => {
    expect(filesSetting('exam_purge')).toEqual(['db/seed/load.ts'])
    const load = readFileSync(join(SRC, 'db/seed/load.ts'), 'utf8')
    expect(callsOf(load, 'exam_purge')).toHaveLength(2)
    for (const call of callsOf(load, 'exam_purge')) expect(call.endsWith(', true)')).toBe(true)
    expect(load).toContain("set_config('app.exam_purge', '', true)")
  })

  // Prompt 29: the payroll records' bypass (migration 0029). app.payroll_purge lets a transaction delete a demo,
  // training or draft school's locked runs, payslips, loans and adjustments: only the seed's reset sets it
  // (reset_training_sandbox sets it inside the database).
  it('app.payroll_purge is set only by the seed’s reset, for the transaction only, and cleared after', () => {
    expect(setsSetting('payroll_purge').test("SELECT set_config('app.payroll_purge', ${schoolId}, true)")).toBe(true)
    expect(filesSetting('payroll_purge')).toEqual(['db/seed/load.ts'])
    const load = readFileSync(join(SRC, 'db/seed/load.ts'), 'utf8')
    expect(callsOf(load, 'payroll_purge')).toHaveLength(2)
    for (const call of callsOf(load, 'payroll_purge')) expect(call.endsWith(', true)')).toBe(true)
    expect(load).toContain("set_config('app.payroll_purge', '', true)")
  })

  // Prompt 35: the offboarding purge (migration 0034). app.offboarding_purge opens the one window in which an
  // offboarded school's fee, exam, payroll and leave records may be deleted. Nothing in the server sets it: only the
  // database function offboard_delete_school does, after its own checks.
  it('app.offboarding_purge is set by no server code at all', () => {
    expect(setsSetting('offboarding_purge').test("SELECT set_config('app.offboarding_purge', ${schoolId}, true)")).toBe(
      true,
    )
    expect(filesSetting('offboarding_purge')).toEqual([])
  })

  it('app.marks_moderation is set only by the moderation write, for the transaction only, and cleared after', () => {
    expect(filesSetting('marks_moderation')).toEqual(['exams/moderation.ts'])
    const source = readFileSync(join(SRC, 'exams/moderation.ts'), 'utf8')
    expect(callsOf(source, 'marks_moderation')).toHaveLength(2)
    for (const call of callsOf(source, 'marks_moderation')) expect(call.endsWith(', true)')).toBe(true)
    expect(source).toContain("set_config('app.marks_moderation', '', true)")
  })
})

describe('app.ledger_purge', () => {
  it('the scan catches setting it', () => {
    expect(SETS_PURGE.test("SELECT set_config('app.ledger_purge', ${schoolId}, true)")).toBe(true)
    expect(SETS_PURGE.test('SET LOCAL app.ledger_purge = x')).toBe(true)
    expect(SETS_PURGE.test("current_setting('app.ledger_purge', true)")).toBe(false)
  })

  it('is set only by the seed’s reset, for the transaction only', () => {
    const offenders = sourceFiles(SRC)
      .map((file) => relative(SRC, file).split(sep).join('/'))
      .filter((file) => file !== 'db/seed/load.ts' && SETS_PURGE.test(readFileSync(join(SRC, file), 'utf8')))
    expect(offenders).toEqual([])
    const load = readFileSync(join(SRC, 'db/seed/load.ts'), 'utf8')
    for (const call of load.match(/set_config\('app\.ledger_purge'[^)]*\)/g) ?? []) expect(call).toMatch(/, true\)$/)
    expect(load).toContain("set_config('app.ledger_purge', '', true)")
  })
})
