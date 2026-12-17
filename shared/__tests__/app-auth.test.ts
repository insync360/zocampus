import { describe, expect, it } from 'vitest'
import {
  APP_ACCESS_TTL_SECONDS,
  APP_LIFETIMES,
  APP_ROLES,
  AppConfig,
  AppTokens,
  appLandingRole,
  appLifetimeFor,
  appRolesOf,
  isAppRole,
  SchoolLookupResult,
} from '../app-auth'

describe('app session roles', () => {
  it('drops the desk roles', () => {
    expect(appRolesOf(['admin', 'teacher'])).toEqual(['teacher'])
    expect(appRolesOf(['accountant', 'front_office', 'counsellor'])).toEqual([])
  })

  it('keeps ROLE_PRIORITY order', () => {
    expect(appRolesOf(['parent', 'staff', 'teacher', 'principal', 'admin'])).toEqual([
      'principal',
      'teacher',
      'staff',
      'parent',
    ])
  })

  it('lands on the first app role, or none for a desk-only person', () => {
    expect(appLandingRole(['admin', 'accountant'])).toBeNull()
    expect(appLandingRole([])).toBeNull()
    expect(appLandingRole(['parent'])).toBe('parent')
    expect(appLandingRole(['admin', 'principal', 'teacher'])).toBe('principal')
  })

  it('knows its own roles', () => {
    expect(APP_ROLES).toEqual(['parent', 'teacher', 'principal', 'staff', 'sales_executive', 'warden'])
    expect(isAppRole('teacher')).toBe(true)
    expect(isAppRole('admin')).toBe(false)
    expect(isAppRole('accountant')).toBe(false)
    expect(isAppRole(undefined)).toBe(false)
  })
})

describe('app session lifetimes', () => {
  it('access tokens last 15 minutes', () => {
    expect(APP_ACCESS_TTL_SECONDS).toBe(900)
  })

  it('parents 180/365 days, staff 30/90 days', () => {
    expect(APP_LIFETIMES.parent).toEqual({ idleSeconds: 180 * 86400, absoluteSeconds: 365 * 86400 })
    expect(APP_LIFETIMES.staff.idleSeconds).toBe(30 * 86400)
    expect(APP_LIFETIMES.staff.absoluteSeconds).toBe(90 * 86400)
  })

  it('a code sign-in is a parent session, a password one a staff session', () => {
    expect(appLifetimeFor('otp')).toBe(APP_LIFETIMES.parent)
    expect(appLifetimeFor('password')).toBe(APP_LIFETIMES.staff)
  })
})

describe('the app auth contract', () => {
  const tokens = {
    accessToken: 'a'.repeat(43),
    refreshToken: 'b'.repeat(43),
    accessExpiresAt: '2026-12-05T10:15:00.000Z',
    role: 'teacher',
    roles: ['teacher', 'parent'],
  }

  it('AppTokens parses a sign-in answer', () => {
    expect(AppTokens.parse(tokens)).toEqual(tokens)
  })

  it('AppTokens refuses a desk role', () => {
    expect(AppTokens.safeParse({ ...tokens, role: 'admin' }).success).toBe(false)
    expect(AppTokens.safeParse({ ...tokens, roles: ['teacher', 'accountant'] }).success).toBe(false)
  })

  it('SchoolLookupResult carries name, town and subdomain only', () => {
    const parsed = SchoolLookupResult.parse({
      schools: [{ name: 'Aarambh', town: null, subdomain: 'aarambh', extra: 'dropped' }],
    })
    expect(parsed.schools[0]).toEqual({ name: 'Aarambh', town: null, subdomain: 'aarambh' })
  })

  it('AppConfig carries the minimum version code', () => {
    expect(AppConfig.parse({ minVersionCode: 3 })).toEqual({ minVersionCode: 3 })
    expect(AppConfig.safeParse({ minVersionCode: 0 }).success).toBe(false)
  })
})
