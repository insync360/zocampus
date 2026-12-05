// App sessions (native app, Phase 0): rows of `sessions` with client 'app' (migration 0040).
//
// - The access token goes in `Authorization: Bearer` on the API host only (middleware.ts). Its sha256 is the row's
//   token_hash, and it works until access_expires_at (15 minutes) or until the next refresh replaces it.
// - The refresh token's sha256 is a row of app_refresh_tokens. Each is single use: a refresh marks it used, adds the
//   next one and replaces the access token, in one transaction that holds the refresh row locked (SELECT ... FOR
//   UPDATE), so two refreshes with the same token are serialised. The second sees it used.
// - Presenting a used refresh token revokes the session: either the app has a bug or the token was copied. The app
//   serialises its refreshes, so it never does this on its own.
// - Lifetimes come from shared/app-auth.ts (parents 180/365 days, staff 30/90). A refresh slides the idle expiry,
//   never past the absolute end. Every time is the injected clock's.
import { and, eq, isNull, sql } from 'drizzle-orm'
import { APP_ACCESS_TTL_SECONDS, appLifetimeFor, type AppRole } from '@shared/app-auth'
import type { SignInMethod } from '@shared/auth'
import { appRefreshTokens, sessions, users } from '../db/auth-schema'
import type { Database } from '../db/pool'
import { uuidv7 } from '../lib/uuid'
import { hashToken, newToken } from './crypto'
import { revokeSession, type SessionRow } from './sessions'

export interface IssueAppSession {
  userId: string
  schoolId: string
  method: SignInMethod
  activeRole: AppRole
  deviceId: string
  now: Date
}

export interface AppSessionTokens {
  accessToken: string
  refreshToken: string
  accessExpiresAt: Date
}

export type RefreshError = 'refresh_invalid' | 'refresh_reused'

const plus = (now: Date, seconds: number) => new Date(now.getTime() + seconds * 1000)

/** The access token's end: 15 minutes, never past the session's absolute end. */
const accessEnd = (now: Date, expiresAt: Date) =>
  new Date(Math.min(now.getTime() + APP_ACCESS_TTL_SECONDS * 1000, expiresAt.getTime()))

/**
 * Starts an app session with its first access and refresh tokens. Signing in again at the same school on the same
 * device ends that device's earlier app session there (a reinstall or a second sign-in leaves nothing behind).
 */
export async function issueAppSession(
  db: Database,
  input: IssueAppSession,
): Promise<AppSessionTokens & { session: SessionRow }> {
  const { now } = input
  const life = appLifetimeFor(input.method)
  const accessToken = newToken()
  const refreshToken = newToken()
  const expiresAt = plus(now, life.absoluteSeconds)
  const accessExpiresAt = accessEnd(now, expiresAt)
  const session = await db.transaction(async (tx) => {
    await tx
      .update(sessions)
      .set({ revokedAt: now })
      .where(
        and(
          eq(sessions.userId, input.userId),
          eq(sessions.schoolId, input.schoolId),
          eq(sessions.client, 'app'),
          eq(sessions.deviceId, input.deviceId),
          isNull(sessions.revokedAt),
        ),
      )
    const [row] = await tx
      .insert(sessions)
      .values({
        id: uuidv7(now.getTime()),
        tokenHash: hashToken(accessToken),
        userId: input.userId,
        schoolId: input.schoolId,
        method: input.method,
        activeRole: input.activeRole,
        state: 'active',
        device: 'phone',
        remember: true,
        idleSeconds: life.idleSeconds,
        createdAt: now,
        lastSeenAt: now,
        idleExpiresAt: plus(now, life.idleSeconds),
        expiresAt,
        mfaVerifiedAt: null,
        client: 'app',
        accessExpiresAt,
        deviceId: input.deviceId,
      })
      .returning()
    await tx.insert(appRefreshTokens).values({
      id: uuidv7(now.getTime()),
      sessionId: row!.id,
      tokenHash: hashToken(refreshToken),
      createdAt: now,
    })
    return row!
  })
  return { accessToken, refreshToken, accessExpiresAt, session }
}

