// The first platform owner on a real environment (task platform-owner-bootstrap). The seed's demo owner exists only
// in local development (db/seed/demo.ts demoPlatformOwnerAllowed); staging and production get theirs from an operator,
// through scripts/ops/create-platform-owner.sh, which runs dist/platform-owner.js (src/ops/platform-owner-cli.ts),
// which calls issueOwnerEnrolment below.
//
// It makes (idempotently) a platform_users row with role owner, no password and no authenticator, and a one-time
// enrolment link: a 32-byte token in the link's fragment (only its sha256 is stored, as for sessions and invites),
// valid for 24 hours, used once. The person opens it, sets a password and enrols an authenticator
// (platform-enrolment.ts). The token is returned to the caller and goes nowhere else: not to the log, not to the audit.
//
// It refuses (OwnerEnrolmentRefused) an account that already has a password, and an outstanding link, unless the
// operator passes reissue, which revokes the open links first. A reissued link for an enrolled owner is their
// recovery path (a lost authenticator) and the way to cut off a leaked link: the reissue at once ends every session
// the account has and clears its password and authenticator, until the new link sets them again.
import { and, eq, gt, isNull, sql } from 'drizzle-orm'
import { maskAuditDetail } from '../audit/audit'
import { platformAudit, platformEnrolments, platformSessions, platformUsers } from '../db/auth-schema'
import { withPlatform, type PlatformDatabase, type PlatformTx } from '../db/school-scope'
import { uuidv7 } from '../lib/uuid'
import { hashToken, newToken } from './crypto'
import { normalizeEmail } from './phone'

export { maskEmail } from './phone'

/** How long an enrolment link works (migration 0009 refuses anything longer). */
export const ENROLMENT_TTL_MS = 24 * 3600 * 1000

export type RefusalReason = 'bad_email' | 'bad_name' | 'not_owner' | 'disabled' | 'has_password' | 'link_outstanding'

/** A refusal the operator can act on (exit 2): the message says what to do. Never carries a token. */
export class OwnerEnrolmentRefused extends Error {
  override name = 'OwnerEnrolmentRefused'
  constructor(
    readonly reason: RefusalReason,
    message: string,
  ) {
    super(message)
  }
}

export interface IssueOwnerEnrolmentInput {
  email: string
  /** The person's name; kept as it is when omitted for an existing account ("Platform owner" for a new one). */
  name?: string
  reissue: boolean
  /** Tests only: a fixed time. Otherwise the database's own clock (never the operator's laptop: a skewed clock would
   * make a link that is dead on arrival, or lives past 24 hours of server time). */
  now?: Date
  /** Recorded on the audit rows (ops runs: "ops:<uuid>"). */
  requestId: string
}

export interface IssuedEnrolment {
  /** The link's secret. Print it once, to the operator; never log it. */
  token: string
  expiresAt: Date
  platformUserId: string
  /** True when this run made the platform_users row. */
  created: boolean
  /** How many open links were revoked first (a reissue, or links that had expired unused). */
  revoked: number
}

/** The enrolment page's address, the token in the fragment (never sent to a server, never in an access log). */
export function enrolmentLink(origin: string, token: string): string {
  return `${origin.replace(/\/+$/, '')}/platform/enrol#token=${token}`
}

async function audit(
  tx: PlatformTx,
  input: IssueOwnerEnrolmentInput & { now: Date },
  action: string,
  platformUserId: string,
  detail: Record<string, unknown>,
) {
  await tx.insert(platformAudit).values({
    id: uuidv7(input.now.getTime()),
    realm: 'platform',
    // An operator at a terminal, with AWS credentials but no platform session: a system entry, marked as ops.
    actorType: 'system',
    actorId: null,
    action,
    entityType: 'platform_user',
    entityId: platformUserId,
    detail: maskAuditDetail({ via: 'ops', ...detail }),
    requestId: input.requestId,
  })
}

