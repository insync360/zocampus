// The circulars' queries (Prompt 22): the console's list with delivery and read figures, one circular's recipients,
// and a person's inbox. Every function takes a SchoolScope (withSchool): RLS limits it to the school, and the inbox
// functions also take the person (their guardian phone or staff record) from the session, never the request.
//
// Delivered and read (shared/circulars.ts recipientStatus):
//   read       the person opened it in the app (read_at); a staff member also by opening its bell item;
//   delivered  read, or in their app (delivered_at: they had an account), or a paid message the provider took in any of
//              the circular's batches (message_log: status delivered, matched by the number's HMAC, recipient_hash, and
//              not reported failed by a delivery callback);
//   failed     neither, though a paid message was meant for them (a real delivery failure: resend retries it);
//   unreachable  neither, and nothing could reach them (no account, and no WhatsApp or SMS for them). Not failed,
//                never resent. failedAtSend counts only the first batch, before any resend.
// The demo seed's extra_* figures add the families outside its sample sections (0 for a real circular).
import { sql } from 'drizzle-orm'
import {
  recipientStatus,
  type ApiCircular,
  type ApiCircularRecipient,
  type ApiInboxCircular,
  type AudienceKind,
  type CircularAttachment,
  type CircularChannel,
  type CircularStats,
  type CircularStatus,
} from '@shared/circulars'
import type { SchoolScope } from '../db/school-scope'
import { audienceOfRow, resolveAudience } from './audience'

export interface CircularRow extends Record<string, unknown> {
  id: string
  title: string
  body: string
  audience_kind: AudienceKind
  audience_value: string | null
  audience_label: string
  custom_phones: string[] | null
  channels: CircularChannel[]
  template_id: string | null
  template_key: string | null
  template_vars: Record<string, unknown> | null
  attachment_name: string | null
  attachment_key: string | null
  attachment_type: string | null
  attachment_size: number | null
  status: CircularStatus
  scheduled_for: string | Date | null
  sent_at: string | Date | null
  dispatched_at: string | Date | null
  dispatch_settled_at: string | Date | null
  resent_at: string | Date | null
  resend_settled_at: string | Date | null
  batch_ids: string[]
  created_by: string | null
  sent_by_name: string
  extra_recipients: number
  extra_delivered: number
  extra_read: number
}

const iso = (v: string | Date | null) => (v === null ? null : new Date(v).toISOString())

const strings = (value: Record<string, unknown> | null): Record<string, string> =>
  Object.fromEntries(Object.entries(value ?? {}).filter((e): e is [string, string] => typeof e[1] === 'string'))

export function attachmentOf(
  row: Pick<CircularRow, 'attachment_name' | 'attachment_key' | 'attachment_type' | 'attachment_size'>,
): CircularAttachment | null {
  if (!row.attachment_name) return null
  return {
    fileName: row.attachment_name,
    contentType: row.attachment_type,
    sizeBytes: row.attachment_size,
    hasFile: row.attachment_key !== null,
  }
}

const CIRCULAR_COLUMNS = sql`c.id, c.title, c.body, c.audience_kind, c.audience_value, c.audience_label, c.custom_phones,
  c.channels, c.template_id, t.key AS template_key, c.template_vars, c.attachment_name, c.attachment_key,
  c.attachment_type, c.attachment_size, c.status, c.scheduled_for, c.sent_at, c.dispatched_at, c.dispatch_settled_at,
  c.resent_at, c.resend_settled_at,
  c.batch_ids, c.created_by, c.sent_by_name, c.extra_recipients, c.extra_delivered, c.extra_read`

/** One circular's row (the template's key joined), or null. */
export async function getCircularRow(scope: SchoolScope, id: string, lock = false): Promise<CircularRow | null> {
  const { rows } = await scope.tx.execute<CircularRow>(sql`
    SELECT ${CIRCULAR_COLUMNS}
      FROM circulars c
      LEFT JOIN message_templates t ON t.school_id = c.school_id AND t.id = c.template_id
     WHERE c.id = ${id}
     ${lock ? sql`FOR UPDATE OF c` : sql``}`)
  return rows[0] ?? null
}