export interface RefreshOptions {
  /** The X-Device-Id the refresh came with: it must be the session's own device. */
  deviceId?: string
  /**
   * Whether the session's person may still use it (their role is still held, the school is still open). A session
   * this refuses is revoked rather than refreshed, so the app signs out instead of refreshing in a loop.
   */
  entitled?: (session: SessionRow) => Promise<boolean>
  /** Told (after the revoking transaction commits) whose session a reused token just ended, for the audit log. */
  onReuse?: (session: { schoolId: string; userId: string }) => Promise<void>
}

/**
 * Exchanges a refresh token for a new access token and the next refresh token.
 *   unknown token                          → refresh_invalid
 *   a token already used                   → the session is revoked; refresh_reused
 *   revoked, idle or past its end, person disabled, another device, no longer entitled → refresh_invalid
 */
export async function refreshAppSession(
  db: Database,
  refreshToken: string,
  now: Date,
  options: RefreshOptions = {},
): Promise<(AppSessionTokens & { session: SessionRow }) | { error: RefreshError }> {
  let reusedBy: { schoolId: string; userId: string } | undefined
  const result = await db.transaction(async (tx) => {
    const [token] = await tx
      .select()
      .from(appRefreshTokens)
      .where(eq(appRefreshTokens.tokenHash, hashToken(refreshToken)))
      .for('update')
    if (!token) return { error: 'refresh_invalid' as const }
    if (token.usedAt) {
      const [ended] = await tx
        .update(sessions)
        .set({ revokedAt: now })
        .where(and(eq(sessions.id, token.sessionId), isNull(sessions.revokedAt)))
        .returning({ schoolId: sessions.schoolId, userId: sessions.userId })
      reusedBy = ended
      return { error: 'refresh_reused' as const }
    }
    const [live] = await tx
      .select({ session: sessions })
      .from(sessions)
      .innerJoin(users, eq(users.id, sessions.userId))
      .where(
        and(
          eq(sessions.id, token.sessionId),
          eq(sessions.client, 'app'),
          isNull(sessions.revokedAt),
          isNull(users.disabledAt),
          sql`${sessions.idleExpiresAt} > ${now}`,
          sql`${sessions.expiresAt} > ${now}`,
        ),
      )
    const session = live?.session
    if (!session) return { error: 'refresh_invalid' as const }
    if (options.deviceId !== undefined && options.deviceId !== session.deviceId) {
      return { error: 'refresh_invalid' as const }
    }
    if (options.entitled && !(await options.entitled(session))) {
      await tx.update(sessions).set({ revokedAt: now }).where(eq(sessions.id, session.id))
      return { error: 'refresh_invalid' as const }
    }
    const accessToken = newToken()
    const next = newToken()
    const accessExpiresAt = accessEnd(now, session.expiresAt)
    const idleExpiresAt = new Date(Math.min(now.getTime() + session.idleSeconds * 1000, session.expiresAt.getTime()))
    await tx.update(appRefreshTokens).set({ usedAt: now }).where(eq(appRefreshTokens.id, token.id))
    await tx.insert(appRefreshTokens).values({
      id: uuidv7(now.getTime()),
      sessionId: session.id,
      tokenHash: hashToken(next),
      createdAt: now,
    })
    const [updated] = await tx
      .update(sessions)
      .set({ tokenHash: hashToken(accessToken), accessExpiresAt, lastSeenAt: now, idleExpiresAt })
      .where(eq(sessions.id, session.id))
      .returning()
    return { accessToken, refreshToken: next, accessExpiresAt, session: updated! }
  })
  if (reusedBy && options.onReuse) await options.onReuse(reusedBy)
  return result
}

/** Ends an app session: its access token and every refresh token stop working at once. */
export async function revokeAppSession(db: Database, sessionId: string, now: Date): Promise<void> {
  await revokeSession(db, sessionId, now)
}
