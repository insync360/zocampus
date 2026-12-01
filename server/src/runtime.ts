// Wires the real dependencies together: pool, Drizzle, stores, jobs, migrations list, error reporter. Used by
// index.ts and by the integration tests (with a throwaway schema), so both run the same wiring.
import { offboardingIdle } from './platform/offboarding'
import { deleteExpiredAuth } from './auth/cleanup'
import { createCircularWriter } from './ai/circular-writer'
import { createAuthDeps } from './auth/deps'
import { createMessaging } from './messaging'
import type { Config } from './config'
import { dbConnection, describeDb } from './db/connection'
import { createDatabase, createPool } from './db/pool'
import { readMigrationFiles } from './db/migration-files'
import { parseMigrations } from './db/migrator'
import { createPlatformDatabase } from './db/school-scope'
import { PgIdempotencyStore, PgRateLimitStore } from './db/stores'
import type { AppDeps } from './http/types'
import { createJobs, recurringJobs, type Jobs } from './jobs'
import type { Clock } from './lib/clock'
import type { Logger } from './lib/logger'
import { type ErrorReporter, noopReporter } from './lib/sentry'
import { createFileStore } from './storage'
import { runImportBatch } from './imports/steps'
import { registerAbsenceSource } from './attendance/absences'
import type { AbsenceSource } from './notifications/absence-source'
import { runAbsentAlert } from './notifications/absent-alert'
import { pushMessage } from './threads/notify'
import { runCircularJob } from './circulars/create'
import { dispatchResend } from './circulars/send'
import { runLateFeeJob } from './fees/late-fee-job'
import { dispatchReminders } from './fees/reminders'
import { createPayments } from './payments'
import { runReconciliationJob } from './payments/reconcile'
import { pushNotifications } from './notifications/push'
import { pushHomework, pushNudges } from './learning/notify'
import { pushResults } from './exams/publish'
import { runUsageJob } from './platform/usage'
import { runBillingDraftsJob } from './platform/billing-drafts'
import { runExport } from './privacy/exports'
import { runRetentionJob } from './privacy/retention'

export interface RuntimeOptions {
  config: Config
  clock: Clock
  log: Logger
  reporter?: ErrorReporter
  /** Integration tests: put the app's tables in this schema. */
  searchPath?: string
  /** Integration tests: pg-boss's schema. */
  jobsSchema?: string
  /** Integration tests: faster password hashing. */
  auth?: Parameters<typeof createAuthDeps>[2]
  /**
   * Where the absent alert finds a register's absent students (src/notifications/absence-source.ts): Prompt 13's
   * registers by default; tests may pass an in-memory source.
   */
  absenceSource?: AbsenceSource
}

export interface Runtime {
  deps: AppDeps
  jobs: Jobs
  /** Stops the jobs and closes the pool. */
  close(): Promise<void>
}