export async function issueOwnerEnrolment(
  db: PlatformDatabase,
  input: IssueOwnerEnrolmentInput,
): Promise<IssuedEnrolment> {
  const email = normalizeEmail(input.email)
  if (!email) throw new OwnerEnrolmentRefused('bad_email', 'Give an email address, like you@zocampus.in.')
  const name = input.name?.trim()
  if (input.name !== undefined && (!name || name.length > 120)) {
    throw new OwnerEnrolmentRefused('bad_name', 'Give a name of 1 to 120 characters.')
  }
  return withPlatform(db, async (tx) => {
    // (Our pools return timestamps as text, so parse it.)
    const now = input.now ?? new Date((await tx.execute<{ now: string | Date }>(sql`SELECT now() AS now`)).rows[0]!.now)
    const at = { ...input, now }
    // Made at most once (the email is unique); a concurrent run waits on the row lock below.
    const inserted = await tx
      .insert(platformUsers)
      .values({ id: uuidv7(now.getTime()), email, name: name ?? 'Platform owner', role: 'owner' })
      .onConflictDoNothing({ target: platformUsers.email })
      .returning({ id: platformUsers.id })
    const created = inserted.length === 1
    const [user] = await tx.select().from(platformUsers).where(eq(platformUsers.email, email)).for('update')
    if (!user) throw new Error('platform user vanished')
    if (user.role !== 'owner') {
      throw new OwnerEnrolmentRefused('not_owner', 'That email belongs to a support account, not an owner.')
    }
    if (user.disabledAt) throw new OwnerEnrolmentRefused('disabled', 'That account is disabled.')
    if (user.passwordHash && !input.reissue) {
      throw new OwnerEnrolmentRefused(
        'has_password',
        'An owner with a password already exists for that email. Pass --reissue to revoke any open link and issue ' +
          'a new one (using it replaces their password and authenticator).',
      )
    }
    const open = and(
      eq(platformEnrolments.platformUserId, user.id),
      isNull(platformEnrolments.usedAt),
      isNull(platformEnrolments.revokedAt),
    )
    const live = await tx
      .select({ id: platformEnrolments.id })
      .from(platformEnrolments)
      .where(and(open, gt(platformEnrolments.expiresAt, now)))
    if (live.length && !input.reissue) {
      throw new OwnerEnrolmentRefused(
        'link_outstanding',
        'An enrolment link for that email is still open. Pass --reissue to revoke it and issue a new one.',
      )
    }
    // Every open link goes: the live ones (a reissue) and any that expired unused (at most one is ever open).
    const revoked = await tx
      .update(platformEnrolments)
      .set({ revokedAt: now })
      .where(open)
      .returning({ id: platformEnrolments.id, expiresAt: platformEnrolments.expiresAt })
    // Every session the account has ends now: a half-finished enrolment from an earlier link (someone who used it
    // must not finish after a reissue) and active sessions alike.
    const ended = await tx
      .update(platformSessions)
      .set({ revokedAt: now })
      .where(and(eq(platformSessions.platformUserId, user.id), isNull(platformSessions.revokedAt)))
      .returning({ id: platformSessions.id })
    if (input.reissue && user.passwordHash) {
      // A reissue cuts the account off at once (a leaked link someone finished with, a lost or stolen authenticator):
      // no password, no authenticator, until the new link is used.
      await tx
        .update(platformUsers)
        .set({ passwordHash: null, totpSecret: null, totpEnabledAt: null, totpLastStep: null })
        .where(eq(platformUsers.id, user.id))
    } else if (!user.totpEnabledAt && user.totpSecret) {
      await tx.update(platformUsers).set({ totpSecret: null, totpLastStep: null }).where(eq(platformUsers.id, user.id))
    }
    if (name && name !== user.name) {
      await tx.update(platformUsers).set({ name }).where(eq(platformUsers.id, user.id))
    }
    const token = newToken()
    const expiresAt = new Date(now.getTime() + ENROLMENT_TTL_MS)
    const enrolmentId = uuidv7(now.getTime())
    await tx.insert(platformEnrolments).values({
      id: enrolmentId,
      platformUserId: user.id,
      tokenHash: hashToken(token),
      createdAt: now,
      expiresAt,
    })
    if (created) await audit(tx, at, 'platform.owner_created', user.id, { role: 'owner' })
    for (const row of revoked) {
      await audit(tx, at, 'platform.enrolment_revoked', user.id, {
        enrolmentId: row.id,
        reason: row.expiresAt > now ? 'reissued' : 'expired_unused',
      })
    }
    await audit(tx, at, 'platform.enrolment_issued', user.id, {
      enrolmentId,
      expiresAt: expiresAt.toISOString(),
      reissue: input.reissue,
      reenrol: Boolean(user.passwordHash),
      sessionsEnded: ended.length,
      credentialsCleared: Boolean(input.reissue && user.passwordHash),
    })
    return { token, expiresAt, platformUserId: user.id, created, revoked: revoked.length }
  })
}

/** The live enrolment for a token (unused, unrevoked, unexpired), with its person; undefined otherwise. */
export async function liveEnrolment(tx: PlatformTx, token: string, now: Date, { lock = false } = {}) {
  const query = tx
    .select({ enrolment: platformEnrolments, user: platformUsers })
    .from(platformEnrolments)
    .innerJoin(platformUsers, eq(platformUsers.id, platformEnrolments.platformUserId))
    .where(
      and(
        eq(platformEnrolments.tokenHash, hashToken(token)),
        isNull(platformEnrolments.usedAt),
        isNull(platformEnrolments.revokedAt),
        sql`${platformEnrolments.expiresAt} > ${now}`,
        isNull(platformUsers.disabledAt),
      ),
    )
  const [row] = lock ? await query.for('update') : await query
  return row
}
