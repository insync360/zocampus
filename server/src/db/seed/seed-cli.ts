// `npm run db:seed [-- --reset] [-- --demo-school-only]`: loads the demo school, Aarambh Public School
// (server/db/seed/aarambh.json, exported from src/mock by `npm run seed:export`), and a small synthetic "Test School B"
// for leak tests. Without --demo-school-only it runs only with NODE_ENV=development or test and never on RDS;
// --demo-school-only loads Aarambh alone and may run against staging or production (seedSchools in ./demo).
//
// It connects as the app's own roles (DATABASE_URL = app_user, PLATFORM_DATABASE_URL = platform_app), so the seed
// goes through RLS like any request: the schools rows with withPlatform, everything else inside withSchool.
// With DEMO_STAFF_PASSWORD set it also creates the demo sign-ins (db/seed/demo-users.ts): locally, and on staging with
// --demo-school-only (APP_ENV=staging); never in production. DEMO_PLATFORM_PASSWORD adds a platform owner, locally only.
// Re-running is safe (upserts on stable ids). --reset deletes each seeded school's rows and loads them again in one
// transaction (the schools row and the append-only audit_log stay): the demo school's reset (PLAT-8).
import { createDatabase, createPool } from '../pool'
import { createPlatformDatabase } from '../school-scope'
import { systemClock } from '../../lib/clock'
import { createLogger } from '../../lib/logger'
import { AuthSecrets, newTotpSecret } from '../../auth/crypto'
import { DEV_AUTH_SECRET } from '../../auth/config'
import { PasswordHasher } from '../../auth/password'
import { demoSignInsAllowed, seedSchools } from './demo'
import { demoUsers } from './demo-users'
import { loadSchool } from './load'
import { seedPlatformUser, seedSchoolUsers } from './users'

async function main() {
  const log = createLogger({ level: 'info', release: process.env.RELEASE_SHA || 'dev' })
  const appUrl = process.env.DATABASE_URL
  const platformUrl = process.env.PLATFORM_DATABASE_URL
  if (!appUrl || !platformUrl) {
    console.error('DATABASE_URL and PLATFORM_DATABASE_URL must be set (copy .env.example to .env).')
    process.exit(1)
  }
  const demoSchoolOnly = process.argv.includes('--demo-school-only')
  const reset = process.argv.includes('--reset')
  const appPool = createPool({ connectionString: appUrl, log, max: 1, applicationName: 'school-os-seed' })
  const platformPool = createPool({ connectionString: platformUrl, log, max: 1, applicationName: 'school-os-seed' })
  const app = createDatabase(appPool)
  const platform = createPlatformDatabase(platformPool)
  const hasher = new PasswordHasher()
  try {
    const { rows } = await appPool.query(`SELECT 1 FROM pg_roles WHERE rolname = 'rds_iam'`)
    const schools = seedSchools({ nodeEnv: process.env.NODE_ENV, onRds: rows.length > 0, demoSchoolOnly })
    if (reset && process.env.NODE_ENV === 'production') {
      log.warn(
        { schools: schools.map((d) => d.school.name) },
        'RESETTING IN PRODUCTION: deleting and reloading the demo school data (its schools row and audit log stay)',
      )
    }
    // Demo sign-ins (Prompt 5): locally, and on staging (APP_ENV=staging; the operator passes DEMO_STAFF_PASSWORD from
    // /school-os/staging/ops/DEMO_STAFF_PASSWORD, which the API's environment never sees). Decided before anything is
    // loaded, so a password set in production stops the seed before it changes a row (demoSignInsAllowed in ./demo).
    const staffPassword = process.env.DEMO_STAFF_PASSWORD
    const demo = demoSignInsAllowed({
      nodeEnv: process.env.NODE_ENV,
      appEnv: process.env.APP_ENV,
      onRds: rows.length > 0,
      password: staffPassword,
    })
    for (const data of schools) {
      // With --reset, the delete and the reload are one transaction: a failed load leaves the school as it was.
      const { schoolId, counts, deleted } = await loadSchool(app, platform, data, { now: systemClock.now(), reset })
      if (deleted) log.info({ school: data.school.name, deleted }, 'reset: school rows deleted')
      log.info({ school: data.school.name, schoolId, counts }, 'seeded')
      if (demo && data.school.key === 'aarambh' && staffPassword) {
        const people = demoUsers(data, staffPassword)
        await seedSchoolUsers(app, schoolId, people, { hasher })
        log.info({ school: data.school.name, people: people.length }, 'demo sign-ins ready')
      }
    }
    const platformPassword = process.env.DEMO_PLATFORM_PASSWORD
    if (
      (process.env.NODE_ENV === 'development' || process.env.NODE_ENV === 'test') &&
      !rows.length &&
      platformPassword
    ) {
      const email = process.env.DEMO_PLATFORM_EMAIL || 'owner@schoolos.local'
      let totpSecret = process.env.DEMO_PLATFORM_TOTP_SECRET
      if (!totpSecret) {
        totpSecret = newTotpSecret()
        // Printed once so it can go in .env (DEMO_PLATFORM_TOTP_SECRET) and an authenticator app; local only.
        console.info(`Platform owner TOTP secret (put it in .env as DEMO_PLATFORM_TOTP_SECRET): ${totpSecret}`)
      }
      const secrets = new AuthSecrets(process.env.AUTH_SECRET || DEV_AUTH_SECRET)
      await seedPlatformUser(
        platform,
        { email, name: 'Platform Owner', role: 'owner', password: platformPassword, totpSecret },
        { hasher, secrets },
      )
      log.info({ role: 'owner' }, 'platform owner ready')
    }
  } catch (error) {
    log.error({ err: error }, 'seed failed')
    process.exitCode = 1
  } finally {
    await appPool.end()
    await platformPool.end()
  }
}

void main()
