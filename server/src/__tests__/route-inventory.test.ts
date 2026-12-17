// The route inventory (Prompt 36, ASVS V5 input validation). route-permissions.test.ts proves every route declares
// who may call it; this proves every route validates what it reads, with zod, through validate() (http/validate.ts):
//
//   - a path with parameters (:id) validates them: validate('param', ...);
//   - a POST, PUT or PATCH validates its body: validate('json', ...), unless it is on NO_BODY below (an action whose
//     URL says everything: "send now", "publish", "sign out"), and those never read a body (the source scan);
//   - nothing in the server reads the request directly (c.req.query(), .param(), .json(), .text(), .arrayBuffer() ...)
//     except the reviewed places in RAW_READS: webhooks verify a signature over the raw bytes, the dev file store
//     stands in for S3, sign-in picks the school from ?school= locally, idempotency hashes the body it replays.
//
// A new route that skips validation fails here, with its method and path.
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { routeRegistrations } from '../http/route-gates'
import { validatedTarget } from '../http/validate'
import { buildTestApp } from './helpers'

const built = buildTestApp()
afterAll(() => built.close())

const WRITES = new Set(['POST', 'PUT', 'PATCH'])

/** Writes that take no body: the method and path are the whole request (and the source scan shows none reads one). */
const NO_BODY = new Set([
  'POST /api/v1/auth/totp/setup',
  'POST /api/v1/auth/sign-out',
  'POST /api/v1/auth/app/sign-out',
  'POST /api/v1/auth/support/exit',
  'POST /api/v1/rollover/fee-structures/copy',
  'POST /api/v1/imports/students/:id/uploaded',
  'POST /api/v1/imports/students/:id/commit',
  'POST /api/v1/imports/students/:id/undo',
  'POST /api/v1/imports/staff/:id/uploaded',
  'POST /api/v1/imports/staff/:id/commit',
  'POST /api/v1/imports/staff/:id/undo',
  'POST /api/v1/imports/opening_balances/:id/uploaded',
  'POST /api/v1/imports/opening_balances/:id/commit',
  'POST /api/v1/imports/opening_balances/:id/undo',
  'POST /api/v1/imports/marks/:id/uploaded',
  'POST /api/v1/imports/marks/:id/commit',
  'POST /api/v1/imports/marks/:id/undo',
  'POST /api/v1/imports/boarders/:id/uploaded',
  'POST /api/v1/imports/boarders/:id/commit',
  'POST /api/v1/imports/boarders/:id/undo',
  'POST /api/v1/notifications/read-all',
  'POST /api/v1/notifications/:id/read',
  'POST /api/v1/circulars/:id/send-now',
  'POST /api/v1/circulars/:id/cancel',
  'POST /api/v1/circulars/:id/resend',
  'POST /api/v1/circulars/:id/read',
  'POST /api/v1/threads/:id/read',
  'POST /api/v1/syllabus/plans/:id/recalculate',
  'POST /api/v1/syllabus/plans/:id/nudge',
  'POST /api/v1/exams/:id/open',
  'POST /api/v1/exam-papers/:id/approve',
  'POST /api/v1/exam-papers/:id/reopen',
  'POST /api/v1/exams/:id/publish',
  'POST /api/v1/fees/late-fees/run',
  'POST /api/v1/fees/online/reconcile',
  'POST /api/v1/settings/payment-gateway/:mode/test',
  'POST /api/v1/payroll/bank-accounts/:staffId/reveal',
  'POST /api/v1/payroll/runs/:id/calculate',
  'POST /api/v1/payroll/runs/:id/publish',
  'POST /api/v1/support/tickets/:id/close',
  'POST /api/v1/privacy/me/requests/:id/withdraw',
  'POST /api/v1/privacy/requests/:id/export',
  'POST /api/v1/privacy/requests/:id/erasure/review',
  'POST /api/platform/auth/sign-out',
  'POST /api/platform/enrol/totp/setup',
  'POST /api/platform/support/grants/:id/enter',
  'POST /api/platform/support/grants/:id/end',
])

