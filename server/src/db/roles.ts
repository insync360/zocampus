// The database roles (created by migration 0002) and the local-only step that gives them passwords.
//
// On RDS, app_user, platform_app and migrator authenticate with IAM tokens (they are members of rds_iam), so they
// have no passwords at all. Locally there is no IAM: `npm run db:migrate` (and the integration tests) set each role's
// password from the connection URL that uses it, so .env holds every credential exactly once.
import type { Pool } from 'pg'

export const ROLES = { migrator: 'migrator', app: 'app_user', platform: 'platform_app' } as const
export type RoleName = (typeof ROLES)[keyof typeof ROLES]

const KNOWN = new Set<string>(Object.values(ROLES))
// Serialises password changes across processes (parallel test files): concurrent ALTER ROLE on the same role can
// fail with "tuple concurrently updated". An arbitrary constant ("school-os roles").
const ROLE_LOCK_ID = 7_340_291_106

export interface RoleCredential {
  role: RoleName
  password: string
}

/** The role and password in a postgres:// URL, if it names one of our roles and carries a password. */
export function credentialFromUrl(url: string): RoleCredential | undefined {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return undefined
  }
  const role = decodeURIComponent(parsed.username)
  const password = decodeURIComponent(parsed.password)
  if (!KNOWN.has(role) || !password) return undefined
  return { role: role as RoleName, password }
}

/**
 * Sets the local passwords of our roles. Development and tests only: `nodeEnv` must say so explicitly, and it refuses
 * on RDS (where the rds_iam role exists and the roles use IAM tokens). `admin` must be a superuser (or the role's
 * admin), i.e. the migration connection.
 */
export async function setLocalRolePasswords(admin: Pool, credentials: RoleCredential[], nodeEnv: string | undefined) {
  if (nodeEnv !== 'development' && nodeEnv !== 'test') {
    throw new Error('Role passwords are only set with NODE_ENV=development or test (RDS uses IAM auth)')
  }
  if (!credentials.length) return []
  const client = await admin.connect()
  try {
    const { rows: iam } = await client.query(`SELECT 1 FROM pg_roles WHERE rolname = 'rds_iam'`)
    if (iam.length) throw new Error('Refusing to set role passwords on RDS: the roles authenticate with IAM')
    await client.query('BEGIN')
    await client.query('SELECT pg_advisory_xact_lock($1)', [ROLE_LOCK_ID])
    for (const { role, password } of credentials) {
      // ALTER ROLE takes no bind parameters; format() quotes the identifier and the literal safely.
      const { rows } = await client.query<{ statement: string }>(
        `SELECT format('ALTER ROLE %I WITH PASSWORD %L', $1::text, $2::text) AS statement`,
        [role, password],
      )
      await client.query(rows[0]!.statement)
    }
    await client.query('COMMIT')
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {})
    throw error
  } finally {
    client.release()
  }
  return credentials.map((c) => c.role)
}
