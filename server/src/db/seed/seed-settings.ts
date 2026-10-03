// Where the seed CLI (`npm run db:seed`, `node dist/seed.js`) connects, from the environment. Two users, as the API
// has: app_user (DATABASE_URL; everything inside withSchool) and platform_app (PLATFORM_DATABASE_URL; the schools rows
// through withPlatform).
//
//   (default)                 DATABASE_URL and PLATFORM_DATABASE_URL (local development, CI)
//   SEED_DB_AUTH=password     an AWS database through scripts/ops/seed-remote.sh: SEED_APP_DB_USER with
//                             SEED_APP_DB_PASSWORD_FILE, SEED_PLATFORM_DB_USER with SEED_PLATFORM_DB_PASSWORD_FILE.
//                             Each file holds an RDS IAM token the script minted for that user with the operator's AWS
//                             credentials and re-mints while the seed runs (read again for every new connection), so
//                             this process never holds AWS credentials. Host, TLS and tunnel come from DB_HOST,
//                             DB_PORT, DB_NAME, DB_SSL_CA, DB_TUNNEL_HOST and DB_TUNNEL_PORT, validated exactly as the
//                             migrate step's are (src/db/migration-settings.ts).
import type { DbSettings } from '../connection'
import { migrationSettings, MigrationSettingsError } from '../migration-settings'

export interface SeedSettings {
  /** app_user: withSchool. */
  app: DbSettings
  /** platform_app: withPlatform. */
  platform: DbSettings
  /** True for an AWS database reached through a tunnel (longer connect timeout). */
  remote: boolean
}

export class SeedSettingsError extends Error {
  override name = 'SeedSettingsError'
}

const HOST_VARIABLES = ['DB_HOST', 'DB_PORT', 'DB_NAME', 'DB_SSL_CA', 'DB_TUNNEL_HOST', 'DB_TUNNEL_PORT'] as const

export function seedSettings(env: Record<string, string | undefined>): SeedSettings {
  const value = (name: string) => env[name] || undefined
  const auth = value('SEED_DB_AUTH')
  if (!auth) {
    const app = value('DATABASE_URL')
    const platform = value('PLATFORM_DATABASE_URL')
    if (!app || !platform) {
      throw new SeedSettingsError('DATABASE_URL and PLATFORM_DATABASE_URL must be set (copy .env.example to .env).')
    }
    return { app: { kind: 'url', url: app }, platform: { kind: 'url', url: platform }, remote: false }
  }
  if (auth !== 'password') throw new SeedSettingsError('SEED_DB_AUTH must be "password" (or unset, for the URLs)')

  const problems: string[] = []
  const forRole = (role: 'APP' | 'PLATFORM') =>
    remoteRoleSettings(env, `SEED_${role}_DB_USER`, `SEED_${role}_DB_PASSWORD_FILE`, 'SEED_DB_AUTH', problems)
  const app = forRole('APP')
  const platform = forRole('PLATFORM')
  if (!app || !platform || problems.length) {
    const unique = [...new Set(problems)]
    throw new SeedSettingsError(`Invalid seed settings:\n${unique.map((p) => `  - ${p}`).join('\n')}`)
  }
  return { app, platform, remote: true }
}

/**
 * One database user reached through the tunnel with an IAM token in a file (the seed's SEED_*_DB_USER and
 * SEED_*_DB_PASSWORD_FILE, the platform-owner command's OPS_PLATFORM_DB_*). Problems are added to `problems`.
 */
export function remoteRoleSettings(
  env: Record<string, string | undefined>,
  userVar: string,
  fileVar: string,
  authVar: string,
  problems: string[],
): DbSettings | undefined {
  if (!env[fileVar]) {
    problems.push(`${fileVar}: is required with ${authVar}=password`)
    return undefined
  }
  // Only the host settings and this role's user and file: nothing else from the environment (a stray
  // MIGRATION_DB_PASSWORD, say) can change how it signs in.
  const scoped: Record<string, string | undefined> = Object.fromEntries(HOST_VARIABLES.map((n) => [n, env[n]]))
  try {
    return migrationSettings(
      {
        ...scoped,
        MIGRATION_DB_AUTH: 'password',
        MIGRATION_DB_USER: env[userVar],
        MIGRATION_DB_PASSWORD_FILE: env[fileVar],
      },
      false,
    ).settings
  } catch (error) {
    if (!(error instanceof MigrationSettingsError)) throw error
    // The migration settings' messages name variables (never values); rename them to the caller's.
    for (const line of error.message.split('\n').slice(1)) {
      problems.push(
        line
          .replace(/^\s*-\s*/, '')
          .replaceAll('MIGRATION_DB_USER', userVar)
          .replaceAll('MIGRATION_DB_PASSWORD_FILE', fileVar),
      )
    }
    return undefined
  }
}
