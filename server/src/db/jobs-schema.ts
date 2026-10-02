// pg-boss's schema under the role model: owned by migrator, worked by app_user.
//
// The migrate step (Prompt 3's migrateJobs in src/jobs) installs or upgrades pg-boss and creates the queues and
// schedules. installJobs runs it as migrator and gives app_user what working the queues needs, and nothing more:
// USAGE on the schema and DML on its tables and sequences, including (through default privileges for migrator) the
// tables a later pg-boss version or a new queue's partition adds; and EXECUTE only on the functions in
// APP_JOB_FUNCTIONS. The rest (delete_queue, the job_table_* DDL helpers, anything a later pg-boss adds) is revoked
// from app_user and from PUBLIC (which gets EXECUTE on new functions by default) on every run.
// The API starts pg-boss with migrate: false and reindex: false, so app_user needs no DDL rights.
import type pg from 'pg'
import { JOB_SCHEDULES, migrateJobs, type JobSchedule } from '../jobs'
import { ROLES } from './roles'

const SAFE_IDENT = /^[a-z_][a-z0-9_]*$/

/**
 * pg-boss functions the running app calls. create_queue is one: pg-boss's scheduler re-creates its own internal
 * queue on every start. For an ordinary queue it only adds a row; for a partitioned one it runs CREATE TABLE, which
 * app_user can't (no CREATE on the schema). delete_queue and the job_table_* DDL helpers stay the migrate step's.
 */
export const APP_JOB_FUNCTIONS = ['create_queue', 'job_now'] as const

/** A connection string whose sessions run as migrator (SET ROLE at connect: the user must be a member). */
export function asMigrator(connectionString: string): string {
  const url = new URL(connectionString)
  const options = url.searchParams.get('options')
  url.searchParams.set('options', `${options ? `${options} ` : ''}-c role=${ROLES.migrator}`)
  return url.toString()
}

export interface InstallJobsOptions {
  /** The migration connection (a superuser locally, the RDS master or migrator on AWS). */
  admin: pg.Pool
  /** The same database as `admin`, for pg-boss's own connections; they run as migrator. */
  connectionString: string
  schema?: string
  jobs?: readonly JobSchedule[]
}

export async function installJobs({
  admin,
  connectionString,
  schema = 'pgboss',
  jobs = Object.values(JOB_SCHEDULES),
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

    // Before pg-boss creates anything, so every new table, sequence and function is app_user's to work.
    await client.query(`SET ROLE ${ROLES.migrator}`)
    await client.query(`GRANT USAGE ON SCHEMA ${ident} TO ${ROLES.app}`)
    for (const statement of [
      `GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO ${ROLES.app}`,
      `GRANT USAGE, SELECT, UPDATE ON SEQUENCES TO ${ROLES.app}`,
    ]) {
      await client.query(`ALTER DEFAULT PRIVILEGES FOR ROLE ${ROLES.migrator} IN SCHEMA ${ident} ${statement}`)
    }

    // pg-boss's own install or upgrade, queues and schedules, as migrator. The schema exists by now.
    await migrateJobs({ connectionString: asMigrator(connectionString), jobs, schema, createSchema: false })

    // Objects from before the default privileges above (an install by an earlier build).
    await client.query(`GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA ${ident} TO ${ROLES.app}`)
    await client.query(`GRANT USAGE, SELECT, UPDATE ON ALL SEQUENCES IN SCHEMA ${ident} TO ${ROLES.app}`)
    // Functions: nothing by default, then only what the app calls.
    await client.query(`REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA ${ident} FROM PUBLIC, ${ROLES.app}`)
    const { rows: fns } = await client.query<{ signature: string }>(
      `SELECT p.oid::regprocedure::text AS signature FROM pg_proc p
        WHERE p.pronamespace = $1::text::regnamespace AND p.proname = ANY($2::text[])`,
      [schema, APP_JOB_FUNCTIONS],
    )
    for (const { signature } of fns) await client.query(`GRANT EXECUTE ON FUNCTION ${signature} TO ${ROLES.app}`)
  } finally {
    await client.query('RESET ROLE').catch(() => {})
    client.release()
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
