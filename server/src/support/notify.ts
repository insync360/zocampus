// Bell items, pushes and emails for support access and tickets (Prompt 33). The bell item is written in the caller's
// school transaction; its push goes through the existing staff-notice queue (src/hr/notify.ts) and an email, where
// there is one, through the message gateway after the commit: the school's channels, test mode and log apply.
//
// What they carry: who is asking (a platform team member's name) or a ticket's number. Never the reason for an
// access, never a ticket's text.
import { sql } from 'drizzle-orm'
import type { NotificationKey } from '@shared/notifications'
import { supportAccessLink, ticketLink } from '@shared/support'
import { memberContact, schoolLeaders, type LeaderAccount } from '../auth/support-accounts'
import type { PlatformTx, SchoolScope } from '../db/school-scope'
import { queueStaffPush } from '../hr/notify'
import type { SchoolEnqueue } from '../jobs/enqueue'
import type { Clock } from '../lib/clock'
import { AppError } from '../lib/errors'
import { uuidv7 } from '../lib/uuid'
import type { OutboundMessage } from '../messaging'

interface Notice {
  userId: string
  key: NotificationKey
  vars: Record<string, string>
  params: Record<string, string>
  link: string
  /** One per person per event: a replayed write adds nothing. */
  dedupe: string
}

/** Writes the bell items (module 'rep': neutral, never switched off); returns the ids of those actually added. */
async function writeNotices(scope: SchoolScope, clock: Clock, notices: readonly Notice[]): Promise<string[]> {
  if (!notices.length) return []
  const now = clock.now()
  const values = notices.map(
    (n) => sql`(${uuidv7(now.getTime())}::uuid, ${scope.schoolId}::uuid, ${n.userId}::uuid, ${n.key},
                ${JSON.stringify(n.vars)}::jsonb, ${JSON.stringify(n.params)}::jsonb, ${n.link}, 'rep', 'en',
                ${n.dedupe}, ${now.toISOString()}::timestamptz)`,
  )
  const { rows } = await scope.tx.execute<{ id: string }>(sql`
    INSERT INTO notifications (id, school_id, user_id, title_key, title_vars, params, link, module, language, dedupe_key,
                               created_at)
    VALUES ${sql.join(values, sql`, `)}
    ON CONFLICT (school_id, user_id, dedupe_key) WHERE dedupe_key IS NOT NULL DO NOTHING
    RETURNING id`)
  return rows.map((r) => r.id)
}

export interface SupportNotice {
  /** Bell items written. */
  notificationIds: string[]
  queued: 'queued' | 'inline' | 'none'
  /** Emails to hand to the gateway after the commit. */
  emails: OutboundMessage[]
}

const NOTHING: SupportNotice = { notificationIds: [], queued: 'none', emails: [] }

async function schoolName({ tx }: SchoolScope): Promise<string> {
  const { rows } = await tx.execute<{ name: string }>(sql`SELECT name FROM schools`)
  return rows[0]?.name ?? 'School OS'
}

function emailTo(
  people: readonly { email: string | null }[],
  message: Pick<OutboundMessage, 'purpose' | 'title' | 'text' | 'schoolName'>,
): OutboundMessage[] {
  return people.flatMap((p) =>
    p.email ? [{ channel: 'email' as const, to: p.email, recipient: { email: p.email }, ...message }] : [],
  )
}

export interface SupportAccessNotice {
  /** Bell items written (committed with the grant). */
  notificationIds: string[]
  /** Emails to hand to the gateway after the commit (break-glass only). */
  emails: OutboundMessage[]
}

/**
 * A team member asked to view the school: its admins are told (bell and push). With `breakGlass`, access was opened
 * without consent: the admins and the principal are told, by email too.
 *
 * Written by the platform, in the SAME transaction as the grant: a request or an access can't exist with nobody told,
 * and it works at a suspended school (where the school's own connection writes nothing). If there is nobody to tell
 * (no enabled admin, nor principal for a break-glass), it throws and the grant is never made.
 */
