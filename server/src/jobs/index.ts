// Background jobs on pg-boss (a job queue in Postgres; no Redis). It runs inside the API process on both servers;
// pg-boss makes sure each scheduled run happens once across them. pg-boss's own schema ("pgboss"), the queues and
// their schedules are created by the migrate step (migrateJobs), not by the app.
//
// Every queue retries with exponential backoff, and finished jobs, failed ones included, stay in pgboss.job for
// 30 days so a failure can be inspected.
import { PgBoss } from 'pg-boss'
import type { DbConnection } from '../db/connection'
import { APP_CONNECT_TIMEOUT_MS, MIGRATE_CONNECT_TIMEOUT_MS, resolveTarget } from '../db/pool'
import type { IdempotencyStore } from '../http/idempotency'
import type { RateLimitStore } from '../http/rate-limit'
import type { Clock } from '../lib/clock'
import type { Logger } from '../lib/logger'
import { createEnqueue, schoolJob, SCHOOL_QUEUES, type SchoolEnqueue, type SchoolQueue } from './enqueue'

export const QUEUE_DEFAULTS = {
  retryLimit: 5,
  retryDelay: 30,
  retryBackoff: true,
  retryDelayMax: 60 * 60,
  expireInSeconds: 10 * 60,
  deleteAfterSeconds: 30 * 24 * 60 * 60,
} as const

export interface JobSchedule {
  /** The queue name, also used in logs. */
  name: string
  /** Cron expression, evaluated in IST. */
  cron: string
}

export interface RecurringJob extends JobSchedule {
  run(): Promise<Record<string, unknown> | void>
}

/** The recurring jobs this build runs, without their code (all the migrate step needs). */
export const JOB_SCHEDULES = {
  idempotencyCleanup: { name: 'idempotency-cleanup', cron: '0 * * * *' }, // hourly
  rateLimitCleanup: { name: 'rate-limit-cleanup', cron: '30 * * * *' }, // hourly, offset from the one above
  authCleanup: { name: 'auth-cleanup', cron: '45 * * * *' }, // hourly: ended sessions, codes and lockouts
  // Daily at 00:30 IST: each school's late fees from its rule (Prompt 18, src/fees/late-fee-job.ts).
  lateFees: { name: 'late-fees', cron: '30 0 * * *' },
  // Nightly at 01:15 IST: each school's online payments against its gateway (Prompt 19, src/payments/reconcile.ts).
  gatewayReconcile: { name: 'gateway-reconcile', cron: '15 1 * * *' },
  // Daily at 23:55 IST: each school's usage for the day, for the platform console (Prompt 31, src/platform/usage.ts).
  usageDaily: { name: 'usage-daily', cron: '55 23 * * *' },
  // Daily at 06:30 IST: invoice drafts for the closed months still to be invoiced, for the owner's review (Prompt 32,
  // src/platform/billing-drafts.ts). It only prepares drafts: issuing is the owner's action.
  billingDrafts: { name: 'billing-drafts', cron: '30 6 * * *' },
  // Nightly at 02:30 IST: each school's retention schedule, and export files past their 7 days (Prompt 35,
  // src/privacy/retention.ts). Deletes only what a school set a period for; never a fee, exam or payroll record.
  privacyRetention: { name: 'privacy-retention', cron: '30 2 * * *' },
} as const satisfies Record<string, JobSchedule>

export interface JobDeps {
  clock: Clock
  stores: { idempotency: IdempotencyStore; rateLimit: RateLimitStore }
  /** Deletes ended sign-in rows (src/auth/cleanup.ts). */
  authCleanup?: (now: Date) => Promise<Record<string, number>>
  /** Charges today's late fees in every school with an active rule (src/fees/late-fee-job.ts). */
  lateFees?: () => Promise<Record<string, number>>
  /** Reconciles every school that takes online payments with its gateway (src/payments/reconcile.ts). */
  gatewayReconcile?: () => Promise<Record<string, number>>
  /** Records every school's usage for the day, as the platform (src/platform/usage.ts). */
  usageDaily?: () => Promise<Record<string, number>>
  /** Prepares invoice drafts for closed months, as the platform (src/platform/billing-drafts.ts). */
  billingDrafts?: () => Promise<Record<string, number>>
  /** Applies every school's retention schedule (src/privacy/retention.ts). */
  privacyRetention?: () => Promise<Record<string, number>>
}