type RecipientFacts = {
  id: string
  circular_id: string
  kind: 'parent' | 'staff' | 'number'
  channel: 'app' | 'whatsapp' | 'sms'
  in_app: boolean
  read: boolean
  resent: boolean
  paid_first: boolean
  paid_any: boolean
  name: string
  detail_parent: string | null
  designation: string | null
  phone: string | null
}

/** Each recipient's facts for the figures (see the header), for some circulars. */
async function recipientFacts(scope: SchoolScope, circularIds: readonly string[], withNames = false) {
  if (!circularIds.length) return [] as RecipientFacts[]
  const delivered = (batches: ReturnType<typeof sql>) => sql`(r.recipient_hash IS NOT NULL AND EXISTS (
      SELECT 1 FROM message_log m
       WHERE m.school_id = r.school_id AND m.batch_id = ANY(${batches}) AND m.recipient_hash = r.recipient_hash
         AND m.purpose = 'circular' AND m.status = 'delivered' AND m.delivery_status IS DISTINCT FROM 'failed'))`
  const { rows } = await scope.tx.execute<RecipientFacts>(sql`
    SELECT r.id, r.circular_id, r.kind, r.channel,
           (r.delivered_at IS NOT NULL) AS in_app,
           (r.read_at IS NOT NULL OR (r.kind = 'staff' AND r.user_id IS NOT NULL AND EXISTS (
              SELECT 1 FROM notifications n
               WHERE n.school_id = r.school_id AND n.user_id = r.user_id
                 AND n.dedupe_key = 'circular:' || r.circular_id::text AND n.read_at IS NOT NULL))) AS read,
           (r.resent_at IS NOT NULL) AS resent,
           ${delivered(sql`c.batch_ids[1:1]`)} AS paid_first,
           ${delivered(sql`c.batch_ids`)} AS paid_any,
           ${
             withNames
               ? sql`coalesce(g.name, st.name, '••••' || right(r.phone, 4)) AS name, st.designation, r.phone,
                     (SELECT CASE WHEN cardinality(r.student_ids) > 1
                                  THEN 'Parent of ' || cardinality(r.student_ids) || ' children'
                                  ELSE 'Parent of ' || s.first_name || coalesce(' ' || s.last_name, '') END
                        FROM students s WHERE s.school_id = r.school_id AND s.id = r.student_ids[1]) AS detail_parent`
               : sql`'' AS name, NULL AS designation, NULL AS phone, NULL AS detail_parent`
           }
      FROM circular_recipients r
      JOIN circulars c ON c.school_id = r.school_id AND c.id = r.circular_id
      ${
        withNames
          ? sql`LEFT JOIN guardians g ON g.school_id = r.school_id AND g.id = r.guardian_id
                        LEFT JOIN staff st ON st.school_id = r.school_id AND st.id = r.staff_id`
          : sql``
      }
     WHERE r.circular_id = ANY(${sql.param([...circularIds])}::uuid[])
     ORDER BY r.circular_id, r.id`)
  return rows
}

/**
 * A send (or resend) still unsettled this long after it started has stopped for good (its job gave up or its process
 * died): its unsent recipients are then failed, and "Resend to failed" may reach them. Longer than a job's expiry.
 */
export const SETTLE_STALE_MS = 60 * 60 * 1000

/** Every message, and the latest resend's, has been handed to the gateway (or that stopped long ago for good). */
export function isSettled(
  row: Pick<CircularRow, 'dispatch_settled_at' | 'dispatched_at' | 'sent_at' | 'resent_at' | 'resend_settled_at'>,
  now: Date,
): boolean {
  const stale = (at: string | Date | null) => at !== null && now.getTime() - new Date(at).getTime() > SETTLE_STALE_MS
  const sent = row.dispatch_settled_at !== null || stale(row.dispatched_at ?? row.sent_at)
  const resent = row.resent_at === null || row.resend_settled_at !== null || stale(row.resent_at)
  return sent && resent
}

