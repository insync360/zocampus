// Support tickets (Prompt 33; PRD BILL-6): staff raise a ticket from Help, the platform team answers. shared/support.ts
// has the contract and the rules; migration 0031 enforces the ones that matter most again (a school sees only its own
// tickets; no internal note is ever visible to a school's connection; a school can't write one, nor a message posing
// as the platform; a school can't change a ticket's priority, assignee or targets; messages are append-only).
//
// Two sides, two database roles:
//   the school (app_user, SchoolScope)               raiseTicket, listSchoolTickets, schoolTicket, schoolReply,
//                                                    closeTicket, schoolAttachmentLink
//   the platform console (platform_app, PlatformTx)  listPlatformTickets, platformTicket, platformReply,
//                                                    updatePlatformTicket, platformAttachmentLink
// A ticket's text is in support_ticket_messages only (the first message is what was raised). It never goes into an
// audit entry, a notification or an email.
//
// An attachment never passes through the API (as a claim's bill, src/hr/claims.ts): the app gets a signed PUT link for
// schools/<school>/support/<the uploader's user id>/<upload id>/<file name>, uploads, and names the upload in the
// message; the API rebuilds the key from the session (never from the request) and checks the store holds that file.
import { sql, type SQL } from 'drizzle-orm'
import {
  ticketAttachmentProblem,
  ticketDueTimes,
  ticketNumber,
  ticketStatusAllowed,
  ticketTimers,
  type PlatformTicketDto,
  type PlatformTicketSummaryDto,
  type TicketAttachmentInput,
  type TicketAttachmentTicket,
  type TicketCategory,
  type TicketContext,
  type TicketDto,
  type TicketMessageDto,
  type TicketPriority,
  type TicketStatus,
  type TicketSummaryDto,
} from '@shared/support'
import type { PlatformTx, SchoolScope } from '../db/school-scope'
import type { Clock } from '../lib/clock'
import { AppError } from '../lib/errors'
import { orderedUuidv7, uuidv7 } from '../lib/uuid'
import { DOWNLOAD_LINK_SECONDS, safeFileName, UPLOAD_LINK_SECONDS, type FileStore } from '../storage/files'
import { assertUploadedType } from '../storage/sniff'

// ── Attachments ─────────────────────────────────────────────────────────────────────────────────────────────────────

/** Where one upload lives: inside the school's prefix, under the person who uploaded it. */
export function ticketAttachmentKey(schoolId: string, userId: string, uploadId: string, fileName: string): string {
  return `schools/${schoolId}/support/${userId.toLowerCase()}/${uploadId.toLowerCase()}/${safeFileName(fileName)}`
}

export async function requestTicketAttachment(
  schoolId: string,
  userId: string,
  input: Omit<TicketAttachmentInput, 'uploadId'>,
  deps: { clock: Clock; files: FileStore },
): Promise<TicketAttachmentTicket> {
  const problem = ticketAttachmentProblem(input)
  if (problem) throw new AppError('bad_request', problem)
  const uploadId = orderedUuidv7(deps.clock.now().getTime())
  const upload = await deps.files.presignPut({
    key: ticketAttachmentKey(schoolId, userId, uploadId, input.fileName),
    contentType: input.contentType,
    sizeBytes: input.sizeBytes,
    expiresInSeconds: UPLOAD_LINK_SECONDS,
  })
  return {
    uploadId,
    method: 'PUT',
    url: upload.url,
    headers: upload.headers,
    expiresAt: upload.expiresAt.toISOString(),
  }
}

interface StoredAttachment {
  key: string
  name: string
  type: string
  size: number
}

