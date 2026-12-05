// School sessions (the sessions table) and how long they last. Every time is the injected clock's, never the
// database's, so tests can move time.
//
// | Who                                   | Idle (slides with use) | Absolute |
// | ------------------------------------- | ---------------------- | -------- |
// | Parent (code)                         | 180 days               | 365 days |
// | Staff who ticked "remember this device" | 30 days              | 90 days  |
// | Staff otherwise                       | 12 hours               | 12 hours |
// | Waiting for an authenticator code     | 10 minutes             | 10 min   |
// | Platform team (platform-sessions.ts)  | 2 hours                | 8 hours  |
//
// App sessions (the native app, app-sessions.ts) are rows here too, with client 'app': parents 180/365 days and staff
// 30/90 days (shared/app-auth.ts), plus a 15-minute access token and single-use refresh tokens.
//
// The cookie holds a 32-byte random token; the row holds its sha256 only. The token is replaced (rotated) on
// sign-in, on passing the authenticator step and on every role switch, so a token seen before a privilege change is
// worthless after it.
import { and, eq, isNull, sql } from 'drizzle-orm'
import type { SchoolRole, SignInMethod } from '@shared/auth'
import type { Database } from '../db/pool'
import { sessions, users } from '../db/auth-schema'
import { uuidv7 } from '../lib/uuid'
import { hashToken, newToken } from './crypto'

const HOUR = 3600
const DAY = 24 * HOUR

export interface Lifetime {
  idleSeconds: number
  absoluteSeconds: number
}

export const LIFETIMES = {
  parent: { idleSeconds: 180 * DAY, absoluteSeconds: 365 * DAY },
  staffLong: { idleSeconds: 30 * DAY, absoluteSeconds: 90 * DAY },
  staffDesktop: { idleSeconds: 12 * HOUR, absoluteSeconds: 12 * HOUR },
  mfaPending: { idleSeconds: 10 * 60, absoluteSeconds: 10 * 60 },
  platform: { idleSeconds: 2 * HOUR, absoluteSeconds: 8 * HOUR },
  platformMfaPending: { idleSeconds: 10 * 60, absoluteSeconds: 10 * 60 },
  /** Opened by a used enrolment link: long enough to install an authenticator app, no longer (it doesn't slide). */
  platformEnrolling: { idleSeconds: 30 * 60, absoluteSeconds: 30 * 60 },
} as const satisfies Record<string, Lifetime>

export type Device = 'phone' | 'desktop'

/**
 * Only the person's explicit "remember this device" lengthens a staff session; the device type (which the client
 * reports) never does.
 */
export function lifetimeFor(method: SignInMethod, remember: boolean): Lifetime {
  if (method === 'otp') return LIFETIMES.parent
  return remember ? LIFETIMES.staffLong : LIFETIMES.staffDesktop
}

/** Sliding writes at most once a minute per session, not on every request. */
const SLIDE_EVERY_MS = 60_000

export type SessionRow = typeof sessions.$inferSelect

export interface NewSession {
  userId: string
  schoolId: string
  method: SignInMethod
  activeRole: SchoolRole
  state: 'active' | 'mfa_pending'
  device: Device
  remember: boolean
  now: Date
}

const plus = (now: Date, seconds: number) => new Date(now.getTime() + seconds * 1000)

export async function createSession(db: Database, input: NewSession): Promise<{ token: string; row: SessionRow }> {
  const token = newToken()
  const life = input.state === 'mfa_pending' ? LIFETIMES.mfaPending : lifetimeFor(input.method, input.remember)
  const [row] = await db
    .insert(sessions)
    .values({
      id: uuidv7(input.now.getTime()),
      tokenHash: hashToken(token),
      userId: input.userId,
      schoolId: input.schoolId,
      method: input.method,
      activeRole: input.activeRole,
      state: input.state,
      device: input.device,
      remember: input.remember,
      idleSeconds: life.idleSeconds,
      createdAt: input.now,
      lastSeenAt: input.now,
      idleExpiresAt: plus(input.now, life.idleSeconds),
      expiresAt: plus(input.now, life.absoluteSeconds),
      mfaVerifiedAt: null,
    })
    .returning()
  return { token, row: row! }
}

