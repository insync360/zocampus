// The cross-school leak checks. Each returns a list of problems (empty = isolated), so the leak suite asserts on
// them and the mutation check can show that the same checks fail once a policy is broken.
//
// Tables are discovered from information_schema (every base table with a school_id column), so a table added by a
// later migration is checked without touching this file. A table with no fixture rows for both schools is itself a
// problem: a SELECT that returns nothing proves nothing.
import { randomUUID } from 'node:crypto'
import { sql, type SQL } from 'drizzle-orm'
import type pg from 'pg'
import { createDatabase, type Database } from '../../../db/pool'
import { withSchool, type SchoolTx } from '../../../db/school-scope'
import { uuidv7 } from '../../../lib/uuid'
import type { App } from '../../../app'
import { declaredAccess } from '../../../http/permission'
import { routeRegistrations } from '../../../http/route-gates'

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
/**
 * Tables with a school_id column that hold no school data and are reached without a school, so they have no RLS.
 * Each needs a reason; the leak suite pins this list, so adding to it is a reviewed change.
 */
export const NOT_SCHOOL_TABLES: Record<string, string> = {
  idempotency_keys:
    "found by (scope, key) before any school is known; a signed-in key's scope names its school ('user:<id>@<school>', a CHECK ties school_id to it)",
  sessions:
    'found by the sha256 of a 256-bit cookie token before any school is known; school_id is the school the session is ' +
    'for, not school data; only src/auth/** reads it (auth-boundary.test.ts)',
  otp_challenges:
    'found by the HMAC of a phone or sign-in name before any school is known (school_id is NULL at the root address); ' +
    'holds no school data, only hashes; only src/auth/** reads it (auth-boundary.test.ts)',
  platform_audit:
    "the platform's own append-only log (0004, 0006): school_id says which school a platform action was about. " +
    'app_user can never read it and may add only school-realm entries with school_id NULL (a RESTRICTIVE policy); ' +
    'only platform_app reads it (leak.test.ts, lifecycle.test.ts)',
  usage_daily:
    "the platform's own record of each school's usage per day (0028): message counts and amounts, and counts of " +
    'students, people seen and stored bytes; no personal data. school_id says which school a row is about. app_user ' +
    'has no grant and no policy on it, so no school session reads or writes a row; only platform_app does ' +
    '(leak.test.ts, usage.test.ts)',
  billing_invoice_drafts:
    "the platform's own draft of a school's invoice for a month (0030), prepared for the owner's review. school_id " +
    'says which school it is for. app_user has no grant and no policy on it; only platform_app reads or writes it ' +
    '(leak.test.ts, billing.test.ts)',
  billing_invoices:
    "the platform's own issued GST invoices to schools (0030): the school's name, address and GSTIN as invoiced, the " +
    'lines and the tax; no personal data. school_id says which school was invoiced. app_user has no grant and no ' +
    'policy on it or on any other billing_* table, so no school session reads or writes a row; only platform_app ' +
    'does (leak.test.ts, billing.test.ts)',
  school_offboardings:
    "the platform's own record of an offboarded school's export, agreed deletion date, dry run and certificate of " +
    'deletion (0034). school_id says which school it is about. app_user has no grant and no policy on it, so no ' +
    'school session reads or writes a row; only platform_app does, and the certificate is written only by ' +
    'offboard_delete_school (leak.test.ts, offboarding.test.ts)',
}