/** The stored file for the upload a message names: the caller's own upload, in the caller's school, as described. */
async function verifiedAttachment(
  scope: SchoolScope,
  userId: string,
  input: TicketAttachmentInput,
  files: FileStore,
): Promise<StoredAttachment> {
  const problem = ticketAttachmentProblem(input)
  if (problem) throw new AppError('bad_request', problem)
  const key = ticketAttachmentKey(scope.schoolId, userId, input.uploadId, input.fileName)
  const stored = await files.head(key)
  if (!stored) throw new AppError('conflict', 'The file has not arrived yet. Upload it, then try again.')
  if (stored.sizeBytes !== input.sizeBytes || (stored.contentType && stored.contentType !== input.contentType)) {
    throw new AppError('bad_request', 'The uploaded file does not match what was described.')
  }
  await assertUploadedType(files, key, input.contentType)
  const { rows } = await scope.tx.execute(sql`SELECT 1 FROM support_ticket_messages WHERE attachment_key = ${key}`)
  if (rows.length) {
    throw new AppError('conflict', 'This file is already attached to a message.', {
      details: { reason: 'attachment_reused' },
    })
  }
  return { key, name: safeFileName(input.fileName), type: input.contentType, size: input.sizeBytes }
}

// ── Rows ────────────────────────────────────────────────────────────────────────────────────────────────────────────

interface TicketRow extends Record<string, unknown> {
  id: string
  school_id: string
  ticket_no: string | number
  category: TicketCategory
  subject: string
  status: TicketStatus
  priority: TicketPriority
  raised_by: string
  raised_by_name: string
  raised_by_role: string
  context: Partial<TicketContext> | null
  assignee_id: string | null
  created_at: Date | string
  first_response_due_at: Date | string
  resolve_due_at: Date | string
  first_responded_at: Date | string | null
  resolved_at: Date | string | null
  closed_at: Date | string | null
  last_message_at: Date | string
  last_message_by: 'school' | 'platform'
  school_name?: string
  school_subdomain?: string
  assignee_name?: string | null
}

interface MessageRow extends Record<string, unknown> {
  id: string
  author_type: 'school' | 'platform'
  author_name: string
  body: string
  internal: boolean
  attachment_key: string | null
  attachment_name: string | null
  attachment_type: string | null
  attachment_size: string | number | null
  created_at: Date | string
}

const TICKET = sql`t.id, t.school_id, t.ticket_no, t.category, t.subject, t.status, t.priority, t.raised_by,
  t.raised_by_name, t.raised_by_role, t.context, t.assignee_id, t.created_at, t.first_response_due_at,
  t.resolve_due_at, t.first_responded_at, t.resolved_at, t.closed_at, t.last_message_at, t.last_message_by`
const MESSAGE = sql`m.id, m.author_type, m.author_name, m.body, m.internal, m.attachment_key, m.attachment_name,
  m.attachment_type, m.attachment_size, m.created_at`

const iso = (d: Date | string) => new Date(d).toISOString()
const isoOrNull = (d: Date | string | null) => (d ? new Date(d).toISOString() : null)

function toSummary(r: TicketRow, side: 'school' | 'platform'): TicketSummaryDto {
  const other = side === 'school' ? 'platform' : 'school'
  const finished = r.status === 'closed' || (side === 'platform' && r.status === 'resolved')
  return {
    id: r.id,
    number: ticketNumber(Number(r.ticket_no)),
    category: r.category,
    subject: r.subject,
    status: r.status,
    priority: r.priority,
    raisedBy: { name: r.raised_by_name, role: r.raised_by_role },
    createdAt: iso(r.created_at),
    lastMessageAt: iso(r.last_message_at),
    awaitingMe: !finished && r.last_message_by === other,
  }
}

function toMessage(m: MessageRow): TicketMessageDto {
  return {
    id: m.id,
    author: { type: m.author_type, name: m.author_name },
    body: m.body,
    internal: m.internal,
    attachment:
      m.attachment_key && m.attachment_name && m.attachment_type
        ? { fileName: m.attachment_name, contentType: m.attachment_type, sizeBytes: Number(m.attachment_size) }
        : null,
    createdAt: iso(m.created_at),
  }
}

