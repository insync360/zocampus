// The cross-school leak checks. Each returns a list of problems (empty = isolated), so the leak suite asserts on
// them and the mutation check can show that the same checks fail once a policy is broken.
//
// Tables are discovered from information_schema (every base table with a school_id column), so a table added by a
// later migration is checked without touching this file. A table with no fixture rows for both schools is itself a
// problem: a SELECT that returns nothing proves nothing.
import { sql, type SQL } from 'drizzle-orm'
import type pg from 'pg'
import { createDatabase, type Database } from '../../../db/pool'
import { withSchool, type SchoolTx } from '../../../db/school-scope'
import { uuidv7 } from '../../../lib/uuid'

export interface LeakContext {
  /** Superuser pool on the test schema: sees everything, used for fixtures and ground truth. */
  admin: pg.Pool
  /** app_user pool on the test schema. */
  app: pg.Pool
  schema: string
  schoolA: string
  schoolB: string
}

export const RLS_DENIED = '42501' // insufficient_privilege: an RLS WITH CHECK failure or a missing grant

/** Every base table in the schema with a school_id column, sorted. */
export async function schoolTables(admin: pg.Pool, schema: string): Promise<string[]> {
  const { rows } = await admin.query<{ table_name: string }>(
    `SELECT c.table_name
       FROM information_schema.columns c
       JOIN information_schema.tables t USING (table_schema, table_name)
      WHERE c.table_schema = $1 AND c.column_name = 'school_id' AND t.table_type = 'BASE TABLE'
      ORDER BY c.table_name`,
    [schema],
  )
  return rows.map((r) => r.table_name)
}

async function countFor(admin: pg.Pool, table: string, schoolId: string): Promise<number> {
  const { rows } = await admin.query(`SELECT count(*)::int AS n FROM ${quote(table)} WHERE school_id = $1`, [schoolId])
  return rows[0].n
}

async function sampleRow(
  admin: pg.Pool,
  table: string,
  schoolId: string,
): Promise<Record<string, unknown> | undefined> {
  const { rows } = await admin.query(`SELECT row_to_json(t) AS r FROM ${quote(table)} t WHERE school_id = $1 LIMIT 1`, [
    schoolId,
  ])
  return rows[0]?.r
}

type Outcome = { ok: true; rowCount: number; rows: Record<string, unknown>[] } | { ok: false; code: string }

/** Runs one statement in a savepoint, so a rejected statement doesn't end the surrounding transaction. */
async function attempt(tx: SchoolTx | Database, statement: SQL): Promise<Outcome> {
  try {
    const result = await tx.transaction((sp) => sp.execute(statement))
    return { ok: true, rowCount: result.rowCount ?? 0, rows: result.rows as Record<string, unknown>[] }
  } catch (error) {
    return { ok: false, code: pgCode(error) }
  }
}

export function pgCode(error: unknown): string {
  let current: unknown = error
  for (let depth = 0; current && depth < 5; depth++) {
    const code = (current as { code?: unknown }).code
    if (typeof code === 'string' && /^[0-9A-Z]{5}$/.test(code)) return code
    current = (current as { cause?: unknown }).cause
  }
  return `unknown: ${String(error)}`
}

/** A copy of a row, with a fresh id when the table has one, as an INSERT ... SELECT. */
function insertCopy(table: string, row: Record<string, unknown>): SQL {
  const copy = 'id' in row ? { ...row, id: uuidv7() } : row
  const t = sql.identifier(table)
  return sql`INSERT INTO ${t} SELECT * FROM json_populate_record(NULL::${t}, ${JSON.stringify(copy)}::json)`
}

const rejected = (o: Outcome) => !o.ok && o.code === RLS_DENIED
const noRows = (o: Outcome) => (o.ok && o.rowCount === 0) || rejected(o)
const describe = (o: Outcome) => (o.ok ? `${o.rowCount} row(s)` : `error ${o.code}`)

/** Runs `fn` as app_user inside withSchool, then rolls everything back. */
async function asSchool(db: Database, schoolId: string, fn: (tx: SchoolTx) => Promise<void>) {
  const rollback = new Error('rollback')
  await withSchool(db, schoolId, async ({ tx }) => {
    await fn(tx)
    throw rollback
  }).catch((error: unknown) => {
    if (error !== rollback) throw error
  })
}