export async function schoolTables(admin: pg.Pool, schema: string): Promise<string[]> {
  const { rows } = await admin.query<{ table_name: string }>(
    `SELECT c.table_name
       FROM information_schema.columns c
       JOIN information_schema.tables t USING (table_schema, table_name)
      WHERE c.table_schema = $1 AND c.column_name = 'school_id' AND t.table_type = 'BASE TABLE'
      ORDER BY c.table_name`,
    [schema],
  )
  return rows.map((r) => r.table_name).filter((t) => !(t in NOT_SCHOOL_TABLES))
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
  // OVERRIDING SYSTEM VALUE: a copy keeps every column, identity columns included (ledger_entries.entry_no is
  // GENERATED ALWAYS); the insert must still be refused by row-level security.
  return sql`INSERT INTO ${t} OVERRIDING SYSTEM VALUE SELECT * FROM json_populate_record(NULL::${t}, ${JSON.stringify(copy)}::json)`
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
const PLATFORM_EXTRA_POLICIES = new Set([
  'audit_log_platform_insert',
  // Prompt 33 (0031). Support access: the console asks for a grant and may end it (column grants keep it from
  // deciding, lengthening or un-revoking one), and creates and revokes a support view's session.
  'support_grants_platform_insert',
  'support_grants_platform_update',
  'support_sessions_platform_insert',
  'support_sessions_platform_update',
  // Tickets: the platform team answers (only as itself) and works the queue (status, priority, assignee).
  'support_ticket_messages_platform_insert',
  'support_tickets_platform_update',
  // Notices: which schools a notice is for.
  'platform_notice_schools_platform_insert',
  // The school is told about a support access by the platform, with the grant (two kinds of bell item only).
  'notifications_platform_support_insert',
])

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
      // Restrictive policies only narrow what a permissive one allows; they never count as the school policy.
      const covering = forApp.filter(
        (p) => p.permissive === 'PERMISSIVE' && (p.cmd.toLowerCase() === cmd || p.cmd === 'ALL'),
      )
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
  problems.push(...(await schoolsTableGaps(admin, schema)))
  problems.push(...(await rlsBypasses(admin, [schema])))
  return problems
}

const SCHOOL_ROW = /^\(?id = \( SELECT app_school_id\(\) AS app_school_id\)\)?$/

/**
 * The tenant table has no school_id, so it gets its own check: RLS enabled and forced, and app_user may only SELECT
 * and UPDATE, each limited to its own row (id = app_school_id()).
 */
export async function schoolsTableGaps(admin: pg.Pool, schema: string): Promise<string[]> {
  const problems: string[] = []
  const { rows: rel } = await admin.query(
    `SELECT c.relrowsecurity, c.relforcerowsecurity FROM pg_class c
      WHERE c.relnamespace = $1::text::regnamespace AND c.relname = 'schools'`,
    [schema],
  )
  if (!rel[0]?.relrowsecurity) problems.push('schools: row-level security is not enabled')
  if (!rel[0]?.relforcerowsecurity) problems.push('schools: row-level security is not forced')
  const { rows: privileges } = await admin.query<{ cmd: string }>(
    `SELECT cmd FROM unnest(ARRAY['select', 'insert', 'update', 'delete']) AS cmd
      WHERE has_table_privilege('app_user', $1, cmd)
         OR (cmd <> 'delete' AND has_any_column_privilege('app_user', $1, cmd))`,
    [`${schema}.schools`],
  )
  const granted = privileges.map((p) => p.cmd).sort()
  if (granted.join() !== 'select,update') problems.push(`schools: app_user may ${granted.join(', ')}`)
  const { rows: policies } = await admin.query<{
    policyname: string
    permissive: string
    cmd: string
    qual: string | null
    with_check: string | null
  }>(
    `SELECT policyname, permissive, cmd, qual, with_check FROM pg_policies
      WHERE schemaname = $1 AND tablename = 'schools' AND ('app_user' = ANY(roles) OR 'public' = ANY(roles))`,
    [schema],
  )
  // Restrictive policies only narrow what a permissive one allows (0006's read-only rule), so only permissive ones
  // must be limited to the school's own row.
  for (const p of policies.filter((p) => p.permissive === 'PERMISSIVE')) {
    const ok =
      ['SELECT', 'UPDATE'].includes(p.cmd) &&
      [p.qual, p.with_check].every((q) => q === null || SCHOOL_ROW.test(q)) &&
      p.qual !== null
    if (!ok) problems.push(`schools: app_user policy ${p.policyname} (${p.cmd}) is not limited to its own row`)
  }
  for (const cmd of ['SELECT', 'UPDATE']) {
    if (!policies.some((p) => p.cmd === cmd)) problems.push(`schools: app_user has no ${cmd} policy for its own row`)
  }
  return problems
}

