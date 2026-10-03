// Reads an app's route table (Hono's app.routes) back into registrations, so a test can check that every endpoint's
// first handler is its permission gate (route-permissions.test.ts).
//
// Hono flattens `r.get('/x', a, b, handler)` into one entry per handler, in order, with the same method and path.
// Middleware from `.use()` is registered for method ALL on a wildcard path, so it is skipped; an ALL route on a plain
// path is an endpoint like any other. A registration ends at its endpoint handler, the first one that takes no
// `next` (fewer than two parameters), so two registrations of the same path stay apart. The one shape this can't
// see: an endpoint written as (c, next) directly followed by a second registration of the same method and path,
// which reads as one registration. Write endpoints as (c) => ... (all of ours are).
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

const isGlobalMiddleware = (r: RouteEntry) => r.method === 'ALL' && r.path.endsWith('*')
const takesNext = (handler: unknown) => typeof handler === 'function' && handler.length >= 2

export function routeRegistrations(routes: readonly RouteEntry[]): Registration[] {
  const registrations: Registration[] = []
  let open: Registration | undefined
  for (const route of routes) {
    if (isGlobalMiddleware(route)) continue
    if (!open || open.method !== route.method || open.path !== route.path) {
      open = { method: route.method, path: route.path, handlers: [] }
      registrations.push(open)
    }
    open.handlers.push(route.handler)
    if (!takesNext(route.handler)) open = undefined // the endpoint closes the registration
  }
  return registrations
}

/** Every registration must start with exactly one permission gate. */
export function routeGateProblems(routes: readonly RouteEntry[]): string[] {
  const problems: string[] = []
  for (const r of routeRegistrations(routes)) {
    const gates = r.handlers.filter((h) => declaredAccess(h) !== undefined).length
    const name = `${r.method} ${r.path}`
    if (gates === 0) problems.push(`${name}: no permission gate`)
    else if (gates > 1) problems.push(`${name}: ${gates} permission gates`)
    else if (declaredAccess(r.handlers[0]) === undefined) {
      problems.push(`${name}: the permission gate is not the first handler`)
    }
  }
  return problems
}