/** School A tries to read and write school B's rows in every school table. */
export async function crossSchoolLeaks(ctx: LeakContext): Promise<string[]> {
  const problems: string[] = []
  const db = createDatabase(ctx.app)
  const tables = await schoolTables(ctx.admin, ctx.schema)
  for (const table of tables) {
    const ownCount = await countFor(ctx.admin, table, ctx.schoolA)
    const otherCount = await countFor(ctx.admin, table, ctx.schoolB)
    const otherRow = await sampleRow(ctx.admin, table, ctx.schoolB)
    if (!ownCount || !otherCount || !otherRow) {
      problems.push(`${table}: the leak fixture needs rows for both schools (A ${ownCount}, B ${otherCount})`)
      continue
    }
    const t = sql.identifier(table)
    await asSchool(db, ctx.schoolA, async (tx) => {
      const seen = await attempt(tx, sql`SELECT school_id::text AS school_id, count(*)::int AS n FROM ${t} GROUP BY 1`)
      if (!seen.ok) problems.push(`${table}: SELECT failed with ${seen.code}`)
      else {
        const bySchool = new Map(seen.rows.map((r) => [r.school_id as string, r.n as number]))
        if (bySchool.get(ctx.schoolB)) problems.push(`${table}: SELECT shows ${bySchool.get(ctx.schoolB)} of B's rows`)
        if ([...bySchool.keys()].some((id) => id !== ctx.schoolA && id !== ctx.schoolB)) {
          problems.push(`${table}: SELECT shows another school's rows`)
        }
        // Positive control: a broken (over-strict or missing) policy would also show nothing.
        if (bySchool.get(ctx.schoolA) !== ownCount) {
          problems.push(`${table}: SELECT shows ${bySchool.get(ctx.schoolA) ?? 0} of A's ${ownCount} rows`)
        }
      }
      const byId = await attempt(tx, sql`SELECT count(*)::int AS n FROM ${t} WHERE school_id = ${ctx.schoolB}`)
      if (!byId.ok || byId.rows[0]?.n !== 0) {
        problems.push(
          `${table}: SELECT ... WHERE school_id = B: ${byId.ok ? `${byId.rows[0]?.n} row(s)` : describe(byId)}`,
        )
      }

      const insert = await attempt(tx, insertCopy(table, otherRow))
      if (!rejected(insert)) problems.push(`${table}: INSERT of a row for B was not rejected (${describe(insert)})`)

      const touch = await attempt(tx, sql`UPDATE ${t} SET school_id = school_id WHERE school_id = ${ctx.schoolB}`)
      if (!noRows(touch)) problems.push(`${table}: UPDATE of B's rows: ${describe(touch)}`)

      const move = await attempt(tx, sql`UPDATE ${t} SET school_id = ${ctx.schoolB} WHERE school_id = ${ctx.schoolA}`)
      if (!rejected(move)) problems.push(`${table}: UPDATE moving A's rows to B was not rejected (${describe(move)})`)

      const remove = await attempt(tx, sql`DELETE FROM ${t} WHERE school_id = ${ctx.schoolB}`)
      if (!noRows(remove)) problems.push(`${table}: DELETE of B's rows: ${describe(remove)}`)
    })
    // Ground truth after the attempts (they were rolled back, but a leak that escaped the transaction would show).
    if ((await countFor(ctx.admin, table, ctx.schoolB)) !== otherCount) problems.push(`${table}: B's rows changed`)
  }
  return problems
}

/**
 * app_user with app.school_id missing, empty or malformed: sees nothing and can write nothing. `setting` undefined
 * means the variable is never set in the session.
 */
export async function noSchoolLeaks(ctx: LeakContext, setting?: string): Promise<string[]> {
  const problems: string[] = []
  const db = createDatabase(ctx.app)
  const tables = await schoolTables(ctx.admin, ctx.schema)
  const label = setting === undefined ? 'no app.school_id' : `app.school_id = '${setting}'`
  const rollback = new Error('rollback')
  await db
    .transaction(async (tx) => {
      if (setting !== undefined) await tx.execute(sql`SELECT set_config('app.school_id', ${setting}, true)`)
      for (const table of tables) {
        const t = sql.identifier(table)
        const seen = await attempt(tx as unknown as Database, sql`SELECT count(*)::int AS n FROM ${t}`)
        if (!seen.ok || seen.rows[0]?.n !== 0) {
          problems.push(`${table} (${label}): SELECT ${seen.ok ? `sees ${seen.rows[0]?.n} row(s)` : describe(seen)}`)
        }
        const row = await sampleRow(ctx.admin, table, ctx.schoolA)
        if (row) {
          const insert = await attempt(tx as unknown as Database, insertCopy(table, row))
          if (!rejected(insert)) problems.push(`${table} (${label}): INSERT not rejected (${describe(insert)})`)
        }
        const update = await attempt(tx as unknown as Database, sql`UPDATE ${t} SET school_id = school_id`)
        if (!noRows(update)) problems.push(`${table} (${label}): UPDATE ${describe(update)}`)
        const remove = await attempt(tx as unknown as Database, sql`DELETE FROM ${t}`)
        if (!noRows(remove)) problems.push(`${table} (${label}): DELETE ${describe(remove)}`)
      }
      throw rollback // nothing these attempts did may stay
    })
    .catch((error: unknown) => {
      if (error !== rollback) throw error
    })
  return problems
}

/** platform_app's deliberate non-read policies on school tables (it records platform actions in the audit log). */
const PLATFORM_EXTRA_POLICIES = new Set(['audit_log_platform_insert'])

