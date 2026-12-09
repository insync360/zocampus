// Telling staff about leave and claims (Prompt 28): a request reaches the people who decide it (the principal's and
// the admins' bells), and its decision reaches the person who asked. The bell items are written in the write's own
// transaction; their pushes go through Prompt 15's sender, so the one message gateway (channel push: the UAT
// whitelist, the school's channels, message_log) applies and nothing here can reach a provider itself.
//
// A notice carries the leave type and its first day, or a claim's number and amount: never a reason (which may be
// about someone's health) and never a description.
import { sql } from 'drizzle-orm'
import { formatINR, formatINRPaise } from '@shared/format'
import {
  claimQueueLink,
  leaveQueueLink,
  MY_CLAIMS_LINK,
  MY_LEAVE_LINK,
  type ApiClaim,
  type ApiStaffLeaveRequest,
} from '@shared/hr'
import type { ModuleKey } from '@shared/modules'
import type { NotificationKey, PushLanguage } from '@shared/notifications'
import { staffAccounts } from '../auth/circular-accounts'
import { deciderAccounts } from '../auth/hr-accounts'
import type { Database } from '../db/pool'
import type { SchoolScope } from '../db/school-scope'
import { JobQueueNotRunningError, type SchoolEnqueue } from '../jobs/enqueue'
import type { Clock } from '../lib/clock'
import type { Logger } from '../lib/logger'
import { uuidv7 } from '../lib/uuid'
import type { MessageGateway } from '../messaging'
import { pushNotifications } from '../notifications/push'

/** ₹1,250, or ₹640.50 when there are paise: as the app writes money. */
const money = (paise: number) => (paise % 100 === 0 ? formatINR(paise / 100) : formatINRPaise(paise / 100))

export interface Notice {
  userId: string
  key: NotificationKey
  vars: Record<string, string>
  params: Record<string, string>
  link: string
  /** One per person per event: a replayed write adds nothing. */
  dedupe: string
  /** The push's language (a parent's guardian record's); staff notices are English. */
  language?: PushLanguage
}

/** Writes the bell items, under `module` (HR's by default; admissions passes 'adm'); returns the ids actually added. */
export async function writeNotices(
  scope: SchoolScope,
  clock: Clock,
  notices: readonly Notice[],
  module: ModuleKey = 'hr',
): Promise<string[]> {
  if (!notices.length) return []
  const now = clock.now()
  const values = notices.map(
    (n) => sql`(${uuidv7(now.getTime())}::uuid, ${scope.schoolId}::uuid, ${n.userId}::uuid, ${n.key},
                ${JSON.stringify(n.vars)}::jsonb, ${JSON.stringify(n.params)}::jsonb, ${n.link}, ${module}, ${n.language ?? 'en'},
                ${n.dedupe}, ${now.toISOString()}::timestamptz)`,
  )
  const { rows } = await scope.tx.execute<{ id: string }>(sql`
    INSERT INTO notifications (id, school_id, user_id, title_key, title_vars, params, link, module, language, dedupe_key,
                               created_at)
    VALUES ${sql.join(values, sql`, `)}
    ON CONFLICT (school_id, user_id, dedupe_key) WHERE dedupe_key IS NOT NULL DO NOTHING
    RETURNING id`)
  return rows.map((r) => r.id)
}

/** A new request: the people who decide leave, except the applicant. */
export async function noticeLeaveRequested(
  scope: SchoolScope,
  clock: Clock,
  request: ApiStaffLeaveRequest,
  typeName: string,
  applicantUserId: string,
): Promise<string[]> {
  const deciders = await deciderAccounts(scope, applicantUserId)
  return writeNotices(
    scope,
    clock,
    deciders.map((d) => ({
      userId: d.userId,
      key: 'notice.leave',
      // `leaveType` is the code the bell translates; `type` the name the push shows.
      vars: { name: request.staff.name, leaveType: request.typeCode, type: typeName },
      params: { requestId: request.id },
      link: leaveQueueLink(d.role),
      dedupe: `leave:${request.id}:requested`,
    })),
  )
}

