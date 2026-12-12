// The platform team invites a new school's first admin (Prompt 8; PRD PLAT-4). The same invite as a school's own
// (src/auth/invites.ts): a 32-byte token in the link's fragment (only its sha256 is stored), single use, 7 days, the
// address proven by an HMAC, accepted through POST /api/v1/auth/invites/accept. What differs is who sends it: the
// platform user (staff_invites.created_by_platform), through invite_school_admin(...) (migration 0008), which writes
// the admin's staff record and the invite as the owner, inside the platform transaction that also created the school.
//
// The link is delivered by the same OtpSender after the transaction commits (deliver()): on staging, with
// AUTH_LOG_CODES=true, it is written to the log; locally it also lands in /api/dev/outbox.
//
// "Copy link" (Dec 2026; migration 0050): the same invite with delivery 'link'. Nothing is sent: the plain link is
// returned to the platform owner, once (the route keeps no idempotency body and sends no-store), to share by hand. It
// is bound to the chosen address like any invite, and since holding it proves nothing about that address, accepting
// it onto an existing account with no password first needs a code sent to the address (invites.ts acceptInvite, the
// same rule as a school's copied link). The audit row says 'link' with the address masked, never the link or token.
//
// A SENT invite that nothing can deliver (inviteDeliverable: no real provider for the channel, and no log or outbox
// that shows the link, i.e. production today) is refused before anything is written, so the console never shows
// "Invite pending" for a link that went nowhere.
import { sql } from 'drizzle-orm'
import type { Config } from '../config'
import type { PlatformTx } from '../db/school-scope'
import type { Clock } from '../lib/clock'
import { AppError, pgCodeOf } from '../lib/errors'
import type { Logger } from '../lib/logger'
import type { MessageChannel } from '@shared/uat'
import { uuidv7 } from '../lib/uuid'
import { hashToken, newToken } from './crypto'
import type { AuthDeps } from './deps'
import { INVITE_TTL_MS, inviteAddressSubject, inviteLink } from './invites'
import { maskEmail, maskPhone, normalizeEmail, normalizePhone } from './phone'

export interface AdminInviteInput {
  schoolId: string
  platformUserId: string
  requestId: string
  name: string
  channel: 'email' | 'phone'
  email?: string
  phone?: string
  /** 'sent' (default): by SMS or email after commit. 'link': nothing is sent; the link comes back in `link`. */
  delivery?: 'sent' | 'link'
}

export interface PreparedInvite {
  staffId: string
  channel: 'email' | 'phone'
  expiresAt: string
  /** The admin's name as stored. */
  name: string
  /** The plain link, only for delivery 'link' (return it once; never log or store it). */
  link?: string
  /** Sends the link (nothing for 'link'); call it once the transaction has committed. Never throws (a failure is logged). */
  deliver: () => Promise<void>
}

/**
 * Whether a sent invite on this channel reaches anyone here: a real provider is wired for it, or the logging stub shows
 * the link (development and tests: the dev outbox; staging: AUTH_LOG_CODES). In production with neither, the stub
 * drops it ("NOT delivered"), so sending would only pretend.
 */
export function inviteDeliverable(
  deps: { config: Pick<Config, 'auth'>; messaging: { gateway: { wired(channel: MessageChannel): boolean } } },
  channel: 'email' | 'phone',
): boolean {
  return deps.messaging.gateway.wired(channel === 'phone' ? 'sms' : 'email') || deps.config.auth.logCodes
}

const invalid = (path: string, message: string) =>
  new AppError('validation_failed', message, { details: [{ path, message, code: 'custom' }] })

/** The admin's contact details, normalised; the chosen channel's address is required. */
export function adminContact(input: Pick<AdminInviteInput, 'name' | 'channel' | 'email' | 'phone'>, prefix = 'admin') {
  const name = input.name.trim()
  if (!name) throw invalid(`${prefix}.name`, 'Enter the admin’s name.')
  const email = input.email?.trim() ? normalizeEmail(input.email) : null
  if (input.email?.trim() && !email) throw invalid(`${prefix}.email`, 'Enter an email address, like office@school.in.')
  const phone = input.phone?.trim() ? normalizePhone(input.phone) : null
  if (input.phone?.trim() && !phone) throw invalid(`${prefix}.phone`, 'Enter a 10-digit mobile number.')
  if (input.channel === 'email' && !email)
    throw invalid(`${prefix}.email`, 'Enter the email address to send the invite to.')
  if (input.channel === 'phone' && !phone)
    throw invalid(`${prefix}.phone`, 'Enter the mobile number to send the invite to.')
  return { name, email, phone }
}

