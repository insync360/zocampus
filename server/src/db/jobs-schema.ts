// pg-boss's schema under the role model: owned by migrator, worked by app_user.
//
// The migrate step (Prompt 3's migrateJobs in src/jobs) installs or upgrades pg-boss and creates the queues and
// schedules. installJobs runs it as migrator and gives app_user what working the queues needs, and nothing more:
// USAGE on the schema and DML on its tables and sequences, including (through default privileges for migrator) the
// tables a later pg-boss version or a new queue's partition adds, except the tables pg-boss's migrate step reads as
// code (JOB_CODE_TABLES: app_user writing bam.command would have migrator run its SQL); and EXECUTE only on the
// functions in APP_JOB_FUNCTIONS. Everything else is revoked from app_user and from PUBLIC (which gets EXECUTE on new
// functions by default) before and after every run, even a failed one. Before pg-boss runs as migrator,
// refuseUntrustedWork stops the install if anything in those tables wasn't planned by pg-boss.
// The API starts pg-boss with migrate: false and reindex: false, so app_user needs no DDL rights.
import type pg from 'pg'
import { JOB_SCHEDULES, migrateJobs, type JobsDatabase, type JobSchedule } from '../jobs'
import type { DbConnection } from './connection'
import { ROLES } from './roles'

const SAFE_IDENT = /^[a-z_][a-z0-9_]*$/

/**
 * pg-boss functions the running app calls. create_queue is one: pg-boss's scheduler re-creates its own internal
 * queue on every start. For an ordinary queue it only adds a row; for a partitioned one it runs CREATE TABLE, which
 * app_user can't (no CREATE on the schema). delete_queue and the job_table_* DDL helpers stay the migrate step's.
 */
export const APP_JOB_FUNCTIONS = ['create_queue', 'job_now'] as const

export interface InstallJobsOptions {
  /** The migration connection (a superuser locally, the RDS master or migrator on AWS). */
  admin: pg.Pool
  /**
   * Ignored (kept so existing callers compile): pg-boss now runs on `admin`'s own connection, so the migrate step
   * signs in exactly once. See the note in installJobs.
   * @deprecated
   */
  connectionString?: string
  /** @deprecated Ignored, as `connectionString`. */
  connection?: DbConnection
  schema?: string
  jobs?: readonly JobSchedule[]
  /** Tests inject a failing migrate step; normally Prompt 3's migrateJobs. */
  migrate?: typeof migrateJobs
}

export async function installJobs({
  admin,
  schema = 'pgboss',
  jobs = Object.values(JOB_SCHEDULES),
  migrate = migrateJobs,
}: InstallJobsOptions): Promise<void> {
  if (!SAFE_IDENT.test(schema)) throw new Error(`Unsafe schema name: ${schema}`)
  const client = await admin.connect()
  const ident = client.escapeIdentifier(schema)
  try {
    // CREATE SCHEMA needs CREATE on the database even with IF NOT EXISTS, which migrator (running migrations itself
    // later, with IAM) doesn't have: only create, and hand over, what isn't already migrator's.
    const { rows } = await client.query<{ owner: string }>(
      `SELECT pg_get_userbyid(nspowner) AS owner FROM pg_namespace WHERE nspname = $1`,
      [schema],
    )
    if (!rows.length) await client.query(`CREATE SCHEMA ${ident}`)
    if (rows[0]?.owner !== ROLES.migrator) await client.query(`ALTER SCHEMA ${ident} OWNER TO ${ROLES.migrator}`)
    // Objects an earlier build's pg-boss created as another user move to migrator, so it can upgrade them. Needs the
    // current owner's rights: true for the local superuser (and the RDS master, for objects it created).
    const { rows: user } = await client.query<{ name: string }>('SELECT current_user AS name')
    if (user[0]?.name !== ROLES.migrator) {
      await client.query('BEGIN')
      try {
        await client.query(`SELECT set_config('school_os.jobs_schema', $1, true)`, [schema])
        await client.query(REASSIGN)
        await client.query('COMMIT')
      } catch (error) {
        await client.query('ROLLBACK').catch(() => {})
        throw error
      }
    }

    // Before pg-boss creates anything, so every new table and sequence is app_user's to work (code tables are taken
    // back below).
    await client.query(`SET ROLE ${ROLES.migrator}`)
    await client.query(`GRANT USAGE ON SCHEMA ${ident} TO ${ROLES.app}`)
    for (const statement of [
      `GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO ${ROLES.app}`,
      `GRANT USAGE, SELECT, UPDATE ON SEQUENCES TO ${ROLES.app}`,
    ]) {
      await client.query(`ALTER DEFAULT PRIVILEGES FOR ROLE ${ROLES.migrator} IN SCHEMA ${ident} ${statement}`)
    }
    // Lock down first (an earlier build may have left app_user able to write code tables), then check nothing was
    // planted, and only then let pg-boss run as migrator.
    await lockDown(client, schema, ident)
    await refuseUntrustedWork(client, schema, ident)

    // pg-boss's own install or upgrade, queues and schedules, as migrator (this client did SET ROLE migrator above).
    // The schema exists by now. pg-boss runs on THIS connection, not on a pool of its own: the migrate step must sign
    // in exactly once. On RDS the first migration's master user becomes an IAM-only login as 0002 commits (it is
    // made a member of migrator, which is a member of rds_iam, and RDS honours nested rds_iam membership), so any
    // new password sign-in after the SQL migrations fails (28P01/28000), while this connection stays signed in.
    const db: JobsDatabase = { executeSql: (text, values) => client.query(text, values) }
    try {
      await migrate({ db, jobs, schema, createSchema: false })
      // Objects from before the default privileges above (an install by an earlier build).
      await client.query(`GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA ${ident} TO ${ROLES.app}`)
      await client.query(`GRANT USAGE, SELECT, UPDATE ON ALL SEQUENCES IN SCHEMA ${ident} TO ${ROLES.app}`)
    } finally {
      // A pg-boss statement that failed inside its own BEGIN ... COMMIT would leave this shared connection in an
      // aborted transaction: end it (a no-op warning otherwise; the session-level SET ROLE survives).
      await client.query('ROLLBACK').catch(() => {})
      // Always, even when the migrate failed half-way: whatever pg-boss created must not stay open to PUBLIC.
      await lockDown(client, schema, ident)
    }
  } finally {
    await client.query('RESET ROLE').catch(() => {})
    client.release()
  }
}