/** Figures for some sent circulars, by id. */
async function statsFor(
  scope: SchoolScope,
  rows: readonly CircularRow[],
  now: Date,
): Promise<Map<string, CircularStats>> {
  const sent = rows.filter((r) => r.status === 'sent')
  const facts = await recipientFacts(
    scope,
    sent.map((r) => r.id),
  )
  const { rows: billed } = sent.length
    ? await scope.tx.execute<{ circular_id: string; whatsapp: number; sms: number; billed: string | number }>(sql`
        SELECT c.id AS circular_id,
               count(*) FILTER (WHERE m.channel = 'whatsapp' AND m.status = 'delivered')::int AS whatsapp,
               count(*) FILTER (WHERE m.channel = 'sms' AND m.status = 'delivered')::int AS sms,
               coalesce(sum(m.billed_paise), 0) AS billed
          FROM circulars c
          JOIN message_log m ON m.school_id = c.school_id AND m.batch_id = ANY(c.batch_ids) AND m.purpose = 'circular'
         WHERE c.id = ANY(${sql.param(sent.map((r) => r.id))}::uuid[])
         GROUP BY c.id`)
    : { rows: [] }
  const billedOf = new Map(billed.map((b) => [b.circular_id, b]))
  const stats = new Map<string, CircularStats>()
  for (const row of sent) {
    const mine = facts.filter((f) => f.circular_id === row.id)
    const reached = (f: RecipientFacts) => f.read || f.in_app || f.paid_any
    const unreachable = (f: RecipientFacts) => !reached(f) && f.channel === 'app'
    const failedAtSend = mine.filter((f) => !f.read && !f.in_app && !f.paid_first && f.channel !== 'app').length
    const b = billedOf.get(row.id)
    stats.set(row.id, {
      recipients: mine.length + row.extra_recipients,
      delivered: mine.filter(reached).length + row.extra_delivered,
      read: mine.filter((f) => f.read).length + row.extra_read,
      failed: mine.filter((f) => !reached(f) && !unreachable(f)).length,
      unreachable: mine.filter(unreachable).length,
      failedAtSend,
      resent: row.resent_at !== null,
      whatsapp: b?.whatsapp ?? 0,
      sms: b?.sms ?? 0,
      billedPaise: Number(b?.billed ?? 0),
      settled: isSettled(row, now),
    })
  }
  return stats
}

/** How many a scheduled circular's audience reaches now (0 when it no longer resolves, e.g. a section removed). */
async function expectedFor(scope: SchoolScope, row: CircularRow): Promise<number | null> {
  if (row.status !== 'scheduled') return null
  try {
    return (await resolveAudience(scope, audienceOfRow(row), row.channels)).recipients.length
  } catch {
    return 0
  }
}

function toCircular(row: CircularRow, stats: CircularStats | null, expected: number | null = null): ApiCircular {
  return {
    id: row.id,
    title: row.title,
    body: row.body,
    audience: { kind: row.audience_kind, label: row.audience_label },
    channels: row.channels,
    status: row.status,
    scheduledFor: iso(row.scheduled_for),
    sentAt: iso(row.sent_at),
    sentBy: row.sent_by_name,
    attachment: attachmentOf(row),
    templateId: row.template_key,
    templateVars: strings(row.template_vars),
    stats,
    expectedRecipients: expected,
  }
}

/** Every circular of the school that isn't cancelled: scheduled ones first (soonest first), then sent, newest first. */
export async function listCirculars(
  scope: SchoolScope,
  { limit, now }: { limit: number; now: Date },
): Promise<ApiCircular[]> {
  const { rows } = await scope.tx.execute<CircularRow>(sql`
    SELECT ${CIRCULAR_COLUMNS}
      FROM circulars c
      LEFT JOIN message_templates t ON t.school_id = c.school_id AND t.id = c.template_id
     WHERE c.status <> 'cancelled'
     ORDER BY (c.status = 'scheduled') DESC, c.scheduled_for ASC NULLS LAST, c.sent_at DESC NULLS LAST, c.id DESC
     LIMIT ${limit}`)
  const stats = await statsFor(scope, rows, now)
  const out: ApiCircular[] = []
  for (const r of rows) out.push(toCircular(r, stats.get(r.id) ?? null, await expectedFor(scope, r)))
  return out
}

