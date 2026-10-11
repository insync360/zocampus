// Bell items, pushes and emails for support access and tickets (Prompt 33). The bell item is written by the platform
// in the caller's own platform transaction (with the grant, or the ticket's answer), so it exists if and only if
// what it is about does, at a suspended school too; its push and an email, where there is one, go out after the
// commit through the message gateway: the school's channels, test mode and log apply.
//
// What they carry: who is asking (a platform team member's name) or a ticket's number. Never the reason for an
// access, never a ticket's text.
import { sql } from 'drizzle-orm'
import type { NotificationKey } from '@shared/notifications'
import { supportAccessLink, ticketLink } from '@shared/support'
import { memberContact, schoolLeaders, type LeaderAccount } from '../auth/support-accounts'
import type { PlatformTx } from '../db/school-scope'
import { AppError } from '../lib/errors'
import { uuidv7 } from '../lib/uuid'
import type { OutboundMessage } from '../messaging'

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
      'The school’s admin can see the reason and end the access at any moment in Settings → Support access.',
  })
  return { notificationIds, emails }
}

/**
 * The platform team answered a ticket, or marked it resolved: its raiser is told (bell, push and email). Written by
 * the platform in the answer's own transaction, so it also reaches someone at a suspended school (who may be asking
 * why it is suspended). Nothing is written if the raiser no longer has a role at the school.
 */
export async function noticeTicket(
  tx: PlatformTx,
  now: Date,
  schoolId: string,
  ticket: { id: string; number: string; raisedBy: string; raisedByRole: string },
  event: { kind: 'reply'; messageId: string } | { kind: 'resolved'; at: Date },
): Promise<SupportAccessNotice> {
  const raiser = await memberContact({ tx, schoolId }, ticket.raisedBy)
  if (!raiser) return { notificationIds: [], emails: [] }
  const reply = event.kind === 'reply'
  const key: NotificationKey = reply ? 'notice.ticketReply' : 'notice.ticketResolved'
  const dedupe = reply
    ? `ticket:${ticket.id}:reply:${event.messageId}`
    : `ticket:${ticket.id}:resolved:${event.at.getTime()}`
  const { rows } = await tx.execute<{ id: string }>(sql`
    INSERT INTO notifications (id, school_id, user_id, title_key, title_vars, params, link, module, language, dedupe_key,
                               created_at)
    VALUES (${uuidv7(now.getTime())}::uuid, ${schoolId}::uuid, ${raiser.userId}::uuid, ${key},
            ${JSON.stringify({ number: ticket.number })}::jsonb, ${JSON.stringify({ ticketId: ticket.id })}::jsonb,
            ${ticketLink(ticket.raisedByRole, ticket.id)}, 'rep', 'en', ${dedupe}, ${now.toISOString()}::timestamptz)
    ON CONFLICT (school_id, user_id, dedupe_key) WHERE dedupe_key IS NOT NULL DO NOTHING
    RETURNING id`)
  const { rows: school } = await tx.execute<{ name: string }>(sql`SELECT name FROM schools WHERE id = ${schoolId}`)
  const name = school[0]?.name ?? 'School OS'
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
  return { notificationIds: rows.map((r) => r.id), emails }
}
