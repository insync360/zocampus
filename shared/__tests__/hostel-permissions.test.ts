// Hostel (Task 1): the `hos` module, the warden role, the own_hostel scope and the hostel actions.
import { describe, expect, it } from 'vitest'
import { appLandingRole, appRolesOf } from '../app-auth'
import { DEFAULT_SCOPE, ROLE_PRIORITY, SCHOOL_ROLES, type SchoolRole } from '../auth'
import { hasMenu, menuGrantable } from '../menus'
import { DEFAULT_OFF_MODULES, moduleOn } from '../modules'
import {
  ACTIONS,
  can,
  DEFAULT_FIELD_PERMISSIONS,
  DEFAULT_PERMISSIONS,
  FIXED_ACTIONS,
  MODULE_ACTION_NAME,
  PERMISSION_MODULES,
  principalFor,
  type FixedAction,
  type PermissionLevel,
  type Principal,
} from '../permissions'

type Hos = 'none' | 'view' | 'edit'

interface Opts extends Partial<Omit<Principal, 'role'>> {
  role?: SchoolRole
  hos?: Hos
}

/** A principal on the defaults; `hos` sets the role's Hostel levels (absent: whatever the role has by default). */
function principal({ role = 'admin', hos, ...extra }: Opts = {}): Principal {
  const base = principalFor(role, DEFAULT_SCOPE[role], DEFAULT_PERMISSIONS, DEFAULT_FIELD_PERMISSIONS, {
    userId: 'u1',
    staffId: 's1',
    sectionIds: [],
    childIds: [],
  })
  const modules = { ...base.modules }
  if (hos) {
    const levels: PermissionLevel[] = hos === 'none' ? [] : hos === 'view' ? ['view'] : ['view', 'edit']
    if (levels.length) modules.hos = levels
    else delete modules.hos
  }
  return { ...base, modules, ...extra }
}

/** The school's hostel actions (the parent's own-child line, hostel.child.view, is a family action: tested below). */
const HOSTEL_ACTIONS = (Object.keys(FIXED_ACTIONS) as FixedAction[]).filter(
  (a) => a.startsWith('hostel.') && a !== 'hostel.child.view',
)

