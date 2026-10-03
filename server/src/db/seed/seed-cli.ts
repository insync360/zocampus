// `npm run db:seed [-- --reset] [-- --demo-school-only]`: loads the demo school, Aarambh Public School
// (server/db/seed/aarambh.json, exported from src/mock by `npm run seed:export`), and a small synthetic "Test School B"
// for leak tests. Without --demo-school-only it runs only with NODE_ENV=development or test and never on RDS;
// --demo-school-only loads Aarambh alone and may run against staging or production (seedSchools in ./demo).
//
// It connects as the app's own roles (DATABASE_URL = app_user, PLATFORM_DATABASE_URL = platform_app), so the seed
// goes through RLS like any request: the schools rows with withPlatform, everything else inside withSchool.
// Re-running is safe (upserts on stable ids). --reset deletes each seeded school's rows and loads them again in one
// transaction (the schools row and the append-only audit_log stay): the demo school's reset (PLAT-8).
import { createDatabase, createPool } from '../pool'
import { createPlatformDatabase } from '../school-scope'
import { systemClock } from '../../lib/clock'
import { createLogger } from '../../lib/logger'
import { seedSchools } from './demo'
import { loadSchool } from './load'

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
  try {
    const { rows } = await appPool.query(`SELECT 1 FROM pg_roles WHERE rolname = 'rds_iam'`)
    const schools = seedSchools({ nodeEnv: process.env.NODE_ENV, onRds: rows.length > 0, demoSchoolOnly })
    if (reset && process.env.NODE_ENV === 'production') {
      log.warn(
        { schools: schools.map((d) => d.school.name) },
        'RESETTING IN PRODUCTION: deleting and reloading the demo school data (its schools row and audit log stay)',
      )
    }
    for (const data of schools) {
      // With --reset, the delete and the reload are one transaction: a failed load leaves the school as it was.
      const { schoolId, counts, deleted } = await loadSchool(app, platform, data, { now: systemClock.now(), reset })
      if (deleted) log.info({ school: data.school.name, deleted }, 'reset: school rows deleted')
      log.info({ school: data.school.name, schoolId, counts }, 'seeded')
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