export async function getCircular(scope: SchoolScope, id: string, now: Date): Promise<ApiCircular | null> {
  const row = await getCircularRow(scope, id)
  if (!row) return null
  const stats = await statsFor(scope, [row], now)
  return toCircular(row, stats.get(row.id) ?? null, await expectedFor(scope, row))
}

/** Who a sent circular went to, with each person's status (the Sent panel). */
export async function listRecipients(scope: SchoolScope, id: string): Promise<ApiCircularRecipient[]> {
  const facts = await recipientFacts(scope, [id], true)
  return facts.map((f) => ({
    id: f.id,
    name: f.name,
    detail:
      f.kind === 'staff'
        ? (f.designation ?? 'Staff')
        : f.kind === 'number'
          ? f.detail_parent && f.name && !f.name.startsWith('••••')
            ? f.detail_parent
            : 'Custom list'
          : (f.detail_parent ?? 'Parent'),
    channel: f.channel === 'whatsapp' ? 'WhatsApp' : f.channel === 'sms' ? 'SMS' : 'App',
    status: recipientStatus({
      read: f.read,
      inApp: f.in_app,
      paidDelivered: f.paid_any,
      resent: f.resent,
      paidChannel: f.channel !== 'app',
    }),
  }))
}

/**
 * The recipients a resend would reach: real delivery failures (a paid message was meant for them and didn't arrive),
 * with a number to text. The unreachable (no paid channel) are not retried.
 */
export async function failedRecipients(
  scope: SchoolScope,
  id: string,
  now: Date,
): Promise<{ id: string; phone: string | null }[]> {
  const facts = await recipientFacts(scope, [id])
  const failed = new Set(
    facts.filter((f) => !f.read && !f.in_app && !f.paid_any && f.channel !== 'app').map((f) => f.id),
  )
  if (!failed.size) return []
  // Not anyone whose message a run claimed recently and may still be sending (no message_log row yet): a resend would
  // text them twice. A claim older than the stale window was abandoned.
  const { rows: inFlight } = await scope.tx.execute<{ id: string }>(sql`
    SELECT id FROM circular_recipients
     WHERE circular_id = ${id} AND paid_dispatched_at IS NOT NULL AND paid_handed_at IS NULL
       AND paid_dispatched_at > ${new Date(now.getTime() - SETTLE_STALE_MS).toISOString()}::timestamptz`)
  for (const r of inFlight) failed.delete(r.id)
  if (!failed.size) return []
  // Each one's current number: a custom list's own, else the guardian's or staff member's on their record.
  const { rows } = await scope.tx.execute<{ id: string; phone: string | null }>(sql`
    SELECT r.id, coalesce(r.phone, g.phone, st.phone) AS phone
      FROM circular_recipients r
      LEFT JOIN guardians g ON g.school_id = r.school_id AND g.id = r.guardian_id
      LEFT JOIN staff st ON st.school_id = r.school_id AND st.id = r.staff_id
     WHERE r.id = ANY(${sql.param([...failed])}::uuid[])
     ORDER BY r.id`)
  return rows
}

// ── Inboxes ─────────────────────────────────────────────────────────────────────────────────────────────────────────

/** Whose inbox: a parent (their guardian records are those with their phone) or a staff member (their record). */
export type Reader = { parentPhone: string; childIds: readonly string[] } | { staffId: string }

/** The reader's own recipient rows, as a SQL condition on alias r. Parents never get staff notices. */
function mine(reader: Reader) {
  return 'parentPhone' in reader
    ? sql`r.guardian_id IN (SELECT g.id FROM guardians g WHERE g.phone = ${reader.parentPhone})
          AND c.audience_kind <> 'all_staff'`
    : sql`r.staff_id = ${reader.staffId} AND r.kind = 'staff'`
}

