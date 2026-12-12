// Onboarding a school (Prompt 8; PRD PLAT-4, CORE-7): the platform console's "Onboard school" wizard ends here.
//
// One platform_app transaction (withPlatform):
//   1. create_school(...) (migration 0008, SECURITY DEFINER): the schools row, always in Draft, and the seed built by
//      shared/onboarding.ts buildOnboardingSeed (2026-27, classes and sections from the template, the board's
//      subjects, the state's holidays, the EN/HI/KN templates, the number series), the default permission table, and
//      a platform_audit row per step.
//   2. With startSetup: Draft → Setup through transition_school (the same checks as the console's button: the plan
//      and price are recorded), so the invited admin can sign in (nobody signs in to a Draft school).
//   3. The first admin's invite (src/auth/platform-invites.ts), delivered once the transaction has committed.
// Why a function and not plain SQL here: platform_app has no write grant on school tables (the leak suite fails on
// any platform_app write policy), app_user can't create schools, and one transaction can't span the two roles' pools.
//
// Idempotent: the wizard makes the school's id when it opens and sends it with Create. A retry with the same id and
// subdomain finds the school and changes nothing (create_school returns false); the route's Idempotency-Key replays
// the stored response on top of that.
import { sql } from 'drizzle-orm'
import { BOARD_LABEL, classTemplate, defaultGradingFor, isIndianState } from '@shared/onboarding-catalog'
import {
  buildOnboardingSeed,
  gstinProblem,
  normalizeGstin,
  ONBOARDING_YEAR,
  subdomainProblem,
  type OnboardSchoolRequest,
  type OnboardSchoolResponse,
  type SubdomainAvailability,
} from '@shared/onboarding'
import { isLifecycleState } from '@shared/lifecycle'
import { DEFAULT_OFF_MODULES, MODULE_KEYS, V1_1_MODULES } from '@shared/modules'
import { adminContact, inviteDeliverable, prepareAdminInvite, type PreparedInvite } from '../auth/platform-invites'
import { normalizeEmail, normalizePhone } from '../auth/phone'
import type { PlatformTx } from '../db/school-scope'
import type { AppDeps } from '../http/types'
import { AppError, pgCodeOf } from '../lib/errors'
import { uuidv7 } from '../lib/uuid'
import { transitionSchool } from './schools'

const invalid = (path: string, message: string) =>
  new AppError('validation_failed', message, { details: [{ path, message, code: 'custom' }] })

const TAKEN = 'Another school already uses that address. Choose another.'

/** Whether a subdomain can be had: the format rules, the reserved words, and not taken. */
export async function subdomainAvailability(tx: PlatformTx, name: string): Promise<SubdomainAvailability> {
  const subdomain = name.trim().toLowerCase()
  const problem = subdomainProblem(subdomain)
  if (problem) return { subdomain, available: false, problem }
  const { rows } = await tx.execute(sql`SELECT 1 FROM schools WHERE subdomain = ${subdomain}`)
  return rows.length ? { subdomain, available: false, problem: TAKEN } : { subdomain, available: true, problem: null }
}

/** Only an enabled owner changes schools; support reads the console only. */
export async function requireOwner(tx: PlatformTx, platformUserId: string, what: string): Promise<void> {
  const { rows } = await tx.execute<{ role: string }>(
    sql`SELECT role FROM platform_users WHERE id = ${platformUserId} AND disabled_at IS NULL`,
  )
  if (rows[0]?.role !== 'owner') throw new AppError('forbidden', `Only a platform owner can ${what}.`)
}

/** Checks the request beyond its zod shape (the rules shared with the wizard); returns the normalised values. */
export function checkOnboarding(request: OnboardSchoolRequest) {
  const subdomain = request.subdomain.trim().toLowerCase()
  const subdomainIssue = subdomainProblem(subdomain)
  if (subdomainIssue) throw invalid('subdomain', subdomainIssue)
  if (!isIndianState(request.state)) throw invalid('state', 'Choose the state from the list.')
  const gstin = request.gstin?.trim() ? normalizeGstin(request.gstin) : null
  if (gstin) {
    const problem = gstinProblem(gstin, request.state)
    if (problem) throw invalid('gstin', problem)
  }
  if (!classTemplate(request.classTemplate)) throw invalid('classTemplate', 'Choose a class template.')
  const contactPhone = normalizePhone(request.contactPhone)
  if (!contactPhone) throw invalid('contactPhone', 'Enter the school’s 10-digit mobile number.')
  const contactEmail = normalizeEmail(request.contactEmail)
  if (!contactEmail) throw invalid('contactEmail', 'Enter an email address, like office@school.in.')
  const refused = request.modulesOff.filter((m) => !MODULE_KEYS.includes(m))
  if (refused.length) throw invalid('modulesOff', 'Unknown module.')
  adminContact(request.admin) // throws on a bad address
  return { subdomain, gstin, contactPhone, contactEmail }
}

