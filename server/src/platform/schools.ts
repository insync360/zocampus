// The platform console's school queries and the lifecycle move (Prompt 7; PLAT-2, PLAT-3). Everything runs as
// platform_app inside withPlatform (src/db/school-scope.ts): it reads across schools and changes the lifecycle only
// through transition_school() (migration 0006).
//
// A transition, in one transaction: lock the school row (FOR UPDATE), load the facts, check the move with the shared
// state machine (shared/lifecycle.ts), then call transition_school, which re-checks the pair under the same lock and
// writes platform_audit. Two requests for the same school serialise on the lock, and the second sees the first's state.
import { sql } from 'drizzle-orm'
import {
  allowedTransitions,
  checkTransition,
  isLifecycleState,
  LIFECYCLE_STATES,
  transitionRule,
  type LifecycleFacts,
  type LifecycleState,
} from '@shared/lifecycle'
import { effectiveModules, parseModuleSwitches, type ModuleSwitches } from '@shared/modules'
import type {
  LifecycleEvent,
  PlatformSchoolDetail,
  PlatformSchoolList,
  PlatformSchoolRow,
  SchoolPlan,
  TransitionOption,
  TransitionRequest,
  TransitionResponse,
} from '@shared/platform'
import { testModeOf, type PaymentMode } from '@shared/uat'
import { accountNames, enabledAdmins, schoolAccounts } from '../auth/platform-directory'
import type { PlatformTx } from '../db/school-scope'
import { AppError, pgCodeOf } from '../lib/errors'
import { platformHandoverView } from './handover'

const ACTIVE_WINDOW_MS = 7 * 24 * 3600 * 1000

type SchoolRecord = {
  id: string
  name: string
  subdomain: string
  lifecycle_state: string
  is_demo: boolean
  is_training: boolean
  plan: SchoolPlan | null
  monthly_price_paise: number | null
  students: number
  active_users: number
  last_activity: Date | null
  go_live_on: string | null
  lifecycle_changed_at: Date | null
}

function stateOf(value: string): LifecycleState {
  if (!isLifecycleState(value)) throw new Error(`unknown lifecycle state ${value}`)
  return value
}

function toRow(r: SchoolRecord): PlatformSchoolRow {
  return {
    id: r.id,
    name: r.name,
    subdomain: r.subdomain,
    lifecycleState: stateOf(r.lifecycle_state),
    isDemo: r.is_demo,
    isTraining: r.is_training,
    plan: r.plan,
    monthlyPricePaise: r.monthly_price_paise,
    students: Number(r.students),
    activeUsers7d: Number(r.active_users),
    lastActivityAt: r.last_activity ? new Date(r.last_activity).toISOString() : null,
    goLiveOn: r.go_live_on,
    lifecycleChangedAt: r.lifecycle_changed_at ? new Date(r.lifecycle_changed_at).toISOString() : null,
  }
}

/** ILIKE pattern that matches the text literally (%, _ and \ escaped). */
const containing = (text: string) => `%${text.replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`

/** The columns of a schools-list row; `where` filters schools s. */
function schoolRows(tx: PlatformTx, since: Date, where = sql`true`, tail = sql``, onlySchool: string | null = null) {
  return tx.execute<SchoolRecord & { total: number }>(sql`
    SELECT s.id, s.name, s.subdomain, s.lifecycle_state, s.is_demo, s.is_training, s.plan, s.monthly_price_paise,
           (SELECT count(*) FROM students st WHERE st.school_id = s.id AND st.status = 'active')::int AS students,
           coalesce(a.active_users, 0)::int AS active_users, a.last_activity,
           s.go_live_on::text AS go_live_on, s.lifecycle_changed_at,
           count(*) OVER ()::int AS total
      FROM schools s
      LEFT JOIN school_activity(${since.toISOString()}::timestamptz, ${onlySchool}::uuid) a ON a.school_id = s.id
     WHERE ${where}
     ORDER BY s.name, s.id
     ${tail}`)
}

export interface SchoolListQuery {
  q?: string
  state?: LifecycleState
  page: number
  pageSize: number
}

export async function listSchools(tx: PlatformTx, query: SchoolListQuery, now: Date): Promise<PlatformSchoolList> {
  const since = new Date(now.getTime() - ACTIVE_WINDOW_MS)
  const search = query.q?.trim()
    ? sql`(s.name ILIKE ${containing(query.q.trim())} OR s.subdomain ILIKE ${containing(query.q.trim())})`
    : sql`true`
  const state = query.state ? sql`s.lifecycle_state = ${query.state}` : sql`true`
  const { rows } = await schoolRows(
    tx,
    since,
    sql`${search} AND ${state}`,
    sql`LIMIT ${query.pageSize} OFFSET ${(query.page - 1) * query.pageSize}`,
  )
  const counts = await tx.execute<{ lifecycle_state: string; n: number }>(
    sql`SELECT s.lifecycle_state, count(*)::int AS n FROM schools s WHERE ${search} GROUP BY 1`,
  )
  const stateCounts = Object.fromEntries(LIFECYCLE_STATES.map((st) => [st, 0])) as Record<LifecycleState, number>
  for (const c of counts.rows) stateCounts[stateOf(c.lifecycle_state)] = c.n
  // A page past the end has no rows to carry the total: count it from the filters instead.
  const total =
    rows[0]?.total ??
    (query.state ? stateCounts[query.state] : Object.values(stateCounts).reduce((sum, n) => sum + n, 0))
  return { schools: rows.map(toRow), total, page: query.page, pageSize: query.pageSize, stateCounts }
}