/**
 * pg-boss's migrate step (as migrator) reads some job tables as code: bam.command is SQL it executes, queue.table_name
 * and partition go into DDL, version.version picks the upgrades to run. app_user must not be able to write any of it.
 */
export async function jobCodeTableWrites(admin: pg.Pool, jobsSchema: string): Promise<string[]> {
  const checks: [table: string, privilege: string][] = [
    ['bam', 'INSERT'],
    ['bam', 'UPDATE'],
    ['bam', 'DELETE'],
    ['bam', 'TRUNCATE'],
    ['version', 'INSERT'],
    ['version', 'DELETE'],
    ['version', 'TRUNCATE'],
    ['queue', 'DELETE'],
    ['queue', 'TRUNCATE'],
  ]
  const problems: string[] = []
  for (const [table, privilege] of checks) {
    const { rows } = await admin.query(`SELECT has_table_privilege('app_user', $1, $2) AS can`, [
      `${jobsSchema}.${table}`,
      privilege,
    ])
    if (rows[0].can) problems.push(`${jobsSchema}.${table}: app_user has ${privilege}`)
  }
  for (const [table, column] of [
    ['bam', 'command'],
    ['bam', 'status'],
    ['version', 'version'],
    ['queue', 'table_name'],
    ['queue', 'partition'],
    ['queue', 'name'],
  ]) {
    const { rows } = await admin.query(`SELECT has_column_privilege('app_user', $1, $2, 'UPDATE') AS can`, [
      `${jobsSchema}.${table}`,
      column,
    ])
    if (rows[0].can) problems.push(`${jobsSchema}.${table}.${column}: app_user may UPDATE it`)
  }
  return problems
}