/**
 * pg-boss tables whose contents the migrate step (pg-boss as migrator) reads as code, and what app_user may still do
 * with them. bam.command is SQL that pg-boss's background-migration runner executes; queue.table_name and partition
 * are spliced into DDL by job_table_run (the index-name position is not quoted); version.version decides which
 * upgrades run. The running app only reads bam, stamps version's timestamps and updates queue statistics, and its
 * create_queue call inserts queue rows (pg-boss computes their table_name; refuseUntrustedWork checks it).
 */
export const JOB_CODE_TABLES = {
  bam: { revoke: ['INSERT', 'UPDATE', 'DELETE', 'TRUNCATE'], updatable: [] as string[] },
  version: {
    revoke: ['INSERT', 'UPDATE', 'DELETE', 'TRUNCATE'],
    updatable: ['cron_on', 'bam_on', 'flow_on', 'reindex_on', 'monitor_backoff_on'],
  },
  queue: { revoke: ['UPDATE', 'DELETE', 'TRUNCATE'], updatable: 'all but' as const },
} as const
/** queue columns app_user must never change (structure the migrate step builds DDL from). */
export const QUEUE_STRUCTURE_COLUMNS = ['name', 'policy', 'partition', 'table_name', 'dead_letter']

/** Revokes what app_user and PUBLIC must not have in the jobs schema. Idempotent; runs before and after pg-boss. */
async function lockDown(client: pg.PoolClient, schema: string, ident: string) {
  const { rows: tables } = await client.query<{ name: string }>(
    `SELECT relname AS name FROM pg_class WHERE relnamespace = $1::text::regnamespace AND relkind IN ('r', 'p')`,
    [schema],
  )
  const present = new Set(tables.map((t) => t.name))
  for (const [table, rule] of Object.entries(JOB_CODE_TABLES)) {
    if (!present.has(table)) continue
    const target = `${ident}.${client.escapeIdentifier(table)}`
    await client.query(`REVOKE ${rule.revoke.join(', ')} ON ${target} FROM PUBLIC, ${ROLES.app}`)
    const columns =
      rule.updatable === 'all but'
        ? (
            await client.query<{ name: string }>(
              `SELECT attname AS name FROM pg_attribute
                WHERE attrelid = $1::text::regclass AND attnum > 0 AND NOT attisdropped AND NOT attname = ANY($2::text[])`,
              [`${schema}.${table}`, QUEUE_STRUCTURE_COLUMNS],
            )
          ).rows.map((r) => r.name)
        : [...rule.updatable]
    if (columns.length) {
      const list = columns.map((c) => client.escapeIdentifier(c)).join(', ')
      await client.query(`GRANT UPDATE (${list}) ON ${target} TO ${ROLES.app}`)
    }
  }
  // Functions: nothing by default (PUBLIC gets EXECUTE on every new function), then only what the app calls.
  await client.query(`REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA ${ident} FROM PUBLIC, ${ROLES.app}`)
  const { rows: fns } = await client.query<{ signature: string }>(
    `SELECT p.oid::regprocedure::text AS signature FROM pg_proc p
      WHERE p.pronamespace = $1::text::regnamespace AND p.proname = ANY($2::text[])`,
    [schema, APP_JOB_FUNCTIONS],
  )
  for (const { signature } of fns) await client.query(`GRANT EXECUTE ON FUNCTION ${signature} TO ${ROLES.app}`)
}