/** Bodies validated by the handler itself, with zod, because their schema depends on a validated parameter. */
const BODY_IN_HANDLER = new Set(['PUT /api/v1/payroll/statutory/rules/:kind'])

/**
 * Routes whose parameters and body are the raw request on purpose. Webhooks: the signature over the exact bytes is
 * the permission, and the verifier parses what it trusts. The dev file store: the signed token is verified, like S3's.
 */
const RAW_ROUTES = new Set([
  'GET /api/webhooks/messaging/:provider',
  'POST /api/webhooks/messaging/:provider',
  'POST /api/webhooks/payments/:provider/:token',
  'PUT /api/dev/files/:token',
  'GET /api/dev/files/:token',
])

/** Where the server may read the request directly (file → how many reads), each reviewed (see the header). */
const RAW_READS: Record<string, number> = {
  'auth/school-context.ts': 1, // ?school= (only honoured without a school domain: auth/config.ts)
  'http/idempotency.ts': 1, // the body's text, hashed so a replay must match it
  'routes/dev.ts': 4, // the outbox filter and the local file store's signed links (never in production)
  'routes/messaging-callbacks.ts': 6, // providers' signed delivery callbacks
  'routes/payment-webhooks.ts': 4, // gateways' signed webhooks
  'routes/payroll-statutory.ts': 1, // the rule body, parsed by the kind's zod schema (ruleBodyFor)
}

const RAW_READ = /c\.req\.(query|queries|param|json|parseBody|text|arrayBuffer|formData|blob)\(|\.req\.raw\b/g

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) return name === '__tests__' ? [] : sourceFiles(path)
    return path.endsWith('.ts') && !path.endsWith('.test.ts') ? [path] : []
  })
}

describe('every route validates its input with zod', () => {
  const registrations = routeRegistrations(built.app.routes).map((r) => ({
    name: `${r.method} ${r.path}`,
    method: r.method,
    path: r.path,
    targets: new Set(r.handlers.map(validatedTarget).filter((t) => t !== undefined)),
  }))

  it('finds the routes and the validators', () => {
    expect(registrations.length).toBeGreaterThan(300)
    expect(registrations.find((r) => r.name === 'PATCH /api/v1/students/:id')?.targets).toEqual(
      new Set(['param', 'json']),
    )
  })

  it('every path parameter is validated', () => {
    const missing = registrations
      .filter((r) => r.path.includes(':') && !r.targets.has('param') && !RAW_ROUTES.has(r.name))
      .map((r) => r.name)
    expect(missing).toEqual([])
  })

  it('every POST, PUT and PATCH validates its body, or is a reviewed body-less action', () => {
    const missing = registrations
      .filter((r) => WRITES.has(r.method) && !r.targets.has('json') && !r.targets.has('form'))
      .filter((r) => !NO_BODY.has(r.name) && !BODY_IN_HANDLER.has(r.name) && !RAW_ROUTES.has(r.name))
      .map((r) => r.name)
    expect(missing).toEqual([])
  })

  it('the reviewed lists name only real routes, and a body-less action never also validates a body', () => {
    const names = new Set(registrations.map((r) => r.name))
    const stale = [...NO_BODY, ...BODY_IN_HANDLER, ...RAW_ROUTES].filter((name) => !names.has(name))
    expect(stale).toEqual([])
    const both = registrations.filter((r) => NO_BODY.has(r.name) && r.targets.has('json')).map((r) => r.name)
    expect(both).toEqual([])
  })

  it('nothing reads the request directly outside the reviewed places', () => {
    const root = join(__dirname, '..')
    const found: Record<string, number> = {}
    for (const file of sourceFiles(root)) {
      const count = readFileSync(file, 'utf8').match(RAW_READ)?.length ?? 0
      if (count) found[relative(root, file).replaceAll('\\', '/')] = count
    }
    expect(found).toEqual(RAW_READS)
  })
})