const SCHOOL_PREDICATE = /^\(?school_id = \( SELECT app_school_id\(\) AS app_school_id\)\)?$/

/**
 * The shape every school table must have: RLS enabled and forced, an app_user policy for each command it is granted,
 * each one keyed on app_school_id(), no other policy that applies to app_user, owned by migrator, and an index whose
 * first column is school_id. Catches a missing policy even where behaviour can't (a dropped policy denies).
 */
export async function policyGaps(admin: pg.Pool, schema: string): Promise<string[]> {
  const problems: string[] = []
  for (const table of await schoolTables(admin, schema)) {
    const { rows: rel } = await admin.query(
      `SELECT c.relrowsecurity, c.relforcerowsecurity, pg_get_userbyid(c.relowner) AS owner
         FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = $1 AND c.relname = $2`,
      [schema, table],
    )
    if (!rel[0].relrowsecurity) problems.push(`${table}: row-level security is not enabled`)
    if (!rel[0].relforcerowsecurity) problems.push(`${table}: row-level security is not forced`)
    if (rel[0].owner !== 'migrator') problems.push(`${table}: owned by ${rel[0].owner}, not migrator`)

    // Effective privileges, so grants to PUBLIC or through a role membership count too.
    const qualified = `${schema}.${table}`
    const { rows: privileges } = await admin.query<{ cmd: string; app: boolean }>(
      `SELECT cmd, has_table_privilege('app_user', $1, cmd) AS app
         FROM unnest(ARRAY['select', 'insert', 'update', 'delete']) AS cmd`,
      [qualified],
    )
    const granted = new Set(privileges.filter((p) => p.app).map((p) => p.cmd))
    const { rows: publicGrants } = await admin.query(
      `SELECT privilege_type FROM information_schema.role_table_grants
        WHERE table_schema = $1 AND table_name = $2 AND grantee = 'PUBLIC'`,
      [schema, table],
    )
    if (publicGrants.length) problems.push(`${table}: PUBLIC has privileges on it`)
    const { rows: policies } = await admin.query<{
      policyname: string
      permissive: string
      roles: string[]
      cmd: string
      qual: string | null
      with_check: string | null
    }>(
      `SELECT policyname, permissive, roles::text[] AS roles, cmd, qual, with_check
         FROM pg_policies WHERE schemaname = $1 AND tablename = $2`,
      [schema, table],
    )
    const forApp = policies.filter((p) => p.roles.includes('app_user') || p.roles.includes('public'))
    for (const p of forApp) {
      const quals = [p.qual, p.with_check].filter((q): q is string => q !== null)
      if (!p.roles.includes('app_user')) problems.push(`${table}: policy ${p.policyname} applies to PUBLIC`)
      if (p.permissive === 'PERMISSIVE' && quals.some((q) => !SCHOOL_PREDICATE.test(q))) {
        problems.push(`${table}: policy ${p.policyname} is not keyed on app_school_id()`)
      }
    }
    // platform_app reads across schools; anything else it may do must be on this list.
    for (const p of policies.filter((p) => p.roles.includes('platform_app'))) {
      const readAll = p.cmd === 'SELECT' && p.qual === 'true'
      if (!readAll && !PLATFORM_EXTRA_POLICIES.has(p.policyname)) {
        problems.push(`${table}: platform_app policy ${p.policyname} (${p.cmd}) is not an expected one`)
      }
    }
    const strangers = policies.filter((p) =>
      p.roles.some((r) => !['app_user', 'platform_app', 'migrator', 'public'].includes(r)),
    )
    for (const p of strangers) problems.push(`${table}: policy ${p.policyname} applies to ${p.roles.join(', ')}`)

    for (const cmd of ['select', 'insert', 'update', 'delete'].filter((c) => granted.has(c))) {
      const covering = forApp.filter((p) => p.cmd.toLowerCase() === cmd || p.cmd === 'ALL')
      const needs =
        cmd === 'select' || cmd === 'delete' ? ['qual'] : cmd === 'insert' ? ['with_check'] : ['qual', 'with_check']
      const ok = covering.some((p) =>
        needs.every((k) => SCHOOL_PREDICATE.test((p[k as 'qual' | 'with_check'] ?? '') as string)),
      )
      if (!ok) problems.push(`${table}: app_user may ${cmd.toUpperCase()} but has no school policy for it`)
    }

    const { rows: indexes } = await admin.query(
      `SELECT 1 FROM pg_index i
         JOIN pg_class c ON c.oid = i.indrelid JOIN pg_namespace n ON n.oid = c.relnamespace
         JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum = i.indkey[0]
        WHERE n.nspname = $1 AND c.relname = $2 AND a.attname = 'school_id'`,
      [schema, table],
    )
    if (!indexes.length) problems.push(`${table}: no index starts with school_id`)
  }
  return problems
}

function quote(identifier: string): string {
  if (!/^[a-z_][a-z0-9_]*$/.test(identifier)) throw new Error(`Unsafe identifier: ${identifier}`)
  return identifier
}