function toPlatformSummary(r: TicketRow, now: Date): PlatformTicketSummaryDto {
  const times = {
    firstResponseDueAt: iso(r.first_response_due_at),
    resolveDueAt: iso(r.resolve_due_at),
    firstRespondedAt: isoOrNull(r.first_responded_at),
    resolvedAt: isoOrNull(r.resolved_at),
  }
  return {
    ...toSummary(r, 'platform'),
    school: { id: r.school_id, name: r.school_name ?? '', subdomain: r.school_subdomain ?? '' },
    assignee: r.assignee_id ? { id: r.assignee_id, name: r.assignee_name ?? 'Former team member' } : null,
    ...times,
    timers: ticketTimers({ status: r.status, ...times }, now),
  }
}

const short = (value: unknown, max: number): string | null => {
  if (typeof value !== 'string') return null
  const text = value.trim()
  return text ? text.slice(0, max) : null
}

/**
 * The page and browser a ticket was raised from, as stored: only these five facts, each cut to size. The page is an
 * app path with its query string and fragment dropped (they can carry a search term, a name or a one-time code).
 */
export function sanitiseTicketContext(
  given: Partial<Record<keyof TicketContext, unknown>> | undefined,
  userAgentHeader: string | undefined,
): TicketContext {
  const rawPage = short(given?.page, 600)?.split(/[?#]/)[0] ?? null
  const page =
    rawPage && /^\/[A-Za-z0-9/_.:-]*$/.test(rawPage) && !rawPage.startsWith('//') ? rawPage.slice(0, 300) : null
  const viewport = short(given?.viewport, 20)
  const language = short(given?.language, 12)
  const release = short(given?.release, 40)
  return {
    page,
    userAgent: short(given?.userAgent, 300) ?? short(userAgentHeader, 300),
    viewport: viewport && /^\d{2,5}x\d{2,5}$/.test(viewport) ? viewport : null,
    language: language && /^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})?$/.test(language) ? language : null,
    release: release && /^[A-Za-z0-9._-]+$/.test(release) ? release : null,
  }
}

function contextOf(stored: Partial<TicketContext> | null): TicketContext {
  const c = stored ?? {}
  return {
    page: c.page ?? null,
    userAgent: c.userAgent ?? null,
    viewport: c.viewport ?? null,
    language: c.language ?? null,
    release: c.release ?? null,
  }
}

// ── The school ──────────────────────────────────────────────────────────────────────────────────────────────────────

/** Who is asking at the school: their account, how they are named, and whether they see every ticket of the school. */
export interface TicketViewer {
  userId: string
  name: string
  role: string
  seesAll: boolean
}

/** A ticket's facts for the audit log: never its subject or text (free text may hold anything). */
export const ticketAuditView = (t: TicketSummaryDto) => ({
  number: t.number,
  category: t.category,
  priority: t.priority,
  status: t.status,
})

async function schoolMessages({ tx }: SchoolScope, ticketId: string): Promise<TicketMessageDto[]> {
  // NOT internal twice over: the row policy hides internal notes from this connection, and so does this query.
  const { rows } = await tx.execute<MessageRow>(
    sql`SELECT ${MESSAGE} FROM support_ticket_messages m
         WHERE m.ticket_id = ${ticketId} AND NOT m.internal ORDER BY m.created_at, m.id`,
  )
  return rows.map(toMessage)
}

/** The ticket, if the viewer may see it: their own, or any of the school's for a role that sees all. Else 404. */
async function ticketForViewer(scope: SchoolScope, viewer: TicketViewer, id: string, lock = false): Promise<TicketRow> {
  const { rows } = await scope.tx.execute<TicketRow>(
    sql`SELECT ${TICKET} FROM support_tickets t WHERE t.id = ${id} ${lock ? sql`FOR UPDATE` : sql``}`,
  )
  const row = rows[0]
  // Another school's ticket is not there at all (row-level security); someone else's reads the same.
  if (!row || (!viewer.seesAll && row.raised_by !== viewer.userId)) throw new AppError('not_found', 'No such ticket.')
  return row
}