export function createRuntime({
  config,
  clock,
  log,
  reporter = noopReporter,
  searchPath,
  jobsSchema,
  auth,
  absenceSource = registerAbsenceSource,
}: RuntimeOptions): Runtime {
  // app_user: every school request and job (through withSchool), plus the infrastructure stores. Each pool gets its
  // own connection, so on AWS each has its own IAM token provider (dbConnection reads the CA bundle now: a missing
  // file stops the server at startup).
  log.info({ database: describeDb(config.database) }, 'database connection settings')
  const pool = createPool({ connection: dbConnection(config.database), log, searchPath })
  const healthPool = createPool({
    connection: dbConnection(config.database),
    log,
    searchPath,
    max: 1,
    statementTimeoutMs: 2_000,
    applicationName: 'school-os-health',
  })
  const db = createDatabase(pool)
  // platform_app: /api/platform/* only. A small pool; the platform console is a handful of people.
  const platformPool = config.platformDatabase
    ? createPool({
        connection: dbConnection(config.platformDatabase),
        log,
        searchPath,
        max: 3,
        applicationName: 'school-os-platform',
      })
    : undefined
  const platformDb = platformPool ? createPlatformDatabase(platformPool) : undefined
  const stores = { idempotency: new PgIdempotencyStore(db), rateLimit: new PgRateLimitStore(db) }
  const files = createFileStore(config, clock)
  // Built before the jobs: the absent-alert worker pushes through the gateway.
  const messaging = createMessaging(config, log, clock, db)
  const authDeps = createAuthDeps(config, messaging, auth)
  // Payment gateways (Prompt 19): the adapters this environment may use; each school's keys are its own.
  const payments = createPayments(config, db)
  // The circular jobs enqueue too (a scheduled circular that woke early puts itself back), so they read `jobs` late.
  const circularJobDeps = () => ({
    db,
    clock,
    log,
    gateway: messaging.gateway,
    config,
    recipientKey: messaging.recipientKey,
    files,
    enqueue: jobs.enqueue,
  })
  const jobs = createJobs({
    connection: dbConnection(config.database),
    log,
    jobs: recurringJobs({
      clock,
      stores,
      authCleanup: async (now) => {
        if (!platformDb)
          log.warn(
            'auth-cleanup: platform sessions skipped (no platform database configured: PLATFORM_DATABASE_URL or DB_PLATFORM_USER)',
          )
        return deleteExpiredAuth(db, now, platformDb)
      },
      // Late fees (Prompt 18): daily, every school with an active rule.
      lateFees: () => runLateFeeJob({ db, clock, log }),
      // Online payments (Prompt 19): nightly, every school with a gateway switched on.
      gatewayReconcile: () =>
        runReconciliationJob({
          db,
          clock,
          log,
          payments,
          secrets: authDeps.secrets,
          gateway: messaging.gateway,
          enqueue: jobs.enqueue,
        }),
      // Usage per school (Prompt 31): daily, as the platform (it reads across schools).
      usageDaily: () => runUsageJob({ platformDb, clock, log }),
      // Invoice drafts (Prompt 32): daily, for the closed months still to be invoiced. Drafts only: an owner issues.
      billingDrafts: () => runBillingDraftsJob({ platformDb, clock, log }),
      // Retention (Prompt 35): nightly, every school that takes writes. Only what a school set a period for.
      privacyRetention: () => runRetentionJob({ db, files, clock, log }),
    }),
    // Data imports (Prompt 10): a large file's inspect, dry run or commit (src/imports/steps.ts).
    workers: [
      // Data exports (Prompt 35): a family's, a student's or the whole school's zip files.
      {
        queue: 'privacy-export',
        handle: async ({ schoolId, exportId }) => runExport({ db, files, clock, log }, schoolId, exportId as string),
      },
      {
        queue: 'import-batch',
        handle: async ({ schoolId, batchId }) => {
          await runImportBatch({ db, files, clock, log, reporter }, schoolId, batchId as string, { progress: true })
        },
      },
      // The absent alert (Prompt 15): the bell item and the push for each absent student's parents.
      {
        queue: 'absent-alert',
        handle: async ({ schoolId, registerId }) =>
          runAbsentAlert(
            { db, clock, gateway: messaging.gateway, absences: absenceSource },
            schoolId,
            registerId as string,
          ),
      },
      // Circulars (Prompt 22): a scheduled circular at its time, a sent one's paid messages and pushes, and a resend.
      {
        queue: 'circular-send',
        handle: async ({ schoolId, circularId }) => runCircularJob(circularJobDeps(), schoolId, circularId as string),
      },
      // Homework and syllabus (Prompt 24): new homework's pushes to the class's parents, and a nudge's to the teacher.
      {
        queue: 'homework-push',
        handle: async ({ schoolId, homeworkId }) => {
          await pushHomework({ db, clock, gateway: messaging.gateway }, schoolId, homeworkId as string)
        },
      },
      {
        queue: 'syllabus-nudge-push',
        handle: async ({ schoolId, planId }) => {
          await pushNudges({ db, clock, gateway: messaging.gateway }, schoolId, planId as string)
        },
      },
      {
        queue: 'circular-resend',
        handle: async ({ schoolId, circularId, batchId }) =>
          dispatchResend(circularJobDeps(), schoolId, circularId as string, batchId as string),
      },
      // Fee reminders (Prompt 20): a run's paid messages and pushes, for the accounts that still owe.
      {
        queue: 'fee-reminder-send',
        handle: async ({ schoolId, runId }) =>
          dispatchReminders(
            { db, clock, log, gateway: messaging.gateway, config, recipientKey: messaging.recipientKey },
            schoolId,
            runId as string,
          ),
      },
      // Messages (Prompt 23): a new message's bell items, pushed to the other side's devices.
      {
        queue: 'message-push',
        handle: async ({ schoolId, messageId }) =>
          pushMessage({ db, clock, gateway: messaging.gateway }, schoolId, messageId as string),
      },
      // Results (Prompt 26): "results are out" for a published exam's (or a reissued card's) families.
      {
        queue: 'results-push',
        handle: async ({ schoolId, examId }) => {
          await pushResults({ db, clock, gateway: messaging.gateway }, schoolId, examId as string)
        },
      },
      // Online fee payments (Prompt 19): a payment's bell items, pushed to the family's devices.
      {
        queue: 'fee-payment-push',
        handle: async ({ schoolId, notificationIds }) =>
          pushNotifications({ db, clock, gateway: messaging.gateway }, schoolId, notificationIds as string[]),
      },
      // Staff leave and claims (Prompt 28): a request's or a decision's bell items, pushed to the staff concerned.
      {
        queue: 'staff-notice-push',
        handle: async ({ schoolId, notificationIds }) =>
          pushNotifications({ db, clock, gateway: messaging.gateway }, schoolId, notificationIds as string[]),
      },
    ],
    schema: jobsSchema,
  })
  const deps: AppDeps = {
    config,
    clock,
    log,
    startedAt: clock.now(),
    pool,
    healthPool,
    db,
    platformDb,
    stores,
    jobs,
    migrations: parseMigrations(readMigrationFiles()),
    reporter,
    auth: authDeps,
    messaging,
    circularWriter: createCircularWriter(config.ai, () => clock.now()),
    payments,
    files,
  }
  return {
    deps,
    jobs,
    async close() {
      await jobs.stop()
      // An offboarding export or deletion running in this process finishes before the pools close.
      await offboardingIdle()
      await Promise.all([pool.end(), healthPool.end(), platformPool?.end(), deps.files.close?.()])
    },
  }
}
