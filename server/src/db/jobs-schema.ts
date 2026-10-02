// pg-boss's schema, installed and upgraded by the migrate step rather than by the API at startup, so app_user needs
// no DDL rights anywhere. The schema and its objects are owned by migrator; app_user gets DML on its tables (and,
// through default privileges, on any table a later pg-boss version adds) and nothing else. The API then starts
// pg-boss with `migrate: false` (src/jobs/index.ts).
import pg from 'pg'
import { PgBoss } from 'pg-boss'
import { ROLES } from './roles'

const SAFE_IDENT = /^[a-z_][a-z0-9_]*$/

/**
 * Creates (or upgrades) pg-boss's schema `schema`. `admin` is the migration connection (a superuser locally, the
 * RDS master user or migrator on AWS); it must be able to SET ROLE migrator, which migration 0002 arranges.
 */
export async function installJobsSchema(admin: pg.Pool, schema = 'pgboss'): Promise<void> {
  if (!SAFE_IDENT.test(schema)) throw new Error(`Unsafe schema name: ${schema}`)
  const client = await admin.connect()
  const ident = client.escapeIdentifier(schema)
  let boss: PgBoss | undefined
  try {
    // CREATE SCHEMA needs CREATE on the database even with IF NOT EXISTS, which migrator (running migrations itself
    // later, with IAM) won't have: only create, and hand over, what isn't already migrator's.
    const { rows } = await client.query<{ owner: string }>(
      `SELECT pg_get_userbyid(nspowner) AS owner FROM pg_namespace WHERE nspname = $1`,
      [schema],
    )
    if (!rows.length) await client.query(`CREATE SCHEMA ${ident}`)
    if (rows[0]?.owner !== ROLES.migrator) await client.query(`ALTER SCHEMA ${ident} OWNER TO ${ROLES.migrator}`)
    // Objects an earlier build's pg-boss created as another user (Prompt 3 ran pg-boss as the database owner) move
    // to migrator, so it can upgrade them. Needs the current owner's rights: true for the local superuser.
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

    await client.query(`SET ROLE ${ROLES.migrator}`)
    await client.query(`GRANT USAGE ON SCHEMA ${ident} TO ${ROLES.app}`)
    for (const statement of [
      `GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO ${ROLES.app}`,
      `GRANT USAGE, SELECT, UPDATE ON SEQUENCES TO ${ROLES.app}`,
      `GRANT EXECUTE ON FUNCTIONS TO ${ROLES.app}`,
    ]) {
      await client.query(`ALTER DEFAULT PRIVILEGES FOR ROLE ${ROLES.migrator} IN SCHEMA ${ident} ${statement}`)
    }

    // pg-boss runs its own install or upgrade (under its advisory lock) on this one connection, as migrator.
    boss = new PgBoss({
      db: { executeSql: (text: string, values?: unknown[]) => client.query(text, values) },
      schema,
      migrate: true,
      createSchema: false, // done above; CREATE SCHEMA would need CREATE on the database
      supervise: false,
      schedule: false,
    })
    boss.on('error', () => {}) // start() rejects with the same error
    await boss.start()
    await boss.stop({ graceful: false, close: false })
    boss = undefined

    // Tables that existed before the default privileges above (an install by an earlier build).
    await client.query(`GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA ${ident} TO ${ROLES.app}`)
    await client.query(`GRANT USAGE, SELECT, UPDATE ON ALL SEQUENCES IN SCHEMA ${ident} TO ${ROLES.app}`)
    await client.query(`GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA ${ident} TO ${ROLES.app}`)
  } finally {
    await boss?.stop({ graceful: false, close: false }).catch(() => {})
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
