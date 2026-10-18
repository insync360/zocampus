// A support view's own sign-in (Prompt 33, BILL-5): the support_sessions table and the `support` cookie. It is not a
// school session (sessions, the `session` cookie: a person of the school) and not a console session (platform_sessions,
// the `platform` cookie), and no code path turns one into another.
//
// How a team member gets one:
//   1. In the platform console, for a grant that is live and theirs: createSupportHandoff() stores the hash of a
//      one-time code (60 seconds) and returns the school's address with the code in the URL fragment.
//   2. At the school's address the app posts the code: redeemSupportHandoff() swaps the code's hash for the hash of a
//      new cookie token, once. Cookies are per host (`__Host-`), so the console's cookie could never be used there.
//
// On EVERY request findSupportView() reads the grant again and accepts the cookie only while, on the injected clock:
// the session is not revoked and not past its end; its grant is granted, not revoked, not ended and not past its end;
// the school still lets people in; and the team member is still enabled (and still the owner, for break-glass). So a
// revocation by the school, the end of the hour, or disabling the team member cuts the view off on the next request.
//
// The cookie's value is `<school id>.<token>`. The school id only says where to look: the session is searched for
// inside that one school (row-level security), so a token is never found from another school, and the school a view
// reads is always the one in the grant's own row.
import { sql } from 'drizzle-orm'
import type { Context } from 'hono'
import {
  SUPPORT_HANDOFF_SECONDS,
  supportGrantIsLive,
  type SupportEnterTicket,
  type SupportGrantKind,
} from '@shared/support'
import type { Database } from '../db/pool'
import { withPlatform, withSchool, type PlatformDatabase, type PlatformTx } from '../db/school-scope'
import type { AppEnv } from '../http/types'
import { AppError } from '../lib/errors'
import { isUuid, uuidv7 } from '../lib/uuid'
import type { SupportContext } from '../support/context'
import { clearCookie, readCookie, writeCookie } from './cookies'
import { hashToken, newToken } from './crypto'
import { schoolOfRequest, SIGN_IN_STATES } from './school-context'
import { firstExactOrigin, isWildcardOrigin } from '../http/origins'

const TOKEN = /^[A-Za-z0-9_-]{43}$/

/** `<school id>.<secret>`: where to look, and what to look for. */
function parseCarrier(value: string | undefined): { schoolId: string; secret: string } | null {
  if (!value) return null
  const dot = value.indexOf('.')
  if (dot < 0) return null
  const schoolId = value.slice(0, dot).toLowerCase()
  const secret = value.slice(dot + 1)
  return isUuid(schoolId) && TOKEN.test(secret) ? { schoolId, secret } : null
}

interface ViewRow extends Record<string, unknown> {
  session_id: string
  session_expires_at: Date
  session_revoked_at: Date | null
  grant_id: string
  school_id: string
  platform_user_id: string
  kind: SupportGrantKind
  reason: string
  requested_by: string
  requested_by_name: string
  decision: 'granted' | 'declined' | null
  decided_by_name: string | null
  request_expires_at: Date
  expires_at: Date | null
  revoked_at: Date | null
  ended_at: Date | null
  lifecycle_state: string
}

const iso = (d: Date | null) => (d ? new Date(d).toISOString() : null)

/** The grant behind a session row, checked on the injected clock. Null unless everything holds. */
function liveView(row: ViewRow | undefined, now: Date): SupportContext | null {
  if (!row) return null
  if (row.session_revoked_at || new Date(row.session_expires_at).getTime() <= now.getTime()) return null
  if (row.requested_by !== row.platform_user_id) return null
  if (!SIGN_IN_STATES.has(row.lifecycle_state)) return null
  const live = supportGrantIsLive(
    {
      decision: row.decision,
      requestExpiresAt: new Date(row.request_expires_at).toISOString(),
      expiresAt: iso(row.expires_at),
      revokedAt: iso(row.revoked_at),
      endedAt: iso(row.ended_at),
    },
    now,
  )
  if (!live || !row.expires_at) return null
  return {
    sessionId: row.session_id,
    grantId: row.grant_id,
    schoolId: row.school_id,
    platformUserId: row.platform_user_id,
    name: row.requested_by_name,
    kind: row.kind,
    reason: row.reason,
    grantedBy: row.decided_by_name,
    expiresAt: new Date(row.expires_at),
  }
}