export async function noticeSupportAccess(
  tx: PlatformTx,
  now: Date,
  grant: { id: string; schoolId: string; schoolName: string; requestedByName: string; minutes: number },
  breakGlass: boolean,
): Promise<SupportAccessNotice> {
  const leaders: LeaderAccount[] = await schoolLeaders({ tx, schoolId: grant.schoolId }, breakGlass)
  if (!leaders.length) {
    throw new AppError(
      'conflict',
      breakGlass
        ? 'This school has no admin or principal account to tell, so access can’t be opened without consent.'
        : 'This school has no admin account to answer the request. Invite its admin first.',
      { details: { reason: 'nobody_to_tell' } },
    )
  }
  const key: NotificationKey = breakGlass ? 'notice.supportBreakGlass' : 'notice.supportRequest'
  const dedupe = `support:${grant.id}:${breakGlass ? 'break_glass' : 'requested'}`
  const values = leaders.map(
    (l) => sql`(${uuidv7(now.getTime())}::uuid, ${grant.schoolId}::uuid, ${l.userId}::uuid, ${key},
                ${JSON.stringify({ name: grant.requestedByName })}::jsonb, ${JSON.stringify({ grantId: grant.id })}::jsonb,
                ${supportAccessLink(l.role)}, 'rep', 'en', ${dedupe}, ${now.toISOString()}::timestamptz)`,
  )
  const { rows } = await tx.execute<{ id: string }>(sql`
    INSERT INTO notifications (id, school_id, user_id, title_key, title_vars, params, link, module, language, dedupe_key,
                               created_at)
    VALUES ${sql.join(values, sql`, `)}
    RETURNING id`)
  if (rows.length !== leaders.length) throw new Error('support access: the school could not be told')
  const notificationIds = rows.map((r) => r.id)
  if (!breakGlass) return { notificationIds, emails: [] }
  const emails = emailTo(leaders, {
    purpose: 'support_access',
    schoolName: grant.schoolName,
    title: `${grant.schoolName}: School OS support opened read-only access`,
    text:
      `${grant.requestedByName} from School OS support has opened read-only access to ${grant.schoolName} for up to ` +
      `${grant.minutes} minutes, without waiting for approval. ` +
      'Nothing can be changed during this access, and everything that is viewed is recorded in your audit log. ' +
      'You can see the reason and end the access at any moment in Settings → Support access.',
  })
  return { notificationIds, emails }
}

/** The platform team answered a ticket, or marked it resolved: its raiser is told (bell, push and email). */
export async function noticeTicket(
  scope: SchoolScope,
  deps: { clock: Clock; enqueue: SchoolEnqueue },
  ticket: { id: string; number: string; raisedBy: string; raisedByRole: string },
  event: { kind: 'reply'; messageId: string } | { kind: 'resolved'; at: Date },
): Promise<SupportNotice> {
  const raiser = await memberContact(scope, ticket.raisedBy)
  if (!raiser) return NOTHING
  const reply = event.kind === 'reply'
  const notificationIds = await writeNotices(scope, deps.clock, [
    {
      userId: raiser.userId,
      key: reply ? 'notice.ticketReply' : 'notice.ticketResolved',
      vars: { number: ticket.number },
      params: { ticketId: ticket.id },
      link: ticketLink(ticket.raisedByRole, ticket.id),
      dedupe: reply
        ? `ticket:${ticket.id}:reply:${event.messageId}`
        : `ticket:${ticket.id}:resolved:${event.at.getTime()}`,
    },
  ])
  const queued = await queueStaffPush(scope, deps.enqueue, notificationIds)
  const name = await schoolName(scope)
  const emails = emailTo([raiser], {
    purpose: 'support_ticket',
    schoolName: name,
    title: reply
      ? `School OS support replied to ticket ${ticket.number}`
      : `Ticket ${ticket.number} was marked resolved`,
    text: reply
      ? `School OS support has replied to your ticket ${ticket.number}. Open Help in School OS to read the reply and answer.`
      : `School OS support marked your ticket ${ticket.number} as resolved. If it isn't, reply to it from Help in School OS and it opens again.`,
  })
  return { notificationIds, queued, emails }
}