/** A concurrent request with the same school id committed first: the route answers it as a retry. */
export class RetryConflict extends Error {
  override name = 'RetryConflict'
}

function constraintOf(error: unknown): string | undefined {
  let current: unknown = error
  for (let depth = 0; depth < 5 && current && typeof current === 'object'; depth++) {
    const constraint = (current as { constraint?: unknown }).constraint
    if (typeof constraint === 'string') return constraint
    current = (current as { cause?: unknown }).cause
  }
  return undefined
}

/** The school a finished request made, read in a fresh transaction (after a RetryConflict). */
export function existingSchool(tx: PlatformTx, schoolId: string): Promise<OnboardSchoolResponse> {
  return existing(tx, schoolId)
}

export interface Onboarded {
  response: OnboardSchoolResponse
  invite: PreparedInvite | null
}

export async function onboardSchool(
  tx: PlatformTx,
  deps: Pick<AppDeps, 'auth' | 'config' | 'clock' | 'log' | 'messaging'>,
  input: { request: OnboardSchoolRequest; platformUserId: string; requestId: string },
): Promise<Onboarded> {
  const { request, platformUserId, requestId } = input
  await requireOwner(tx, platformUserId, 'onboard a school')
  const checked = checkOnboarding(request)
  const now = deps.clock.now()
  const ids = () => uuidv7(now.getTime())
  const seed = buildOnboardingSeed({
    board: request.board,
    state: request.state,
    classTemplate: request.classTemplate,
    yearLabel: ONBOARDING_YEAR,
    ids,
  })
  // The school's own preferences start with its contact and modules (v1.1 modules stay off: not a real school's; a
  // default-off module such as Admissions is written off too, until the school's admin switches it on).
  const modules = Object.fromEntries([
    ...request.modulesOff.map((m) => [m, false] as const),
    ...V1_1_MODULES.map((m) => [m, false] as const),
    ...DEFAULT_OFF_MODULES.map((m) => [m, false] as const),
  ])
  const school = {
    name: request.name.trim(),
    subdomain: checked.subdomain,
    board: BOARD_LABEL[request.board],
    city: request.city.trim(),
    state: request.state,
    address: request.address.trim(),
    gstin: checked.gstin,
    plan: request.plan,
    monthly_price_paise: request.monthlyPricePaise,
    annual_discount_pct: request.plan === 'annual' ? request.annualDiscountPct : 0,
    grading_scheme: defaultGradingFor(request.board),
    settings: {
      modules,
      profile: { phone: checked.contactPhone, email: checked.contactEmail, financialYear: 'apr-mar' },
    },
  }
  const payload = {
    academic_year: { id: seed.academicYear.id, label: seed.academicYear.label, starts_on: seed.academicYear.startsOn },
    classes: seed.classes.map((c) => ({ id: c.id, name: c.name, sort_order: c.sortOrder })),
    sections: seed.sections.map((s) => ({ id: s.id, class_id: s.classId, name: s.name })),
    subjects: seed.subjects.map((s) => ({ id: s.id, name: s.name, code: s.code, short_name: s.shortName })),
    holidays: seed.holidays,
    templates: seed.templates,
    number_series: seed.numberSeries.map((n) => ({
      id: n.id,
      kind: n.kind,
      financial_year: n.financialYear,
      next_value: n.nextValue,
    })),
  }

  let created: boolean
  try {
    const { rows } = await tx.execute<{ created: boolean }>(sql`
      SELECT create_school(${request.schoolId}::uuid, ${platformUserId}::uuid, ${requestId},
                           ${JSON.stringify(school)}::jsonb, ${JSON.stringify(payload)}::jsonb) AS created`)
    created = rows[0]!.created
  } catch (error) {
    const code = pgCodeOf(error)
    const constraint = constraintOf(error)
    if (code === '23505' && constraint === 'schools_subdomain_key') {
      throw new AppError('subdomain_taken', TAKEN, { details: [{ path: 'subdomain', message: TAKEN }] })
    }
    // A concurrent retry with the same id made the school first: answer as a retry does.
    if (code === '23505' && constraint === 'schools_pkey') throw new RetryConflict()
    if (code === 'OB001')
      throw new AppError(
        'conflict',
        'This onboarding already created its school (with another subdomain). Open it from the schools list.',
        { details: { schoolId: request.schoolId } },
      )
    if (code === '42501') throw new AppError('forbidden', 'Only a platform owner can onboard a school.')
    throw error
  }

  if (!created) return { response: await existing(tx, request.schoolId), invite: null }

  // Nobody signs in to a Draft school, so the invite goes out only with the move to Setup; a school left in Draft
  // gets its invite from Settings once it is moved.
  let invite: PreparedInvite | null = null
  let inviteNotSent: 'channel_not_configured' | undefined
  let lifecycleState: 'draft' | 'setup' = 'draft'
  if (request.startSetup) {
    await transitionSchool(tx, {
      schoolId: request.schoolId,
      request: { to: 'setup', reason: 'Onboarding complete: the school sets itself up' },
      platformUserId,
      requestId,
      now,
    })
    lifecycleState = 'setup'
    // Honest sending (Dec 2026): when nothing here can deliver on the admin's channel (production with no provider),
    // the school is still created and moved to Setup, but no invite is written (nothing pending that went nowhere);
    // the console says so and the owner copies a link from the school's Settings tab instead.
    if (inviteDeliverable(deps, request.admin.channel)) {
      invite = await prepareAdminInvite(tx, deps, {
        schoolId: request.schoolId,
        platformUserId,
        requestId,
        ...request.admin,
      })
    } else {
      inviteNotSent = 'channel_not_configured'
    }
  }
  return {
    response: {
      schoolId: request.schoolId,
      subdomain: checked.subdomain,
      lifecycleState,
      created: true,
      seeded: {
        classes: seed.classes.length,
        sections: seed.sections.length,
        subjects: seed.subjects.length,
        holidays: seed.holidays.length,
        templates: seed.templates.length,
        numberSeries: seed.numberSeries.length,
      },
      invite: invite && { channel: invite.channel, expiresAt: invite.expiresAt },
      ...(inviteNotSent ? { inviteNotSent } : {}),
    },
    invite,
  }
}