/**
 * SECURITY DEFINER functions the app's roles may call, as name(args). Each must fix its search_path. Add one only
 * with a review of what it lets a school reach, and a test of exactly that (leak.test.ts, "before sign-in").
 * - school_by_subdomain(text): id, display name and lifecycle state of the school at one exact subdomain (sign-in
 *   needs the school before there is a session).
 * - schools_for_phone(text): id, name and subdomain of the open schools where a guardian has this exact phone (the
 *   parent's school picker; shown to the person only after the code for that phone was verified).
 * - schools_lookup(text): app_user only. The native app's "find your school" (before sign-in, public, rate-limited):
 *   name, town and subdomain of at most 10 UAT, Handover or Live schools (never a training sandbox) whose name or
 *   subdomain matches a 3–60 character query. No ids, no lifecycle state, nothing else (app-public.test.ts,
 *   leak.test.ts).
 * - write_default_permissions(uuid,boolean,uuid): platform_app only. Writes the default permission table of one
 *   existing school (and, on reset, an audit entry); nothing else, and returns nothing (leak.test.ts tests it).
 * - transition_school(uuid,text,text,uuid,text,text,timestamp with time zone): platform_app only (an enabled
 *   owner). Moves one school along an allowed lifecycle transition under a row lock and writes its platform_audit
 *   row; returns the school's new state, change time and go-live date only (lifecycle.test.ts tests it).
 * - school_activity(timestamp with time zone,uuid): platform_app only. Per school: how many people had a session seen
 *   since a time, and the last time; counts and times, never ids or token hashes (lifecycle.test.ts).
 * - create_school(uuid,uuid,text,jsonb,jsonb): platform_app only (an enabled owner). Creates one NEW school, always in
 *   Draft and never the demo school, and seeds only that school's rows (year, classes, sections, subjects, holidays,
 *   templates, number series, default permissions) with platform_audit rows; returns whether it created it
 *   (onboarding.test.ts).
 * - invite_school_admin(uuid,uuid,text,uuid,text,text,text,text,uuid,text,bytea,timestamp with time zone,timestamp
 *   with time zone): platform_app only (an enabled owner). Writes one school's admin staff record (only while nobody
 *   has claimed it) and an admin invite, revoking that school's earlier platform invites; returns nothing
 *   (onboarding.test.ts).
 * - invite_school_admin(uuid,uuid,text,uuid,text,text,text,text,uuid,text,bytea,timestamp with time zone,timestamp
 *   with time zone,text,text): platform_app only (an enabled owner). 0050: the same as the one above, plus how the
 *   invite goes out (staff_invites.delivery 'sent' or 'link') and, for a copied link, the masked address in its audit
 *   row; returns nothing (platform-admin-invite-link.test.ts).
 * - platform_user_enabled(uuid): app_user only. Whether a platform user is enabled: a boolean, for accepting an
 *   invite the platform sent (onboarding.test.ts).
 * - set_handover_item(uuid,text,boolean,text,uuid,text,timestamp with time zone): platform_app only (an enabled
 *   owner). Ticks one go-live checklist item of one school in UAT or Handover (never a sandbox, never after the
 *   sign-off) and audits it in platform_audit; returns nothing (handover.test.ts).
 * - sign_off_handover(uuid,uuid,text,timestamp with time zone): app_user only, for the transaction's own school
 *   (app.school_id) and an enabled admin of it. Records the sign-off and moves that school Handover → Live; returns
 *   the sign-off time, go-live and billing start dates only (handover.test.ts).
 * - create_training_sandbox(uuid,uuid,uuid,text,jsonb,jsonb): platform_app only (an enabled owner). Creates one NEW
 *   school, the parent's sandbox, through create_school, copies the parent's settings (never its people or profile)
 *   and inserts the generated people given; returns whether it created it (training.test.ts).
 * - reset_training_sandbox(uuid,uuid,text,jsonb,timestamp with time zone): platform_app only (an enabled owner).
 *   Refuses any school that isn't a training sandbox; replaces that sandbox's people; returns counts (training.test.ts).
 * - schools_for_user(uuid): app_user only. The ids of open schools a person holds a role in, for a password reset asked
 *   for at the root address (uat.test.ts); ids only.
 * - late_fee_schools(): app_user only. The ids of the billing schools (setup to live) whose current year has an active
 *   late-fee rule, for the daily late-fee job, which then works each in its own withSchool (Prompt 18); ids only, no
 *   argument (leak.test.ts and fees-concessions.test.ts).
 * - gateway_webhook_account(text,text): app_user only. A payment gateway's webhook has no session: this resolves the
 *   token in its URL (with the provider) to the one school and gateway account it belongs to, ids only; everything
 *   after runs in that school's withSchool, where the signature is checked with that account's secret (Prompt 19;
 *   leak.test.ts and fees-online.test.ts). An exact match on a 256-bit random token: no pattern, no listing.
 * - gateway_schools(): app_user only. The ids of the billing schools (setup to live) with a gateway account switched
 *   on for the mode they are in, for the nightly reconciliation, which then works each in its own withSchool
 *   (Prompt 19); ids only, no argument (leak.test.ts).
 * - retention_schools(): app_user only. The ids of the schools that take writes (setup to live), for the nightly
 *   retention job, which then works each in its own withSchool (Prompt 35); ids only, no argument (privacy.test.ts).
 * - delete_unlinked_account(uuid): app_user only. Removes ONE sign-in account, and only one tied to nothing: no role
 *   at any school, no staff record, and no guardian record with its phone anywhere (such an account can sign in to
 *   nothing). An erasure calls it for a guardian whose record just went; it returns whether the account was removed
 *   and nothing about it. An account with any tie is refused (privacy-erasure.test.ts tests both).
 * - offboarding_dry_run(uuid,uuid): platform_app only (an enabled platform user). Counts of one school's rows per
 *   table, of the accounts that belong to no other school, and of what is kept; counts only, changes nothing
 *   (offboarding.test.ts).
 * - offboard_delete_school(uuid,uuid,text,text,timestamp with time zone): platform_app only (an enabled owner).
 *   Deletes ONE school's rows, and only when all hold: the school is offboarded and not the demo school; its
 *   offboarding record has a finished export, an agreed date that has come by the caller's clock AND the database's,
 *   and its files already deleted; the school's subdomain is typed; it was not already deleted. It is the only thing
 *   that sets app.offboarding_purge, the one window in which an offboarded school's fee, exam, payroll and leave
 *   records may be deleted. Writes the certificate and a platform_audit row; returns the certificate
 *   (offboarding.test.ts tests each refusal and the completeness of the deletion).
 */
