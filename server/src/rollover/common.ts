// Pieces the year rollover shares (Prompt 34; PRD CORE-6): the school's years as they really are (never the year a
// request is only looking at), the rollover's lock, and a bulk insert.
import { sql } from 'drizzle-orm'
import type { AcademicYearState, ApiAcademicYears, ApiYear } from '@shared/rollover'
import type { SchoolScope } from '../db/school-scope'

export interface YearRow extends Record<string, unknown> {
  id: string
  label: string
  starts_on: string
  ends_on: string
  is_current: boolean
  archived: boolean
}

const YEAR_COLUMNS = sql`id, label, starts_on::text AS starts_on, ends_on::text AS ends_on, is_current,
  archived_at IS NOT NULL AS archived`

/** Every year of the school, newest first. */
export async function allYears({ tx }: SchoolScope): Promise<YearRow[]> {
  const { rows } = await tx.execute<YearRow>(sql`SELECT ${YEAR_COLUMNS} FROM academic_years ORDER BY starts_on DESC`)
  return rows
}

/** The school's current year: academic_years.is_current itself, whatever year the request is looking at. */
export async function realCurrentYear({ tx }: SchoolScope, lock = false): Promise<YearRow | null> {
  const { rows } = await tx.execute<YearRow>(
    sql`SELECT ${YEAR_COLUMNS} FROM academic_years WHERE is_current ORDER BY starts_on DESC LIMIT 1
        ${lock ? sql`FOR UPDATE` : sql``}`,
  )
  return rows[0] ?? null
}

/** The year right after `year` (it starts the day after `year` ends), when the school has it. */
export async function yearAfter({ tx }: SchoolScope, year: YearRow, lock = false): Promise<YearRow | null> {
  const { rows } = await tx.execute<YearRow>(
    sql`SELECT ${YEAR_COLUMNS} FROM academic_years WHERE starts_on = (${year.starts_on}::date + interval '1 year')::date
        ${lock ? sql`FOR UPDATE` : sql``}`,
  )
  return rows[0] ?? null
}

export function stateOf(year: YearRow, current: YearRow | null): AcademicYearState {
  if (year.is_current) return 'current'
  if (year.archived) return 'archived'
  return current && year.starts_on > current.starts_on ? 'upcoming' : 'past'
}

export const toApiYear = (year: YearRow, current: YearRow | null): ApiYear => ({
  id: year.id,
  label: year.label,
  startsOn: year.starts_on,
  endsOn: year.ends_on,
  state: stateOf(year, current),
})

/** GET /academic-years: the years a person can look at (an older year that was never rolled over here has nothing). */
export async function listYears(scope: SchoolScope, options: { otherYears: boolean }): Promise<ApiAcademicYears> {
  const years = await allYears(scope)
  const current = years.find((y) => y.is_current) ?? null
  return {
    years: years
      .map((y) => toApiYear(y, current))
      .filter((y) => y.state === 'current' || (options.otherYears && y.state !== 'past')),
    current: current?.label ?? null,
  }
}

/**
 * One rollover step per school at a time (making the next year ready, saving decisions, the commit): held until the
 * transaction ends, so two commits can't both run and a commit never races the step before it.
 */
export async function lockRollover({ tx, schoolId }: SchoolScope): Promise<void> {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('rollover'), hashtext(${schoolId}))`)
}

/** Whether the school's records aren't real (the demo school, a training sandbox): it may roll over on any day. */
export async function isPracticeSchool({ tx, schoolId }: SchoolScope): Promise<boolean> {
  const { rows } = await tx.execute<{ practice: boolean }>(
    sql`SELECT (is_demo OR is_training) AS practice FROM schools WHERE id = ${schoolId}`,
  )
  return rows[0]?.practice === true
}

/** Rows per statement: a 2,000-student school's enrolments go in one, its ledger entries in a few. */
const CHUNK = 2_000

/**
 * Inserts rows through jsonb_to_recordset: one statement per CHUNK rows whatever the number of columns (no parameter
 * limit to plan around). `columns`: each column and its Postgres type; `table` and the column names are constants in
 * the caller's source, never input.
 */
export async function insertRows(
  { tx }: SchoolScope,
  table: string,
  columns: readonly (readonly [name: string, type: string])[],
  rows: readonly Record<string, unknown>[],
  suffix = '',
): Promise<void> {
  const names = columns.map(([name]) => name).join(', ')
  const typed = columns.map(([name, type]) => `${name} ${type}`).join(', ')
  for (let i = 0; i < rows.length; i += CHUNK) {
    const chunk = JSON.stringify(rows.slice(i, i + CHUNK))
    await tx.execute(
      sql`INSERT INTO ${sql.raw(table)} (${sql.raw(names)})
          SELECT ${sql.raw(names)} FROM jsonb_to_recordset(${chunk}::jsonb) AS x(${sql.raw(typed)}) ${sql.raw(suffix)}`,
    )
  }
}
