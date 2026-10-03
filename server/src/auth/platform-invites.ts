// The platform team invites a new school's first admin (Prompt 8; PRD PLAT-4). The same invite as a school's own
// (src/auth/invites.ts): a 32-byte token in the link's fragment (only its sha256 is stored), single use, 7 days, the
// address proven by an HMAC, accepted through POST /api/v1/auth/invites/accept. What differs is who sends it: the
// platform user (staff_invites.created_by_platform), through invite_school_admin(...) (migration 0008), which writes
// the admin's staff record and the invite as the owner, inside the platform transaction that also created the school.
//
// The link is delivered by the same OtpSender after the transaction commits (deliver()): on staging, with
// AUTH_LOG_CODES=true, it is written to the log; locally it also lands in /api/dev/outbox.
import { sql } from 'drizzle-orm'
import type { Config } from '../config'
import type { PlatformTx } from '../db/school-scope'
import type { Clock } from '../lib/clock'
import { AppError, pgCodeOf } from '../lib/errors'
import type { Logger } from '../lib/logger'
import { uuidv7 } from '../lib/uuid'
import { hashToken, newToken } from './crypto'
import type { AuthDeps } from './deps'
import { INVITE_TTL_MS, inviteAddressSubject, inviteLink } from './invites'
import { maskPhone, normalizeEmail, normalizePhone } from './phone'

export interface AdminInviteInput {
  schoolId: string
  platformUserId: string
  requestId: string
  name: string
  channel: 'email' | 'phone'
  email?: string
  phone?: string
}

export interface PreparedInvite {
  staffId: string
  channel: 'email' | 'phone'
  expiresAt: string
  /** Sends the link; call it once the transaction has committed. Never throws (a failure is logged). */
  deliver: () => Promise<void>
}

/** a***@school.in: enough to tell addresses apart in a log, not to read one. */
function maskEmail(email: string): string {
  const [local = '', domain = ''] = email.split('@')
  return `${local.slice(0, 1)}***@${domain}`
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
        ${now.toISOString()}::timestamptz, ${expiresAt.toISOString()}::timestamptz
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
  return {
    staffId,
    channel: input.channel,
    expiresAt: expiresAt.toISOString(),
    deliver: () =>
      deps.auth.sender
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
        ),
  }
}
