// Every route declares who may call it (Prompt 6, AUTH-7): an action from the catalogue (shared/permissions.ts), or
// explicitly 'public', 'signed_in' or 'platform'. This walks every route the real app mounts and fails unless each
// registration's first handler is its permission gate, so nothing (validation, idempotency, the handler) runs before
// the check, and a new endpoint can't ship without deciding its permission.
import { Hono } from 'hono'
import { afterAll, describe, expect, it } from 'vitest'
import { isAction } from '@shared/permissions'
import { declaredAccess, permission } from '../http/permission'
import { reviewedMiddleware, routeGateProblems, routeRegistrations } from '../http/route-gates'
import type { AppEnv } from '../http/types'
import { buildTestApp } from './helpers'

const built = buildTestApp()
afterAll(() => built.close())

const ok = () => new Response('ok')
const mw = async (_c: unknown, next: () => Promise<void>) => {
  await next()
}

describe('route permissions on the real app', () => {
  it('finds the mounted registrations', () => {
    const paths = routeRegistrations(built.app.routes).map((r) => `${r.method} ${r.path}`)
    expect(paths).toContain('GET /api/health')
    expect(paths).toContain('GET /api/v1/me')
    expect(paths).toContain('PUT /api/v1/settings/permissions')
    expect(paths).toContain('GET /api/v1/audit')
    expect(paths.length).toBeGreaterThan(20)
  })

  it('every registration starts with exactly one permission gate', () => {
    expect(routeGateProblems(built.app.routes)).toEqual([])
  })

  it('each declaration is a catalogue action or an explicit public, signed_in or platform', () => {
    const unknown = routeRegistrations(built.app.routes)
      .map((r) => ({ route: `${r.method} ${r.path}`, access: declaredAccess(r.handlers[0]) }))
      .filter((r) => !r.access || (!['public', 'signed_in', 'platform'].includes(r.access) && !isAction(r.access)))
    expect(unknown).toEqual([])
  })

  it('the school data routes declare actions, not public', () => {
    const access = new Map(
      routeRegistrations(built.app.routes).map((r) => [`${r.method} ${r.path}`, declaredAccess(r.handlers[0])]),
    )
    expect(access.get('GET /api/v1/settings/permissions')).toBe('settings.permissions.view')
    expect(access.get('PUT /api/v1/settings/permissions')).toBe('settings.permissions.edit')
    expect(access.get('GET /api/v1/audit')).toBe('audit.view')
    expect(access.get('GET /api/v1/sections/:id/students')).toBe('students.view')
    expect(access.get('GET /api/v1/staff/:id')).toBe('hr.view')
    expect(access.get('POST /api/v1/auth/invites')).toBe('users.invite')
    expect(access.get('GET /api/v1/me')).toBe('signed_in')
    // Hostel (Task 12): the parent's line, and the admin's "roll call expected by" time.
    expect(access.get('GET /api/v1/hostel/children/:studentId')).toBe('hostel.child.view')
    expect(access.get('PUT /api/v1/hostel/rollcall-settings')).toBe('hostel.rollcall.correct')
  })

  it('refuses an unknown action when the route is defined', () => {
    expect(() => permission('students.delete' as never)).toThrow(/unknown action/)
  })
})

describe('the check catches each way around the gate', () => {
  const problemsOf = (build: (r: Hono<AppEnv>) => void) => {
    const app = new Hono<AppEnv>()
    app.use('*', reviewedMiddleware('test', mw)) // reviewed app-wide middleware is not a registration
    build(app)
    return routeGateProblems(app.routes)
  }

  it('a route with no gate', () => {
    expect(problemsOf((r) => r.get('/x', ok))).toEqual(['GET /x: no permission gate'])
  })

  it('a gate after another handler (validation or idempotency would run first)', () => {
    expect(problemsOf((r) => r.post('/x', mw, permission('public'), ok))).toEqual([
      'POST /x: the permission gate is not the first handler',
    ])
  })

  it('a second registration of the same path without its own gate', () => {
    expect(
      problemsOf((r) => {
        r.get('/x', permission('public'), ok)
        r.get('/x', ok)
      }),
    ).toEqual(['GET /x: no permission gate'])
  })

  it('an ALL route on a plain path is an endpoint too', () => {
    expect(problemsOf((r) => r.all('/x', ok))).toEqual(['ALL /x: no permission gate'])
  })

  it('two gates in one registration', () => {
    expect(problemsOf((r) => r.get('/x', permission('public'), permission('signed_in'), ok))).toEqual([
      'GET /x: 2 permission gates',
    ])
  })

  it('a mounted sub-router keeps its order', () => {
    expect(
      problemsOf((r) => {
        const sub = new Hono<AppEnv>()
        sub.get('/y', mw, permission('public'), ok)
        r.route('/sub', sub)
      }),
    ).toEqual(['GET /sub/y: the permission gate is not the first handler'])
  })

  it('app-wide middleware that isn’t on the reviewed list (it could answer without a gate)', () => {
    expect(problemsOf((r) => r.use('/api/*', async (c) => c.json({ answered: true })))).toEqual([
      "ALL /api/*: middleware or a mounted app that isn't on the reviewed list",
    ])
  })

  it('a mounted app', () => {
    expect(problemsOf((r) => r.mount('/legacy', () => new Response('hi')))).toEqual([
      "ALL /legacy/*: middleware or a mounted app that isn't on the reviewed list",
    ])
  })

  it('a sub-app with its own onError still shows its gate (Hono wraps the handlers)', () => {
    const build = (gated: boolean) => (r: Hono<AppEnv>) => {
      const sub = new Hono<AppEnv>()
      sub.onError((_e, c) => c.text('sub error', 500))
      if (gated) sub.get('/y', permission('public'), ok)
      else sub.get('/y', ok)
      r.route('/sub', sub)
    }
    expect(problemsOf(build(true))).toEqual([])
    expect(problemsOf(build(false))).toEqual(['GET /sub/y: no permission gate'])
  })

  it('a well-formed app has no problems', () => {
    expect(
      problemsOf((r) => {
        r.get('/x', permission('public'), mw, ok)
        r.get('/x', permission('signed_in'), ok)
      }),
    ).toEqual([])
  })
})