/** A retry: the school this id already made, counted from the database (nothing is written again). */
async function existing(tx: PlatformTx, schoolId: string): Promise<OnboardSchoolResponse> {
  const { rows } = await tx.execute<{
    subdomain: string
    lifecycle_state: string
    classes: number
    sections: number
    subjects: number
    holidays: number
    templates: number
    series: number
  }>(sql`
    SELECT s.subdomain, s.lifecycle_state,
           (SELECT count(*) FROM classes x WHERE x.school_id = s.id)::int AS classes,
           (SELECT count(*) FROM sections x WHERE x.school_id = s.id)::int AS sections,
           (SELECT count(*) FROM subjects x WHERE x.school_id = s.id)::int AS subjects,
           (SELECT count(*) FROM holidays x WHERE x.school_id = s.id)::int AS holidays,
           (SELECT count(*) FROM message_templates x WHERE x.school_id = s.id)::int AS templates,
           (SELECT count(*) FROM number_series x WHERE x.school_id = s.id)::int AS series
      FROM schools s WHERE s.id = ${schoolId}`)
  const r = rows[0]!
  return {
    schoolId,
    subdomain: r.subdomain,
    lifecycleState: isLifecycleState(r.lifecycle_state) ? r.lifecycle_state : 'draft',
    created: false,
    seeded: {
      classes: r.classes,
      sections: r.sections,
      subjects: r.subjects,
      holidays: r.holidays,
      templates: r.templates,
      numberSeries: r.series,
    },
    invite: null,
  }
}
