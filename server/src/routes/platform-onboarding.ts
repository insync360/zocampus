// /api/platform/* onboarding and per-school settings (Prompt 8; PLAT-4, PLAT-5, CORE-7). Platform team only
// (permission('platform')), as platform_app (withPlatform). Writes are owner-only (support gets 403) and idempotent.
//
//   GET  /subdomain-availability?name=      { subdomain, available, problem }
//   POST /schools                           OnboardSchoolRequest → 201 OnboardSchoolResponse (200 on a retry)
//   POST /schools/:id/admin-invite          { name, channel, email?, phone? } → 201 { staffId, channel, expiresAt }
//                                           (409 channel_not_configured when nothing here can deliver on that channel)
//   POST /schools/:id/admin-invite/link     the same invite, nothing sent: 201 { ..., name, link }, the link this once
//   GET  /schools/:id/settings              PlatformSchoolSettingsView
//   PUT  /schools/:id/settings              PlatformSchoolSettingsUpdate → PlatformSchoolSettingsView
//
// The invite link is sent once the transaction has committed (the OtpSender; logged on staging with AUTH_LOG_CODES).
// A copied link (src/auth/platform-invites.ts) is never sent, logged or kept: the response is its only copy.
import { Hono, type Context } from 'hono'
import { z } from 'zod'
import {
  BRAND_ACCENTS,
  MAX_ANNUAL_DISCOUNT_PCT,
  MESSAGING_CHANNELS,
  NUMBER_FORMAT_MAX,
  SCHOOL_LANGUAGES,
  SUBDOMAIN_MAX,
} from '@shared/onboarding'
import { CLASS_TEMPLATES, GRADING_SCHEME_KEYS } from '@shared/onboarding-catalog'
import { MODULE_KEYS } from '@shared/modules'
import { PAYMENT_MODES } from '@shared/uat'
import { inviteDeliverable, prepareAdminInvite } from '../auth/platform-invites'
import { withPlatform, type PlatformDatabase } from '../db/school-scope'
import { idempotent } from '../http/idempotency'
import { permission } from '../http/permission'
import { rateLimit, type RateLimitRule } from '../http/rate-limit'
import type { AppEnv } from '../http/types'
import { validate } from '../http/validate'
import { AppError } from '../lib/errors'
import {
  existingSchool,
  onboardSchool,
  requireOwner,
  RetryConflict,
  subdomainAvailability,
} from '../platform/onboarding'
import { schoolSettingsView, updateSchoolSettings } from '../platform/school-settings'

function platformDb(c: Context<AppEnv>): PlatformDatabase {
  const db = c.var.deps.platformDb
  if (!db) throw new AppError('service_unavailable', 'The platform console is not configured here.')
  return db
}

function platformUser(c: Context<AppEnv>): string {
  const id = c.var.platformUserId
  if (!id) throw new AppError('unauthorized', 'Sign in to the platform console.')
  return id
}

/**
 * First-admin invites, sent or copied, per platform user: the school side's INVITES_PER_PERSON (60 per 15 minutes),
 * counted on the platform session (platform users have no school userId, so a by-'user' rule would never apply).
 */
export const ADMIN_INVITES_PER_PLATFORM_USER: RateLimitRule = {
  name: 'platform-admin-invites',
  limit: 60,
  windowSeconds: 15 * 60,
  by: 'platform_user',
}

const text = (max: number) => z.string().trim().min(1).max(max)
const byId = z.strictObject({ id: z.uuid() })
const availabilityQuery = z.strictObject({ name: z.string().max(100) })
const admin = z.strictObject({
  name: text(100),
  channel: z.enum(['email', 'phone']),
  email: z.string().max(254).optional(),
  phone: z.string().max(20).optional(),
})
const onboardBody = z.strictObject({
  schoolId: z.uuid(),
  name: text(200),
  board: z.enum(['cbse', 'icse', 'state']),
  city: text(100),
  state: text(60),
  address: text(300),
  gstin: z.string().max(20).optional(),
  contactPhone: z.string().max(20),
  contactEmail: z.string().max(254),
  subdomain: z.string().max(SUBDOMAIN_MAX + 10),
  plan: z.enum(['monthly', 'annual']),
  // ₹1 to ₹10,00,000 a month, in paise.
  monthlyPricePaise: z.number().int().min(100).max(100_000_000),
  annualDiscountPct: z.number().int().min(0).max(MAX_ANNUAL_DISCOUNT_PCT),
  modulesOff: z.array(z.enum(MODULE_KEYS)).max(MODULE_KEYS.length),
  classTemplate: z.enum(CLASS_TEMPLATES.map((t) => t.id) as [string, ...string[]]),
  admin,
  startSetup: z.boolean(),
})
const settingsBody = z.strictObject({
  branding: z.strictObject({ accent: z.enum(BRAND_ACCENTS) }).optional(),
  gradingScheme: z.enum(GRADING_SCHEME_KEYS).optional(),
  numberFormats: z
    .strictObject({
      receipt: z.string().max(NUMBER_FORMAT_MAX + 10),
      tc: z.string().max(NUMBER_FORMAT_MAX + 10),
      invoice: z.string().max(NUMBER_FORMAT_MAX + 10),
    })
    .optional(),
  languages: z.array(z.enum(SCHOOL_LANGUAGES)).min(1).max(SCHOOL_LANGUAGES.length).optional(),
  channels: z.array(z.enum(MESSAGING_CHANNELS)).max(MESSAGING_CHANNELS.length).optional(),
  // Up to ₹10 crore a month, in paise.
  messagingCapPaise: z.number().int().min(0).max(10_000_000_000).optional(),
  markupPct: z.number().int().min(0).max(100).optional(),
  uatWhitelist: z
    .strictObject({
      phones: z.array(z.string().max(20)).max(100),
      emails: z.array(z.string().max(254)).max(100),
    })
    .optional(),
  // Prompt 11: the configured mode; the gateway runs live only once the school is (shared/uat.ts).
  paymentMode: z.enum(PAYMENT_MODES).optional(),
})