async function schoolDto(scope: SchoolScope, row: TicketRow): Promise<TicketDto> {
  return { ...toSummary(row, 'school'), messages: await schoolMessages(scope, row.id) }
}

async function insertSchoolMessage(
  scope: SchoolScope,
  viewer: TicketViewer,
  ticketId: string,
  body: string,
  attachment: StoredAttachment | null,
  now: Date,
): Promise<string> {
  // Ordered ids: messages written in the same millisecond still read in the order they were written.
  const id = orderedUuidv7(now.getTime())
  await scope.tx.execute(sql`
    INSERT INTO support_ticket_messages (id, school_id, ticket_id, author_type, author_id, author_name, body, internal,
                                         attachment_key, attachment_name, attachment_type, attachment_size, created_at)
    VALUES (${id}, ${scope.schoolId}, ${ticketId}, 'school', ${viewer.userId}, ${viewer.name}, ${body}, false,
            ${attachment?.key ?? null}, ${attachment?.name ?? null}, ${attachment?.type ?? null},
            ${attachment?.size ?? null}, ${now.toISOString()}::timestamptz)`)
  return id
}

export async function raiseTicket(
  scope: SchoolScope,
  deps: { clock: Clock; files: FileStore },
  viewer: TicketViewer,
  input: {
    category: TicketCategory
    subject: string
    body: string
    urgent: boolean
    context: TicketContext
    attachment: TicketAttachmentInput | null
  },
): Promise<TicketDto> {
  const now = deps.clock.now()
  const attachment = input.attachment
    ? await verifiedAttachment(scope, viewer.userId, input.attachment, deps.files)
    : null
  const priority: TicketPriority = input.urgent ? 'urgent' : 'normal'
  const due = ticketDueTimes(now, priority)
  const id = uuidv7(now.getTime())
  const at = now.toISOString()
  await scope.tx.execute(sql`
    INSERT INTO support_tickets (id, school_id, category, subject, status, priority, raised_by, raised_by_name,
                                 raised_by_role, context, created_at, first_response_due_at, resolve_due_at,
                                 last_message_at, last_message_by)
    VALUES (${id}, ${scope.schoolId}, ${input.category}, ${input.subject}, 'open', ${priority}, ${viewer.userId},
            ${viewer.name}, ${viewer.role}, ${JSON.stringify(input.context)}::jsonb, ${at}::timestamptz,
            ${due.firstResponseDueAt.toISOString()}::timestamptz, ${due.resolveDueAt.toISOString()}::timestamptz,
            ${at}::timestamptz, 'school')`)
  await insertSchoolMessage(scope, viewer, id, input.body, attachment, now)
  return schoolDto(scope, await ticketForViewer(scope, viewer, id))
}

/** Help → My tickets: the viewer's own, or the whole school's for a role that sees all. Newest activity first. */
export async function listSchoolTickets({ tx }: SchoolScope, viewer: TicketViewer): Promise<TicketSummaryDto[]> {
  const { rows } = await tx.execute<TicketRow>(
    sql`SELECT ${TICKET} FROM support_tickets t
         WHERE ${viewer.seesAll ? sql`true` : sql`t.raised_by = ${viewer.userId}`}
         ORDER BY t.last_message_at DESC, t.id DESC LIMIT 200`,
  )
  return rows.map((r) => toSummary(r, 'school'))
}

export async function schoolTicket(scope: SchoolScope, viewer: TicketViewer, id: string): Promise<TicketDto> {
  return schoolDto(scope, await ticketForViewer(scope, viewer, id))
}

/**
 * The school replies. A closed ticket takes no reply. Replying to a ticket that was resolved, or that was waiting for
 * the school, puts it back with the platform team: in progress, or open if nobody there had answered yet.
 */
