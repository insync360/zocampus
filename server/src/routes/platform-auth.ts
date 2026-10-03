// /api/platform/auth/* (the platform team's sign-in) and /api/platform/me.
//   POST /auth/sign-in   { email, password }   then
//   POST /auth/totp      { code }              always
//   POST /auth/sign-out
//   GET  /me
import { Hono } from 'hono'
import { z } from 'zod'
import { platformMe, platformSignIn, platformSignOut, platformVerifyTotp, requirePlatformUser } from '../auth/platform'
import { MAX_PASSWORD_LENGTH } from '../auth/password'
import type { AppEnv } from '../http/types'
import { validate } from '../http/validate'

export function platformAuthRoutes() {
  const r = new Hono<AppEnv>()
  r.post(
    '/auth/sign-in',
    validate(
      'json',
      z.object({ email: z.string().trim().min(3).max(254), password: z.string().min(1).max(MAX_PASSWORD_LENGTH) }),
    ),
    async (c) => c.json(await platformSignIn(c, c.req.valid('json'))),
  )
  r.post('/auth/totp', validate('json', z.object({ code: z.string().regex(/^\d{6}$/) })), async (c) =>
    c.json(await platformVerifyTotp(c, c.req.valid('json').code)),
  )
  r.post('/auth/sign-out', async (c) => c.json(await platformSignOut(c)))
  r.get('/me', requirePlatformUser(), async (c) => c.json(await platformMe(c)))
  return r
}