/** The recurring jobs this build runs. */
export function recurringJobs({
  clock,
  stores,
  authCleanup,
  lateFees,
  gatewayReconcile,
  usageDaily,
  billingDrafts,
  privacyRetention,
}: JobDeps): RecurringJob[] {
  return [
    ...(authCleanup ? [{ ...JOB_SCHEDULES.authCleanup, run: async () => authCleanup(clock.now()) }] : []),
    ...(lateFees ? [{ ...JOB_SCHEDULES.lateFees, run: lateFees }] : []),
    ...(gatewayReconcile ? [{ ...JOB_SCHEDULES.gatewayReconcile, run: gatewayReconcile }] : []),
    ...(usageDaily ? [{ ...JOB_SCHEDULES.usageDaily, run: usageDaily }] : []),
    ...(billingDrafts ? [{ ...JOB_SCHEDULES.billingDrafts, run: billingDrafts }] : []),
    ...(privacyRetention ? [{ ...JOB_SCHEDULES.privacyRetention, run: privacyRetention }] : []),
    {
      ...JOB_SCHEDULES.idempotencyCleanup,
      run: async () => ({ deleted: await stores.idempotency.deleteExpired(clock.now()) }),
    },
    {
      ...JOB_SCHEDULES.rateLimitCleanup,
      run: async () => ({ deleted: await stores.rateLimit.deleteExpired(clock.now()) }),
    },
  ]
}

/**
 * A worker for a school queue (src/jobs/enqueue.ts): it gets the job's ids and its school, already checked against the
 * queue's payload schema. Throwing makes pg-boss retry the job (QUEUE_DEFAULTS).
 */
export interface SchoolWorker {
  queue: SchoolQueue
  handle(job: { schoolId: string } & Record<string, string | string[]>): Promise<Record<string, unknown> | void>
}

/** Queues without a schedule, worked on demand: every school queue. The migrate step creates them. */
export const ON_DEMAND_QUEUES: readonly string[] = Object.keys(SCHOOL_QUEUES)

export interface Jobs {
  /** Starts pg-boss and the workers. Throws if the database is down or the migrate step hasn't run. */
  start(): Promise<void>
  /** Keeps calling start() with backoff until it works or stop() is called. Never throws. */
  startInBackground(): void
  /** Waits for running jobs (up to timeoutMs), then stops. */
  stop(timeoutMs?: number): Promise<void>
  isRunning(): boolean
  /** The running pg-boss instance, for tests and tooling. */
  boss(): PgBoss | undefined
  /** Puts a school job on its queue in the scope's transaction (src/jobs/enqueue.ts). */
  enqueue: SchoolEnqueue
}

/** A URL (tests, local) or a connection from dbConnection() (RDS IAM tokens and verified TLS on AWS). */
export interface JobsTarget {
  connectionString?: string
  connection?: DbConnection
}

/**
 * An existing, already signed-in connection for pg-boss to run its SQL on (pg-boss's `db` option), instead of a pool
 * it opens itself. The migrate step uses it: see installJobs in src/db/jobs-schema.ts.
 */
export interface JobsDatabase {
  executeSql(text: string, values?: unknown[]): Promise<{ rows: unknown[] }>
}

export interface JobsOptions extends JobsTarget {
  log: Logger
  jobs: RecurringJob[]
  /** Workers for school queues (on demand, no schedule). */
  workers?: SchoolWorker[]
  /** pg-boss's schema; "pgboss" by default, a throwaway one in integration tests. */
  schema?: string
  /** How long stop() waits for an in-flight start before giving up on it. */
  startWaitMs?: number
}

export const DEFAULT_JOBS_SCHEMA = 'pgboss'