export async function schoolReply(
  scope: SchoolScope,
  deps: { clock: Clock; files: FileStore },
  viewer: TicketViewer,
  id: string,
  input: { body: string; attachment: TicketAttachmentInput | null },
): Promise<TicketDto> {
  const now = deps.clock.now()
  const row = await ticketForViewer(scope, viewer, id, true)
  if (row.status === 'closed') {
    throw new AppError('conflict', 'This ticket is closed. Raise a new one if the problem is back.')
  }
  const attachment = input.attachment
    ? await verifiedAttachment(scope, viewer.userId, input.attachment, deps.files)
    : null
  const status: TicketStatus =
    row.status === 'resolved' || row.status === 'waiting_school'
      ? row.first_responded_at
        ? 'in_progress'
        : 'open'
      : row.status
  await insertSchoolMessage(scope, viewer, id, input.body, attachment, now)
  await scope.tx.execute(sql`
    UPDATE support_tickets SET status = ${status}, last_message_at = ${now.toISOString()}::timestamptz,
                               last_message_by = 'school'
     WHERE id = ${id}`)
  return schoolDto(scope, await ticketForViewer(scope, viewer, id))
}

/** The school closes its ticket (the only status a school sets). Closing a closed ticket changes nothing. */
export async function closeTicket(
  scope: SchoolScope,
  clock: Clock,
  viewer: TicketViewer,
  id: string,
): Promise<{ ticket: TicketDto; changed: boolean }> {
  const row = await ticketForViewer(scope, viewer, id, true)
  if (!ticketStatusAllowed(row.status, 'closed', 'school'))
    return { ticket: await schoolDto(scope, row), changed: false }
  await scope.tx.execute(
    sql`UPDATE support_tickets SET status = 'closed', closed_at = ${clock.now().toISOString()}::timestamptz
         WHERE id = ${id}`,
  )
  return { ticket: await schoolDto(scope, await ticketForViewer(scope, viewer, id)), changed: true }
}

async function attachmentLink(
  files: FileStore,
  schoolId: string,
  m: Pick<MessageRow, 'attachment_key' | 'attachment_name' | 'attachment_type'> | undefined,
): Promise<{ url: string; expiresAt: string }> {
  // The key was built by this server from the school and the uploader; refuse anything not under that school.
  if (!m?.attachment_key || !m.attachment_name || !m.attachment_key.startsWith(`schools/${schoolId}/support/`)) {
    throw new AppError('not_found', 'This message has no attachment.')
  }
  const link = await files.presignGet({
    key: m.attachment_key,
    fileName: m.attachment_name,
    contentType: m.attachment_type,
    expiresInSeconds: DOWNLOAD_LINK_SECONDS,
  })
  return { url: link.url, expiresAt: link.expiresAt.toISOString() }
}

/** A short-lived link to a message's file, for someone who may see the ticket. Never an internal note's. */
export async function schoolAttachmentLink(
  scope: SchoolScope,
  viewer: TicketViewer,
  ticketId: string,
  messageId: string,
  files: FileStore,
): Promise<{ url: string; expiresAt: string }> {
  await ticketForViewer(scope, viewer, ticketId)
  const { rows } = await scope.tx.execute<MessageRow>(
    sql`SELECT ${MESSAGE} FROM support_ticket_messages m
         WHERE m.id = ${messageId} AND m.ticket_id = ${ticketId} AND NOT m.internal`,
  )
  return attachmentLink(files, scope.schoolId, rows[0])
}

// ── The platform console ────────────────────────────────────────────────────────────────────────────────────────────

export interface TicketActor {
  platformUserId: string
  requestId: string
  now: Date
}

interface TeamMember {
  id: string
  name: string
  role: 'owner' | 'support'
}

