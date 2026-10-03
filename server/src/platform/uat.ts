// UAT tools on the platform side (Prompt 11; PRD COM-5): "Send test message to all staff and guardians" and the
// school's message log.
//
// The test message exists so the UAT guard can be shown before circulars do (Prompt 21 re-runs it with a real
// circular): every staff member (with a phone, else an email) and every guardian of the school gets one message,
// through the one outbound gateway, which delivers only to the whitelist and records the rest as suppressed (UAT).
// It is refused outside test mode, so it can never message a live school's real people.
import { sql } from 'drizzle-orm'
import {
  MESSAGE_STATUSES,
  type MessageChannel,
  type MessageLogEntry,
  type MessageLogPage,
  type MessagePurpose,
  type MessageStatus,
  type TestMessageResult,
  type TestMode,
} from '@shared/uat'
import { isLifecycleState } from '@shared/lifecycle'
import type { DeliveryStatus } from '@shared/messaging'
import { testModeOf } from '@shared/uat'
import type { PlatformTx } from '../db/school-scope'
import { decodeCursor, encodeCursor } from '../http/cursor'
import { AppError } from '../lib/errors'
import { uuidv7 } from '../lib/uuid'
import { OutboundRefusedError, type MessageGateway, type OutboundMessage } from '../messaging/gateway'
import { requireOwner } from './onboarding'

export const DEFAULT_TEST_MESSAGE = 'This is a test message from {school} on School OS. Please ignore it.'

export interface TestMessagePlan {
  schoolName: string
  testMode: TestMode
  messages: OutboundMessage[]
}

/** Checks the school is in test mode and lists its staff and guardians as messages (as platform_app). */
export async function planTestMessage(
  tx: PlatformTx,
  input: { schoolId: string; platformUserId: string; text: string | null },
): Promise<TestMessagePlan> {
  await requireOwner(tx, input.platformUserId, 'send a test message')
  const { rows } = await tx.execute<{ name: string; lifecycle_state: string; is_training: boolean }>(
    sql`SELECT name, lifecycle_state, is_training FROM schools WHERE id = ${input.schoolId}`,
  )
  const school = rows[0]
  if (!school || !isLifecycleState(school.lifecycle_state)) throw new AppError('not_found', 'There is no such school.')
  const testMode = testModeOf(school.lifecycle_state, school.is_training)
  if (!testMode) {
    throw new AppError(
      'conflict',
      'A test message goes out only while the school is in UAT, Handover or a training sandbox, never to a live school.',
    )
  }
  const text = (input.text?.trim() || DEFAULT_TEST_MESSAGE).replaceAll('{school}', school.name)
  // Staff who haven't left and every guardian, by SMS to a phone (else email). The gateway decides the channel actually
  // used: SMS only if the school has it on, else email when the person has one. One message per address.
  const { rows: people } = await tx.execute<{ phone: string | null; email: string | null }>(sql`
    SELECT phone, email
      FROM staff WHERE school_id = ${input.schoolId} AND status <> 'left' AND (phone IS NOT NULL OR email IS NOT NULL)
    UNION
    SELECT phone, email FROM guardians WHERE school_id = ${input.schoolId}`)
  const seen = new Set<string>()
  const messages: OutboundMessage[] = []
  for (const p of people) {
    const channel: MessageChannel = p.phone ? 'sms' : 'email'
    const to = (p.phone ?? p.email)!
    if (seen.has(to)) continue
    seen.add(to)
    messages.push({
      channel,
      to,
      recipient: { phone: p.phone, email: p.email },
      purpose: 'test_message',
      text,
      schoolName: school.name,
      // A real SMS or WhatsApp provider sends the registered template, not free text (Prompt 21).
      template: { key: 'test_message', vars: { school: school.name } },
    })
  }
  return { schoolName: school.name, testMode, messages }
}

/** Sends the planned messages through the gateway, as one batch. */
export async function sendTestMessage(
  gateway: MessageGateway,
  schoolId: string,
  plan: TestMessagePlan,
  now: Date,
): Promise<TestMessageResult> {
  const batchId = uuidv7(now.getTime())
  let sent
  try {
    sent = await gateway.dispatch(plan.messages, { scope: { schools: [schoolId] }, batchId })
  } catch (error) {
    // The school left test mode after the plan (went live): nothing was sent.
    if (error instanceof OutboundRefusedError) {
      throw new AppError('conflict', 'The school is no longer in test mode: nothing was sent.')
    }
    throw error
  }
  return {
    batchId,
    recipients: plan.messages.length,
    delivered: sent.delivered,
    suppressed: sent.suppressed,
    suppressedUat: sent.byStatus.suppressed_uat,
    suppressedChannelOff: sent.byStatus.suppressed_channel_off,
    suppressedCap: sent.byStatus.suppressed_cap,
    failed: sent.failed,
    testMode: sent.testModes[schoolId] ?? null,
  }
}