describe('hostel: the module, the role and the fixed actions', () => {
  it('adds the hos module, the warden role (scope own_hostel, before parent) and the six hostel actions', () => {
    expect(PERMISSION_MODULES).toContain('hos')
    expect(MODULE_ACTION_NAME.hos).toBe('hostel')
    expect(SCHOOL_ROLES).toContain('warden')
    expect(DEFAULT_SCOPE.warden).toBe('own_hostel')
    expect(ROLE_PRIORITY.at(-2)).toBe('warden')
    expect(ROLE_PRIORITY.at(-1)).toBe('parent')
    expect(appLandingRole(['warden'])).toBe('warden')
    expect(appRolesOf(['parent', 'warden'])).toEqual(['warden', 'parent'])
    expect(FIXED_ACTIONS['hostel.layout.edit']).toEqual(['admin'])
    expect(FIXED_ACTIONS['hostel.allot']).toEqual(['admin', 'front_office'])
    expect(FIXED_ACTIONS['hostel.view']).toEqual(['admin', 'principal', 'front_office', 'accountant', 'warden'])
    expect(FIXED_ACTIONS['hostel.rollcall.take']).toEqual(['warden'])
    expect(FIXED_ACTIONS['hostel.rollcall.correct']).toEqual(['admin'])
    expect(FIXED_ACTIONS['hostel.fees.edit']).toEqual(['admin', 'accountant'])
    expect(FIXED_ACTIONS['hostel.child.view']).toEqual(['parent'])
    expect(HOSTEL_ACTIONS).toHaveLength(6)
    expect(new Set(ACTIONS).size).toBe(ACTIONS.length)
  })

  it('the warden is staff-wide like the sales executive, and has no console menus', () => {
    const w = principal({ role: 'warden', hos: 'edit' })
    for (const a of [
      'attendance.checkin',
      'hr.leave.apply',
      'hr.claims.submit',
      'payroll.payslips.own',
      'support.tickets.raise',
    ] as const)
      expect(can(w, a, { staffId: 's1' }), a).toBe(true)
    for (const m of PERMISSION_MODULES) expect(menuGrantable(m, 'warden'), m).toBe(false)
    expect(hasMenu('hos', 'warden', { hos: { warden: true } })).toBe(false)
  })

  it('warden takes roll call only in own buildings', () => {
    const w = principal({ role: 'warden', scope: 'own_hostel', staffId: 's1', hostelBuildingIds: ['b1'], hos: 'edit' })
    expect(can(w, 'hostel.rollcall.take', { buildingId: 'b1' })).toBe(true)
    expect(can(w, 'hostel.rollcall.take', { buildingId: 'b2' })).toBe(false)
    expect(can(w, 'hostel.rollcall.take')).toBe(false)
    expect(can(w, 'hostel.view', { buildingId: 'b1' })).toBe(true)
    expect(can(w, 'hostel.view', { buildingId: 'b2' })).toBe(false)
    expect(can(w, 'hostel.allot', { buildingId: 'b1' })).toBe(false)
    expect(can(w, 'hostel.layout.edit', { buildingId: 'b1' })).toBe(false)
    expect(can(w, 'students.view', { studentId: 'st1' })).toBe(false)
  })

  it('a warden with no building listed can do nothing in the hostel', () => {
    const w = principal({ role: 'warden', hostelBuildingIds: [], hos: 'edit' })
    expect(can(w, 'hostel.rollcall.take', { buildingId: 'b1' })).toBe(false)
    expect(can(w, 'hostel.view', { buildingId: 'b1' })).toBe(false)
  })

  it('a teacher listed as warden gets hostel view and roll call for that building only', () => {
    const t = principal({
      role: 'teacher',
      scope: 'own_sections',
      staffId: 's2',
      hostelBuildingIds: ['b1'],
    })
    // The teacher's role has no Hostel levels at all: the listing alone is the grant.
    expect(t.modules.hos).toBeUndefined()
    expect(can(t, 'hostel.rollcall.take', { buildingId: 'b1' })).toBe(true)
    expect(can(t, 'hostel.view', { buildingId: 'b1' })).toBe(true)
    expect(can(t, 'hostel.view', { buildingId: 'b2' })).toBe(false)
    expect(can(t, 'hostel.rollcall.take', { buildingId: 'b2' })).toBe(false)
    expect(can(t, 'hostel.allot')).toBe(false)
    expect(can(t, 'hostel.rollcall.correct')).toBe(false)
  })

  it('a non-teaching staff member listed as warden gets view and roll call in that building only', () => {
    const s1 = principal({ role: 'staff', staffId: 's4', hostelBuildingIds: ['b1'] })
    expect(s1.modules.hos).toBeUndefined()
    expect(can(s1, 'hostel.view', { buildingId: 'b1' })).toBe(true)
    expect(can(s1, 'hostel.rollcall.take', { buildingId: 'b1' })).toBe(true)
    expect(can(s1, 'hostel.view', { buildingId: 'b2' })).toBe(false)
    expect(can(s1, 'hostel.rollcall.take', { buildingId: 'b2' })).toBe(false)
    expect(can(s1, 'hostel.rollcall.take')).toBe(false)
    expect(can(s1, 'hostel.allot', { buildingId: 'b1' })).toBe(false)
  })

  it('the grant works for any staff role with a staff id, never for a parent', () => {
    for (const role of ['staff', 'principal', 'front_office', 'counsellor'] as const)
      expect(
        can(principal({ role, hostelBuildingIds: ['b1'] }), 'hostel.rollcall.take', { buildingId: 'b1' }),
        role,
      ).toBe(true)
    expect(
      can(principal({ role: 'parent', hostelBuildingIds: ['b1'] }), 'hostel.rollcall.take', {
        buildingId: 'b1',
      }),
    ).toBe(false)
    expect(
      can(principal({ role: 'teacher', staffId: null, hostelBuildingIds: ['b1'] }), 'hostel.view', {
        buildingId: 'b1',
      }),
    ).toBe(false)
  })

  it('a teacher not listed gets nothing', () => {
    expect(can(principal({ role: 'teacher', staffId: 's3', hos: 'edit' }), 'hostel.view', { buildingId: 'b1' })).toBe(
      false,
    )
  })

  it('school-scope roles see every building', () => {
    for (const role of ['admin', 'principal', 'front_office', 'accountant'] as const) {
      const p = principal({ role, hos: 'edit' })
      expect(can(p, 'hostel.view', { buildingId: 'any' }), role).toBe(true)
      expect(can(p, 'hostel.view'), role).toBe(true)
    }
  })

  it('front office allots, cannot edit layout; accountant edits fee categories only with fin edit', () => {
    const fo = principal({ role: 'front_office' })
    expect(can(fo, 'hostel.allot')).toBe(true)
    expect(can(fo, 'hostel.layout.edit')).toBe(false)
    expect(can(fo, 'hostel.rollcall.correct')).toBe(false)
    expect(can(fo, 'hostel.fees.edit')).toBe(false)
    const admin = principal({ role: 'admin' })
    expect(can(admin, 'hostel.layout.edit')).toBe(true)
    expect(can(admin, 'hostel.allot')).toBe(true)
    expect(can(admin, 'hostel.rollcall.correct')).toBe(true)
    const acc = principal({ role: 'accountant' })
    expect(can(acc, 'hostel.view')).toBe(true)
    expect(can(acc, 'hostel.fees.edit')).toBe(true)
    expect(can(acc, 'hostel.allot')).toBe(false)
    expect(can(principal({ role: 'accountant', modules: { ...acc.modules, fin: ['view'] } }), 'hostel.fees.edit')).toBe(
      false,
    )
    // Admin has Finance view only by default, so fee categories need the school to give Finance edit.
    expect(can(admin, 'hostel.fees.edit')).toBe(false)
    expect(
      can(principal({ role: 'admin', modules: { ...admin.modules, fin: ['view', 'edit'] } }), 'hostel.fees.edit'),
    ).toBe(true)
  })

  it('edits need Hostel edit, not only view', () => {
    const viewOnly = principal({ role: 'admin', hos: 'view' })
    expect(can(viewOnly, 'hostel.view')).toBe(true)
    expect(can(viewOnly, 'hostel.layout.edit')).toBe(false)
    expect(can(viewOnly, 'hostel.allot')).toBe(false)
    expect(can(viewOnly, 'hostel.rollcall.correct')).toBe(false)
  })

  // The school's own Hostel switch (Settings -> Modules) never reaches can(): the routes enforce it (requireHostelOn).
  // This is the role level: a role with no Hostel levels in its row refuses every hostel action. (Someone holding
  // hostel.view or roll call only through the warden listing has no levels by design, so only the warden is listed.)
  it('a role with no Hostel levels is refused every hostel action', () => {
    for (const role of SCHOOL_ROLES) {
      const p = principal({ role, hos: 'none', ...(role === 'warden' ? { hostelBuildingIds: ['b1'] } : {}) })
      for (const a of HOSTEL_ACTIONS) {
        expect(can(p, a), `${role} ${a}`).toBe(false)
        expect(can(p, a, { buildingId: 'b1' }), `${role} ${a} b1`).toBe(false)
      }
    }
  })

  it('hos is default-off for a real school and on for the demo school', () => {
    expect(DEFAULT_OFF_MODULES).toContain('hos')
    expect(moduleOn('hos', {}, false)).toBe(false)
    expect(moduleOn('hos', {}, true)).toBe(true)
    expect(moduleOn('hos', { hos: true }, false)).toBe(true)
  })

  // Task 12: the parent's hostel line. Parents have no Hostel column (the school's Hostel switch is the route's check).
  it('a parent reads the hostel line of their own children only; nobody else holds it', () => {
    const parent = principal({ role: 'parent', childIds: ['c1'], staffId: null })
    expect(can(parent, 'hostel.child.view', { studentId: 'c1' })).toBe(true)
    expect(can(parent, 'hostel.child.view', { studentId: 'c2' })).toBe(false)
    expect(can(parent, 'hostel.child.view', { studentId: null })).toBe(false)
    expect(can(parent, 'hostel.view')).toBe(false)
    for (const role of SCHOOL_ROLES.filter((r) => r !== 'parent')) {
      const p = principal({ role, hostelBuildingIds: ['b1'] })
      expect(can(p, 'hostel.child.view', { studentId: 'c1' }), role).toBe(false)
    }
  })
})