/** Whether the team member may still look: enabled, and still the owner if the access was opened without consent. */
async function teamMemberStands(platformDb: PlatformDatabase, view: SupportContext): Promise<boolean> {
  const { rows } = await withPlatform(platformDb, (tx) =>
    tx.execute<{ role: string }>(
      sql`SELECT role FROM platform_users WHERE id = ${view.platformUserId} AND disabled_at IS NULL`,
    ),
  )
  const role = rows[0]?.role
  if (!role) return false
  return view.kind === 'consent' || role === 'owner'
}

export interface SupportDeps {
  db: Database
  platformDb?: PlatformDatabase
}

/**
 * The live support view a cookie stands for, or null. Never throws for a bad cookie. Without a platform database
 * (PLATFORM_DATABASE_URL unset) there are no support views at all: the team member can't be checked, nor the access
 * recorded.
 */
export async function findSupportView(deps: SupportDeps, cookie: string, now: Date): Promise<SupportContext | null> {
  const carrier = parseCarrier(cookie)
  if (!carrier || !deps.platformDb) return null
  const row = await withSchool(deps.db, carrier.schoolId, async ({ tx }) => {
    const { rows } = await tx.execute<ViewRow>(sql`
      SELECT s.id AS session_id, s.expires_at AS session_expires_at, s.revoked_at AS session_revoked_at,
             g.id AS grant_id, g.school_id, s.platform_user_id, g.kind, g.reason, g.requested_by, g.requested_by_name,
             g.decision, g.decided_by_name, g.request_expires_at, g.expires_at, g.revoked_at, g.ended_at,
             (SELECT lifecycle_state FROM schools) AS lifecycle_state
        FROM support_sessions s
        JOIN support_grants g ON g.school_id = s.school_id AND g.id = s.grant_id
       WHERE s.token_hash = ${hashToken(carrier.secret)}`)
    return rows[0]
  })
  const view = liveView(row, now)
  if (!view) return null
  return (await teamMemberStands(deps.platformDb, view)) ? view : null
}

/**
 * Whether this request's address is the view's school. At a school's address: that school only. At the root address:
 * only where schools have no addresses of their own (local development), as for school sessions.
 */
export async function supportViewAtOwnSchool(c: Context<AppEnv>, view: SupportContext): Promise<boolean> {
  try {
    const school = await schoolOfRequest(c)
    if (!school) return !c.var.deps.config.auth.schoolBaseDomain
    return school.id === view.schoolId
  } catch {
    return false
  }
}

/** Where the school's app is, for the hand-off link. */
function schoolOrigin(c: Context<AppEnv>, subdomain: string): { origin: string; query: string } {
  const { auth } = c.var.deps.config
  if (auth.schoolBaseDomain && auth.schoolResolution !== 'default') {
    return { origin: `https://${subdomain}.${auth.schoolBaseDomain}`, query: '' }
  }
  // One host for every school (local development, staging before it has a domain): the app itself, and the school
  // named the way sign-in names it there.
  // The request's Origin only when it is one of APP_ORIGINS' exact entries (Prompt 36): a link is never built from
  // a header someone else could have set.
  const { appOrigins } = c.var.deps.config
  const header = c.req.header('origin')
  const listed = header && !isWildcardOrigin(header) && appOrigins.includes(header) ? header : undefined
  const origin = auth.appBaseUrl ?? listed ?? firstExactOrigin(appOrigins) ?? ''
  return { origin: origin.replace(/\/$/, ''), query: `?school=${encodeURIComponent(subdomain)}` }
}

/**
 * Console side: a one-time code for the caller's own live grant, as the link to open. Inside the caller's platform
 * transaction; the database refuses the row unless the grant is granted, unrevoked, unended and the caller's
 * (support_sessions_guard), and this checks the clock.
 */
