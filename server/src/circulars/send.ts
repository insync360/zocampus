// Sending a circular (Prompt 22; COM-1). Two steps, so nothing waits on a provider inside a request's transaction:
//
//   1. deliverCircular (in the caller's transaction: the send-now request, or the scheduled job): resolves the audience
//      as it is now (./audience.ts), writes one circular_recipients row per person, puts it in the app for everyone with
//      an account (their inbox, and a bell item, notice.circular, dedupe key circular:<id>), and marks it sent with its
//      first message_log batch. The circular-send job is enqueued in the same transaction.
//   2. dispatchCircular (the circular-send job, outside any transaction): claims the circular's dispatch once
//      (dispatched_at), hands its paid messages (WhatsApp or SMS, the platform's "circular" template, in each person's
//      language) to the one message gateway in batches of PAID_BATCH, all in the circular's batch (so the delivered
//      figures can be read back from message_log), and pushes the bell items to people's devices through Prompt 15's
//      sender. A crash between the claim and the gateway loses that run's paid messages and pushes (the circular stays
//      in the app): chosen over the risk of sending twice, as for pushes.
//
// "Resend to failed" (resendCircular, then dispatchResend in the circular-resend job): the recipients not reached on any
// channel get an SMS, in a new batch, claimed per recipient.
import { sql } from 'drizzle-orm'
import { circularLink, pushLanguageOf } from '@shared/notifications'
import { type CircularChannel } from '@shared/circulars'
import type { Config } from '../config'
import type { Database } from '../db/pool'
import { withSchool, type SchoolScope } from '../db/school-scope'
import { firstExactOrigin } from '../http/origins'
import type { Clock } from '../lib/clock'
import type { Logger } from '../lib/logger'
import { uuidv7 } from '../lib/uuid'
import type { MessageGateway, OutboundMessage } from '../messaging'
import { recipientHash } from '../messaging/mask'
import { pushNotifications } from '../notifications/push'
import { audienceOfRow, resolveAudience, type ResolvedRecipient } from './audience'
import { getCircularRow, type CircularRow } from './store'

/** Paid messages per gateway dispatch (each dispatch reserves its billed estimate under the cap, then sends). */
export const PAID_BATCH = 500

export interface CircularDeps {
  db: Database
  clock: Clock
  log: Logger
  gateway: MessageGateway
  config: Pick<Config, 'appOrigins'> & {
    auth: Pick<Config['auth'], 'appBaseUrl' | 'schoolBaseDomain' | 'schoolResolution'>
  }
  /** The key message_log.recipient_hash is made with (messaging/mask.ts messagingKeys). */
  recipientKey: Buffer
}

/** The address of the school's app (for the text a paid message carries). */
export function schoolAppUrl(config: CircularDeps['config'], subdomain: string): string {
  if (config.auth.schoolResolution === 'subdomain' && config.auth.schoolBaseDomain) {
    return `https://${subdomain}.${config.auth.schoolBaseDomain}`
  }
  return config.auth.appBaseUrl ?? firstExactOrigin(config.appOrigins) ?? 'http://localhost:5173'
}

/**
 * Step 1 (see the header), in the caller's transaction: the circular must be the caller's to send (a new one, or a
 * scheduled one the caller has locked). Returns how many it reached and the bell items to push.
 */
