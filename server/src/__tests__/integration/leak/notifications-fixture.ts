// Rows in the notification tables (migration 0014: push_subscriptions, notifications; 0041: push_devices) for a leak-suite school. The API
// writes them as app_user inside withSchool; the fixture writes them as the superuser, like ground truth, since the
// leak checks only need rows for both schools to try to reach. A device needs a live session (its foreign key).
import { randomBytes } from 'node:crypto'
import type pg from 'pg'
import { uuidv7 } from '../../../lib/uuid'

const b64url = (bytes: number) => randomBytes(bytes).toString('base64url')

export async function loadNotificationsFixture(admin: pg.Pool, schoolId: string, userId: string): Promise<void> {
  const sessionId = uuidv7()
  await admin.query(
    `INSERT INTO sessions (id, token_hash, user_id, school_id, method, active_role, state, device, idle_seconds,
                           created_at, last_seen_at, idle_expires_at, expires_at)
     VALUES ($1, $2, $3, $4, 'otp', 'parent', 'active', 'phone', 3600, now(), now(), now() + interval '1 hour',
             now() + interval '1 day')`,
    [sessionId, randomBytes(32), userId, schoolId],
  )
  await admin.query(
    `INSERT INTO push_subscriptions (id, school_id, user_id, session_id, endpoint, p256dh, auth, created_at, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, now(), now())`,
    [
      uuidv7(),
      schoolId,
      userId,
      sessionId,
      `https://fcm.googleapis.com/fcm/send/${b64url(24)}`,
      b64url(65),
      b64url(16),
    ],
  )
  await admin.query(
    `INSERT INTO push_devices (id, school_id, user_id, session_id, fcm_token, platform, variant, created_at, updated_at)
     VALUES ($1, $2, $3, $4, $5, 'android', 'staging', now(), now())`,
    [uuidv7(), schoolId, userId, sessionId, `fcm:${b64url(60)}`],
  )
  await admin.query(
    `INSERT INTO notifications (id, school_id, user_id, title_key, title_vars, params, link, module, language,
                                dedupe_key, created_at)
     VALUES ($1, $2, $3, 'notice.absent', '{"name": "Leak", "date": "2026-09-10"}', '{}', '/parent/attendance', 'att',
             'en', $4, now())`,
    [uuidv7(), schoolId, userId, `absent:2026-09-10:${uuidv7()}`],
  )
}