const LEAVE_OUTCOME = {
  approved: 'notice.leaveApproved',
  rejected: 'notice.leaveRejected',
  cancelled: 'notice.leaveCancelled',
} as const

/** A decision or an office cancellation: the applicant's account, when they have one (never the person who did it). */
export async function noticeLeaveOutcome(
  scope: SchoolScope,
  clock: Clock,
  request: ApiStaffLeaveRequest,
  outcome: keyof typeof LEAVE_OUTCOME,
  exceptUserId: string,
): Promise<string[]> {
  const accounts = (await staffAccounts(scope, [request.staff.id])).filter((a) => a.userId !== exceptUserId)
  return writeNotices(
    scope,
    clock,
    accounts.map((a) => ({
      userId: a.userId,
      key: LEAVE_OUTCOME[outcome],
      vars: { type: request.typeCode, date: request.from },
      params: { requestId: request.id },
      link: MY_LEAVE_LINK,
      dedupe: `leave:${request.id}:${outcome}`,
    })),
  )
}

/** A new claim: the people who decide claims, except the claimant. */
export async function noticeClaimSubmitted(
  scope: SchoolScope,
  clock: Clock,
  claim: ApiClaim,
  claimantUserId: string,
): Promise<string[]> {
  const deciders = await deciderAccounts(scope, claimantUserId)
  return writeNotices(
    scope,
    clock,
    deciders.map((d) => ({
      userId: d.userId,
      key: 'notice.claim',
      vars: { name: claim.staff.name, amount: money(claim.amountPaise) },
      params: { claimId: claim.id },
      link: claimQueueLink(d.role),
      dedupe: `claim:${claim.id}:submitted`,
    })),
  )
}

const CLAIM_OUTCOME = {
  approved: 'notice.claimApproved',
  rejected: 'notice.claimRejected',
  paid: 'notice.claimPaid',
} as const

/** A claim's decision or payment: the claimant's account, when they have one. */
export async function noticeClaimOutcome(
  scope: SchoolScope,
  clock: Clock,
  claim: ApiClaim,
  outcome: keyof typeof CLAIM_OUTCOME,
): Promise<string[]> {
  const accounts = await staffAccounts(scope, [claim.staff.id])
  return writeNotices(
    scope,
    clock,
    accounts.map((a) => ({
      userId: a.userId,
      key: CLAIM_OUTCOME[outcome],
      vars: { number: claim.number, amount: money(claim.amountPaise) },
      params: { claimId: claim.id },
      link: MY_CLAIMS_LINK,
      dedupe: `claim:${claim.id}:${outcome}`,
    })),
  )
}

// ── Pushes ──────────────────────────────────────────────────────────────────────────────────────────────────────────

/** At most this many items a job (a school has a handful of people who decide). */
const MAX_IDS = 50

/** Queues the push in the scope's transaction. 'inline': the queue isn't running, push after the commit. */
export async function queueStaffPush(
  scope: SchoolScope,
  enqueue: SchoolEnqueue,
  notificationIds: readonly string[],
): Promise<'queued' | 'inline' | 'none'> {
  if (!notificationIds.length) return 'none'
  try {
    await enqueue(scope, 'staff-notice-push', { notificationIds: notificationIds.slice(0, MAX_IDS) })
    return 'queued'
  } catch (error) {
    if (error instanceof JobQueueNotRunningError) return 'inline'
    throw error
  }
}

export interface StaffPushDeps {
  db: Database
  clock: Clock
  gateway: MessageGateway
  log: Logger
}

/** The inline fallback, after the write's transaction committed. Never throws: the bell items are in either way. */
export async function pushStaffNotices(
  deps: StaffPushDeps,
  schoolId: string,
  notificationIds: readonly string[],
): Promise<void> {
  if (!notificationIds.length) return
  try {
    await pushNotifications(deps, schoolId, notificationIds)
  } catch (error) {
    deps.log.warn({ err: error, school_id: schoolId }, 'staff notice push failed; the bell items stay')
  }
}
