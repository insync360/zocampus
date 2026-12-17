// `npm run db:seed [-- --reset] [-- --demo-school-only]`: loads the demo school, Aarambh Public School
// (server/db/seed/aarambh.json, exported from src/mock by `npm run seed:export`), and a small synthetic "Test School B"
// for leak tests. Without --demo-school-only it runs only with NODE_ENV=development or test and never on RDS;
// --demo-school-only loads Aarambh alone and may run against staging or production (seedSchools in ./demo).
//
// It connects as the app's own roles (DATABASE_URL = app_user, PLATFORM_DATABASE_URL = platform_app), so the seed
// goes through RLS like any request: the schools rows with withPlatform, everything else inside withSchool. On AWS,
// scripts/ops/seed-remote.sh runs the release's dist/seed.js with SEED_DB_AUTH=password instead: the same two users
// with IAM tokens it minted, through an SSM tunnel, over verified TLS (./seed-settings).
// With DEMO_STAFF_PASSWORD set it also creates the demo sign-ins (db/seed/demo-users.ts): locally, and on staging with
// --demo-school-only (APP_ENV=staging); never in production. DEMO_PLATFORM_PASSWORD adds a platform owner, locally only
// (anywhere else it stops the seed: a real environment's first owner comes from scripts/ops/create-platform-owner.sh).
// DEMO_PLATFORM_PASSWORD also adds, locally, the Usage & cost demo (./usage-demo.ts): a paying "Pilot School One", made-up
// messages for two months and last month's bills; and the Admissions field visits sample (./admissions-demo.ts) there.
// The demo school also gets the hostel sample (./hostel-demo.ts), under the same local-only gate.
// Re-running is safe (upserts on stable ids). --reset deletes each seeded school's rows and loads them again in one
// transaction (the schools row and the append-only audit_log stay): the demo school's reset (PLAT-8).
import { fileURLToPath } from 'node:url'
import { dbConnection, describeDb, isAuthFailureInChain, type DbConnection } from '../connection'
import { createDatabase, createPool, MIGRATE_CONNECT_TIMEOUT_MS } from '../pool'
import { createPlatformDatabase } from '../school-scope'
import { systemClock } from '../../lib/clock'
import { createLogger } from '../../lib/logger'
import { AuthSecrets, newTotpSecret } from '../../auth/crypto'
import { DEV_AUTH_SECRET } from '../../auth/config'
import { PasswordHasher } from '../../auth/password'
import { demoPlatformOwnerAllowed, demoSignInsAllowed, seedSchools } from './demo'
import { demoUsers } from './demo-users'
import { loadSchool, schoolIdFor } from './load'
import { connectDemoGateway } from '../../payments/demo-gateway'
import { toPaymentsConfig } from '../../payments/payments-config'
import { placeholderFilesDir, writePlaceholderFiles } from './placeholder-files'
import { seedSettings, type SeedSettings } from './seed-settings'
import { ensureEnvValues, newLocalPassword, seedSupportDemo } from './support-demo'
import { PILOT_SCHOOL_KEY, seedUsageDemo, usageDemoAllowed } from './usage-demo'
import { seedAdmissionsDemo } from './admissions-demo'
import { seedHostelDemo } from './hostel-demo'
import { seedBillingDemo } from './billing-demo'
import { seedPlatformUser, seedSchoolUsers } from './users'