export const SECURITY_DEFINER_ALLOWLIST = new Set<string>([
  'school_by_subdomain(text)',
  'schools_for_phone(text)',
  'schools_lookup(text)',
  'write_default_permissions(uuid,boolean,uuid)',
  'transition_school(uuid,text,text,uuid,text,text,timestamp with time zone)',
  'school_activity(timestamp with time zone,uuid)',
  'create_school(uuid,uuid,text,jsonb,jsonb)',
  'invite_school_admin(uuid,uuid,text,uuid,text,text,text,text,uuid,text,bytea,timestamp with time zone,timestamp with time zone)',
  'invite_school_admin(uuid,uuid,text,uuid,text,text,text,text,uuid,text,bytea,timestamp with time zone,timestamp with time zone,text,text)',
  'platform_user_enabled(uuid)',
  'set_handover_item(uuid,text,boolean,text,uuid,text,timestamp with time zone)',
  'sign_off_handover(uuid,uuid,text,timestamp with time zone)',
  'create_training_sandbox(uuid,uuid,uuid,text,jsonb,jsonb)',
  'reset_training_sandbox(uuid,uuid,text,jsonb,timestamp with time zone)',
  'schools_for_user(uuid)',
  'late_fee_schools()',
  'gateway_webhook_account(text,text)',
  'gateway_schools()',
  // Prompt 21: a provider's signed delivery callback moves one message's delivery_status forward (no school named).
  'record_message_delivery(text,text,text,timestamp with time zone)',
  // Prompt 35: the retention job's schools, an erased guardian's account, and an offboarded school's deletion.
  'retention_schools()',
  'delete_unlinked_account(uuid)',
  'offboarding_dry_run(uuid,uuid)',
  'offboard_delete_school(uuid,uuid,text,text,timestamp with time zone)',
])

/**
 * Who may call each allowlisted function (Prompt 36): a platform-only function granted to app_user by mistake, or the
 * other way round, fails rlsBypasses even though the function is on the list.
 */
export const SECURITY_DEFINER_CALLERS: Readonly<Record<string, readonly ('app_user' | 'platform_app')[]>> = {
  'school_by_subdomain(text)': ['app_user'],
  'schools_for_phone(text)': ['app_user'],
  'schools_lookup(text)': ['app_user'],
  'write_default_permissions(uuid,boolean,uuid)': ['platform_app'],
  'transition_school(uuid,text,text,uuid,text,text,timestamp with time zone)': ['platform_app'],
  'school_activity(timestamp with time zone,uuid)': ['platform_app'],
  'create_school(uuid,uuid,text,jsonb,jsonb)': ['platform_app'],
  'invite_school_admin(uuid,uuid,text,uuid,text,text,text,text,uuid,text,bytea,timestamp with time zone,timestamp with time zone)':
    ['platform_app'],
  'invite_school_admin(uuid,uuid,text,uuid,text,text,text,text,uuid,text,bytea,timestamp with time zone,timestamp with time zone,text,text)':
    ['platform_app'],
  'platform_user_enabled(uuid)': ['app_user'],
  'set_handover_item(uuid,text,boolean,text,uuid,text,timestamp with time zone)': ['platform_app'],
  'sign_off_handover(uuid,uuid,text,timestamp with time zone)': ['app_user'],
  'create_training_sandbox(uuid,uuid,uuid,text,jsonb,jsonb)': ['platform_app'],
  'reset_training_sandbox(uuid,uuid,text,jsonb,timestamp with time zone)': ['platform_app'],
  'schools_for_user(uuid)': ['app_user'],
  'late_fee_schools()': ['app_user'],
  'gateway_webhook_account(text,text)': ['app_user'],
  'gateway_schools()': ['app_user'],
  'record_message_delivery(text,text,text,timestamp with time zone)': ['app_user'],
  'retention_schools()': ['app_user'],
  'delete_unlinked_account(uuid)': ['app_user'],
  'offboarding_dry_run(uuid,uuid)': ['platform_app'],
  'offboard_delete_school(uuid,uuid,text,text,timestamp with time zone)': ['platform_app'],
}

