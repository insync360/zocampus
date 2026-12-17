// Pieces the People repositories share (Prompt 9): the current academic year, series locks, and turning Postgres
// constraint errors into typed API errors.
import { sql, type SQL } from 'drizzle-orm'
import type { SectionRef } from '@shared/people'
import type { SchoolScope } from '../db/school-scope'
import { AppError } from '../lib/errors'

export interface CurrentYear {
  id: string
  label: string
  startsOn: string
  endsOn: string
  /** True for a year that was rolled over: the request is looking at it, read-only (Prompt 34). */
  archived: boolean
}

/**
 * The academic year the request works in: the school's current year (academic_years.is_current), or the year its
 * X-Academic-Year header names (Postgres's app_year_id(), migration 0033). Null before a year is set up.
 */
export async function currentYear({ tx }: SchoolScope): Promise<CurrentYear | null> {
  const { rows } = await tx.execute<{
    id: string
    label: string
    starts_on: string
    ends_on: string
    archived: boolean
  }>(
    sql`SELECT id, label, starts_on::text AS starts_on, ends_on::text AS ends_on, archived_at IS NOT NULL AS archived
          FROM academic_years WHERE id = (SELECT app_year_id()) ORDER BY starts_on DESC LIMIT 1`,
  )
  const row = rows[0]
  return row
    ? { id: row.id, label: row.label, startsOn: row.starts_on, endsOn: row.ends_on, archived: row.archived }
    : null
}

/**
 * Serialises one kind of numbering per school for the rest of the transaction (admission numbers, employee ids, roll
 * numbers, a person's documents), so two concurrent writes can't take the same next number.
 */
export async function lockSeries({ tx, schoolId }: SchoolScope, series: string): Promise<void> {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${series}), hashtext(${schoolId}))`)
}

export function sectionRef(id: string, className: string, sectionName: string): SectionRef {
  return { id, className, sectionName, label: `${className}-${sectionName}` }
}

/** The SQLSTATE of a Postgres error (drizzle wraps it in `cause`). */
export function pgErrorCode(error: unknown): string | undefined {
  let current: unknown = error
  for (let depth = 0; current && depth < 5; depth++) {
    const code = (current as { code?: unknown }).code
    if (typeof code === 'string' && /^[0-9A-Z]{5}$/.test(code)) return code
    current = (current as { cause?: unknown }).cause
  }
  return undefined
}

/** The name of the constraint a Postgres error is about (drizzle wraps it in `cause`), or "". */
export function constraintOf(error: unknown): string {
  let current: unknown = error
  for (let depth = 0; current && depth < 5; depth++) {
    const name = (current as { constraint?: unknown }).constraint
    if (typeof name === 'string') return name
    current = (current as { cause?: unknown }).cause
  }
  return ''
}

/**
 * Runs a write and maps constraint failures to API errors: a duplicate (23505) is 409 conflict with `messages` picked
 * by the constraint's name; a failed CHECK (23514) is 400. Anything else is rethrown.
 */
export async function mapConstraintErrors<T>(write: () => Promise<T>, messages: Record<string, string>): Promise<T> {
  try {
    return await write()
  } catch (error) {
    const code = pgErrorCode(error)
    if (code === '23505') {
      const name = constraintOf(error)
      const match = Object.entries(messages).find(([fragment]) => name.includes(fragment))
      throw new AppError('conflict', match?.[1] ?? 'That clashes with an existing record.')
    }
    if (code === '23514') throw new AppError('bad_request', 'Some values are not allowed together.')
    if (code === '23503') throw new AppError('bad_request', 'That refers to a record this school does not have.')
    throw error
  }
}

/** A list of ids as one uuid[] parameter (drizzle's sql`` would spread an array into a tuple). */
export function uuidArray(ids: readonly string[]): SQL {
  return sql`${sql.param([...ids])}::uuid[]`
}

/** Escapes LIKE wildcards so a search for "50%" means exactly that. */
export function likeEscape(text: string): string {
  return text.replace(/[\\%_]/g, (m) => `\\${m}`)
}