/** What the lifecycle checks need (shared/lifecycle.ts LifecycleFacts). */
export async function lifecycleFacts(tx: PlatformTx, schoolId: string): Promise<LifecycleFacts> {
  const { rows } = await tx.execute<{
    plan_recorded: boolean
    students: number
    is_demo: boolean
    is_training: boolean
    handover_signed_at: Date | null
  }>(sql`
    SELECT (s.plan IS NOT NULL AND s.monthly_price_paise IS NOT NULL) AS plan_recorded, s.is_demo, s.is_training,
           s.handover_signed_at,
           (SELECT count(*) FROM students st WHERE st.school_id = s.id AND st.status = 'active')::int AS students
      FROM schools s WHERE s.id = ${schoolId}`)
  const row = rows[0]
  if (!row) throw notFound()
  return {
    planRecorded: row.plan_recorded,
    adminUsers: await enabledAdmins(tx, schoolId),
    activeStudents: row.students,
    // The school admin's sign-off (Prompt 11) moves the school to Live itself, so the console's Handover → Live
    // stays blocked with this reason until then.
    handoverSignedAt: row.handover_signed_at ? new Date(row.handover_signed_at).toISOString() : null,
    isDemo: row.is_demo,
    isTraining: row.is_training,
  }
}

function options(from: LifecycleState, facts: LifecycleFacts): TransitionOption[] {
  return allowedTransitions(from).map((rule) => {
    const check = checkTransition(from, rule.to, facts)
    return {
      to: rule.to,
      label: rule.label,
      confirm: rule.confirm,
      requiresReason: rule.requiresReason,
      allowed: check.ok,
      reasons: check.ok ? [] : check.reasons,
    }
  })
}

const notFound = () => new AppError('not_found', 'There is no such school.')

export async function schoolDetail(tx: PlatformTx, schoolId: string, now: Date): Promise<PlatformSchoolDetail> {
  const since = new Date(now.getTime() - ACTIVE_WINDOW_MS)
  const { rows } = await schoolRows(tx, since, sql`s.id = ${schoolId}`, sql``, schoolId)
  const record = rows[0]
  if (!record) throw notFound()
  const school = toRow(record)
  const { rows: extra } = await tx.execute<{
    board: string | null
    city: string | null
    region: string | null
    created_at: Date
    modules: ModuleSwitches | null
    require_totp: boolean
    payment_mode: PaymentMode
    payment_mode_effective: PaymentMode
    billing_starts_on: string | null
    training_of: string | null
  }>(sql`
    SELECT board, city, state AS region, created_at, settings -> 'modules' AS modules,
           coalesce(settings -> 'auth' ->> 'requireTotpForAdminAndAccountant' = 'true', false) AS require_totp,
           payment_mode, payment_mode_effective, billing_starts_on::text, training_of
      FROM schools WHERE id = ${schoolId}`)
  const more = extra[0]!
  const facts = await lifecycleFacts(tx, schoolId)
  const { rows: events } = await tx.execute<{
    id: string
    occurred_at: Date
    before: { state?: string } | null
    after: { state?: string } | null
    reason: string | null
    actor_id: string | null
    actor_type: string
    actor_name: string | null
  }>(sql`
    SELECT a.id, a.occurred_at, a.before, a.after, a.reason, a.actor_id, a.actor_type, pu.name AS actor_name
      FROM platform_audit a LEFT JOIN platform_users pu ON pu.id = a.actor_id AND a.actor_type = 'platform'
     WHERE a.school_id = ${schoolId} AND a.action = 'school.lifecycle_changed'
     ORDER BY a.occurred_at DESC, a.id DESC
     LIMIT 100`)
  const asState = (value: unknown) => (typeof value === 'string' && isLifecycleState(value) ? value : null)
  // The handover sign-off's move is the school admin's (actor_type user): named from the school's accounts.
  const schoolActors = await accountNames(
    tx,
    events.filter((e) => e.actor_type === 'user' && e.actor_id).map((e) => e.actor_id!),
  )
  const timeline: LifecycleEvent[] = events.map((e) => ({
    id: e.id,
    at: new Date(e.occurred_at).toISOString(),
    from: asState(e.before?.state),
    to: asState(e.after?.state),
    reason: e.reason,
    actor: {
      id: e.actor_id,
      name: e.actor_type === 'user' ? (schoolActors.get(e.actor_id ?? '') ?? null) : e.actor_name,
    },
  }))
  const accounts = await schoolAccounts(tx, schoolId)
  const modules = effectiveModules(parseModuleSwitches(more.modules), school.isDemo)
  const { rows: related } = await tx.execute<{
    id: string
    name: string
    subdomain: string
    lifecycle_state: string
    is_parent: boolean
  }>(sql`
    SELECT id, name, subdomain, lifecycle_state, (id = ${more.training_of}::uuid) AS is_parent
      FROM schools WHERE id = ${more.training_of}::uuid OR training_of = ${schoolId}
     ORDER BY (lifecycle_state = 'offboarded'), created_at DESC`)
  const parent = related.find((r) => r.is_parent)
  // The open sandbox (an offboarded one is kept, but never offered for a reset).
  const sandbox = related.find((r) => !r.is_parent && r.lifecycle_state !== 'offboarded')
  return {
    school: {
      ...school,
      board: more.board,
      city: more.city,
      region: more.region,
      createdAt: new Date(more.created_at).toISOString(),
    },
    facts,
    transitions: options(school.lifecycleState, facts),
    timeline,
    settings: { modules, requireTotpForAdminAndAccountant: more.require_totp },
    users: accounts.staff,
    parentUsers: accounts.parents,
    testMode: testModeOf(school.lifecycleState, school.isTraining),
    payment: { configured: more.payment_mode, effective: more.payment_mode_effective },
    billingStartsOn: more.billing_starts_on,
    handover: await platformHandoverView(tx, schoolId),
    training: {
      parent: parent ? { id: parent.id, name: parent.name, subdomain: parent.subdomain } : null,
      sandbox: sandbox
        ? {
            id: sandbox.id,
            name: sandbox.name,
            subdomain: sandbox.subdomain,
            lifecycleState: stateOf(sandbox.lifecycle_state),
          }
        : null,
    },
  }
}

