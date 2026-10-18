// The only way server code puts a job on a queue. pg-boss's tables have no row-level security, so a job payload is
// the one place school data could escape a school's isolation; this wrapper keeps that from happening:
//
// - School jobs are enqueued with enqueue(scope, queue, payload): the school comes from the SchoolScope (never the
//   caller), and the job row is inserted inside the scope's own transaction (pg-boss's `db` option), as app_user, so
//   it commits or rolls back with the write that caused it.
// - Every queue declares its payload as ids only (idsOnly): no names, phones, amounts or free text. A handler loads
//   what it needs inside withSchool, for the schoolId the job carries (schoolJob()).
//
// A source scan (src/__tests__/job-enqueue.test.ts) fails if anything else calls boss.send/insert.
import { sql } from 'drizzle-orm'
import { fromDrizzle, type PgBoss } from 'pg-boss'
import { z } from 'zod'
import type { SchoolScope } from '../db/school-scope'

/** A payload field: a UUID or a list of UUIDs. */
type IdField = z.ZodUUID | z.ZodArray<z.ZodUUID>

/** A job payload of ids only. Strict: unknown fields are rejected, not stripped. */
export function idsOnly<S extends Record<string, IdField>>(shape: S) {
  return z.strictObject(shape)
}

export type QueueRegistry = Record<string, ReturnType<typeof idsOnly>>

/** The school queues this build uses: queue name → payload. Modules add theirs here. */
export const SCHOOL_QUEUES = {
  // Data imports (Prompt 10): the next step of a batch (inspect, dry run or commit, from the batch's status).
  'import-batch': idsOnly({ batchId: z.uuid() }),
  // The absent alert (Prompt 15): after a register is submitted, notify the parents of its absent students
  // (src/notifications/absent-alert.ts).
  'absent-alert': idsOnly({ registerId: z.uuid() }),
  // Circulars (Prompt 22): send a scheduled circular at its time, or hand a sent one's paid messages and pushes to the
  // gateway (src/circulars/send.ts); and "Resend to failed", one batch of SMS.
  'circular-send': idsOnly({ circularId: z.uuid() }),
  'circular-resend': idsOnly({ circularId: z.uuid(), batchId: z.uuid() }),
  // Homework and syllabus (Prompt 24): push new homework's bell items to the class's parents, and a nudge to the
  // teacher (src/learning/notify.ts).
  'homework-push': idsOnly({ homeworkId: z.uuid() }),
  'syllabus-nudge-push': idsOnly({ planId: z.uuid() }),
  // Messages (Prompt 23): push a new message's bell items to the other side's devices (src/threads/notify.ts).
  'message-push': idsOnly({ messageId: z.uuid() }),
  // Results (Prompt 26): push "results are out" to the parents of a published exam's students, and of students whose
  // report card was reissued (src/exams/publish.ts).
  'results-push': idsOnly({ examId: z.uuid() }),
  // Fee reminders (Prompt 20): hand a run's paid messages and pushes to the gateway (src/fees/reminders.ts).
  'fee-reminder-send': idsOnly({ runId: z.uuid() }),
  // Online fee payments (Prompt 19): push a payment's bell items (received, failed, held) to the family's devices
  // (src/payments/notify.ts).
  'fee-payment-push': idsOnly({ notificationIds: z.array(z.uuid()).min(1).max(50) }),
  // Staff leave and claims (Prompt 28): push a request's or a decision's bell items to the staff concerned
  // (src/hr/notify.ts).
  'staff-notice-push': idsOnly({ notificationIds: z.array(z.uuid()).min(1).max(50) }),
  // Privacy (Prompt 35): build a data export's zip files (src/privacy/exports.ts).
  'privacy-export': idsOnly({ exportId: z.uuid() }),
} satisfies QueueRegistry
export type SchoolQueue = keyof typeof SCHOOL_QUEUES
export type SchoolEnqueue = ReturnType<typeof createEnqueue<typeof SCHOOL_QUEUES>>

/** What a school job carries: its payload plus the school it belongs to. */
export const schoolJob = <P extends ReturnType<typeof idsOnly>>(payload: P) =>
  payload.extend({ schoolId: z.uuid() }).strict()

/**
 * The send options a caller may set. Everything else (the queue's retry policy, priority, dead letters) belongs to
 * the queue, set by the migrate step. A singleton key ends up in the job row, so it must be an id too.
 */
export const enqueueOptionsSchema = z.strictObject({
  startAfter: z.union([z.date(), z.number().int().nonnegative()]).optional(),
  retryLimit: z.number().int().min(0).max(20).optional(),
  retryDelay: z
    .number()
    .int()
    .min(0)
    .max(24 * 60 * 60)
    .optional(),
  singletonKey: z.uuid().optional(),
})
export type EnqueueOptions = z.input<typeof enqueueOptionsSchema>

export class JobQueueNotRunningError extends Error {
  override name = 'JobQueueNotRunningError'
}

export function createEnqueue<R extends QueueRegistry>(registry: R, boss: () => PgBoss | undefined) {
  /** Enqueues a job for the scope's school, in the scope's transaction. Returns the job id. */
  return async function enqueue<Q extends keyof R & string>(
    scope: SchoolScope,
    queue: Q,
    payload: z.input<R[Q]>,
    options: EnqueueOptions = {},
  ): Promise<string> {
    const schema = registry[queue]
    if (!schema) throw new Error(`Unknown school queue: ${queue}`)
    const data = { ...schema.parse(payload), schoolId: scope.schoolId }
    const sendOptions = enqueueOptionsSchema.parse(options)
    const instance = boss()
    if (!instance) throw new JobQueueNotRunningError('The job queue is not running')
    const id = await instance.send(queue, data, { ...sendOptions, db: fromDrizzle(scope.tx, sql) })
    if (!id) throw new Error(`pg-boss did not create the job on ${queue}`)
    return id
  }
}
