// Reads an app's route table (Hono's app.routes) back into registrations, so a test can check that every endpoint's
// first handler is its permission gate (route-permissions.test.ts).
//
// Hono flattens `r.get('/x', a, b, handler)` into one entry per handler, in order, with the same method and path.
// Middleware from `.use()` is registered for method ALL on a wildcard path. Only middleware tagged with
// reviewedMiddleware() (the request context, logging, headers, CORS, body limit, CSRF and sign-in, in app.ts) is
// skipped; any other `.use()` handler, or a mounted app (`app.mount`), could answer requests without a gate, so it
// is reported. An ALL route on a plain path is an endpoint like any other. A registration ends at its endpoint
// handler, the first one that takes no `next` (fewer than two parameters), so two registrations of the same path stay
// apart. Handlers of a sub-app with its own onError arrive wrapped by Hono (COMPOSED_HANDLER) and are unwrapped. The
// one shape this can't see: an endpoint written as (c, next) directly followed by a second registration of the same
// method and path, which reads as one registration. Write endpoints as (c) => ... (all of ours are).
import { declaredAccess } from './permission'

export interface RouteEntry {
  method: string
  path: string
  handler: unknown
}

export interface Registration {
  method: string
  path: string
  handlers: unknown[]
}

const REVIEWED = Symbol.for('school-os.reviewed-middleware')
// Hono's marker for a handler wrapped by app.route() when the sub-app has its own error handler.
const COMPOSED_HANDLER = '__COMPOSED_HANDLER'

/** Marks app-wide middleware as reviewed: it never answers a request a route should have gated. */
export function reviewedMiddleware<T extends (...args: never[]) => unknown>(name: string, middleware: T): T {
  return Object.assign(middleware, { [REVIEWED]: name })
}

/** The handler a route really runs, through any wrapping app.route() added. */
export function unwrapHandler(handler: unknown): unknown {
  let current = handler
  for (let depth = 0; depth < 10; depth++) {
    const inner = (current as Record<string, unknown> | null)?.[COMPOSED_HANDLER]
    if (typeof inner !== 'function') return current
    current = inner
  }
  return current
}

const isWildcardAll = (r: { method: string; path: string }) => r.method === 'ALL' && r.path.endsWith('*')
const isReviewed = (handler: unknown) => (handler as Record<symbol, unknown> | null)?.[REVIEWED] !== undefined
const takesNext = (handler: unknown) => typeof handler === 'function' && handler.length >= 2

export function routeRegistrations(routes: readonly RouteEntry[]): Registration[] {
  const registrations: Registration[] = []
  let open: Registration | undefined
  for (const route of routes) {
    const handler = unwrapHandler(route.handler)
    if (isWildcardAll(route) && isReviewed(handler)) continue
    if (!open || open.method !== route.method || open.path !== route.path) {
      open = { method: route.method, path: route.path, handlers: [] }
      registrations.push(open)
    }
    open.handlers.push(handler)
    if (!takesNext(handler)) open = undefined // the endpoint closes the registration
  }
  return registrations
}

/** Every registration must start with exactly one permission gate; unreviewed app-wide handlers are reported. */
export function routeGateProblems(routes: readonly RouteEntry[]): string[] {
  const problems: string[] = []
  for (const r of routeRegistrations(routes)) {
    const name = `${r.method} ${r.path}`
    if (isWildcardAll(r) && r.handlers.every((h) => declaredAccess(h) === undefined)) {
      problems.push(`${name}: middleware or a mounted app that isn't on the reviewed list`)
      continue
    }
    const gates = r.handlers.filter((h) => declaredAccess(h) !== undefined).length
    if (gates === 0) problems.push(`${name}: no permission gate`)
    else if (gates > 1) problems.push(`${name}: ${gates} permission gates`)
    else if (declaredAccess(r.handlers[0]) === undefined) {
      problems.push(`${name}: the permission gate is not the first handler`)
    }
  }
  return problems
}
