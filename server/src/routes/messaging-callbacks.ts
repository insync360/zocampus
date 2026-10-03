// Delivery callbacks from messaging providers (Prompt 21; PRD COM-3). Mounted at /api/webhooks/messaging (app.ts):
//
//   POST /api/webhooks/messaging/:provider   a provider's status reports (sent, delivered, read, failed)
//   GET  /api/webhooks/messaging/:provider   a provider's webhook subscription check (Meta's hub.challenge), if it has one
//
// Public by necessity (the provider calls it, with no session or cookie, for every school at once), so the request's
// signature IS the permission: the provider's CallbackVerifier checks it over the raw body before anything in the body
// is read, and an unknown provider or a bad signature gets nothing but a 404 or 401. A verified report moves the
// message's delivery_status forward through record_message_delivery (migration 0017), the only write a callback can
// make: it can't create, bill or delete anything, and replays change nothing. No rate limit: a provider sends bursts
// from a few addresses, and an unsigned request costs one HMAC. Bodies are capped by the app's 1 MB limit.
//
// Verifiers wired today: "log" (the logging stub's STUB signature, development and tests only). A real provider adds
// its own when its adapter is built (docs/backend/messaging.md).
import { Hono } from 'hono'
import { sql } from 'drizzle-orm'
import { permission } from '../http/permission'
import type { AppEnv } from '../http/types'
import { AppError } from '../lib/errors'
import type { CallbackVerifier, DeliveryReport } from '../messaging/providers'

const PROVIDER = /^[a-z0-9-]{2,30}$/

function verifierOf(c: { var: AppEnv['Variables'] }, name: string): CallbackVerifier {
  const verifier = PROVIDER.test(name) ? c.var.deps.messaging.callbacks.get(name) : undefined
  if (!verifier) throw new AppError('not_found', 'Not found.')
  return verifier
}

export function messagingCallbackRoutes() {
  const r = new Hono<AppEnv>()

  r.get('/:provider', permission('public'), (c) => {
    const verifier = verifierOf(c, c.req.param('provider'))
    const answer = verifier.challenge?.(c.req.query()) ?? null
    if (answer === null) throw new AppError('not_found', 'Not found.')
    return c.text(answer)
  })

  r.post('/:provider', permission('public'), async (c) => {
    const verifier = verifierOf(c, c.req.param('provider'))
    const rawBody = await c.req.text()
    const headers: Record<string, string | undefined> = {}
    c.req.raw.headers.forEach((value, name) => {
      headers[name.toLowerCase()] = value
    })
    if (!verifier.verify({ rawBody, headers, query: c.req.query() })) {
      c.var.log.warn({ provider: verifier.provider }, 'messaging callback refused: bad signature')
      throw new AppError('unauthorized', 'The callback signature is not valid.')
    }
    let reports: DeliveryReport[]
    try {
      reports = verifier.parse(rawBody, c.var.deps.clock.now())
    } catch {
      throw new AppError('bad_request', 'The callback body could not be read.')
    }
    const counts = { updated: 0, unchanged: 0, unknown: 0 }
    for (const report of reports) {
      const { rows } = await c.var.deps.db.execute<{ outcome: 'updated' | 'unchanged' | 'unknown' }>(sql`
        SELECT record_message_delivery(${verifier.provider}, ${report.providerMessageId}, ${report.status},
                                       ${report.at.toISOString()}::timestamptz) AS outcome`)
      const outcome = rows[0]?.outcome ?? 'unknown'
      counts[outcome]++
    }
    c.var.log.info({ provider: verifier.provider, ...counts }, 'messaging callback applied')
    return c.json(counts)
  })

  return r
}