async function teamMember(tx: PlatformTx, id: string): Promise<TeamMember> {
  const { rows } = await tx.execute<{ id: string; name: string; role: 'owner' | 'support' }>(
    sql`SELECT id, name, role FROM platform_users WHERE id = ${id} AND disabled_at IS NULL`,
  )
  const member = rows[0]
  if (!member) throw new AppError('unauthorized', 'Sign in to the platform console.')
  return member
}

/** The enabled team, for the assignee picker. */
export async function supportTeam(tx: PlatformTx): Promise<TeamMember[]> {
  const { rows } = await tx.execute<{ id: string; name: string; role: 'owner' | 'support' }>(
    sql`SELECT id, name, role FROM platform_users WHERE disabled_at IS NULL ORDER BY name, id`,
  )
  return rows
}

/** platform_audit: what was done to which ticket of which school. Never a message's text. */
async function auditTicket(
  tx: PlatformTx,
  actor: TicketActor,
  action: string,
  ticket: { id: string; schoolId: string },
  before: Record<string, unknown> | null,
  after: Record<string, unknown>,
): Promise<void> {
  await tx.execute(sql`
    INSERT INTO platform_audit (id, realm, actor_type, actor_id, action, entity_type, entity_id, school_id, before, after,
                                request_id)
    VALUES (gen_random_uuid(), 'platform', 'platform', ${actor.platformUserId}, ${action}, 'support_ticket',
            ${ticket.id}, ${ticket.schoolId}, ${before ? JSON.stringify(before) : null}::jsonb,
            ${JSON.stringify(after)}::jsonb, ${actor.requestId.slice(0, 128)})`)
}

const PLATFORM_FROM = sql`FROM support_tickets t
  JOIN schools s ON s.id = t.school_id
  LEFT JOIN platform_users pu ON pu.id = t.assignee_id`
const PLATFORM_TICKET = sql`${TICKET}, s.name AS school_name, s.subdomain AS school_subdomain, pu.name AS assignee_name`

export interface PlatformTicketFilter {
  status?: TicketStatus
  schoolId?: string
  assigneeId?: string
}

/** The queue: what still needs the team first (most overdue first response first), then the rest, newest first. */
export async function listPlatformTickets(
  tx: PlatformTx,
  filter: PlatformTicketFilter,
  now: Date,
): Promise<PlatformTicketSummaryDto[]> {
  const where: SQL[] = [sql`true`]
  if (filter.status) where.push(sql`t.status = ${filter.status}`)
  if (filter.schoolId) where.push(sql`t.school_id = ${filter.schoolId}`)
  if (filter.assigneeId) where.push(sql`t.assignee_id = ${filter.assigneeId}`)
  const { rows } = await tx.execute<TicketRow>(sql`
    SELECT ${PLATFORM_TICKET} ${PLATFORM_FROM}
     WHERE ${sql.join(where, sql` AND `)}
     ORDER BY (t.status IN ('resolved', 'closed')),
              CASE WHEN t.status IN ('resolved', 'closed') THEN NULL ELSE t.first_response_due_at END,
              t.last_message_at DESC, t.id DESC
     LIMIT 200`)
  return rows.map((r) => toPlatformSummary(r, now))
}

async function platformRow(tx: PlatformTx, id: string, lock = false): Promise<TicketRow> {
  const { rows } = await tx.execute<TicketRow>(
    sql`SELECT ${PLATFORM_TICKET} ${PLATFORM_FROM} WHERE t.id = ${id} ${lock ? sql`FOR UPDATE OF t` : sql``}`,
  )
  const row = rows[0]
  if (!row) throw new AppError('not_found', 'No such ticket.')
  return row
}

async function platformDto(tx: PlatformTx, row: TicketRow, now: Date): Promise<PlatformTicketDto> {
  const { rows } = await tx.execute<MessageRow>(
    sql`SELECT ${MESSAGE} FROM support_ticket_messages m WHERE m.ticket_id = ${row.id} ORDER BY m.created_at, m.id`,
  )
  return { ...toPlatformSummary(row, now), messages: rows.map(toMessage), context: contextOf(row.context) }
}