async function main() {
  const log = createLogger({ level: 'info', release: process.env.RELEASE_SHA || 'dev' })
  let settings: SeedSettings
  let appConnection: DbConnection
  let platformConnection: DbConnection
  try {
    settings = seedSettings(process.env)
    // Reads the CA bundle now, so a bad path fails here with a clear message.
    appConnection = dbConnection(settings.app)
    platformConnection = dbConnection(settings.platform)
  } catch (error) {
    console.error(error instanceof Error ? error.message : error)
    process.exit(1)
  }
  const demoSchoolOnly = process.argv.includes('--demo-school-only')
  const reset = process.argv.includes('--reset')
  if (settings.remote) {
    log.info({ app: describeDb(settings.app), platform: describeDb(settings.platform) }, 'seeding through the tunnel')
  }
  const pool = (connection: DbConnection) =>
    createPool({
      connection,
      log,
      max: 1,
      applicationName: 'school-os-seed',
      // Through an SSM tunnel from outside AWS, with TLS and sign-in: allow more than the API's 2 s.
      ...(settings.remote ? { connectionTimeoutMs: MIGRATE_CONNECT_TIMEOUT_MS } : {}),
    })
  const appPool = pool(appConnection)
  const platformPool = pool(platformConnection)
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
    // The local demo platform owner: decided before anything is loaded too, so a password on a real environment stops
    // the seed (demoPlatformOwnerAllowed in ./demo).
    const platformPassword = process.env.DEMO_PLATFORM_PASSWORD
    const demoOwner = demoPlatformOwnerAllowed({
      nodeEnv: process.env.NODE_ENV,
      appEnv: process.env.APP_ENV,
      onRds: rows.length > 0,
      remote: settings.remote,
      password: platformPassword,
    })
    // Development: placeholder files for the seeded documents, so their downloads work (never on S3 or RDS).
    const filesDir = placeholderFilesDir({
      nodeEnv: process.env.NODE_ENV,
      onRds: rows.length > 0,
      remote: settings.remote,
      fileStore: process.env.FILE_STORE || undefined,
      filesBucket: process.env.FILES_BUCKET || undefined,
      filesDir: process.env.FILES_DIR || undefined,
    })
    const nodeEnv =
      process.env.NODE_ENV === 'production' ? 'production' : process.env.NODE_ENV === 'test' ? 'test' : 'development'
    const simulatedGateway = toPaymentsConfig(
      {
        APP_ENV: process.env.APP_ENV,
        PAYMENT_SIMULATED_GATEWAY: process.env.PAYMENT_SIMULATED_GATEWAY === 'true' ? 'true' : undefined,
      },
      nodeEnv,
    ).simulated
    const sealing = new AuthSecrets(
      process.env.AUTH_SECRET || DEV_AUTH_SECRET,
      (process.env.AUTH_SECRET_PREVIOUS ?? '')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean),
    )
    for (const data of schools) {
      // With --reset, the delete and the reload are one transaction: a failed load leaves the school as it was.
      const { schoolId, counts, deleted } = await loadSchool(app, platform, data, {
        now: systemClock.now(),
        reset,
        // Seals the seed's salary bank accounts (Prompt 29), under the key the API opens them with.
        secrets: sealing,
      })
      if (deleted) log.info({ school: data.school.name, deleted }, 'reset: school rows deleted')
      log.info({ school: data.school.name, schoolId, counts }, 'seeded')
      if (filesDir) {
        const files = await writePlaceholderFiles(app, schoolId, filesDir)
        log.info({ school: data.school.name, dir: filesDir, ...files }, 'placeholder document files ready')
      }
      if (demo && data.school.key === 'aarambh' && staffPassword) {
        const people = demoUsers(data, staffPassword)
        await seedSchoolUsers(app, schoolId, people, { hasher })
        log.info({ school: data.school.name, people: people.length }, 'demo sign-ins ready')
      }
      // Hostel (Dec 2026): the demo school gets two buildings, about 70 boarders, a warden for Block A and last night's
      // roll call (./hostel-demo). A developer's machine only, like the usage demo: never staging or production.
      if (
        data.school.isDemo &&
        usageDemoAllowed({ nodeEnv: process.env.NODE_ENV, onRds: rows.length > 0, remote: settings.remote })
      ) {
        const hostel = await seedHostelDemo(app, {
          schoolId,
          now: systemClock.now(),
          hasher,
          staffPassword: demo ? staffPassword : undefined,
        })
        log.info({ school: data.school.name, ...hostel }, 'hostel demo ready (Boys Block A, Girls Block B, a warden)')
      }
      // Online payment (Prompt 19): the demo school pays through the simulated gateway, wherever that is allowed
      // (never real production). Test School B has none: its parents pay at the counter.
      if (data.school.isDemo && simulatedGateway) {
        const secrets = new AuthSecrets(
          process.env.AUTH_SECRET || DEV_AUTH_SECRET,
          (process.env.AUTH_SECRET_PREVIOUS ?? '')
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean),
        )
        const made = await connectDemoGateway(app, schoolId, secrets)
        log.info({ school: data.school.name, made }, 'simulated payment gateway ready (no real money)')
      }
    }
    if (demoOwner && platformPassword) {
      const email = process.env.DEMO_PLATFORM_EMAIL || 'owner@schoolos.local'
      let totpSecret = process.env.DEMO_PLATFORM_TOTP_SECRET
      if (!totpSecret) {
        totpSecret = newTotpSecret()
        // Printed once so it can go in .env (DEMO_PLATFORM_TOTP_SECRET) and an authenticator app; local only.
        console.info(`Platform owner TOTP secret (put it in .env as DEMO_PLATFORM_TOTP_SECRET): ${totpSecret}`)
      }
      const secrets = new AuthSecrets(process.env.AUTH_SECRET || DEV_AUTH_SECRET)
      const ownerId = await seedPlatformUser(
        platform,
        { email, name: 'Platform Owner', role: 'owner', password: platformPassword, totpSecret },
        { hasher, secrets },
      )
      log.info({ role: 'owner' }, 'platform owner ready')
      // Prompt 33: a support user beside the owner, two tickets and a past maintenance window. A developer's machine
      // only. A missing password or authenticator secret is generated into the git-ignored .env, never printed.
      if (usageDemoAllowed({ nodeEnv: process.env.NODE_ENV, onRds: rows.length > 0, remote: settings.remote })) {
        const supportEmail = (process.env.DEMO_SUPPORT_EMAIL || 'support@schoolos.local').trim().toLowerCase()
        // The same address as the owner would turn the owner into a support user (one row per address).
        if (supportEmail === email.trim().toLowerCase()) {
          throw new Error('DEMO_SUPPORT_EMAIL must differ from DEMO_PLATFORM_EMAIL')
        }
        const supportPassword = process.env.DEMO_SUPPORT_PASSWORD || newLocalPassword()
        const supportTotp = process.env.DEMO_SUPPORT_TOTP_SECRET || newTotpSecret()
        // The repo's own .env, and only when this is the source tree's seed (never a bundled dist/seed.js, whose
        // relative path would point somewhere else).
        const fromSource = import.meta.url.endsWith('/server/src/db/seed/seed-cli.ts')
        const written = ensureEnvValues(
          fromSource ? fileURLToPath(new URL('../../../../.env', import.meta.url)) : '',
          {
            DEMO_SUPPORT_EMAIL: supportEmail,
            DEMO_SUPPORT_PASSWORD: supportPassword,
            DEMO_SUPPORT_TOTP_SECRET: supportTotp,
          },
          'The local platform SUPPORT user (Prompt 33), generated by db:seed. Local only; never commit.',
        )
        if (written.length) log.info({ names: written }, 'support sign-in values written to .env (not shown)')
        const supportName = 'Asha Rao'
        const supportUserId = await seedPlatformUser(
          platform,
          {
            email: supportEmail,
            name: supportName,
            role: 'support',
            password: supportPassword,
            totpSecret: supportTotp,
          },
          { hasher, secrets },
        )
        log.info({ role: 'support' }, 'platform support user ready (DEMO_SUPPORT_* in .env)')
        const demoSchool = schools.find((s) => s.school.isDemo)
        if (demoSchool) {
          const made = await seedSupportDemo(app, platform, {
            now: systemClock.now(),
            demoSchoolId: schoolIdFor(demoSchool.school.key),
            ownerId,
            supportUserId,
            supportName,
          })
          log.info(made, 'support demo ready (tickets, a past maintenance window)')
        }
      }
      // Usage & cost (Prompt 31): a paying pilot school, two months of made-up messages and last month's bills, so
      // the console's margin page has something to show. A developer's machine only (./usage-demo).
      if (
        !demoSchoolOnly &&
        usageDemoAllowed({ nodeEnv: process.env.NODE_ENV, onRds: rows.length > 0, remote: settings.remote })
      ) {
        const usage = await seedUsageDemo(app, platform, {
          now: systemClock.now(),
          ownerId,
          hasher,
          staffPassword: demo ? staffPassword : undefined,
        })
        log.info(usage, 'usage demo ready (Pilot School One, made-up messages and costs)')
        // Billing (Prompt 32): placeholder supplier details and the pilot school's billing email, so a demo invoice
        // can be issued locally. No month is closed and nothing is issued here (./billing-demo).
        const billing = await seedBillingDemo(platform, {
          now: systemClock.now(),
          ownerId,
          pilotSchoolId: String(usage.pilotSchoolId),
        })
        log.info(billing, 'billing demo ready (placeholder supplier details: not a real company)')
        // Admissions field visits (native app Phase 4): the pilot school, a real-data school people can sign in to,
        // gets Admissions on, Kiran (sales executive), Teacher One's "Admissions visits" switch, leads and visits
        // (./admissions-demo). Never the demo school, which stays on its mock data.
        const pilotId = String(usage.pilotSchoolId)
        const admissions = await seedAdmissionsDemo(app, {
          schoolId: pilotId,
          schoolKey: PILOT_SCHOOL_KEY,
          now: systemClock.now(),
          hasher,
          staffPassword: demo ? staffPassword : undefined,
        })
        log.info(admissions, 'admissions field demo ready (Pilot School One: leads, visits, Kiran and Teacher One)')
        if (filesDir) {
          const files = await writePlaceholderFiles(app, pilotId, filesDir)
          log.info(
            { school: 'Pilot School One', dir: filesDir, ...files },
            'placeholder files ready (visit photos too)',
          )
        }
      }
    }
  } catch (error) {
    log.error({ err: error }, 'seed failed')
    if (settings.remote && isAuthFailureInChain(error)) {
      log.error(
        'the database rejected the sign-in (28P01/28000). Check: app_user and platform_app exist and are members of ' +
          'rds_iam (migration 0002); the operator may rds-db:connect as both (the deploy role may not); the tokens ' +
          'were minted for DB_HOST and DB_PORT exactly, less than 15 minutes ago.',
      )
    }
    process.exitCode = 1
  } finally {
    await appPool.end()
    await platformPool.end()
  }
}

void main()
