// Rows in the support tables (migration 0031: support_grants, support_sessions, support_tickets,
// support_ticket_messages, platform_notice_schools) for a leak-suite school. Written as the superuser, like ground
// truth: the leak checks only need rows for both schools to try to reach. The guards (0031's triggers) still apply to
// the superuser, so the rows are real ones: a grant by an enabled platform user, a session for a granted grant.
import type pg from 'pg'
import { uuidv7 } from '../../../lib/uuid'

/** One enabled platform support user, shared by both schools' rows. */
export async function supportFixtureUser(admin: pg.Pool): Promise<string> {
  const { rows } = await admin.query<{ id: string }>(
    `INSERT INTO platform_users (id, email, name, role, password_hash, totp_secret)
     VALUES ($1, 'leak-support@schoolos.test', 'Leak Support', 'support', '$scrypt$leak', 'v1:leak')
     ON CONFLICT (email) DO UPDATE SET name = EXCLUDED.name RETURNING id`,
    [uuidv7()],
  )
  return rows[0]!.id
}

export interface SupportFixture {
  grantId: string
  ticketId: string
  noticeId: string
}

export async function loadSupportFixture(
  admin: pg.Pool,
  schoolId: string,
  platformUserId: string,
  schoolUserId: string,
): Promise<SupportFixture> {
  const grantId = uuidv7()
  // Asked and granted a few minutes ago, for an hour.
  await admin.query(
    `INSERT INTO support_grants (id, school_id, kind, requested_by, requested_by_name, requested_by_role, reason,
                                 requested_minutes, requested_at, request_expires_at)
     VALUES ($1, $2, 'consent', $3, 'Leak Support', 'support', 'Only this school may read this reason.', 60,
             now() - interval '5 minutes', now() + interval '23 hours')`,
    [grantId, schoolId, platformUserId],
  )
  await admin.query(
    `UPDATE support_grants SET decision = 'granted', decided_at = requested_at + interval '1 minute',
            decided_by = $2, decided_by_name = 'Leak Admin', granted_minutes = 60,
            expires_at = requested_at + interval '61 minutes'
      WHERE id = $1`,
    [grantId, schoolUserId],
  )
  await admin.query(
    `INSERT INTO support_sessions (id, school_id, grant_id, platform_user_id, code_hash, code_expires_at, created_at,
                                   expires_at)
     SELECT $1::uuid, g.school_id, g.id, g.requested_by, sha256($3::bytea), g.decided_at + interval '1 minute',
            g.decided_at, g.expires_at
       FROM support_grants g WHERE g.id = $2::uuid`,
    [uuidv7(), grantId, Buffer.from(`leak-code-${schoolId}`)],
  )
  const ticketId = uuidv7()
  await admin.query(
    `INSERT INTO support_tickets (id, school_id, category, subject, raised_by, raised_by_name, raised_by_role,
                                  created_at, first_response_due_at, resolve_due_at, last_message_at)
     VALUES ($1, $2, 'fees', 'Only this school may read this ticket.', $3, 'Leak Admin', 'admin', now(),
             now() + interval '8 hours', now() + interval '72 hours', now())`,
    [ticketId, schoolId, schoolUserId],
  )
  // A message the school can see. (Internal notes are invisible to every school by policy: support-tickets.test.ts.)
  await admin.query(
    `INSERT INTO support_ticket_messages (id, school_id, ticket_id, author_type, author_id, author_name, body, created_at)
     VALUES ($1, $2, $3, 'school', $4, 'Leak Admin', 'Only this school may read this message.', now())`,
    [uuidv7(), schoolId, ticketId, schoolUserId],
  )
  // A notice for this school alone.
  const noticeId = uuidv7()
  await admin.query(
    `INSERT INTO platform_notices (id, kind, title, status, audience, starts_at, ends_at, created_by, created_at)
     VALUES ($1, 'maintenance', $2, 'scheduled', 'schools', now() + interval '1 day', now() + interval '1 day 2 hours',
             $3, now())`,
    [noticeId, `Maintenance for ${schoolId}`, platformUserId],
  )
  await admin.query(
    `INSERT INTO platform_notice_updates (id, notice_id, status, body, created_by, created_at)
     VALUES ($1, $2, 'scheduled', 'Only the named school may read this.', $3, now())`,
    [uuidv7(), noticeId, platformUserId],
  )
  await admin.query('INSERT INTO platform_notice_schools (school_id, notice_id) VALUES ($1, $2)', [schoolId, noticeId])
  return { grantId, ticketId, noticeId }
}