function bossOptions(target: JobsTarget, schema: string, applicationName: string, connectionTimeoutMs: number) {
  return {
    ...resolveTarget(target),
    schema,
    max: 4,
    application_name: applicationName,
    // The app fails fast when the database is down, like its own pool (2 s); the migrate step allows 15 s, since it
    // connects through an SSM tunnel from outside AWS.
    connectionTimeoutMillis: connectionTimeoutMs,
  }
}

/**
 * Creates or upgrades pg-boss's schema and the queues and schedules this build uses. Runs in the migrate step (npm
 * run db:migrate, node dist/migrate.js) as the migration role, so the app's database user needs no DDL rights: the
 * app starts pg-boss with migrate: false and only works the queues.
 */
export async function migrateJobs({
  jobs,
  schema = DEFAULT_JOBS_SCHEMA,
  bamTimeoutMs = 10 * 60_000,
  createSchema = true,
  connectionTimeoutMs = MIGRATE_CONNECT_TIMEOUT_MS,
  db,
  queues = ON_DEMAND_QUEUES,
  ...target
}: JobsTarget & {
  /** Queues worked on demand (no schedule): created and kept up to date like the scheduled ones. */
  queues?: readonly string[]
  /** Run on this connection instead of opening a pool (no new sign-ins). */
  db?: JobsDatabase
  jobs: readonly JobSchedule[]
  schema?: string
  bamTimeoutMs?: number
  /** false when the caller has created the schema (src/db/jobs-schema.ts, which runs this as migrator). */
  createSchema?: boolean
  /** New-connection limit for pg-boss's pool; 15 s by default (the migrate step runs through an SSM tunnel). */
  connectionTimeoutMs?: number
}): Promise<void> {
  const boss = new PgBoss({
    ...(db ? { db, schema } : bossOptions(target, schema, 'school-os-migrate', connectionTimeoutMs)),
    migrate: true,
    createSchema,
    supervise: false,
    // On, so pg-boss creates its own internal scheduling queue here rather than in the app.
    schedule: true,
    // Run any background index builds a pg-boss upgrade queued, promptly (they only run where migrate is on).
    bamIntervalSeconds: 10, // the minimum pg-boss allows
  })
  boss.on('error', () => {}) // surfaced through start() and the calls below
  try {
    await boss.start()
    for (const job of jobs) {
      await boss.createQueue(job.name, QUEUE_DEFAULTS)
      await boss.updateQueue(job.name, QUEUE_DEFAULTS)
      await boss.schedule(job.name, job.cron, null, { tz: 'Asia/Kolkata' })
    }
    for (const name of queues) {
      await boss.createQueue(name, QUEUE_DEFAULTS)
      await boss.updateQueue(name, QUEUE_DEFAULTS)
    }
    // Wait (bounded) for those background builds, so an upgrade's indexes exist before the app runs on it.
    const deadline = Date.now() + bamTimeoutMs
    for (;;) {
      const open = (await boss.getBamStatus()).filter((s) => s.status === 'pending' || s.status === 'in_progress')
      if (!open.length) break
      if (Date.now() > deadline)
        throw new Error('pg-boss background migrations did not finish in time; run migrate again')
      await new Promise((resolve) => setTimeout(resolve, 1_000))
    }
    const failed = (await boss.getBamStatus()).filter((s) => s.status === 'failed')
    if (failed.length) throw new Error(`pg-boss background migrations failed (${failed.length}); see ${schema}.bam`)
  } finally {
    await boss.stop({ graceful: false, close: true }).catch(() => {})
  }
}