const invalid = (path: string, message: string) =>
  new AppError('validation_failed', message, { details: [{ path, message, code: 'custom' }] })

export async function transitionSchool(
  tx: PlatformTx,
  input: { schoolId: string; request: TransitionRequest; platformUserId: string; requestId: string; now: Date },
): Promise<TransitionResponse> {
  const { schoolId, request } = input
  // Only an owner moves schools; support helps schools without changing them (transition_school checks it too).
  const { rows: who } = await tx.execute<{ role: string }>(
    sql`SELECT role FROM platform_users WHERE id = ${input.platformUserId} AND disabled_at IS NULL`,
  )
  if (who[0]?.role !== 'owner') throw new AppError('forbidden', 'Only a platform owner can change a school’s state.')
  const { rows } = await tx.execute<{ lifecycle_state: string; subdomain: string }>(
    sql`SELECT lifecycle_state, subdomain FROM schools WHERE id = ${schoolId} FOR UPDATE`,
  )
  const locked = rows[0]
  if (!locked) throw notFound()
  const from = stateOf(locked.lifecycle_state)
  const since = new Date(input.now.getTime() - ACTIVE_WINDOW_MS)
  const current = async () => toRow((await schoolRows(tx, since, sql`s.id = ${schoolId}`, sql``, schoolId)).rows[0]!)
  // Already there (a repeated request, or two people pressing the same button): nothing to do.
  if (from === request.to) return { school: await current(), changed: false }

  const rule = transitionRule(from, request.to)
  if (!rule) {
    throw new AppError('transition_not_allowed', `A school can't move from ${from} to ${request.to}.`, {
      details: { from, to: request.to },
    })
  }
  const reason = request.reason?.trim() || null
  if (rule.requiresReason && !reason) throw invalid('reason', 'Give a reason; it is kept in the platform audit.')
  if (rule.confirm === 'subdomain' && request.confirm?.trim().toLowerCase() !== locked.subdomain) {
    throw invalid('confirm', "Type the school's subdomain to confirm.")
  }
  const check = checkTransition(from, request.to, await lifecycleFacts(tx, schoolId))
  if (!check.ok) {
    throw new AppError(
      check.code === 'blocked' ? 'transition_blocked' : 'transition_not_allowed',
      check.reasons.join(' '),
      { details: { reasons: check.reasons } },
    )
  }
  try {
    await tx.execute(
      sql`SELECT * FROM transition_school(${schoolId}, ${from}, ${request.to}, ${input.platformUserId}, ${reason},
                                          ${input.requestId}, ${input.now.toISOString()}::timestamptz)`,
    )
  } catch (error) {
    const code = pgCodeOf(error)
    if (code === 'LC001') throw new AppError('conflict', 'The school changed meanwhile. Reload and try again.')
    if (code === 'LC002') throw new AppError('transition_not_allowed', 'That move is not allowed.')
    if (code === 'LC003') throw invalid('reason', 'Give a reason; it is kept in the platform audit.')
    if (code === 'LC004') throw new AppError('transition_blocked', 'The demo school is permanent.')
    if (code === 'LC005') throw new AppError('transition_blocked', 'A training sandbox never goes live.')
    if (code === 'LC006') {
      throw new AppError('transition_blocked', 'Waiting for the school admin to sign the handover.')
    }
    if (code === '42501') throw new AppError('forbidden', 'Only a platform owner can change a school’s state.')
    throw error
  }
  return { school: await current(), changed: true }
}
