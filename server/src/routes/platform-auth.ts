// /api/platform/auth/* (the platform team's sign-in) and /api/platform/me.
//   POST /auth/sign-in   { email, password }   then
//   POST /auth/totp      { code }              always
//   POST /auth/sign-out
//   GET  /me
// and the enrolment through a one-time link (src/auth/platform-enrolment.ts; the first owner, task
// platform-owner-bootstrap):
//   POST /enrol/preview        { token }
//   POST /enrol/password       { token, password }
//   POST /enrol/totp/setup
//   POST /enrol/totp/confirm   { code }
import { Hono } from 'hono'
import { z } from 'zod'
import { platformMe, platformSignIn, platformSignOut, platformVerifyTotp } from '../auth/platform'
import { enrolTotpConfirm, enrolTotpSetup, previewEnrolment, startEnrolment } from '../auth/platform-enrolment'
import { MAX_PASSWORD_LENGTH, MIN_PASSWORD_LENGTH } from '../auth/password'
import { permission } from '../http/permission'
import type { AppEnv } from '../http/types'
import { validate } from '../http/validate'

export function platformAuthRoutes() {
  const r = new Hono<AppEnv>()
  r.post(
    '/auth/sign-in',
    permission('public'),
    validate(
      'json',
      z.object({ email: z.string().trim().min(3).max(254), password: z.string().min(1).max(MAX_PASSWORD_LENGTH) }),
    ),
    async (c) => c.json(await platformSignIn(c, c.req.valid('json'))),
  )
  r.post(
    '/auth/totp',
    permission('public'),
    validate('json', z.object({ code: z.string().regex(/^\d{6}$/) })),
    async (c) => c.json(await platformVerifyTotp(c, c.req.valid('json').code)),
  )
  r.post('/auth/sign-out', permission('public'), async (c) => c.json(await platformSignOut(c)))
  r.get('/me', permission('platform'), async (c) => c.json(await platformMe(c)))

  // The token is the link's fragment (32 random bytes, base64url), as for staff invites.
  const token = z.string().regex(/^[A-Za-z0-9_-]{43}$/, 'This link is not valid.')
  r.post('/enrol/preview', permission('public'), validate('json', z.object({ token })), async (c) =>
    c.json(await previewEnrolment(c, c.req.valid('json').token)),
  )
  r.post(
    '/enrol/password',
    permission('public'),
    validate(
      'json',
      z.object({
        token,
        password: z
          .string()
          .min(MIN_PASSWORD_LENGTH, `Use at least ${MIN_PASSWORD_LENGTH} characters.`)
          .max(MAX_PASSWORD_LENGTH),
      }),
    ),
    async (c) => c.json(await startEnrolment(c, c.req.valid('json'))),
  )
  // The enrolling session (its cookie) is checked inside: 'public' here means "no platform session needed yet".
  r.post('/enrol/totp/setup', permission('public'), async (c) => c.json(await enrolTotpSetup(c)))
  r.post(
    '/enrol/totp/confirm',
    permission('public'),
    validate('json', z.object({ code: z.string().regex(/^\d{6}$/) })),
    async (c) => c.json(await enrolTotpConfirm(c, c.req.valid('json').code)),
  )
  return r
}