/** One ticket with its whole conversation, internal notes included, and where it was raised from. */
export async function platformTicket(tx: PlatformTx, id: string, now: Date): Promise<PlatformTicketDto> {
  return platformDto(tx, await platformRow(tx, id), now)
}

/** Whom to tell after the commit, and about what. */
export interface TicketNotice {
  schoolId: string
  ticket: { id: string; number: string; raisedBy: string; raisedByRole: string }
  event: { kind: 'reply'; messageId: string } | { kind: 'resolved'; at: Date }
}

const noticeRef = (row: TicketRow): TicketNotice['ticket'] => ({
  id: row.id,
  number: ticketNumber(Number(row.ticket_no)),
  raisedBy: row.raised_by,
  raisedByRole: row.raised_by_role,
})

/** Moves a ticket to a status the platform may set: resolved and closed get their times; leaving closed clears its. */
async function setStatus(tx: PlatformTx, row: TicketRow, to: TicketStatus, now: Date): Promise<void> {
  if (!ticketStatusAllowed(row.status, to, 'platform')) {
    throw new AppError(
      'conflict',
      `A ticket that is ${row.status.replace('_', ' ')} can't be moved to ${to.replace('_', ' ')}.`,
      {
        details: { from: row.status, to },
      },
    )
  }
  const at = now.toISOString()
  await tx.execute(sql`
    UPDATE support_tickets
       SET status = ${to},
           resolved_at = CASE WHEN ${to} = 'resolved' THEN ${at}::timestamptz
                              WHEN ${to} IN ('in_progress', 'waiting_school') THEN NULL
                              ELSE resolved_at END,
           closed_at = CASE WHEN ${to} = 'closed' THEN ${at}::timestamptz ELSE NULL END
     WHERE id = ${row.id}`)
}

/**
 * The team writes on a ticket. A public reply is what the school reads: it records the first response once, and an
 * open ticket becomes in progress (or the status given). An internal note is for the team alone: nothing the school
 * can see changes, and nobody is told.
 */
export async function platformReply(
  tx: PlatformTx,
  actor: TicketActor,
  id: string,
  input: { body: string; internal: boolean; status?: TicketStatus },
): Promise<{ ticket: PlatformTicketDto; notices: TicketNotice[] }> {
  const member = await teamMember(tx, actor.platformUserId)
  const row = await platformRow(tx, id, true)
  // A closed ticket takes no answer the school could not reply to: reopen it with the reply (a status), or add a note.
  if (!input.internal && row.status === 'closed' && (!input.status || input.status === 'closed')) {
    throw new AppError(
      'conflict',
      'This ticket is closed. Reopen it with your reply (set a status), or add an internal note.',
    )
  }
  const at = actor.now.toISOString()
  const messageId = orderedUuidv7(actor.now.getTime())
  await tx.execute(sql`
    INSERT INTO support_ticket_messages (id, school_id, ticket_id, author_type, author_id, author_name, body, internal,
                                         created_at)
    VALUES (${messageId}, ${row.school_id}, ${id}, 'platform', ${member.id}, ${member.name}, ${input.body},
            ${input.internal}, ${at}::timestamptz)`)
  const notices: TicketNotice[] = []
  const wanted = input.status && input.status !== row.status ? input.status : undefined
  let status = row.status
  if (!input.internal) {
    await tx.execute(sql`
      UPDATE support_tickets SET first_responded_at = coalesce(first_responded_at, ${at}::timestamptz),
                                 last_message_at = ${at}::timestamptz, last_message_by = 'platform'
       WHERE id = ${id}`)
    notices.push({ schoolId: row.school_id, ticket: noticeRef(row), event: { kind: 'reply', messageId } })
  }
  const to = wanted ?? (!input.internal && row.status === 'open' ? 'in_progress' : undefined)
  if (to) {
    await setStatus(tx, row, to, actor.now)
    status = to
    // With a public reply the reply's notice says it all; a status set beside an internal note is told on its own.
    if (to === 'resolved' && input.internal) {
      notices.push({ schoolId: row.school_id, ticket: noticeRef(row), event: { kind: 'resolved', at: actor.now } })
    }
  }
  await auditTicket(
    tx,
    actor,
    input.internal ? 'support_ticket.note_added' : 'support_ticket.replied',
    { id, schoolId: row.school_id },
    { status: row.status },
    { number: ticketNumber(Number(row.ticket_no)), status, internal: input.internal },
  )
  return { ticket: await platformDto(tx, await platformRow(tx, id), actor.now), notices }
}

