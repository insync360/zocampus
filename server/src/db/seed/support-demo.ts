// Local demo data for Prompt 33 (support access, tickets, status). Development only: never on RDS, never through a
// tunnel (the caller checks, like the usage demo).
//
//   - A platform SUPPORT user next to the owner, so the console can be tried in the role that asks schools for access.
//     Its sign-in comes from .env: DEMO_SUPPORT_EMAIL, DEMO_SUPPORT_PASSWORD, DEMO_SUPPORT_TOTP_SECRET. A missing
//     password or authenticator secret is generated and WRITTEN INTO the git-ignored .env (never printed), so it
//     stays the same across seeds (ensureEnvValues).
//   - Two tickets raised by the demo school's admin: one waiting for an answer, one answered and resolved (with an
//     internal note the school never sees).
//   - One planned maintenance window, for every school, completed last week: the status page's history.
//
// Fixed ids, so a re-seed adds nothing twice. No support access request is seeded: asking, granting and revoking are
// the things to try by hand.
import { randomBytes } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { sql } from 'drizzle-orm'
import { ticketDueTimes } from '@shared/support'
import type { Database } from '../pool'
import { withPlatform, withSchool, type PlatformDatabase } from '../school-scope'
import { seedId } from './ids'

/**
 * `text` with each NAME=value set: an existing empty `NAME=` line is filled in, a missing name is appended under one
 * comment, and a name that already has a value is left exactly as it is. Pure, for the test.
 */
export function mergeEnvValues(text: string, values: Readonly<Record<string, string>>, comment: string): string {
  const lines = text.split('\n')
  const missing: string[] = []
  for (const [name, value] of Object.entries(values)) {
    const at = lines.findIndex((line) => line.startsWith(`${name}=`))
    if (at < 0) missing.push(`${name}=${value}`)
    else if (lines[at]!.slice(name.length + 1).trim() === '') lines[at] = `${name}=${value}`
  }
  if (!missing.length) return lines.join('\n')
  const body = lines.join('\n').replace(/\n*$/, '\n')
  return `${body}\n# ${comment}\n${missing.join('\n')}\n`
}

/** Writes generated local sign-in values into the git-ignored .env. Returns the names written. Never logs a value. */
export function ensureEnvValues(path: string, values: Readonly<Record<string, string>>, comment: string): string[] {
  if (!existsSync(path)) return []
  const before = readFileSync(path, 'utf8')
  const after = mergeEnvValues(before, values, comment)
  if (after === before) return []
  writeFileSync(path, after)
  return Object.keys(values).filter((name) => !new RegExp(`^${name}=\\S`, 'm').test(before))
}

/** A local-only password: 24 URL-safe characters. */
export function newLocalPassword(): string {
  return randomBytes(18).toString('base64url')
}

const HOUR = 3_600_000
const DAY = 24 * HOUR

