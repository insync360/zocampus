// /api/dev/* exists only with NODE_ENV=development or test (app.ts mounts it only when the outbox exists, which
// createAuthDeps makes only outside production).
//   GET    /api/dev/outbox?to=+919845022187   the codes and invite links the log sender "sent", newest last
//   DELETE /api/dev/outbox                    empties it
import { Hono } from 'hono'
import type { DevOutbox } from '../auth/otp-sender'
import { normalizeIdentifier } from '../auth/phone'
import { permission } from '../http/permission'
import type { AppEnv } from '../http/types'

export function devRoutes(outbox: DevOutbox) {
  const r = new Hono<AppEnv>()
  r.get('/outbox', permission('public'), (c) => {
    const raw = c.req.query('to')
    const to = raw ? (normalizeIdentifier(raw)?.value ?? raw) : undefined
    return c.json({ messages: outbox.list(to) })
  })
  r.delete('/outbox', permission('public'), (c) => {
    outbox.clear()
    return c.json({ cleared: true })
  })
  return r
}
