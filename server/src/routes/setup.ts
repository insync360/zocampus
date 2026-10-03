// The school's setup wizard and profile (Prompt 8; PLAT-5, CORE-7). Admin and principal (settings.school.*, fixed
// roles), the whole school only. Writes are idempotent, CSRF-checked and audited in the same transaction.
//
//   GET /setup                    SetupProgress: completed steps, done (in a row), what the school was seeded with
//   PUT /setup/steps/:step        { data } → SetupProgress; 409 conflict when an earlier step isn't done
//   GET /settings/profile         SchoolProfileData
//   PUT /settings/profile         partial SchoolProfileData → SchoolProfileData
import { Hono } from 'hono'
import { z } from 'zod'
import { SETUP_STEPS, type SetupStep } from '@shared/onboarding'
import { auditContextOf } from '../audit/audit'
import { signedIn } from '../auth/middleware'
import { withSchool } from '../db/school-scope'
import { completeIdempotentIn, idempotent } from '../http/idempotency'
import { permission } from '../http/permission'
import type { AppEnv } from '../http/types'
import { validate } from '../http/validate'
import { AppError } from '../lib/errors'
import { completeSetupStep, schoolProfile, setupProgress, updateSchoolProfile } from '../settings/setup'

const day = z.iso.date('Use a real date, YYYY-MM-DD.')
const label = z.string().trim().min(1).max(30)

/** What each step saves. */
const STEP_DATA = {
  profile: z.strictObject({}),
  year: z.strictObject({
    yearStart: day,
    yearEnd: day,
    terms: z
      .array(z.strictObject({ name: label, from: day, to: day }))
      .min(1)
      .max(4),
  }),
  classes: z.strictObject({
    classSubjects: z
      .record(z.string().max(40), z.array(z.string().max(100)).max(40))
      .refine((v) => Object.keys(v).length <= 30, 'At most 30 classes.'),
  }),
  staff: z.strictObject({ count: z.number().int().min(0).max(100_000) }),
  students: z.strictObject({ count: z.number().int().min(0).max(100_000) }),
  fees: z.strictObject({ skipped: z.boolean() }),
  messages: z.strictObject({
    channels: z.array(z.enum(['app', 'sms', 'whatsapp'])).max(3),
    languages: z.array(z.string().trim().min(1).max(30)).min(1).max(10),
    parentLanguage: z.string().trim().min(1).max(30),
  }),
} as const satisfies Record<SetupStep, z.ZodType>

const stepParam = z.strictObject({ step: z.enum(SETUP_STEPS) })
const stepBody = z.strictObject({ data: z.record(z.string(), z.unknown()) })

const profileBody = z.strictObject({
  name: z.string().trim().min(1, 'Enter the school name.').max(200).optional(),
  board: z.enum(['CBSE', 'ICSE', 'State board']).optional(),
  academicYear: z
    .string()
    .regex(/^\d{4}-\d{2}$/)
    .optional(),
  address: z.string().trim().min(1, 'Enter the address.').max(200).optional(),
  phone: z
    .string()
    .trim()
    .max(20)
    .refine((v) => {
      const digits = v.replace(/\D/g, '').length
      return digits >= 10 && digits <= 12
    }, 'Enter a 10-digit number (landlines with the STD code).')
    .optional(),
  email: z.email('Enter an email address, like office@school.in.').max(80).optional(),
  website: z.string().trim().max(80).optional(),
  financialYear: z.enum(['apr-mar', 'jan-dec']).optional(),
  languages: z.array(z.string().trim().min(1).max(30)).min(1, 'Choose at least one language.').max(10).optional(),
})

export function setupRoutes() {
  const r = new Hono<AppEnv>()

  r.get('/setup', permission('settings.school.view', { scope: 'school-only' }), async (c) => {
    const session = signedIn(c)
    return c.json(await withSchool(c.var.deps.db, session.schoolId, setupProgress))
  })

  r.put(
    '/setup/steps/:step',
    permission('settings.school.edit', { scope: 'school-only' }),
    idempotent(),
    validate('param', stepParam),
    validate('json', stepBody),
    async (c) => {
      const session = signedIn(c)
      const { step } = c.req.valid('param')
      const parsed = STEP_DATA[step].safeParse(c.req.valid('json').data)
      if (!parsed.success) {
        const issue = parsed.error.issues[0]!
        throw new AppError('validation_failed', issue.message, {
          details: parsed.error.issues.map((i) => ({
            path: ['data', ...i.path].join('.'),
            message: i.message,
            code: i.code,
          })),
        })
      }
      const ctx = auditContextOf(c)
      const body = await withSchool(
        c.var.deps.db,
        session.schoolId,
        async (scope) => {
          const progress = await completeSetupStep(scope, ctx, {
            step,
            data: parsed.data as Record<string, unknown>,
            userId: session.userId,
            now: c.var.deps.clock.now(),
          })
          await completeIdempotentIn(c, scope.tx, 200, progress)
          return progress
        },
        { userId: session.userId, role: session.activeRole },
      )
      return c.json(body, 200)
    },
  )

  r.get('/settings/profile', permission('settings.school.view', { scope: 'school-only' }), async (c) => {
    const session = signedIn(c)
    return c.json(await withSchool(c.var.deps.db, session.schoolId, schoolProfile))
  })

  r.put(
    '/settings/profile',
    permission('settings.school.edit', { scope: 'school-only' }),
    idempotent(),
    validate('json', profileBody),
    async (c) => {
      const session = signedIn(c)
      const ctx = auditContextOf(c)
      const body = await withSchool(
        c.var.deps.db,
        session.schoolId,
        async (scope) => {
          const profile = await updateSchoolProfile(scope, ctx, c.req.valid('json'))
          await completeIdempotentIn(c, scope.tx, 200, profile)
          return profile
        },
        { userId: session.userId, role: session.activeRole },
      )
      return c.json(body, 200)
    },
  )

  return r
}