/**
 * Things that run with their owner's rights and so skip RLS: views without security_invoker, materialized views
 * (always computed by the owner), and SECURITY DEFINER functions. None may be reachable by app_user or platform_app,
 * apart from allowlisted functions with a fixed search_path.
 */
// Postgres keeps the reloption as written: true, on, yes or 1 (any case) all mean on.
const SECURITY_INVOKER_ON = /^security_invoker=(true|on|yes|1)$/i

export async function rlsBypasses(admin: pg.Pool, schemas: string[]): Promise<string[]> {
  const problems: string[] = []
  const { rows: relations } = await admin.query<{
    name: string
    relkind: string
    options: string[] | null
    role: string
  }>(
    `SELECT n.nspname || '.' || c.relname AS name, c.relkind, c.reloptions AS options, r.role
       FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
       CROSS JOIN unnest(ARRAY['app_user', 'platform_app']) AS r(role)
      WHERE n.nspname = ANY($1::text[]) AND c.relkind IN ('v', 'm')
        AND has_table_privilege(r.role, c.oid, 'SELECT,INSERT,UPDATE,DELETE') -- any of them
      ORDER BY 1, 4`,
    [schemas],
  )
  for (const r of relations) {
    if (r.relkind === 'm') problems.push(`${r.name}: a materialized view ${r.role} can read (it bypasses RLS)`)
    else if (!(r.options ?? []).some((o) => SECURITY_INVOKER_ON.test(o))) {
      problems.push(`${r.name}: a view ${r.role} can use without security_invoker = true (it bypasses RLS)`)
    }
  }
  const { rows: functions } = await admin.query<{
    name: string
    role: string
    config: string[] | null
    schema: string
  }>(
    `SELECT p.oid::regprocedure::text AS name, r.role, p.proconfig AS config, n.nspname AS schema
       FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
       CROSS JOIN unnest(ARRAY['app_user', 'platform_app']) AS r(role)
      WHERE n.nspname = ANY($1::text[]) AND p.prosecdef AND has_function_privilege(r.role, p.oid, 'EXECUTE')
      ORDER BY 1, 2`,
    [schemas],
  )
  for (const f of functions) {
    const bare = f.name.replace(/^[^.(]+\./, '')
    if (!SECURITY_DEFINER_ALLOWLIST.has(bare)) {
      problems.push(`${f.name}: a SECURITY DEFINER function ${f.role} can call (not on the allowlist)`)
    } else if (!(f.config ?? []).some((c) => c.startsWith('search_path='))) {
      problems.push(`${f.name}: a SECURITY DEFINER function without a fixed search_path`)
    } else if (!(f.config ?? []).includes(`search_path=pg_catalog, ${f.schema}, pg_temp`)) {
      // Prompt 36: exactly the system catalog, the function's own schema (owned by migrator, no CREATE for the app's
      // roles) and pg_temp last, so nothing the caller can create shadows a name the function uses.
      problems.push(`${f.name}: search_path is ${f.config?.join(' ')}, not pg_catalog, ${f.schema}, pg_temp`)
    } else if (!(SECURITY_DEFINER_CALLERS[bare] ?? []).includes(f.role as 'app_user' | 'platform_app')) {
      problems.push(`${f.name}: ${f.role} may call it, but only ${SECURITY_DEFINER_CALLERS[bare]?.join(', ')} should`)
    }
  }
  return problems
}

function quote(identifier: string): string {
  if (!/^[a-z_][a-z0-9_]*$/.test(identifier)) throw new Error(`Unsafe identifier: ${identifier}`)
  return identifier
}

/**
 * Public /api/v1 routes the native app's API host serves without a session: none of them reads school data. A new
 * public route under /api/v1 fails appBearerLeaks until it is reviewed and listed here.
 */
export const APP_HOST_PUBLIC = new Set([
  'GET /api/v1/schools/lookup',
  'GET /api/v1/app/config',
  // The app's sign-in: before any session, at the school X-School names (which is the point of them).
  'POST /api/v1/auth/app/otp/request',
  'POST /api/v1/auth/app/otp/verify',
  'POST /api/v1/auth/app/password/sign-in',
  // Takes no X-School: the refresh token alone names its session.
  'POST /api/v1/auth/app/refresh',
])

export interface BearerProbe {
  app: App
  /** An app access token for a person of `ownSchool`. */
  token: string
  /** The other school's subdomain, sent as X-School. */
  otherSchool: string
  host: string
}

const READ_METHODS = new Set(['GET', 'HEAD'])
const WRITE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE'])
const ANY_ID = '01890000-0000-7000-8000-000000000000'

/**
 * Native app (Phase 0): an app token of school A sent to every /api/v1 route on the API host with X-School naming
 * school B. Each must refuse it (401: the token is not B's; 404: the web's sign-in routes, not served there), never
 * answer 2xx, 3xx or 5xx, and never name school B in its answer. `kind` picks the reads (GET) or the writes (POST,
 * PUT, PATCH, DELETE, sent with an Idempotency-Key and an empty JSON body).
 */
export async function appBearerLeaks(probe: BearerProbe, kind: 'reads' | 'writes'): Promise<string[]> {
  const problems: string[] = []
  const methods = kind === 'reads' ? READ_METHODS : WRITE_METHODS
  const routes = routeRegistrations(probe.app.routes).filter(
    (r) => methods.has(r.method) && r.path.startsWith('/api/v1/'),
  )
  if (!routes.length) problems.push(`no ${kind} found in the route table`)
  for (const r of routes) {
    const name = `${r.method} ${r.path}`
    // The web's sign-in (/auth/* but /auth/app/*) is not served on the API host at all.
    const webSignIn = r.path.startsWith('/api/v1/auth/') && !r.path.startsWith('/api/v1/auth/app/')
    if (declaredAccess(r.handlers[0]) === 'public' && !webSignIn) {
      if (!APP_HOST_PUBLIC.has(name)) problems.push(`${name}: public on the API host but not reviewed`)
      continue
    }
    const path = r.path.replace(/:([A-Za-z]+)(\{[^}]*\})?/g, ANY_ID)
    const res = await probe.app.request(path, {
      method: r.method,
      headers: {
        host: probe.host,
        authorization: `Bearer ${probe.token}`,
        'x-school': probe.otherSchool,
        'x-device-id': '6f1c1e44-2b0a-4f53-9d38-0d1b3a6f9e21',
        'idempotency-key': randomUUID(),
        ...(kind === 'writes' ? { 'content-type': 'application/json' } : {}),
      },
      body: kind === 'writes' ? '{}' : undefined,
    })
    const text = await res.text()
    const expected = webSignIn ? 404 : 401
    if (res.status !== expected) problems.push(`${name}: ${res.status} (expected ${expected})`)
    if (text.includes(probe.otherSchool)) problems.push(`${name}: the answer names ${probe.otherSchool}`)
  }
  return problems
}