/**
 * Writes the admin's staff record and invite in the caller's platform transaction. The school's earlier platform
 * invites that nobody accepted are revoked, and while the first admin hasn't signed up their staff record is reused
 * (so a resend to a corrected address doesn't leave a stray record).
 */
export async function prepareAdminInvite(
  tx: PlatformTx,
  deps: { auth: AuthDeps; config: Config; clock: Clock; log: Logger },
  input: AdminInviteInput,
): Promise<PreparedInvite> {
  const contact = adminContact(input)
  const to = input.channel === 'email' ? contact.email! : contact.phone!
  const delivery = input.delivery ?? 'sent'
  const now = deps.clock.now()
  // Serialise invites per school before looking for the pending record (invite_school_admin locks the same row).
  await tx.execute(sql`SELECT 1 FROM schools WHERE id = ${input.schoolId} FOR UPDATE`)
  const { rows: pending } = await tx.execute<{ staff_id: string }>(sql`
    SELECT i.staff_id FROM staff_invites i
      JOIN staff st ON st.school_id = i.school_id AND st.id = i.staff_id
     WHERE i.school_id = ${input.schoolId} AND i.created_by_platform IS NOT NULL AND st.user_id IS NULL
     ORDER BY i.created_at DESC, i.id DESC
     LIMIT 1`)
  const staffId = pending[0]?.staff_id ?? uuidv7(now.getTime())
  const token = newToken()
  const expiresAt = new Date(now.getTime() + INVITE_TTL_MS)
  try {
    await tx.execute(sql`
      SELECT invite_school_admin(
        ${input.schoolId}::uuid, ${input.platformUserId}::uuid, ${input.requestId}, ${staffId}::uuid, ${contact.name},
        ${input.channel}, ${contact.phone}, ${contact.email}, ${uuidv7(now.getTime())}::uuid,
        ${inviteAddressSubject(deps.auth.secrets, input.channel, to).hash}, decode(${hashToken(token).toString('hex')}, 'hex'),
        ${now.toISOString()}::timestamptz, ${expiresAt.toISOString()}::timestamptz, ${delivery},
        ${input.channel === 'email' ? maskEmail(to) : maskPhone(to)}
      )`)
  } catch (error) {
    const code = pgCodeOf(error)
    if (code === 'OB002') {
      throw new AppError('conflict', 'Invites go out once the school is in Setup (not Draft, suspended or offboarded).')
    }
    if (code === 'OB003')
      throw new AppError(
        'conflict',
        'That staff record can’t take a new invite (its person may have signed up already).',
      )
    if (code === 'OB004') {
      throw new AppError('conflict', 'The school already has an admin. They invite more people from Settings → Users.')
    }
    if (code === '42501') throw new AppError('forbidden', 'Only a platform owner can invite a school’s admin.')
    if (code === '23503') throw new AppError('not_found', 'There is no such school.')
    throw error
  }
  const { rows } = await tx.execute<{ name: string; subdomain: string }>(
    sql`SELECT name, subdomain FROM schools WHERE id = ${input.schoolId}`,
  )
  const school = rows[0]!
  const link = inviteLink(deps.config.auth, deps.config.appOrigins, school.subdomain, token)
  if (delivery === 'link') {
    return {
      staffId,
      channel: input.channel,
      expiresAt: expiresAt.toISOString(),
      name: contact.name,
      link,
      deliver: async () => undefined,
    }
  }
  return {
    staffId,
    channel: input.channel,
    expiresAt: expiresAt.toISOString(),
    name: contact.name,
    deliver: async () => {
      await deps.auth.sender
        .deliver({
          channel: input.channel === 'phone' ? 'sms' : 'email',
          to,
          purpose: 'invite',
          link,
          schoolName: school.name,
          schoolIds: [input.schoolId],
        })
        .catch((error: unknown) =>
          deps.log.error(
            {
              err: error,
              recipient: input.channel === 'email' ? maskEmail(to) : maskPhone(to),
              school_id: input.schoolId,
            },
            'sending an invite failed',
          ),
        )
    },
  }
}