export async function deliverCircular(
  scope: SchoolScope,
  deps: Pick<CircularDeps, 'clock' | 'recipientKey'>,
  row: CircularRow,
): Promise<{ recipients: number; inApp: number; batchId: string }> {
  const now = deps.clock.now()
  const at = now.toISOString()
  const audience = await resolveAudience(scope, audienceOfRow(row), row.channels)
  const people = audience.recipients
  const batchId = uuidv7(now.getTime())
  const parentPortal = row.audience_kind !== 'all_staff'
  for (let i = 0; i < people.length; i += PAID_BATCH) {
    const chunk = people.slice(i, i + PAID_BATCH)
    const values = chunk.map((p) => {
      const hash = p.paidChannel && p.phone ? recipientHash(deps.recipientKey, p.phone) : null
      return sql`(${uuidv7(now.getTime())}::uuid, ${scope.schoolId}::uuid, ${row.id}::uuid, ${p.kind}, ${p.guardianId}::uuid,
                  ${p.staffId}::uuid, ${p.kind === 'number' ? p.phone : null}, ${sql.param(p.studentIds)}::uuid[],
                  ${p.userId}::uuid, ${p.paidChannel ?? 'app'}, ${hash},
                  ${p.userId ? at : null}::timestamptz, ${at}::timestamptz)`
    })
    if (values.length) {
      await scope.tx.execute(sql`
        INSERT INTO circular_recipients (id, school_id, circular_id, kind, guardian_id, staff_id, phone, student_ids,
                                         user_id, channel, recipient_hash, delivered_at, created_at)
        VALUES ${sql.join(values, sql`, `)}`)
    }
    // The bell item for everyone with an account, in their language for the push (the title stays as written).
    const items = chunk
      .filter((p): p is ResolvedRecipient & { userId: string } => p.userId !== null)
      .map(
        (p) => sql`(${uuidv7(now.getTime())}::uuid, ${scope.schoolId}::uuid, ${p.userId}::uuid, 'notice.circular',
                    ${JSON.stringify({ title: row.title })}::jsonb, ${JSON.stringify({ circularId: row.id })}::jsonb,
                    ${circularLink(row.id, parentPortal)}, 'com', ${pushLanguageOf(p.language)},
                    ${`circular:${row.id}`}, ${at}::timestamptz)`,
      )
    if (items.length) {
      await scope.tx.execute(sql`
        INSERT INTO notifications (id, school_id, user_id, title_key, title_vars, params, link, module, language,
                                   dedupe_key, created_at)
        VALUES ${sql.join(items, sql`, `)}
        ON CONFLICT (school_id, user_id, dedupe_key) WHERE dedupe_key IS NOT NULL DO NOTHING`)
    }
  }
  await scope.tx.execute(sql`
    UPDATE circulars SET status = 'sent', sent_at = ${at}::timestamptz, batch_ids = ARRAY[${batchId}::uuid]
     WHERE id = ${row.id}`)
  return { recipients: people.length, inApp: people.filter((p) => p.userId).length, batchId }
}

/** A recipient's paid message: the platform's circular template, in their language. */
function paidMessage(
  input: { channel: 'whatsapp' | 'sms'; phone: string; email: string | null; language: string },
  circular: { title: string },
  school: { name: string; url: string },
): OutboundMessage {
  return {
    channel: input.channel,
    to: input.phone,
    recipient: { phone: input.phone, email: input.email },
    purpose: 'circular',
    text: `${school.name}: ${circular.title}`,
    link: school.url,
    schoolName: school.name,
    template: { key: 'circular', vars: { school: school.name, title: circular.title, link: school.url } },
    language: input.language,
  }
}

/** The paid messages a circular's recipients get (as the estimate builds them too). */
export function paidMessages(
  recipients: readonly Pick<ResolvedRecipient, 'paidChannel' | 'phone' | 'email' | 'language'>[],
  circular: { title: string },
  school: { name: string; url: string },
): OutboundMessage[] {
  return recipients.flatMap((r) =>
    r.paidChannel && r.phone
      ? [
          paidMessage(
            { channel: r.paidChannel, phone: r.phone, email: r.email, language: r.language },
            circular,
            school,
          ),
        ]
      : [],
  )
}

/** The school's name and the address of its app, for the text of a paid message. */
export async function schoolOf(scope: SchoolScope, config: CircularDeps['config']) {
  const { rows } = await scope.tx.execute<{ name: string; subdomain: string }>(sql`SELECT name, subdomain FROM schools`)
  const school = rows[0]
  return { name: school?.name ?? 'School', url: schoolAppUrl(config, school?.subdomain ?? '') }
}

