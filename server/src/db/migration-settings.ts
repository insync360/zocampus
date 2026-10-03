// Which database user the migrate step (`npm run db:migrate`, `node dist/migrate.js`) connects as, from the
// environment. Kept apart from src/config.ts: the API never reads the migration settings.
//
//   --test                   TEST_DATABASE_URL (the integration-test database)
//   MIGRATION_DB_AUTH=password
//                            a password given at run time: MIGRATION_DB_PASSWORD, or MIGRATION_DB_PASSWORD_FILE (read
//                            again for every new connection). scripts/deploy/migrate-remote.sh
//                            uses this for both cases on AWS: migrator with an RDS IAM token it minted with the AWS
//                            CLI (so this process never holds AWS credentials), or the RDS master user's password
//                            for the first migration (it creates the roles)
//   MIGRATION_DB_AUTH=iam    migrator with an IAM token this process signs itself with its own AWS credentials (not
//                            used by the deploy workflow; kept for operators running migrate.js directly)
//   MIGRATION_DATABASE_URL   a URL (local development: the Docker superuser)
//   DATABASE_URL             last resort, with a warning (local only; refused with DB_AUTH=iam)
//
// The IAM and password modes take the host from DB_HOST, DB_PORT, DB_NAME and DB_SSL_CA (the same names as the API),
// and DB_TUNNEL_HOST / DB_TUNNEL_PORT when the TCP connection goes through a local port-forwarding tunnel: TLS is
// still verified against DB_HOST.
import { z } from 'zod'
import type { DbSettings } from './connection'

export interface MigrationSettings {
  settings: DbSettings
  /** The variable(s) the settings came from, for logs. */
  source: string
  /** Set when falling back to the app's DATABASE_URL. */
  warning?: string
}

export class MigrationSettingsError extends Error {
  override name = 'MigrationSettingsError'
}

const empty = (value: unknown) => (value === '' ? undefined : value)
const PG_NAME = /^[a-z_][a-z0-9_]{0,62}$/
const PORT = z.coerce.number().int().min(1).max(65535)

const hostSchema = z.object({
  MIGRATION_DB_AUTH: z.enum(['iam', 'password']),
  MIGRATION_DB_USER: z.string({ error: 'is required' }).regex(PG_NAME, 'must be a plain role name'),
  MIGRATION_DB_PASSWORD: z.preprocess(empty, z.string().optional()),
  MIGRATION_DB_PASSWORD_FILE: z.preprocess(empty, z.string().optional()),
  DB_HOST: z.string({ error: 'is required' }).regex(/^[A-Za-z0-9.-]+$/, 'must be a host name'),
  DB_PORT: z.preprocess(empty, PORT.optional()).transform((v) => v ?? 5432),
  DB_NAME: z.string({ error: 'is required' }).regex(PG_NAME, 'must be a plain database name'),
  DB_SSL_CA: z.string({ error: 'is required' }).min(1, 'is required'),
  AWS_REGION: z.preprocess(empty, z.string().optional()),
  DB_TUNNEL_HOST: z.preprocess(empty, z.string().optional()),
  DB_TUNNEL_PORT: z.preprocess(empty, PORT.optional()),
})

export function migrationSettings(env: Record<string, string | undefined>, useTest: boolean): MigrationSettings {
  const value = (name: string) => env[name] || undefined
  if (useTest) {
    const url = value('TEST_DATABASE_URL')
    if (!url) throw new MigrationSettingsError('TEST_DATABASE_URL is not set')
    return { settings: { kind: 'url', url }, source: 'TEST_DATABASE_URL' }
  }
  if (value('MIGRATION_DB_AUTH')) return hostSettings(env)
  const url = value('MIGRATION_DATABASE_URL')
  if (url) return { settings: { kind: 'url', url }, source: 'MIGRATION_DATABASE_URL' }
  if (value('DB_AUTH') === 'iam') {
    throw new MigrationSettingsError(
      'DB_AUTH=iam but no migration user: set MIGRATION_DB_AUTH and MIGRATION_DB_USER (scripts/deploy/migrate-remote.sh does)',
    )
  }
  const appUrl = value('DATABASE_URL')
  if (appUrl) {
    return {
      settings: { kind: 'url', url: appUrl },
      source: 'DATABASE_URL',
      warning: 'MIGRATION_DATABASE_URL is not set; migrating with DATABASE_URL',
    }
  }
  throw new MigrationSettingsError(
    'MIGRATION_DATABASE_URL is not set (copy .env.example to .env for local development).',
  )
}

function hostSettings(env: Record<string, string | undefined>): MigrationSettings {
  const result = hostSchema.safeParse(Object.fromEntries(Object.entries(env).map(([k, v]) => [k, empty(v)])))
  const problems = result.success ? [] : result.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`)
  if (result.success) {
    const v = result.data
    if (v.MIGRATION_DB_AUTH === 'iam' && !v.AWS_REGION)
      problems.push('AWS_REGION: is required with MIGRATION_DB_AUTH=iam')
    const given = [v.MIGRATION_DB_PASSWORD, v.MIGRATION_DB_PASSWORD_FILE].filter((p) => p !== undefined).length
    if (v.MIGRATION_DB_AUTH === 'password' && given !== 1) {
      problems.push(
        'MIGRATION_DB_PASSWORD or MIGRATION_DB_PASSWORD_FILE: exactly one is required with MIGRATION_DB_AUTH=password',
      )
    }
    if (v.MIGRATION_DB_AUTH === 'iam' && given > 0) {
      problems.push('MIGRATION_DB_PASSWORD: must not be set with MIGRATION_DB_AUTH=iam')
    }
    if ((v.DB_TUNNEL_HOST === undefined) !== (v.DB_TUNNEL_PORT === undefined)) {
      problems.push('DB_TUNNEL_HOST and DB_TUNNEL_PORT: set both or neither')
    }
    if (!problems.length) {
      const base = {
        host: v.DB_HOST,
        port: v.DB_PORT,
        database: v.DB_NAME,
        user: v.MIGRATION_DB_USER,
        caPath: v.DB_SSL_CA,
        ...(v.DB_TUNNEL_HOST && v.DB_TUNNEL_PORT ? { tunnel: { host: v.DB_TUNNEL_HOST, port: v.DB_TUNNEL_PORT } } : {}),
      }
      const settings: DbSettings =
        v.MIGRATION_DB_AUTH === 'iam'
          ? { kind: 'iam', ...base, region: v.AWS_REGION! }
          : {
              kind: 'password',
              ...base,
              password: v.MIGRATION_DB_PASSWORD_FILE
                ? { file: v.MIGRATION_DB_PASSWORD_FILE }
                : v.MIGRATION_DB_PASSWORD!,
            }
      return { settings, source: `MIGRATION_DB_AUTH=${v.MIGRATION_DB_AUTH}` }
    }
  }
  // Names only: never a value (the password).
  throw new MigrationSettingsError(`Invalid migration settings:\n${problems.map((p) => `  - ${p}`).join('\n')}`)
}