export async function createSupportHandoff(
  c: Context<AppEnv>,
  tx: PlatformTx,
  grant: { id: string; schoolId: string; subdomain: string; expiresAt: Date },
  platformUserId: string,
  now: Date,
): Promise<SupportEnterTicket> {
  if (grant.expiresAt.getTime() <= now.getTime()) throw new AppError('conflict', 'This access has ended.')
  const code = newToken()
  const codeExpiresAt = new Date(Math.min(now.getTime() + SUPPORT_HANDOFF_SECONDS * 1000, grant.expiresAt.getTime()))
  // One open way in per grant: earlier codes and sessions of this grant stop here.
  await tx.execute(
    sql`UPDATE support_sessions SET revoked_at = ${now.toISOString()}::timestamptz
         WHERE school_id = ${grant.schoolId} AND grant_id = ${grant.id} AND revoked_at IS NULL`,
  )
  await tx.execute(sql`
    INSERT INTO support_sessions (id, school_id, grant_id, platform_user_id, code_hash, code_expires_at, created_at,
                                  expires_at)
    VALUES (${uuidv7(now.getTime())}, ${grant.schoolId}, ${grant.id}, ${platformUserId}, ${hashToken(code)},
            ${codeExpiresAt.toISOString()}::timestamptz, ${now.toISOString()}::timestamptz,
            ${grant.expiresAt.toISOString()}::timestamptz)`)
  const { origin, query } = schoolOrigin(c, grant.subdomain)
  return {
    url: `${origin}/support/enter${query}#code=${grant.schoolId}.${code}`,
    expiresAt: codeExpiresAt.toISOString(),
  }
}

/**
 * School side: swaps a one-time code for a support session. One UPDATE decides it, so a code works once however many
 * requests race; then the grant is checked like on any request. Returns the view and its cookie value (not yet set),
 * or null for a code that is wrong, used, late, for another school's address, or whose grant no longer stands.
 */
export async function redeemSupportHandoff(
  c: Context<AppEnv>,
  code: string,
): Promise<{ view: SupportContext; cookie: string } | null> {
  const { db, platformDb, clock } = c.var.deps
  const carrier = parseCarrier(code)
  if (!carrier || !platformDb) return null
  const now = clock.now()
  const token = newToken()
  const sessionId = await withSchool(db, carrier.schoolId, async ({ tx }) => {
    const { rows } = await tx.execute<{ id: string }>(sql`
      UPDATE support_sessions
         SET token_hash = ${hashToken(token)}, code_hash = NULL, activated_at = ${now.toISOString()}::timestamptz
       WHERE code_hash = ${hashToken(carrier.secret)} AND token_hash IS NULL AND revoked_at IS NULL
         AND code_expires_at > ${now.toISOString()}::timestamptz AND expires_at > ${now.toISOString()}::timestamptz
      RETURNING id`)
    return rows[0]?.id
  })
  if (!sessionId) return null
  const cookie = `${carrier.schoolId}.${token}`
  const view = await findSupportView({ db, platformDb }, cookie, now)
  if (!view || !(await supportViewAtOwnSchool(c, view))) {
    await revokeSupportSession(db, carrier.schoolId, sessionId, now)
    return null
  }
  // The caller records the start in the school's audit log and only then hands the cookie over (startSupportCookie).
  return { view, cookie }
}

/** Sets the support cookie, for as long as the grant lasts. */
export function startSupportCookie(c: Context<AppEnv>, cookie: string, view: SupportContext): void {
  writeCookie(c, c.var.deps.config.auth, 'support', cookie, view.expiresAt)
}

/** Ends one support session (leaving the view). The grant stays as it is. */
export async function revokeSupportSession(
  db: Database,
  schoolId: string,
  sessionId: string,
  now: Date,
): Promise<void> {
  await withSchool(db, schoolId, ({ tx }) =>
    tx.execute(
      sql`UPDATE support_sessions SET revoked_at = ${now.toISOString()}::timestamptz
           WHERE id = ${sessionId} AND revoked_at IS NULL`,
    ),
  )
}

export function readSupportCookie(c: Context<AppEnv>): string | undefined {
  return readCookie(c, c.var.deps.config.auth, 'support')
}

export function clearSupportCookie(c: Context<AppEnv>): void {
  clearCookie(c, c.var.deps.config.auth, 'support')
}
