// Background jobs on pg-boss (a job queue in Postgres; no Redis). It runs inside the API process on both servers;
// pg-boss makes sure each scheduled run happens once across them. pg-boss creates and migrates its own schema
// ("pgboss") on start.
//
// Every queue retries with exponential backoff, and finished jobs, failed ones included, stay in pgboss.job for
// 30 days so a failure can be inspected.
import { PgBoss } from 'pg-boss'
import type { IdempotencyStore } from '../http/idempotency'
import type { RateLimitStore } from '../http/rate-limit'
import type { Clock } from '../lib/clock'
import type { Logger } from '../lib/logger'

export const QUEUE_DEFAULTS = {
  retryLimit: 5,
  retryDelay: 30,
  retryBackoff: true,
  retryDelayMax: 60 * 60,
  expireInSeconds: 10 * 60,
  deleteAfterSeconds: 30 * 24 * 60 * 60,
} as const

export interface RecurringJob {
  /** The queue name, also used in logs. */
  name: string
  /** Cron expression, evaluated in IST. */
  cron: string
  run(): Promise<Record<string, unknown> | void>
}

export interface JobDeps {
  clock: Clock
  stores: { idempotency: IdempotencyStore; rateLimit: RateLimitStore }
}

/** The recurring jobs this build runs. */
export function recurringJobs({ clock, stores }: JobDeps): RecurringJob[] {
  return [
    {
      name: 'idempotency-cleanup',
      cron: '0 * * * *', // hourly
      run: async () => ({ deleted: await stores.idempotency.deleteExpired(clock.now()) }),
    },
    {
      name: 'rate-limit-cleanup',
      cron: '30 * * * *', // hourly, offset from the one above
      run: async () => ({ deleted: await stores.rateLimit.deleteExpired(clock.now()) }),
    },
  ]
}

export interface Jobs {
  /** Starts pg-boss, creates the queues and schedules, and starts the workers. Throws if the database is down. */
  start(): Promise<void>
  /** Keeps calling start() with backoff until it works or stop() is called. Never throws. */
  startInBackground(): void
  /** Waits for running jobs (up to timeoutMs), then stops. */
  stop(timeoutMs?: number): Promise<void>
  isRunning(): boolean
  /** The running pg-boss instance, for tests and tooling. */
  boss(): PgBoss | undefined
}

export interface JobsOptions {
  connectionString: string
  log: Logger
  jobs: RecurringJob[]
  /** pg-boss's schema; "pgboss" by default, a throwaway one in integration tests. */
  schema?: string
}

export function createJobs({ connectionString, log, jobs, schema = 'pgboss' }: JobsOptions): Jobs {
  const jobLog = log.child({ component: 'jobs' })
  let boss: PgBoss | undefined
  let running = false
  let stopping = false
  let starting: Promise<void> | undefined

  async function startOnce() {
    // A fresh instance per attempt: one that failed to start is not reused.
    // migrate: false: the schema is installed and upgraded by `npm run db:migrate` as migrator (src/db/jobs-schema.ts),
    // so app_user needs no DDL rights.
    const instance = new PgBoss({
      connectionString,
      schema,
      max: 4,
      application_name: 'school-os-jobs',
      migrate: false,
      createSchema: false,
      // REINDEX needs ownership, which app_user doesn't have; index upkeep belongs to the migrate step (as migrator).
      // Likewise createQueue({ partition: true }) would need DDL rights: queues here are never partitioned.
      reindex: false,
    })
    instance.on('error', (error) => jobLog.error({ err: error }, 'job queue error'))
    instance.on('warning', (warning) => jobLog.warn({ warning }, 'job queue warning'))
    boss = instance
    try {
      await startQueues(instance)
    } catch (error) {
      boss = undefined
      await instance.stop({ graceful: false, close: true }).catch(() => {})
      throw error
    }
  }

  async function startQueues(boss: PgBoss) {
    await boss.start()
    for (const job of jobs) {
      await boss.createQueue(job.name, QUEUE_DEFAULTS)
      await boss.schedule(job.name, job.cron, null, { tz: 'Asia/Kolkata' })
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
    running = true
    jobLog.info({ queues: jobs.map((j) => j.name) }, 'job queue started')
  }

  return {
    boss: () => boss,
    isRunning: () => running,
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
      await starting?.catch(() => {})
      if (!running || !boss) return
      running = false
      await boss.stop({ graceful: true, timeout: timeoutMs, close: true })
      jobLog.info('job queue stopped')
    },
  }
}