/**
 * The live session for a cookie token or an app access token, or undefined (unknown, revoked, idle too long, past its
 * absolute end, an app access token past its 15 minutes, or its person disabled). The caller checks `client`: a
 * cookie must be a web session and a bearer token an app session (middleware.ts).
 */
export async function findSession(db: Database, token: string, now: Date): Promise<SessionRow | undefined> {
  const [row] = await db
    .select({ session: sessions })
    .from(sessions)
    .innerJoin(users, eq(users.id, sessions.userId))
    .where(
      and(
        eq(sessions.tokenHash, hashToken(token)),
        isNull(sessions.revokedAt),
        isNull(users.disabledAt),
        sql`${sessions.idleExpiresAt} > ${now}`,
        sql`${sessions.expiresAt} > ${now}`,
        // An app session's access token (migration 0040) lasts 15 minutes; web sessions have none.
        sql`(${sessions.accessExpiresAt} IS NULL OR ${sessions.accessExpiresAt} > ${now})`,
      ),
    )
  return row?.session
}

/**
 * Slides the idle expiry with use, never past the absolute end.
 *
 * This is the one write nearly every signed-in request makes (at most once a minute per session), so on a school
 * morning it is most of the database's work: in the Prompt 37 load test these UPDATEs were the bulk of the active
 * queries, each waiting for its own WAL flush. Its transaction therefore commits without waiting for the flush
 * (synchronous_commit off, for this transaction only). A crash can lose the last fraction of a second of touches; the
 * cost is a session's idle expiry sliding a minute less. Revocation, sign-in and every other write still wait for
 * their flush as usual.
 */
export async function touchSession(db: Database, row: SessionRow, now: Date): Promise<SessionRow> {
  if (now.getTime() - row.lastSeenAt.getTime() < SLIDE_EVERY_MS) return row
  const idle = new Date(Math.min(now.getTime() + row.idleSeconds * 1000, row.expiresAt.getTime()))
  await db.transaction(async (tx) => {
    await tx.execute(sql`SELECT set_config('synchronous_commit', 'off', true)`)
    await tx
      .update(sessions)
      .set({ lastSeenAt: now, idleExpiresAt: idle })
      .where(and(eq(sessions.id, row.id), isNull(sessions.revokedAt)))
  })
  return { ...row, lastSeenAt: now, idleExpiresAt: idle }
}

/**
 * Replaces the session's token (and applies `patch`). Used on a role switch and when the authenticator step passes,
 * which also starts the full lifetime.
 */
export async function rotateSession(
  db: Database,
  row: SessionRow,
  now: Date,
  patch: { activeRole?: SchoolRole; activate?: boolean } = {},
): Promise<{ token: string; row: SessionRow }> {
  const token = newToken()
  const set: Partial<SessionRow> = { tokenHash: hashToken(token), lastSeenAt: now }
  if (patch.activeRole) set.activeRole = patch.activeRole
  if (patch.activate) {
    const life = lifetimeFor(row.method, row.remember)
    Object.assign(set, {
      state: 'active',
      mfaVerifiedAt: now,
      idleSeconds: life.idleSeconds,
      idleExpiresAt: plus(now, life.idleSeconds),
      expiresAt: plus(now, life.absoluteSeconds),
    })
  }
  const [updated] = await db
    .update(sessions)
    .set(set)
    .where(and(eq(sessions.id, row.id), isNull(sessions.revokedAt)))
    .returning()
  if (!updated) throw new Error('session to rotate is gone')
  return { token, row: updated }
}

export async function revokeSession(db: Database, id: string, now: Date): Promise<void> {
  await db
    .update(sessions)
    .set({ revokedAt: now })
    .where(and(eq(sessions.id, id), isNull(sessions.revokedAt)))
}

/** Ends every session of a person (a password reset). */
export async function revokeUserSessions(db: Database, userId: string, now: Date): Promise<number> {
  const result = await db
    .update(sessions)
    .set({ revokedAt: now })
    .where(and(eq(sessions.userId, userId), isNull(sessions.revokedAt)))
  return result.rowCount ?? 0
}