export class UntrustedJobWorkError extends Error {
  override name = 'UntrustedJobWorkError'
}

/** The table names pg-boss itself gives queues: the shared table, or 'j' + sha224 of the queue name. */
const QUEUE_TABLE_NAME = '^(job_common|j[0-9a-f]{56})$'

/**
 * Refuses to start pg-boss as migrator if the jobs schema holds work it didn't plan:
 * - any background migration (bam) that hasn't finished. pg-boss queues these only inside the migrate step, which
 *   waits for them, so a pending row at the start of a run was planted, or left by a run that timed out; either way a
 *   person must look at the command before it runs as migrator. (Comparing against pg-boss's planned commands would
 *   need its internals; refusing every unfinished row is simpler and safe.)
 * - any queue whose table_name isn't one pg-boss generates.
 */
async function refuseUntrustedWork(client: pg.PoolClient, schema: string, ident: string) {
  const { rows } = await client.query<{ bam: string | null; queue: string | null }>(
    `SELECT to_regclass($1) AS bam, to_regclass($2) AS queue`,
    [`${schema}.bam`, `${schema}.queue`],
  )
  if (rows[0]?.bam) {
    const { rows: pending } = await client.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM ${ident}.bam WHERE status NOT IN ('completed', 'failed')`,
    )
    if (pending[0]!.n) {
      throw new UntrustedJobWorkError(
        `${pending[0]!.n} unfinished pg-boss background migration(s) in ${schema}.bam: pg-boss would run them as ` +
          'migrator. Check each command (status pending or in_progress), then delete or complete it, and migrate again.',
      )
    }
  }
  if (rows[0]?.queue) {
    const { rows: odd } = await client.query<{ name: string }>(
      `SELECT name FROM ${ident}.queue WHERE table_name !~ $1 LIMIT 5`,
      [QUEUE_TABLE_NAME],
    )
    if (odd.length) {
      throw new UntrustedJobWorkError(
        `pg-boss queues with a table_name pg-boss doesn't generate in ${schema}.queue: ${odd.map((o) => o.name).join(', ')}`,
      )
    }
  }
}

// Hands every object in the schema that migrator doesn't own to migrator.
const REASSIGN = `
DO $$
DECLARE
  target text := current_setting('school_os.jobs_schema');
  obj record;
BEGIN
  FOR obj IN
    SELECT format('ALTER %s %I.%I OWNER TO migrator',
             CASE c.relkind WHEN 'S' THEN 'SEQUENCE' WHEN 'v' THEN 'VIEW' ELSE 'TABLE' END, n.nspname, c.relname) AS ddl
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = target AND c.relkind IN ('r', 'p', 'S', 'v')
      AND pg_get_userbyid(c.relowner) <> 'migrator'
      AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.objid = c.oid AND d.deptype IN ('a', 'i') AND c.relkind = 'S')
    UNION ALL
    SELECT format('ALTER %s %I.%I(%s) OWNER TO migrator',
             CASE p.prokind WHEN 'p' THEN 'PROCEDURE' ELSE 'FUNCTION' END, n.nspname, p.proname,
             pg_get_function_identity_arguments(p.oid))
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = target AND pg_get_userbyid(p.proowner) <> 'migrator'
    UNION ALL
    SELECT format('ALTER TYPE %I.%I OWNER TO migrator', n.nspname, t.typname)
    FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace
    WHERE n.nspname = target AND t.typtype IN ('e', 'd', 'c') AND pg_get_userbyid(t.typowner) <> 'migrator'
      AND (t.typtype <> 'c' OR (SELECT relkind FROM pg_class WHERE oid = t.typrelid) = 'c')
  LOOP
    EXECUTE obj.ddl;
  END LOOP;
END
$$`
