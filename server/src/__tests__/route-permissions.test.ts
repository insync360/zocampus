// Every route declares who may call it (Prompt 6, AUTH-7): an action from the catalogue (shared/permissions.ts), or
// explicitly 'public', 'signed_in' or 'platform'. This walks every route the real app mounts and fails if one has no
// declaration, so a new endpoint can't ship without deciding its permission.
import { afterAll, describe, expect, it } from 'vitest'
import { isAction } from '@shared/permissions'
import { declaredAccess, permission } from '../http/permission'
import { buildTestApp } from './helpers'

const built = buildTestApp()
afterAll(() => built.close())

interface Declared {
  method: string
  path: string
  access: string[]
}

function routeTable(): Declared[] {
  const byRoute = new Map<string, Declared>()
  for (const r of built.app.routes) {
    // Middleware installed with app.use() is registered for ALL methods; endpoints have a real method.
    if (r.method === 'ALL') continue
    const key = `${r.method} ${r.path}`
    const entry = byRoute.get(key) ?? { method: r.method, path: r.path, access: [] }
    const access = declaredAccess(r.handler)
    if (access) entry.access.push(access)
    byRoute.set(key, entry)
  }
  return [...byRoute.values()]
}

describe('route permissions', () => {
  it('finds the mounted routes', () => {
    const paths = routeTable().map((r) => `${r.method} ${r.path}`)
    expect(paths).toContain('GET /api/health')
    expect(paths).toContain('GET /api/v1/me')
    expect(paths).toContain('PUT /api/v1/settings/permissions')
    expect(paths).toContain('GET /api/v1/audit')
    expect(paths.length).toBeGreaterThan(20)
  })

  it('every route declares exactly one permission', () => {
    const missing = routeTable().filter((r) => r.access.length !== 1)
    expect(missing.map((r) => `${r.method} ${r.path} (${r.access.join(', ') || 'none'})`)).toEqual([])
  })

  it('each declaration is a catalogue action or an explicit public, signed_in or platform', () => {
    const unknown = routeTable().filter(
      (r) => !['public', 'signed_in', 'platform'].includes(r.access[0]!) && !isAction(r.access[0]!),
    )
    expect(unknown).toEqual([])
  })

  it('the school data routes declare actions, not public', () => {
    const access = new Map(routeTable().map((r) => [`${r.method} ${r.path}`, r.access[0]]))
    expect(access.get('GET /api/v1/settings/permissions')).toBe('settings.permissions.view')
    expect(access.get('PUT /api/v1/settings/permissions')).toBe('settings.permissions.edit')
    expect(access.get('GET /api/v1/audit')).toBe('audit.view')
    expect(access.get('GET /api/v1/sections/:id/students')).toBe('students.view')
    expect(access.get('GET /api/v1/staff/:id')).toBe('hr.view')
    expect(access.get('POST /api/v1/auth/invites')).toBe('users.invite')
    expect(access.get('GET /api/v1/me')).toBe('signed_in')
  })

  it('refuses an unknown action when the route is defined', () => {
    expect(() => permission('students.delete' as never)).toThrow(/unknown action/)
  })
})