type InboxRow = CircularRow & {
  read_at: string | Date | null
  student_ids: string[]
  bodies: Record<string, unknown> | null
}

/** The reader's circulars, newest first, with their unread count. */
export async function inboxOf(
  scope: SchoolScope,
  reader: Reader,
  { limit }: { limit: number },
): Promise<{ entries: ApiInboxCircular[]; unread: number }> {
  const { rows } = await scope.tx.execute<InboxRow>(sql`
    SELECT DISTINCT ON (c.sent_at, c.id) ${CIRCULAR_COLUMNS}, r.read_at, r.student_ids, t.bodies
      FROM circular_recipients r
      JOIN circulars c ON c.school_id = r.school_id AND c.id = r.circular_id AND c.status = 'sent'
      LEFT JOIN message_templates t ON t.school_id = c.school_id AND t.id = c.template_id
     WHERE ${mine(reader)}
     ORDER BY c.sent_at DESC, c.id DESC, r.read_at NULLS LAST
     LIMIT ${limit}`)
  const children = 'parentPhone' in reader ? new Set(reader.childIds) : null
  const entries = rows.map((row): ApiInboxCircular => {
    const bodies = strings(row.bodies)
    return {
      id: row.id,
      title: row.title,
      body: row.body,
      audienceLabel: row.audience_label,
      channels: row.channels,
      sentAt: iso(row.sent_at)!,
      sentBy: row.sent_by_name,
      attachment: attachmentOf(row),
      unread: row.read_at === null,
      // Only the reader's own children, as they are now.
      studentIds: children ? row.student_ids.filter((s) => children.has(s)) : [],
      templateId: row.template_key,
      templateVars: strings(row.template_vars),
      translations:
        row.template_key && bodies.hi && bodies.kn
          ? { hi: bodies.hi, kn: bodies.kn, ...(bodies.te ? { te: bodies.te } : {}) }
          : null,
    }
  })
  const { rows: count } = await scope.tx.execute<{ n: number }>(sql`
    SELECT count(DISTINCT c.id)::int AS n
      FROM circular_recipients r
      JOIN circulars c ON c.school_id = r.school_id AND c.id = r.circular_id AND c.status = 'sent'
     WHERE ${mine(reader)} AND r.read_at IS NULL`)
  return { entries, unread: count[0]?.n ?? 0 }
}

/** Whether the reader is among a sent circular's recipients (their inbox has it). */
export async function isRecipient(scope: SchoolScope, reader: Reader, circularId: string): Promise<boolean> {
  const { rows } = await scope.tx.execute<{ n: number }>(sql`
    SELECT count(*)::int AS n
      FROM circular_recipients r
      JOIN circulars c ON c.school_id = r.school_id AND c.id = r.circular_id AND c.status = 'sent'
     WHERE r.circular_id = ${circularId} AND ${mine(reader)}`)
  return (rows[0]?.n ?? 0) > 0
}

/**
 * Marks the reader's copy read (the first time stays) and their bell item for it. Null when it isn't in their inbox
 * (a 404 that doesn't say whether the circular exists).
 */
export async function markCircularRead(
  scope: SchoolScope,
  reader: Reader,
  userId: string,
  circularId: string,
  now: Date,
): Promise<{ id: string; readAt: string } | null> {
  const at = now.toISOString()
  const { rows } = await scope.tx.execute<{ read_at: string | Date }>(sql`
    UPDATE circular_recipients r SET read_at = coalesce(r.read_at, ${at}::timestamptz)
      FROM circulars c
     WHERE c.school_id = r.school_id AND c.id = r.circular_id AND c.status = 'sent'
       AND r.circular_id = ${circularId} AND ${mine(reader)}
    RETURNING r.read_at`)
  if (!rows.length) return null
  await scope.tx.execute(sql`
    UPDATE notifications SET read_at = coalesce(read_at, ${at}::timestamptz)
     WHERE user_id = ${userId} AND dedupe_key = ${`circular:${circularId}`}`)
  const first = rows.map((r) => new Date(r.read_at).toISOString()).sort()[0]!
  return { id: circularId, readAt: first }
}