/** Hands messages to the gateway PAID_BATCH at a time, all in one message_log batch. */
async function dispatchInBatches(deps: CircularDeps, schoolId: string, messages: OutboundMessage[], batchId: string) {
  let delivered = 0
  let billed = 0
  for (let i = 0; i < messages.length; i += PAID_BATCH) {
    const result = await deps.gateway.dispatch(messages.slice(i, i + PAID_BATCH), {
      scope: { schools: [schoolId] },
      batchId,
    })
    delivered += result.delivered
    billed += result.billedPaise
  }
  return { delivered, billedPaise: billed }
}

export type DispatchResult =
  | { skipped: 'not_sent' | 'already_dispatched' }
  | { messages: number; delivered: number; billedPaise: number; pushed: number }

/**
 * Step 2 (see the header): the circular's paid messages and pushes. Each recipient's paid message is claimed once
 * (paid_dispatched_at) just before its batch goes, so a job retried after a failure part-way sends the rest and never
 * anyone twice; once everything has been handed over the circular is settled (dispatch_settled_at), and "Resend to
 * failed" may run.
 */
export async function dispatchCircular(
  deps: CircularDeps,
  schoolId: string,
  circularId: string,
): Promise<DispatchResult> {
  const now = deps.clock.now()
  const at = now.toISOString()
  type Started =
    | { skipped: 'not_sent' | 'already_dispatched' }
    | { row: CircularRow; school: { name: string; url: string }; batchId: string }
  const started = await withSchool<Started>(deps.db, schoolId, async (scope) => {
    const row = await getCircularRow(scope, circularId, true)
    if (!row || row.status !== 'sent') return { skipped: 'not_sent' }
    if (row.dispatch_settled_at) return { skipped: 'already_dispatched' }
    await scope.tx.execute(sql`
      UPDATE circulars SET dispatched_at = coalesce(dispatched_at, ${at}::timestamptz) WHERE id = ${circularId}`)
    return { row, school: await schoolOf(scope, deps.config), batchId: row.batch_ids[0] ?? uuidv7(now.getTime()) }
  })
  if ('skipped' in started) return { skipped: started.skipped }

  let messages = 0
  let delivered = 0
  let billed = 0
  for (;;) {
    // The next batch: claimed in a short transaction, sent outside it (the gateway holds no connection while sending).
    const batch = await withSchool(deps.db, schoolId, async (scope) => {
      const { rows } = await scope.tx.execute<{
        id: string
        channel: 'whatsapp' | 'sms'
        phone: string | null
        email: string | null
        language: string | null
      }>(sql`
        WITH claimed AS (
          UPDATE circular_recipients SET paid_dispatched_at = ${at}::timestamptz
           WHERE id IN (SELECT id FROM circular_recipients
                         WHERE circular_id = ${circularId} AND channel <> 'app' AND paid_dispatched_at IS NULL
                           AND resend_batch IS NULL
                         ORDER BY id LIMIT ${PAID_BATCH} FOR UPDATE SKIP LOCKED)
          RETURNING id, channel, guardian_id, staff_id, phone
        )
        SELECT c.id, c.channel, coalesce(c.phone, g.phone, st.phone) AS phone, coalesce(g.email, st.email) AS email,
               g.language
          FROM claimed c
          LEFT JOIN guardians g ON g.school_id = ${schoolId}::uuid AND g.id = c.guardian_id
          LEFT JOIN staff st ON st.school_id = ${schoolId}::uuid AND st.id = c.staff_id
         ORDER BY c.id`)
      return rows
    })
    if (!batch.length) break
    const outbound = paidMessages(
      batch.map((p) => ({ paidChannel: p.channel, phone: p.phone, email: p.email, language: p.language ?? 'en' })),
      started.row,
      started.school,
    )
    let sent: { delivered: number; billedPaise: number }
    try {
      sent = await dispatchInBatches(deps, schoolId, outbound, started.batchId)
    } catch (error) {
      // The gateway throws only before it sends (the school's policy, its spend lock): give the batch back, so the
      // job's retry sends it.
      await withSchool(deps.db, schoolId, ({ tx }) =>
        tx.execute(sql`
          UPDATE circular_recipients SET paid_dispatched_at = NULL
           WHERE id = ANY(${sql.param(batch.map((b) => b.id))}::uuid[]) AND paid_dispatched_at = ${at}::timestamptz`),
      )
      throw error
    }
    // Back from the gateway (its message_log rows are written): this batch no longer holds the circular unsettled. The
    // batch went, so a failure here never gives it back (that would send it twice): it is tried again, then logged, and
    // the circular settles by the stale rule (store.ts SETTLE_STALE_MS).
    for (let attempt = 1; ; attempt++) {
      try {
        await withSchool(deps.db, schoolId, ({ tx }) =>
          tx.execute(sql`
            UPDATE circular_recipients SET paid_handed_at = ${deps.clock.now().toISOString()}::timestamptz
             WHERE id = ANY(${sql.param(batch.map((b) => b.id))}::uuid[])`),
        )
        break
      } catch (error) {
        if (attempt < 3) continue
        deps.log.error({ err: error, circularId }, 'circular batch sent, but not marked as handed over')
        break
      }
    }
    messages += outbound.length
    delivered += sent.delivered
    billed += sent.billedPaise
  }

  // The pushes, through Prompt 15's sender (it claims each item once and logs to message_log as "circular").
  const items = await withSchool(deps.db, schoolId, async ({ tx }) => {
    const { rows } = await tx.execute<{ id: string }>(sql`
      SELECT id FROM notifications WHERE dedupe_key = ${`circular:${circularId}`} AND pushed_at IS NULL`)
    return rows.map((r) => r.id)
  })
  let pushed = 0
  if (items.length) {
    try {
      pushed = (await pushNotifications(deps, schoolId, items)).delivered
    } catch (error) {
      // Transient push failures were released for another try; the paid messages above went and must not go again.
      deps.log.warn(
        { err: { name: (error as Error)?.name, message: (error as Error)?.message } },
        'circular push retry pending',
      )
    }
  }
  // Settled only when no batch is still with the gateway: an overlapping run (a retried job while this one was slow,
  // "Send now" beside the scheduled job) may still be sending one, and settles when it is done.
  await withSchool(deps.db, schoolId, ({ tx }) =>
    tx.execute(sql`
      UPDATE circulars SET dispatch_settled_at = ${deps.clock.now().toISOString()}::timestamptz
       WHERE id = ${circularId} AND dispatch_settled_at IS NULL
         AND NOT EXISTS (SELECT 1 FROM circular_recipients r
                          WHERE r.circular_id = ${circularId} AND r.paid_dispatched_at IS NOT NULL
                            AND r.paid_handed_at IS NULL)`),
  )
  return { messages, delivered, billedPaise: billed, pushed }
}

