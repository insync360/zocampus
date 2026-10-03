// Writing a circular (Prompt 22; COM-1): send now, schedule, send a scheduled one now, cancel, and the circular-send
// job. Every write runs in the request's one transaction (the caller's SchoolScope); the job that hands messages to the
// gateway is enqueued in that same transaction, so it exists exactly when the circular does.
//
// Scheduling: a real school's circular gets a circular-send job that starts at its time and sends it then (the audience
// as it is at that moment). The demo school runs on the mock's fixed day (10 September 2026), so its scheduled
// circulars wait for "Send now", as they always have (CLAUDE.md, Communication).
import { sql } from 'drizzle-orm'
import {
  audienceLabel,
  MAX_SCHEDULE_DAYS,
  type CircularAttachmentInput,
  type CircularCreateBody,
} from '@shared/circulars'
import { isDemoSchool } from '../attendance/teaching'
import type { SchoolScope } from '../db/school-scope'
import { withSchool } from '../db/school-scope'
import { JobQueueNotRunningError, type SchoolEnqueue } from '../jobs/enqueue'
import type { Clock } from '../lib/clock'
import { AppError } from '../lib/errors'
import { uuidv7 } from '../lib/uuid'
import type { FileStore } from '../storage/files'
import { verifiedAttachment } from './attachments'
import { audienceOfRow, resolveAudience } from './audience'
import { deliverCircular, dispatchCircular, normalizeChannels, type CircularDeps, type DispatchResult } from './send'
import { getCircularRow, type CircularRow } from './store'
import { findTemplate } from './templates'

export interface WriteDeps {
  clock: Clock
  files: FileStore
  recipientKey: Buffer
  enqueue: SchoolEnqueue
}

/** What happens next with a circular just written. */
export type NextStep =
  | 'queued' // the circular-send job will hand its messages to the gateway
  | 'inline' // the job queue isn't running: the caller dispatches it after the commit
  | 'scheduled' // a job sends it at its time
  | 'held' // the demo school: waits for "Send now"

/** Enqueues the circular's send job in the transaction; 'inline' when the queue isn't running. */
async function enqueueSend(
  scope: SchoolScope,
  enqueue: SchoolEnqueue,
  circularId: string,
  startAfter?: Date,
): Promise<'queued' | 'inline'> {
  try {
    await enqueue(scope, 'circular-send', { circularId }, startAfter ? { startAfter } : {})
    return 'queued'
  } catch (error) {
    if (error instanceof JobQueueNotRunningError) return 'inline'
    throw error
  }
}

/** Checks a schedule time: later than now (a minute's grace) and within MAX_SCHEDULE_DAYS. */
function checkSchedule(at: Date, now: Date): void {
  if (at.getTime() <= now.getTime() + 60_000) throw new AppError('bad_request', 'Pick a time later than now.')
  if (at.getTime() > now.getTime() + MAX_SCHEDULE_DAYS * 86_400_000) {
    throw new AppError('bad_request', `Schedule it within ${MAX_SCHEDULE_DAYS} days.`)
  }
}

/**
 * Writes a new circular, and sends it (in the app now; its paid messages and pushes through the job) or schedules it.
 * 400 when the audience has nobody in it yet (sending now) or the template or attachment don't check out.
 */
export async function createCircular(
  scope: SchoolScope,
  deps: WriteDeps,
  input: CircularCreateBody,
  author: { userId: string; name: string },
): Promise<{ row: CircularRow; next: NextStep; recipients: number }> {
  const now = deps.clock.now()
  const id = uuidv7(now.getTime())
  const channels = normalizeChannels(input.channels)
  const template = input.templateId ? await findTemplate(scope, input.templateId) : null
  if (input.templateId && !template) throw new AppError('bad_request', 'That template doesn’t exist.')
  const file: Awaited<ReturnType<typeof verifiedAttachment>> | null = input.attachment
    ? await verifiedAttachment(scope.schoolId, input.attachment as CircularAttachmentInput, deps.files)
    : null
  const demo = await isDemoSchool(scope)
  const scheduledFor = input.scheduledFor ? new Date(input.scheduledFor) : null
  if (scheduledFor && !demo) checkSchedule(scheduledFor, now)
  // The audience must resolve (a route, a section not set up this year: refused) and, to send now, reach somebody.
  const resolved = await resolveAudience(scope, input.audience, channels)
  if (!scheduledFor && !resolved.recipients.length) {
    throw new AppError('bad_request', 'Nobody is in that audience yet. Choose another audience.')
  }
  await scope.tx.execute(sql`
    INSERT INTO circulars (id, school_id, title, body, audience_kind, audience_value, audience_label, custom_phones,
                           channels, template_id, template_vars, attachment_name, attachment_key, attachment_type,
                           attachment_size, status, scheduled_for, sent_at, created_by, sent_by_name)
    VALUES (${id}::uuid, ${scope.schoolId}::uuid, ${input.title.trim()}, ${input.body.trim()}, ${input.audience.kind},
            ${resolved.value}, ${audienceLabel(input.audience)},
            ${input.audience.kind === 'custom' ? sql.param([...new Set(input.audience.phones)]) : null}::text[],
            ${sql.param(channels)}::text[], ${template?.rowId ?? null}::uuid,
            ${JSON.stringify(template ? (input.templateVars ?? {}) : {})}::jsonb,
            ${file?.name ?? null}, ${file?.key ?? null}, ${file?.type ?? null}, ${file?.size ?? null},
            ${scheduledFor ? 'scheduled' : 'sent'}, ${scheduledFor?.toISOString() ?? null}::timestamptz,
            ${scheduledFor ? null : now.toISOString()}::timestamptz, ${author.userId}::uuid, ${author.name})`)
  if (scheduledFor) {
    // A real school's scheduled circular needs its job; without the queue it would never go, so it is refused.
    if (!demo && (await enqueueSend(scope, deps.enqueue, id, scheduledFor)) !== 'queued') {
      throw new AppError('service_unavailable', 'Scheduling is not available right now. Try again in a minute.')
    }
    const next: NextStep = demo ? 'held' : 'scheduled'
    return { row: (await getCircularRow(scope, id))!, next, recipients: resolved.recipients.length }
  }
  return sendWritten(scope, deps, id)
}