/** Status, priority and assignee. Only what changed is written and audited; an unchanged request changes nothing. */
export async function updatePlatformTicket(
  tx: PlatformTx,
  actor: TicketActor,
  id: string,
  input: { status?: TicketStatus; priority?: TicketPriority; assigneeId?: string | null },
): Promise<{ ticket: PlatformTicketDto; notices: TicketNotice[] }> {
  await teamMember(tx, actor.platformUserId)
  const row = await platformRow(tx, id, true)
  const before: Record<string, unknown> = {}
  const after: Record<string, unknown> = {}
  const notices: TicketNotice[] = []
  if (input.assigneeId !== undefined && input.assigneeId !== row.assignee_id) {
    if (input.assigneeId !== null) {
      const { rows } = await tx.execute(
        sql`SELECT 1 FROM platform_users WHERE id = ${input.assigneeId} AND disabled_at IS NULL`,
      )
      if (!rows.length) throw new AppError('bad_request', 'Assign the ticket to someone on the team.')
    }
    await tx.execute(sql`UPDATE support_tickets SET assignee_id = ${input.assigneeId} WHERE id = ${id}`)
    before.assigneeId = row.assignee_id
    after.assigneeId = input.assigneeId
  }
  if (input.priority && input.priority !== row.priority) {
    await tx.execute(sql`UPDATE support_tickets SET priority = ${input.priority} WHERE id = ${id}`)
    before.priority = row.priority
    after.priority = input.priority
  }
  if (input.status && input.status !== row.status) {
    await setStatus(tx, row, input.status, actor.now)
    before.status = row.status
    after.status = input.status
    if (input.status === 'resolved') {
      notices.push({ schoolId: row.school_id, ticket: noticeRef(row), event: { kind: 'resolved', at: actor.now } })
    }
  }
  if (Object.keys(after).length) {
    await auditTicket(tx, actor, 'support_ticket.updated', { id, schoolId: row.school_id }, before, {
      number: ticketNumber(Number(row.ticket_no)),
      ...after,
    })
  }
  return { ticket: await platformDto(tx, await platformRow(tx, id), actor.now), notices }
}

/** A short-lived link to a message's file for the team; each one opened is in platform_audit. */
export async function platformAttachmentLink(
  tx: PlatformTx,
  actor: TicketActor,
  ticketId: string,
  messageId: string,
  files: FileStore,
): Promise<{ url: string; expiresAt: string }> {
  await teamMember(tx, actor.platformUserId)
  const row = await platformRow(tx, ticketId)
  const { rows } = await tx.execute<MessageRow>(
    sql`SELECT ${MESSAGE} FROM support_ticket_messages m WHERE m.id = ${messageId} AND m.ticket_id = ${ticketId}`,
  )
  const link = await attachmentLink(files, row.school_id, rows[0])
  await auditTicket(tx, actor, 'support_ticket.attachment_opened', { id: ticketId, schoolId: row.school_id }, null, {
    number: ticketNumber(Number(row.ticket_no)),
    messageId,
    fileName: rows[0]!.attachment_name,
  })
  return link
}