/**
 * Settles a circular whose dispatch failed with nothing left to retry it (the request's own dispatch, without a job
 * queue): whoever it didn't reach counts as failed, and "Resend to failed" can reach them.
 */
export async function settleDispatch(deps: CircularDeps, schoolId: string, circularId: string): Promise<void> {
  const at = deps.clock.now().toISOString()
  await withSchool(deps.db, schoolId, ({ tx }) =>
    tx.execute(sql`
      UPDATE circulars SET dispatched_at = coalesce(dispatched_at, ${at}::timestamptz),
                           dispatch_settled_at = ${at}::timestamptz
       WHERE id = ${circularId} AND status = 'sent' AND dispatch_settled_at IS NULL`),
  )
}

/** Settles a resend that failed with nothing left to retry it, so another may be asked for. */
export async function settleResend(
  deps: CircularDeps,
  schoolId: string,
  circularId: string,
  batchId: string,
): Promise<void> {
  await withSchool(deps.db, schoolId, ({ tx }) =>
    tx.execute(sql`
      UPDATE circulars SET resend_settled_at = ${deps.clock.now().toISOString()}::timestamptz
       WHERE id = ${circularId} AND batch_ids[array_length(batch_ids, 1)] = ${batchId}::uuid`),
  )
}

/**
 * "Resend to failed", in the caller's transaction: marks the recipients not reached on any channel, with a number, for
 * an SMS in a new batch, and adds the batch to the circular. Returns the batch and how many it covers.
 */