/** Sends a circular row the caller just wrote or locked (in the app now; its messages through the job). */
async function sendWritten(
  scope: SchoolScope,
  deps: WriteDeps,
  id: string,
): Promise<{ row: CircularRow; next: NextStep; recipients: number }> {
  const row = (await getCircularRow(scope, id))!
  const { recipients } = await deliverCircular(scope, deps, row)
  const next = await enqueueSend(scope, deps.enqueue, id)
  return { row: (await getCircularRow(scope, id))!, next, recipients }
}

/** "Send now" on a scheduled circular. 404 if there is none; 409 once it has been sent or cancelled. */
export async function sendScheduledNow(
  scope: SchoolScope,
  deps: WriteDeps,
  id: string,
): Promise<{ row: CircularRow; next: NextStep; recipients: number }> {
  const row = await getCircularRow(scope, id, true)
  if (!row) throw new AppError('not_found', 'No such circular.')
  if (row.status !== 'scheduled') throw new AppError('conflict', 'This circular has already been sent or cancelled.')
  await scope.tx.execute(sql`
    UPDATE circulars SET status = 'sent', sent_at = ${deps.clock.now().toISOString()}::timestamptz WHERE id = ${id}`)
  return sendWritten(scope, deps, id)
}

/** Cancels a scheduled circular. 404 if there is none; 409 once it has been sent or cancelled. */
export async function cancelScheduled(scope: SchoolScope, id: string): Promise<CircularRow> {
  const row = await getCircularRow(scope, id, true)
  if (!row) throw new AppError('not_found', 'No such circular.')
  if (row.status !== 'scheduled') throw new AppError('conflict', 'This circular has already been sent or cancelled.')
  await scope.tx.execute(sql`UPDATE circulars SET status = 'cancelled' WHERE id = ${id}`)
  return (await getCircularRow(scope, id))!
}

export type CircularJobResult = { skipped: 'cancelled' | 'missing' | 'early' | 'held' | 'unsendable' } | DispatchResult

/**
 * The circular-send job: a scheduled circular whose time has come is sent (then dispatched); a sent one's messages and
 * pushes are handed to the gateway (once: dispatchCircular claims it). A job that starts early (clock skew) puts itself
 * back for the right time.
 */
export async function runCircularJob(
  deps: CircularDeps & { enqueue: SchoolEnqueue; files: FileStore },
  schoolId: string,
  circularId: string,
): Promise<CircularJobResult> {
  const step = await withSchool(deps.db, schoolId, async (scope) => {
    const row = await getCircularRow(scope, circularId, true)
    if (!row) return 'missing' as const
    if (row.status === 'cancelled') return 'cancelled' as const
    if (row.status === 'sent') return 'dispatch' as const
    const due = row.scheduled_for ? new Date(row.scheduled_for) : null
    const now = deps.clock.now()
    if (await isDemoSchool(scope)) return 'held' as const
    if (due && due.getTime() > now.getTime() + 30_000) {
      await deps.enqueue(scope, 'circular-send', { circularId }, { startAfter: due })
      return 'early' as const
    }
    // An audience that no longer resolves (its section was removed): the circular can't go, so it is cancelled rather
    // than retried for ever; the console shows it gone from the scheduled list and the log says why.
    try {
      await resolveAudience(scope, audienceOfRow(row), row.channels)
    } catch (error) {
      if (!(error instanceof AppError)) throw error
      await scope.tx.execute(sql`UPDATE circulars SET status = 'cancelled' WHERE id = ${circularId}`)
      deps.log.warn(
        { circularId, reason: error.message },
        'scheduled circular cancelled: its audience no longer exists',
      )
      return 'unsendable' as const
    }
    await scope.tx.execute(sql`
      UPDATE circulars SET status = 'sent', sent_at = ${now.toISOString()}::timestamptz WHERE id = ${circularId}`)
    await deliverCircular(scope, deps, (await getCircularRow(scope, circularId))!)
    return 'dispatch' as const
  })
  if (step !== 'dispatch') return { skipped: step }
  return dispatchCircular(deps, schoolId, circularId)
}