/** The platform audit row for a test message (counts only). */
export async function auditTestMessage(
  tx: PlatformTx,
  input: { schoolId: string; platformUserId: string; requestId: string; result: TestMessageResult },
): Promise<void> {
  const { result } = input
  await tx.execute(sql`
    INSERT INTO platform_audit (id, realm, actor_type, actor_id, action, entity_type, entity_id, school_id, after,
                                request_id)
    VALUES (gen_random_uuid(), 'platform', 'platform', ${input.platformUserId}, 'school.test_message_sent', 'school',
            ${input.schoolId}, ${input.schoolId},
            ${JSON.stringify({
              batchId: result.batchId,
              recipients: result.recipients,
              delivered: result.delivered,
              suppressed: result.suppressed,
              suppressedUat: result.suppressedUat,
              suppressedChannelOff: result.suppressedChannelOff,
              suppressedCap: result.suppressedCap,
              failed: result.failed,
              testMode: result.testMode,
            })}::jsonb, ${input.requestId.slice(0, 128)})`)
}

export interface MessageLogQuery {
  status?: MessageStatus
  batch?: string
  limit: number
  cursor?: string
}

/** The school's message log, newest first (as platform_app). */
export async function listMessageLog(tx: PlatformTx, schoolId: string, q: MessageLogQuery): Promise<MessageLogPage> {
  const { rows: exists } = await tx.execute(sql`SELECT 1 FROM schools WHERE id = ${schoolId}`)
  if (!exists.length) throw new AppError('not_found', 'There is no such school.')
  const filter = [sql`m.school_id = ${schoolId}`]
  if (q.batch) filter.push(sql`m.batch_id = ${q.batch}::uuid`)
  const page = [...filter]
  if (q.status) page.push(sql`m.status = ${q.status}`)
  if (q.cursor) {
    const { time, id } = decodeCursor(q.cursor)
    page.push(sql`(m.created_at, m.id) < (${time}::timestamptz, ${id}::uuid)`)
  }
  const { rows } = await tx.execute<{
    id: string
    time: string
    channel: MessageChannel
    purpose: MessagePurpose
    recipient_masked: string
    status: MessageStatus
    test_mode: TestMode | null
    batch_id: string | null
    template_key: string | null
    provider: string | null
    delivery_status: DeliveryStatus | null
    provider_cost_paise: string | number
    billed_paise: string | number
  }>(sql`
    SELECT m.id, to_char(m.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS time, m.channel,
           m.purpose, m.recipient_masked, m.status, m.test_mode, m.batch_id, t.key AS template_key, m.provider,
           m.delivery_status, m.provider_cost_paise, m.billed_paise
      FROM message_log m
      LEFT JOIN platform_message_templates t ON t.id = m.template_id
     WHERE ${sql.join(page, sql` AND `)}
     ORDER BY m.created_at DESC, m.id DESC
     LIMIT ${q.limit + 1}`)
  const { rows: counted } = await tx.execute<{ status: MessageStatus; n: number }>(sql`
    SELECT m.status, count(*)::int AS n FROM message_log m WHERE ${sql.join(filter, sql` AND `)} GROUP BY m.status`)
  const counts = Object.fromEntries(MESSAGE_STATUSES.map((s) => [s, 0])) as Record<MessageStatus, number>
  for (const c of counted) counts[c.status] = c.n
  const shown = rows.slice(0, q.limit)
  const entries: MessageLogEntry[] = shown.map((r) => ({
    id: r.id,
    at: new Date(r.time).toISOString(),
    channel: r.channel,
    purpose: r.purpose,
    recipient: r.recipient_masked,
    status: r.status,
    testMode: r.test_mode,
    batchId: r.batch_id,
    templateKey: r.template_key,
    provider: r.provider,
    deliveryStatus: r.delivery_status,
    providerCostPaise: Number(r.provider_cost_paise),
    billedPaise: Number(r.billed_paise),
  }))
  const last = shown.at(-1)
  return { entries, counts, nextCursor: rows.length > q.limit && last ? encodeCursor(last.time, last.id) : null }
}