export async function resendCircular(
  scope: SchoolScope,
  deps: Pick<CircularDeps, 'clock' | 'recipientKey'>,
  circularId: string,
  failed: readonly { id: string; phone: string | null }[],
): Promise<{ batchId: string; resent: number; unreachable: number }> {
  const now = deps.clock.now()
  const at = now.toISOString()
  const batchId = uuidv7(now.getTime())
  const reachable = failed.filter((f): f is { id: string; phone: string } => f.phone !== null)
  for (const r of reachable) {
    await scope.tx.execute(sql`
      UPDATE circular_recipients
         SET channel = 'sms', recipient_hash = ${recipientHash(deps.recipientKey, r.phone)},
             resent_at = ${at}::timestamptz, resend_batch = ${batchId}::uuid, resend_dispatched_at = NULL
       WHERE id = ${r.id}`)
  }
  await scope.tx.execute(sql`
    UPDATE circulars SET resent_at = ${at}::timestamptz, resend_settled_at = NULL,
                         batch_ids = array_append(batch_ids, ${batchId}::uuid)
     WHERE id = ${circularId}`)
  return { batchId, resent: reachable.length, unreachable: failed.length - reachable.length }
}

/** The resend's SMS (the circular-resend job), each recipient claimed once. */
export async function dispatchResend(
  deps: CircularDeps,
  schoolId: string,
  circularId: string,
  batchId: string,
): Promise<{ messages: number; delivered: number; billedPaise: number }> {
  const now = deps.clock.now()
  const claimed = await withSchool(deps.db, schoolId, async (scope) => {
    const row = await getCircularRow(scope, circularId)
    if (!row || row.status !== 'sent') return null
    const school = await schoolOf(scope, deps.config)
    const { rows } = await scope.tx.execute<{
      phone: string | null
      email: string | null
      language: string | null
    }>(sql`
      WITH claimed AS (
        UPDATE circular_recipients SET resend_dispatched_at = ${now.toISOString()}::timestamptz
         WHERE circular_id = ${circularId} AND resend_batch = ${batchId}::uuid AND resend_dispatched_at IS NULL
        RETURNING id, guardian_id, staff_id, phone
      )
      SELECT coalesce(c.phone, g.phone, st.phone) AS phone, coalesce(g.email, st.email) AS email, g.language
        FROM claimed c
        LEFT JOIN guardians g ON g.school_id = ${schoolId}::uuid AND g.id = c.guardian_id
        LEFT JOIN staff st ON st.school_id = ${schoolId}::uuid AND st.id = c.staff_id
       ORDER BY c.id`)
    return {
      messages: paidMessages(
        rows.map((r) => ({
          paidChannel: 'sms' as const,
          phone: r.phone,
          email: r.email,
          language: r.language ?? 'en',
        })),
        row,
        school,
      ),
    }
  })
  if (!claimed) return { messages: 0, delivered: 0, billedPaise: 0 }
  let paid: { delivered: number; billedPaise: number }
  try {
    paid = await dispatchInBatches(deps, schoolId, claimed.messages, batchId)
  } catch (error) {
    // The gateway throws only before it sends: give the claims back, so the job's retry sends them.
    await withSchool(deps.db, schoolId, ({ tx }) =>
      tx.execute(sql`
        UPDATE circular_recipients SET resend_dispatched_at = NULL
         WHERE circular_id = ${circularId} AND resend_batch = ${batchId}::uuid
           AND resend_dispatched_at = ${now.toISOString()}::timestamptz`),
    )
    throw error
  }
  // This resend is settled: another may be asked for.
  await settleResend(deps, schoolId, circularId, batchId)
  return { messages: claimed.messages.length, ...paid }
}

/** Channels as stored: push always first, then the paid ones chosen, each once. */
export function normalizeChannels(channels: readonly CircularChannel[]): CircularChannel[] {
  return ['push', ...(['whatsapp', 'sms'] as const).filter((c) => channels.includes(c))]
}