export async function seedSupportDemo(
  app: Database,
  platform: PlatformDatabase,
  input: { now: Date; demoSchoolId: string; ownerId: string; supportUserId: string; supportName: string },
): Promise<Record<string, number | string>> {
  const { now, demoSchoolId, ownerId, supportUserId, supportName } = input
  // The demo school's admin (Ramesh, when the demo sign-ins were seeded): the person who raised the tickets.
  const admin = await withSchool(app, demoSchoolId, async ({ tx }) => {
    const { rows } = await tx.execute<{ id: string; name: string }>(sql`
      SELECT u.id, u.name FROM user_roles ur JOIN users u ON u.id = ur.user_id
       WHERE ur.role = 'admin' AND u.disabled_at IS NULL ORDER BY u.created_at, u.id LIMIT 1`)
    return rows[0]
  })
  let tickets = 0
  if (admin) {
    const open = { id: seedId('aarambh', 'support-ticket-open'), at: new Date(now.getTime() - 3 * HOUR) }
    const done = { id: seedId('aarambh', 'support-ticket-resolved'), at: new Date(now.getTime() - 6 * DAY) }
    const replied = new Date(done.at.getTime() + 2 * HOUR)
    const resolved = new Date(done.at.getTime() + 5 * HOUR)
    const context = JSON.stringify({ page: '/admin/fees', userAgent: 'Seed', viewport: '1440x900', language: 'en' })
    tickets = await withSchool(app, demoSchoolId, async ({ tx, schoolId }) => {
      let made = 0
      for (const t of [
        {
          ...open,
          category: 'fees',
          subject: 'Receipt shows last term’s instalment name',
          body: 'A receipt printed today for a Term 2 payment still says "Term 1" in the particulars. The amount is right. Can you check before tomorrow’s counter opens?',
          priority: 'normal' as const,
        },
        {
          ...done,
          category: 'sign_in',
          subject: 'A teacher did not get her invite link',
          body: 'We invited a new teacher by phone on Monday and she says no message arrived. Her number is right in the staff record.',
          priority: 'normal' as const,
        },
      ]) {
        const due = ticketDueTimes(t.at, t.priority)
        const { rowCount } = await tx.execute(sql`
          INSERT INTO support_tickets (id, school_id, category, subject, status, priority, raised_by, raised_by_name,
                                       raised_by_role, context, created_at, first_response_due_at, resolve_due_at,
                                       last_message_at, last_message_by)
          VALUES (${t.id}, ${schoolId}, ${t.category}, ${t.subject}, 'open', ${t.priority}, ${admin.id}, ${admin.name},
                  'admin', ${context}::jsonb, ${t.at.toISOString()}::timestamptz,
                  ${due.firstResponseDueAt.toISOString()}::timestamptz, ${due.resolveDueAt.toISOString()}::timestamptz,
                  ${t.at.toISOString()}::timestamptz, 'school')
          ON CONFLICT (id) DO NOTHING`)
        if (!rowCount) continue
        made += 1
        await tx.execute(sql`
          INSERT INTO support_ticket_messages (id, school_id, ticket_id, author_type, author_id, author_name, body,
                                               created_at)
          VALUES (${seedId('aarambh', `${t.id}-m1`)}, ${schoolId}, ${t.id}, 'school', ${admin.id}, ${admin.name},
                  ${t.body}, ${t.at.toISOString()}::timestamptz)`)
      }
      return made
    })
    // The platform's side of the resolved ticket: an internal note, an answer, then resolved. Only when it was just made.
    await withPlatform(platform, async (tx) => {
      const { rows } = await tx.execute<{ n: number }>(
        sql`SELECT count(*)::int AS n FROM support_ticket_messages WHERE ticket_id = ${done.id} AND author_type = 'platform'`,
      )
      const { rows: exists } = await tx.execute(sql`SELECT 1 FROM support_tickets WHERE id = ${done.id}`)
      if (rows[0]!.n > 0 || !exists.length) return
      await tx.execute(sql`
        INSERT INTO support_ticket_messages (id, school_id, ticket_id, author_type, author_id, author_name, body,
                                             internal, created_at)
        VALUES (${seedId('aarambh', `${done.id}-n1`)}, ${demoSchoolId}, ${done.id}, 'platform', ${supportUserId},
                ${supportName}, 'Message log shows the invite suppressed: the school was still in test mode that day.',
                true, ${new Date(replied.getTime() - 10 * 60_000).toISOString()}::timestamptz),
               (${seedId('aarambh', `${done.id}-m2`)}, ${demoSchoolId}, ${done.id}, 'platform', ${supportUserId},
                ${supportName},
                'The invite was held back because the school was in test mode on Monday, so only whitelisted numbers received messages. Please send the invite again from Staff → her profile: it will go out now.',
                false, ${replied.toISOString()}::timestamptz)`)
      await tx.execute(sql`
        UPDATE support_tickets
           SET status = 'resolved', assignee_id = ${supportUserId}, first_responded_at = ${replied.toISOString()}::timestamptz,
               resolved_at = ${resolved.toISOString()}::timestamptz, last_message_at = ${replied.toISOString()}::timestamptz,
               last_message_by = 'platform'
         WHERE id = ${done.id}`)
    })
  }

  // Planned maintenance, for every school, done six nights ago (11 PM to 1 AM in India).
  const noticeId = seedId('platform', 'notice-maintenance-past')
  const night = new Date(now.getTime() - 6 * DAY)
  night.setUTCHours(17, 30, 0, 0) // 11:00 PM IST
  const starts = night
  const ends = new Date(starts.getTime() + 2 * HOUR)
  const notices = await withPlatform(platform, async (tx) => {
    const { rowCount } = await tx.execute(sql`
      INSERT INTO platform_notices (id, kind, title, status, audience, starts_at, ends_at, created_by, created_at)
      VALUES (${noticeId}, 'maintenance', 'Database upgrade', 'scheduled', 'all', ${starts.toISOString()}::timestamptz,
              ${ends.toISOString()}::timestamptz, ${ownerId}, ${new Date(starts.getTime() - 3 * DAY).toISOString()}::timestamptz)
      ON CONFLICT (id) DO NOTHING`)
    if (!rowCount) return 0
    const update = (key: string, status: string, body: string, at: Date) =>
      tx.execute(sql`
        INSERT INTO platform_notice_updates (id, notice_id, status, body, created_by, created_at)
        VALUES (${seedId('platform', key)}, ${noticeId}, ${status}, ${body}, ${ownerId}, ${at.toISOString()}::timestamptz)`)
    await update(
      'notice-maintenance-past-1',
      'scheduled',
      'We are upgrading the database. School OS may be unavailable for a few minutes during this window.',
      new Date(starts.getTime() - 3 * DAY),
    )
    await update('notice-maintenance-past-2', 'in_progress', 'The upgrade has started.', starts)
    await update(
      'notice-maintenance-past-3',
      'completed',
      'The upgrade is complete and everything is working normally.',
      new Date(ends.getTime() - 20 * 60_000),
    )
    await tx.execute(sql`UPDATE platform_notices SET status = 'completed' WHERE id = ${noticeId}`)
    return 1
  })
  return { tickets, notices }
}
