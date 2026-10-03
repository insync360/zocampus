// The notification centre and web push (Prompt 15; PRD COM-2). Contract: shared/notifications.ts.
//
//   GET  /notifications                  the person's items, newest first        ?limit=1..50 (20) ?cursor=<nextCursor>
//   GET  /notifications/unread-count     { unread }
//   POST /notifications/:id/read         marks one read                          → { id, readAt }; 404 if not theirs
//   POST /notifications/read-all         marks all read                          → { updated }
//   GET  /push/config                    the VAPID public key to subscribe with  → { publicKey } (null: no push here)
//   POST /push/subscriptions             this device's PushSubscription          → 201 { id }; 409 if the endpoint is
//                                        another person's with different keys; 20 an hour per person; a person keeps
//                                        their newest 10 devices
//   POST /push/subscriptions/remove      { endpoint }: unsubscribe this device   → { removed }
//
// Anyone signed in, for themselves only: the user always comes from the session, never the request, and every query
// filters by it (one person never sees or changes another's items or devices; a 404 doesn't say whether an id
// exists). The transactions name the actor, so migration 0014's RESTRICTIVE policy applies too. Sign-out removes the
// session's subscriptions (routes/auth.ts).
import { Hono } from 'hono'
import { z } from 'zod'
import {
  isPushEndpoint,
  NOTIFICATION_PAGE_DEFAULT,
  NOTIFICATION_PAGE_MAX,
  P256DH_PATTERN,
  PUSH_AUTH_PATTERN,
  type PushConfig,
} from '@shared/notifications'
import { signedIn } from '../auth/middleware'
import type { SessionRow } from '../auth/sessions'
import { withSchool, type SchoolScope } from '../db/school-scope'
import { completeIdempotentIn, idempotent } from '../http/idempotency'
import { permission } from '../http/permission'
import { rateLimit } from '../http/rate-limit'
import type { AppEnv } from '../http/types'
import { validate } from '../http/validate'
import { AppError } from '../lib/errors'
import {
  listNotifications,
  markAllRead,
  markRead,
  removeSubscription,
  saveSubscription,
  unreadCount,
} from '../notifications/store'
import type { Context } from 'hono'

const listQuery = z.strictObject({
  limit: z.coerce.number().int().min(1).max(NOTIFICATION_PAGE_MAX).default(NOTIFICATION_PAGE_DEFAULT),
  cursor: z.string().max(200).optional(),
})

const endpoint = z.string().max(1024).refine(isPushEndpoint, 'This is not a browser push service address.')

const subscription = z.object({
  endpoint,
  keys: z.object({
    p256dh: z.string().regex(P256DH_PATTERN, 'Not a push key.'),
    auth: z.string().regex(PUSH_AUTH_PATTERN, 'Not a push secret.'),
  }),
  // PushSubscription.toJSON() also carries expirationTime (usually null); nothing else is kept.
  expirationTime: z.number().nullable().optional(),
})

/** As the signed-in person, in their school: their transactions name them, so the per-person policy applies. */
function asPerson<T>(c: Context<AppEnv>, session: SessionRow, fn: (scope: SchoolScope) => Promise<T>): Promise<T> {
  return withSchool(c.var.deps.db, session.schoolId, fn, { userId: session.userId, role: session.activeRole })
}

export function notificationRoutes() {
  const r = new Hono<AppEnv>()

  r.get('/notifications', permission('signed_in'), validate('query', listQuery), async (c) => {
    const session = signedIn(c)
    const q = c.req.valid('query')
    return c.json(await asPerson(c, session, (scope) => listNotifications(scope, session.userId, q)))
  })

  r.get('/notifications/unread-count', permission('signed_in'), async (c) => {
    const session = signedIn(c)
    return c.json({ unread: await asPerson(c, session, (scope) => unreadCount(scope, session.userId)) })
  })

  r.post('/notifications/read-all', permission('signed_in'), idempotent(), async (c) => {
    const session = signedIn(c)
    const body = await asPerson(c, session, async (scope) => {
      const result = { updated: await markAllRead(scope, session.userId, c.var.deps.clock.now()) }
      await completeIdempotentIn(c, scope.tx, 200, result)
      return result
    })
    return c.json(body)
  })

  r.post(
    '/notifications/:id/read',
    permission('signed_in'),
    idempotent(),
    validate('param', z.object({ id: z.uuid() })),
    async (c) => {
      const session = signedIn(c)
      const { id } = c.req.valid('param')
      const body = await asPerson(c, session, async (scope) => {
        const result = await markRead(scope, session.userId, id, c.var.deps.clock.now())
        if (!result) throw new AppError('not_found', 'Notification not found.')
        await completeIdempotentIn(c, scope.tx, 200, result)
        return result
      })
      return c.json(body)
    },
  )

  r.get('/push/config', permission('signed_in'), (c) => {
    const body: PushConfig = { publicKey: c.var.deps.messaging.pushPublicKey }
    return c.json(body)
  })

  r.post(
    '/push/subscriptions',
    permission('signed_in'),
    // A browser subscribes once per sign-in; this leaves room for retries and key changes, not for flooding.
    rateLimit({ name: 'push-subscribe', limit: 20, windowSeconds: 3600, by: 'user' }),
    idempotent(),
    validate('json', subscription),
    async (c) => {
      const session = signedIn(c)
      const input = c.req.valid('json')
      if (!c.var.deps.messaging.pushPublicKey) {
        throw new AppError('service_unavailable', 'Notifications to devices are not set up on this server.')
      }
      // Without an actor: taking over this browser's row from the person who used it before is allowed (keys match).
      const body = await withSchool(c.var.deps.db, session.schoolId, async (scope) => {
        const result = await saveSubscription(
          scope,
          {
            userId: session.userId,
            sessionId: session.id,
            endpoint: input.endpoint,
            p256dh: input.keys.p256dh,
            auth: input.keys.auth,
          },
          c.var.deps.clock.now(),
        )
        // Another person's device (different keys): don't say more.
        if (!result) throw new AppError('conflict', 'This device is already set up for notifications.')
        await completeIdempotentIn(c, scope.tx, 201, result)
        return result
      })
      return c.json(body, 201)
    },
  )

  r.post(
    '/push/subscriptions/remove',
    permission('signed_in'),
    idempotent(),
    validate('json', z.object({ endpoint: z.string().max(1024) })),
    async (c) => {
      const session = signedIn(c)
      const { endpoint: address } = c.req.valid('json')
      const body = await asPerson(c, session, async (scope) => {
        const result = { removed: await removeSubscription(scope, session.userId, address) }
        await completeIdempotentIn(c, scope.tx, 200, result)
        return result
      })
      return c.json(body)
    },
  )

  return r
}