export function platformOnboardingRoutes() {
  const r = new Hono<AppEnv>()

  r.get('/subdomain-availability', permission('platform'), validate('query', availabilityQuery), async (c) => {
    const { name } = c.req.valid('query')
    return c.json(await withPlatform(platformDb(c), (tx) => subdomainAvailability(tx, name)))
  })

  r.post('/schools', permission('platform'), idempotent(), validate('json', onboardBody), async (c) => {
    const request = c.req.valid('json')
    const result = await withPlatform(platformDb(c), (tx) =>
      onboardSchool(tx, c.var.deps, { request, platformUserId: platformUser(c), requestId: c.var.requestId }),
    ).catch(async (error: unknown) => {
      if (!(error instanceof RetryConflict)) throw error
      // Another request with this school id won the race: answer as its retry (no second invite).
      return {
        response: await withPlatform(platformDb(c), (tx) => existingSchool(tx, request.schoolId)),
        invite: null,
      }
    })
    // Committed: now the link may go out.
    await result.invite?.deliver()
    c.var.deps.auth.schools.forget(result.response.subdomain)
    c.var.log.info(
      { school_id: result.response.schoolId, created: result.response.created, state: result.response.lifecycleState },
      'school onboarded',
    )
    return c.json(result.response, result.response.created ? 201 : 200)
  })

  r.post(
    '/schools/:id/admin-invite',
    permission('platform'),
    rateLimit(ADMIN_INVITES_PER_PLATFORM_USER),
    idempotent(),
    validate('param', byId),
    validate('json', admin),
    async (c) => {
      const { id } = c.req.valid('param')
      const body = c.req.valid('json')
      // Honest sending: with no provider for the channel and no log or outbox to show the link (production today), the
      // link would go nowhere while the console said "Invite pending". Refused before anything is written.
      if (!inviteDeliverable(c.var.deps, body.channel)) {
        throw new AppError(
          'channel_not_configured',
          `Nothing can send ${body.channel === 'email' ? 'email' : 'SMS'} here yet, so the invite would never arrive. Choose “Copy a link to share myself” instead.`,
        )
      }
      const invite = await withPlatform(platformDb(c), async (tx) => {
        await requireOwner(tx, platformUser(c), 'invite a school’s admin')
        // Only the first admin, and only once the school is in Setup: invite_school_admin refuses otherwise (409).
        return prepareAdminInvite(tx, c.var.deps, {
          schoolId: id,
          platformUserId: platformUser(c),
          requestId: c.var.requestId,
          ...body,
        })
      })
      await invite.deliver()
      return c.json({ staffId: invite.staffId, channel: invite.channel, expiresAt: invite.expiresAt }, 201)
    },
  )

  // "Copy link": the same invite (owner only, same lifecycle and first-admin rules, revokes the earlier pending one),
  // nothing sent. The idempotency key keeps no body (a replay gets 409 and no link) and the answer is never cached.
  r.post(
    '/schools/:id/admin-invite/link',
    permission('platform'),
    rateLimit(ADMIN_INVITES_PER_PLATFORM_USER),
    idempotent({ storeBody: false }),
    validate('param', byId),
    validate('json', admin),
    async (c) => {
      const { id } = c.req.valid('param')
      const invite = await withPlatform(platformDb(c), async (tx) => {
        await requireOwner(tx, platformUser(c), 'invite a school’s admin')
        return prepareAdminInvite(tx, c.var.deps, {
          schoolId: id,
          platformUserId: platformUser(c),
          requestId: c.var.requestId,
          ...c.req.valid('json'),
          delivery: 'link',
        })
      })
      c.header('cache-control', 'no-store')
      return c.json(
        {
          staffId: invite.staffId,
          channel: invite.channel,
          expiresAt: invite.expiresAt,
          name: invite.name,
          link: invite.link!,
        },
        201,
      )
    },
  )

  r.get('/schools/:id/settings', permission('platform'), validate('param', byId), async (c) => {
    const { id } = c.req.valid('param')
    return c.json(await withPlatform(platformDb(c), (tx) => schoolSettingsView(tx, id, c.var.deps.clock.now())))
  })

  r.put(
    '/schools/:id/settings',
    permission('platform'),
    idempotent(),
    validate('param', byId),
    validate('json', settingsBody),
    async (c) => {
      const { id } = c.req.valid('param')
      const view = await withPlatform(platformDb(c), (tx) =>
        updateSchoolSettings(tx, {
          schoolId: id,
          update: c.req.valid('json'),
          platformUserId: platformUser(c),
          requestId: c.var.requestId,
          now: c.var.deps.clock.now(),
        }),
      )
      return c.json(view, 200)
    },
  )

  return r
}
