// `node dist/restore-verify.js` (scripts/ops/restore-drill.sh on AWS) or `npm run restore:verify` locally: runs the
// checks in ./verify.ts against a restored database and prints PASS/FAIL per check. Exit 0 when every check passed,
// 1 when one failed, 2 for bad settings.
//
// Locally (scripts/ops/restore-drill-local.sh): VERIFY_OWNER_URL (the superuser or migrator on the restored copy),
// VERIFY_APP_URL (app_user on the copy), and optionally VERIFY_SOURCE_URL (the database that was copied).
//
// On AWS, through SSM tunnels, with RDS IAM tokens in files the drill script re-mints (no AWS credentials here):
//   VERIFY_DB_AUTH=password, DB_HOST / DB_PORT / DB_NAME / DB_SSL_CA / DB_TUNNEL_HOST / DB_TUNNEL_PORT (the copy),
//   VERIFY_OWNER_DB_USER (migrator) + VERIFY_OWNER_DB_PASSWORD_FILE, VERIFY_APP_DB_USER (app_user) +
//   VERIFY_APP_DB_PASSWORD_FILE, and for the source: VERIFY_SOURCE_DB_HOST, VERIFY_SOURCE_TUNNEL_PORT,
//   VERIFY_SOURCE_DB_USER + VERIFY_SOURCE_DB_PASSWORD_FILE (optional).
// Options: VERIFY_RESTORE_POINT (ISO time T), VERIFY_EXACT_COUNTS=true, VERIFY_REPORT_FILE (JSON written there).
import { writeFileSync } from 'node:fs'
import { dbConnection, withOptions, type DbSettings } from '../../db/connection'
import { readMigrationFiles } from '../../db/migration-files'
import { parseMigrations } from '../../db/migrator'
import { createPool, MIGRATE_CONNECT_TIMEOUT_MS } from '../../db/pool'
import { remoteRoleSettings } from '../../db/seed/seed-settings'
import { createLogger } from '../../lib/logger'
import { formatReport, verifyRestore } from './verify'

function settingsFrom(env: Record<string, string | undefined>) {
  if (env.VERIFY_DB_AUTH !== 'password') {
    if (!env.VERIFY_OWNER_URL || !env.VERIFY_APP_URL) {
      throw new Error('Set VERIFY_OWNER_URL and VERIFY_APP_URL (or VERIFY_DB_AUTH=password and the DB_* settings)')
    }
    return {
      remote: false,
      owner: { kind: 'url', url: env.VERIFY_OWNER_URL } as DbSettings,
      app: { kind: 'url', url: env.VERIFY_APP_URL } as DbSettings,
      source: env.VERIFY_SOURCE_URL ? ({ kind: 'url', url: env.VERIFY_SOURCE_URL } as DbSettings) : undefined,
    }
  }
  const problems: string[] = []
  const role = (prefix: string, hostEnv = env) =>
    remoteRoleSettings(hostEnv, `${prefix}_DB_USER`, `${prefix}_DB_PASSWORD_FILE`, 'VERIFY_DB_AUTH', problems)
  const owner = role('VERIFY_OWNER')
  const app = role('VERIFY_APP')
  let source: DbSettings | undefined
  if (env.VERIFY_SOURCE_DB_HOST) {
    source = role('VERIFY_SOURCE', {
      ...env,
      DB_HOST: env.VERIFY_SOURCE_DB_HOST,
      DB_TUNNEL_PORT: env.VERIFY_SOURCE_TUNNEL_PORT,
    })
  }
  if (!owner || !app || problems.length) throw new Error(`Invalid settings:\n  - ${problems.join('\n  - ')}`)
  return { remote: true, owner, app, source }
}

async function main(): Promise<number> {
  const env = process.env
  let settings: ReturnType<typeof settingsFrom>
  try {
    settings = settingsFrom(env)
  } catch (error) {
    console.error((error as Error).message)
    return 2
  }
  // On AWS the drill always passes T: without it the copy's own newest write would stand in for T, and a copy restored
  // hours behind would compare equal with the source up to that point.
  if (settings.remote && !env.VERIFY_RESTORE_POINT) {
    console.error('VERIFY_RESTORE_POINT is required with VERIFY_DB_AUTH=password (the time the copy was restored to)')
    return 2
  }
  const restorePoint = env.VERIFY_RESTORE_POINT ? new Date(env.VERIFY_RESTORE_POINT) : undefined
  if (restorePoint && Number.isNaN(restorePoint.getTime())) {
    console.error('VERIFY_RESTORE_POINT must be an ISO time')
    return 2
  }
  const log = createLogger({ level: 'warn', release: env.RELEASE_SHA || 'dev' })
  // Every connection is read-only (the checks never write) and each statement is bounded: during a production drill
  // the source is the live database, read as migrator, so a check must never change it or run for long there.
  const pool = (s: DbSettings) =>
    createPool({
      connection: withOptions(dbConnection(s), '-c default_transaction_read_only=on'),
      log,
      max: 2,
      applicationName: 'school-os-restore-verify',
      statementTimeoutMs: 60_000,
      ...(settings.remote ? { connectionTimeoutMs: MIGRATE_CONNECT_TIMEOUT_MS } : {}),
    })
  const owner = pool(settings.owner)
  const app = pool(settings.app)
  const source = settings.source ? pool(settings.source) : undefined
  try {
    const report = await verifyRestore({
      owner,
      app,
      source,
      migrations: parseMigrations(readMigrationFiles()),
      restorePoint,
      exactCounts: env.VERIFY_EXACT_COUNTS === 'true',
    })
    console.log(formatReport(report))
    if (env.VERIFY_REPORT_FILE) writeFileSync(env.VERIFY_REPORT_FILE, `${JSON.stringify(report, null, 2)}\n`)
    return report.ok ? 0 : 1
  } finally {
    await Promise.all([owner.end(), app.end(), source?.end()])
  }
}

main().then(
  (code) => {
    process.exitCode = code
  },
  (error: unknown) => {
    console.error(error instanceof Error ? error.message : error)
    process.exitCode = 1
  },
)