export function createJobs({
  log,
  jobs,
  workers = [],
  schema = DEFAULT_JOBS_SCHEMA,
  startWaitMs = 3_000,
  ...target
}: JobsOptions): Jobs {
  const jobLog = log.child({ component: 'jobs' })
  let boss: PgBoss | undefined
  let running = false
  let stopping = false
  let starting: Promise<void> | undefined

  async function startOnce() {
    // A fresh instance per attempt: one that failed to start is not reused. migrate: false, because the migrate step
    // owns pg-boss's schema; reindex: false, because rebuilding indexes needs ownership the app's user doesn't have.
    const instance = new PgBoss({
      ...bossOptions(target, schema, 'school-os-jobs', APP_CONNECT_TIMEOUT_MS),
      migrate: false,
      reindex: false,
    })
    instance.on('error', (error) => jobLog.error({ err: error }, 'job queue error'))
    instance.on('warning', (warning) => jobLog.warn({ warning }, 'job queue warning'))
    boss = instance
    try {
      await startWorkers(instance)
    } catch (error) {
      boss = undefined
      await instance.stop({ graceful: false, close: true }).catch(() => {})
      throw error
    }
  }

  async function startWorkers(boss: PgBoss) {
    await boss.start()
    // stop() gave up waiting on this start: don't come alive after shutdown began (startOnce closes the instance).
    if (stopping) throw new Error('job queue start abandoned: shutting down')
    // The queues are created by migrateJobs(); work() doesn't check, so a queue missing (a new job, migrate not run
    // yet) fails the start here, and /api/health/ready shows jobs: fail until the migrate step has run.
    const missing = []
    for (const name of [...jobs.map((j) => j.name), ...workers.map((w) => w.queue)]) {
      if (!(await boss.getQueue(name))) missing.push(name)
    }
    if (missing.length) throw new Error(`job queues missing (run the migrate step): ${missing.join(', ')}`)
    for (const job of jobs) {
      await boss.work(job.name, async ([item]) => {
        const started = performance.now()
        try {
          const result = await job.run()
          jobLog.info(
            { job: job.name, jobId: item?.id, durationMs: Math.round(performance.now() - started), result },
            'job done',
          )
          return result
        } catch (error) {
          jobLog.error({ err: error, job: job.name, jobId: item?.id }, 'job failed; pg-boss will retry')
          throw error
        }
      })
    }
    for (const worker of workers) {
      const payload = schoolJob(SCHOOL_QUEUES[worker.queue])
      await boss.work(worker.queue, async ([item]) => {
        const started = performance.now()
        // Ids only, and the school the job was enqueued for (enqueue() put it there from the scope).
        const data = payload.parse(item?.data) as { schoolId: string } & Record<string, string | string[]>
        try {
          const result = await worker.handle(data)
          jobLog.info(
            {
              job: worker.queue,
              jobId: item?.id,
              school_id: data.schoolId,
              durationMs: Math.round(performance.now() - started),
              result,
            },
            'job done',
          )
          return result
        } catch (error) {
          jobLog.error(
            { err: error, job: worker.queue, jobId: item?.id, school_id: data.schoolId },
            'job failed; pg-boss will retry',
          )
          throw error
        }
      })
    }
    if (stopping) throw new Error('job queue start abandoned: shutting down')
    running = true
    jobLog.info({ queues: [...jobs.map((j) => j.name), ...workers.map((w) => w.queue)] }, 'job queue started')
  }

  return {
    boss: () => boss,
    isRunning: () => running,
    // Only a started queue takes jobs: during a start (or one that fails) enqueue() throws JobQueueNotRunningError,
    // which callers can handle (an attendance register is saved without its alert), never pg-boss's own assertion.
    enqueue: createEnqueue(SCHOOL_QUEUES, () => (running ? boss : undefined)),
    start() {
      starting ??= startOnce().finally(() => {
        starting = undefined
      })
      return starting
    },
    startInBackground() {
      void (async () => {
        let delay = 1_000
        while (!running && !stopping) {
          try {
            await this.start()
          } catch (error) {
            if (stopping) return
            jobLog.warn({ err: error, retryInMs: delay }, 'job queue could not start; retrying')
            await new Promise((resolve) => setTimeout(resolve, delay).unref())
            delay = Math.min(delay * 2, 30_000)
          }
        }
      })()
    },
    async stop(timeoutMs = 10_000) {
      stopping = true
      // A start stuck on an unreachable database must not hold up shutdown.
      if (starting) {
        await Promise.race([
          starting.catch(() => {}),
          new Promise((resolve) => setTimeout(resolve, startWaitMs).unref()),
        ])
      }
      const current = boss
      // Not running: a start still in flight cleans up after itself when it fails or sees `stopping`.
      if (!current || !running) return
      running = false
      await current.stop({ graceful: true, timeout: timeoutMs, close: true })
      jobLog.info('job queue stopped')
    },
  }
}
