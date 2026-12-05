// The app's push devices (native app Phase 0, lane 0c; migration 0041). The app's counterpart of the web push
// subscriptions in routes/notifications.ts, with the same access: anyone signed in, for themselves only.
//
//   PUT    /push/devices   { fcmToken, platform, variant }   registers this install for the person and their session,
//                          moving the row if the token was already registered (the next sign-in, another person on the
//                          phone)                                                            → 204
//   DELETE /push/devices   { fcmToken }                      removes this person's own row, and nothing else  → 204
//
// The person and school come from the session, never the request. `variant` must be this server's own (staging or
// production): a staging build's token is minted by the staging Firebase project, so it must never be stored by, or
// pushed to from, the other environment. A token is unique per school: presenting one re-binds this school's row for
// it to the caller (the token is the secret, as a web push endpoint with its keys is), and never touches another
// school's row.
import { Hono } from 'hono'
import { z } from 'zod'
import { signedIn } from '../auth/middleware'
import { withSchool } from '../db/school-scope'
import { permission } from '../http/permission'
import { rateLimit } from '../http/rate-limit'
import type { AppEnv } from '../http/types'
import { validate } from '../http/validate'
import { AppError } from '../lib/errors'
import { removeDevice, saveDevice } from '../notifications/devices'

const fcmToken = z.string().min(1).max(4096)

const register = z.strictObject({
  fcmToken,
  platform: z.enum(['android', 'ios']),
  variant: z.enum(['staging', 'production']),
})

export function pushDeviceRoutes() {
  const r = new Hono<AppEnv>()

  r.put(
    '/push/devices',
    permission('signed_in'),
    // An app registers once per sign-in and when Firebase rotates its token; this leaves room for retries only.
    rateLimit({ name: 'push-device-register', limit: 30, windowSeconds: 3600, by: 'user' }),
    validate('json', register),
    async (c) => {
      const session = signedIn(c)
      const input = c.req.valid('json')
      if (input.variant !== c.var.deps.config.push.variant) {
        throw new AppError('bad_request', `This server only takes ${c.var.deps.config.push.variant} app builds.`)
      }
      // Without an actor: taking over this install's row from the person who used it before is allowed.
      await withSchool(c.var.deps.db, session.schoolId, (scope) =>
        saveDevice(
          scope,
          {
            userId: session.userId,
            sessionId: session.id,
            fcmToken: input.fcmToken,
            platform: input.platform,
            variant: input.variant,
          },
          c.var.deps.clock.now(),
        ),
      )
      return c.body(null, 204)
    },
  )

  r.delete(
    '/push/devices',
    permission('signed_in'),
    rateLimit({ name: 'push-device-remove', limit: 30, windowSeconds: 3600, by: 'user' }),
    validate('json', z.strictObject({ fcmToken })),
    async (c) => {
      const session = signedIn(c)
      const input = c.req.valid('json')
      await withSchool(
        c.var.deps.db,
        session.schoolId,
        (scope) => removeDevice(scope, session.userId, input.fcmToken),
        {
          userId: session.userId,
          role: session.activeRole,
        },
      )
      return c.body(null, 204)
    },
  )

  return r
}
