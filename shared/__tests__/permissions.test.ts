import { describe, expect, it } from 'vitest'
import { DEFAULT_SCOPE, SCHOOL_ROLES, type SchoolRole } from '../auth'
import {
  ACTIONS,
  actionOf,
  can,
  PUBLISH_RESULTS,
  canSeeField,
  DEFAULT_FIELD_PERMISSIONS,
  DEFAULT_PERMISSIONS,
  FIELD_FLAGS,
  FIELD_KEYS,
  FIXED_ACTIONS,
  FIXED_MODULE_LEVELS,
  isAction,
  isMatrixRole,
  MATRIX_ROLES,
  parseAction,
  PERMISSION_LEVELS,
  PERMISSION_MODULES,
  principalFor,
  withLevel,
  type Principal,
} from '../permissions'

const ids = { userId: 'u-1', staffId: 'stf-1', sectionIds: ['sec-10a'], childIds: ['stu-1'] }
const principal = (role: SchoolRole, overrides: Partial<Principal> = {}): Principal => ({
  ...principalFor(role, DEFAULT_SCOPE[role], DEFAULT_PERMISSIONS, DEFAULT_FIELD_PERMISSIONS, ids),
  ...overrides,
})

describe('the action catalogue', () => {
  it('has one action per module and level, plus the fixed actions, each once', () => {
    // 'hostel.view' is both the Hostel module's view action and a fixed action: it is listed once (the fixed one wins).
    expect(ACTIONS).toHaveLength(
      PERMISSION_MODULES.length * PERMISSION_LEVELS.length + Object.keys(FIXED_ACTIONS).length - 1,
    )
    expect(new Set(ACTIONS).size).toBe(ACTIONS.length)
    expect(ACTIONS).toContain('students.view')
    expect(ACTIONS).toContain('finance.approve')
    expect(ACTIONS).toContain('settings.permissions.edit')
  })

  it('parses module actions back to module and level, and nothing else', () => {
    expect(parseAction('students.view')).toEqual({ module: 'stu', level: 'view' })
    expect(parseAction('hr.edit')).toEqual({ module: 'hr', level: 'edit' })
    expect(parseAction('settings.permissions.edit')).toBeNull()
    expect(parseAction('students.delete')).toBeNull()
    expect(isAction('students.view')).toBe(true)
    expect(isAction('audit.view')).toBe(true)
    expect(isAction('students.delete')).toBe(false)
    expect(isAction('public')).toBe(false)
    expect(actionOf('fin', 'view')).toBe('finance.view')
  })
})

describe('can(): the role level, every role × module × action', () => {
  for (const role of SCHOOL_ROLES) {
    for (const module of PERMISSION_MODULES) {
      for (const level of PERMISSION_LEVELS) {
        const levels = isMatrixRole(role) ? DEFAULT_PERMISSIONS[role][module] : FIXED_MODULE_LEVELS[role]?.[module]
        const granted = (levels ?? []).includes(level)
        // The fixed action of the same name (hostel.view) answers instead: hostel-permissions.test.ts covers it.
        if (Object.hasOwn(FIXED_ACTIONS, actionOf(module, level))) continue
        it(`${role} ${granted ? 'may' : 'may not'} ${actionOf(module, level)}`, () => {
          expect(can(principal(role), actionOf(module, level))).toBe(granted)
        })
      }
    }
    for (const [action, roles] of Object.entries(FIXED_ACTIONS)) {
      // The hostel actions are limited to buildings and need more levels: hostel-permissions.test.ts.
      if (action.startsWith('hostel.')) continue
      const granted = (roles as readonly SchoolRole[]).includes(role)
      it(`${role} ${granted ? 'may' : 'may not'} ${action}`, () => {
        expect(can(principal(role), action as keyof typeof FIXED_ACTIONS)).toBe(granted)
      })
    }
  }

  it('reads the principal’s own matrix, not the defaults (a changed permission takes effect)', () => {
    const counsellor = principal('counsellor', { modules: { com: ['view', 'edit', 'approve'] } })
    expect(can(counsellor, 'communication.approve')).toBe(true)
    expect(can(counsellor, 'students.view')).toBe(false)
  })

  it('fails closed for an unknown action', () => {
    expect(can(principal('admin'), 'students.delete' as never)).toBe(false)
  })
})

describe('can(): scope', () => {
  it('whole-school roles reach any record', () => {
    expect(can(principal('admin'), 'students.view', { sectionId: 'sec-9b' })).toBe(true)
    expect(can(principal('principal'), 'students.view', { studentId: 'stu-99' })).toBe(true)
  })

  it('a teacher reaches her own sections only', () => {
    const teacher = principal('teacher')
    expect(can(teacher, 'students.view', { sectionId: 'sec-10a' })).toBe(true)
    expect(can(teacher, 'students.view', { sectionId: 'sec-9b' })).toBe(false)
    expect(can(teacher, 'attendance.edit', { sectionId: 'sec-9b' })).toBe(false)
    // A record that can't be placed in a section is out of reach (fail closed).
    expect(can(teacher, 'students.view', { studentId: 'stu-1' })).toBe(false)
    expect(can(teacher, 'students.view', {})).toBe(false)
  })

  it('a parent reaches their own children only', () => {
    const parent = principal('parent')
    expect(can(parent, 'students.view', { studentId: 'stu-1' })).toBe(true)
    expect(can(parent, 'students.view', { studentId: 'stu-2' })).toBe(false)
    expect(can(parent, 'students.view', { sectionId: 'sec-10a' })).toBe(false)
  })

  it('self-scoped staff reach only their own staff record', () => {
    const staff = principal('staff', { modules: { hr: ['view'] } })
    expect(can(staff, 'hr.view', { staffId: 'stf-1' })).toBe(true)
    expect(can(staff, 'hr.view', { staffId: 'stf-2' })).toBe(false)
    expect(can(staff, 'hr.view', { sectionId: 'sec-10a' })).toBe(false)
    expect(can({ ...staff, staffId: null }, 'hr.view', { staffId: 'stf-1' })).toBe(false)
  })

  it('the role level still applies inside the scope', () => {
    expect(can(principal('teacher'), 'finance.view', { sectionId: 'sec-10a' })).toBe(false)
  })
})

describe('can(): state', () => {
  it('a closed record can only be viewed', () => {
    const admin = principal('admin')
    expect(can(admin, 'attendance.view', { state: 'closed' })).toBe(true)
    expect(can(admin, 'attendance.edit', { state: 'closed' })).toBe(false)
    expect(can(admin, 'attendance.approve', { state: 'closed' })).toBe(false)
  })

  it('a locked or moderated record is edited only by someone who can also approve', () => {
    const teacher = principal('teacher') // academics: view + edit
    const admin = principal('admin') // attendance: view + edit + approve
    for (const state of ['locked', 'moderated'] as const) {
      expect(can(teacher, 'academics.edit', { sectionId: 'sec-10a', state })).toBe(false)
      expect(can(teacher, 'academics.view', { sectionId: 'sec-10a', state })).toBe(true)
      expect(can(admin, 'attendance.edit', { state })).toBe(true)
      expect(can(admin, 'attendance.approve', { state })).toBe(true)
    }
    expect(can(teacher, 'academics.edit', { sectionId: 'sec-10a', state: 'open' })).toBe(true)
  })
})

describe('fields', () => {
  it('follow the field flags for the role', () => {
    expect(canSeeField(principal('teacher'), 'fee_dues')).toBe(false)
    expect(canSeeField(principal('teacher', { fields: { fee_dues: true } }), 'fee_dues')).toBe(true)
    expect(canSeeField(principal('accountant'), 'salaries')).toBe(true)
    expect(canSeeField(principal('accountant', { fields: { salaries: false } }), 'salaries')).toBe(false)
    expect(canSeeField(principal('staff'), 'salaries')).toBe(false)
  })

  it('default from the mock school: teachers don’t see fee status, the HM and principal see salaries', () => {
    expect(DEFAULT_FIELD_PERMISSIONS.fee_dues.teacher).toBe(false)
    expect(DEFAULT_FIELD_PERMISSIONS.salaries.admin).toBe(true)
    expect(DEFAULT_FIELD_PERMISSIONS.salaries.principal).toBe(true)
    expect(DEFAULT_FIELD_PERMISSIONS.salaries.accountant).toBe(true)
    expect(DEFAULT_FIELD_PERMISSIONS.salaries.teacher).toBe(false)
    for (const field of FIELD_KEYS)
      expect(Object.keys(DEFAULT_FIELD_PERMISSIONS[field]).sort()).toEqual([...MATRIX_ROLES].sort())
  })

  it('the Settings switches map to field rows', () => {
    expect(FIELD_FLAGS.teachersSeeFeeStatus).toEqual({ field: 'fee_dues', roles: ['teacher'] })
    expect(FIELD_FLAGS.hmSeesSalaries).toEqual({ field: 'salaries', roles: ['admin', 'principal'] })
  })
})

describe('principalFor', () => {
  it('roles outside the table get only their fixed module levels (front office: Students view) and no fields', () => {
    expect(principal('staff').modules).toEqual({})
    expect(principal('front_office').modules).toEqual({ stu: ['view'], hos: ['view', 'edit'] })
    for (const role of ['staff', 'front_office'] as const) expect(principal(role).fields).toEqual({})
  })

  it('copies the role’s row, so later edits to the matrix don’t change it', () => {
    const matrix = structuredClone(DEFAULT_PERMISSIONS)
    const p = principalFor('teacher', 'own_sections', matrix, DEFAULT_FIELD_PERMISSIONS, ids)
    matrix.teacher.fin = ['view']
    expect(can(p, 'finance.view')).toBe(false)
  })
})

describe('withLevel (the Settings table’s rule)', () => {
  it('Edit or Approve also give View; clearing View removes all three', () => {
    expect(withLevel([], 'edit', true)).toEqual(['view', 'edit'])
    expect(withLevel(['view'], 'approve', true)).toEqual(['view', 'approve'])
    expect(withLevel(['view', 'edit', 'approve'], 'view', false)).toEqual([])
    expect(withLevel(['view', 'edit'], 'edit', false)).toEqual(['view'])
    expect(withLevel(['view'], 'view', true)).toEqual(['view'])
  })
})

describe('can(): the timetable (Prompt 12)', () => {
  it('only the office edits the timetable: teachers edit Academics for their classes, never the week', () => {
    const roles = SCHOOL_ROLES.filter((r) => can(principal(r), 'timetable.edit'))
    expect(roles).toEqual(['admin'])
    expect(can(principal('teacher'), 'academics.edit')).toBe(true)
  })

  it('switches off with the school’s Academics edit for the admin', () => {
    const noEdit = { modules: { ...principal('admin').modules, aca: ['view' as const] } }
    expect(can(principal('admin', noEdit), 'timetable.edit')).toBe(false)
  })
})

describe('can(): the student file actions (Prompt 9)', () => {
  it('give documents and office notes to the roles named, not to everyone with students.view', () => {
    const roles = (action: keyof typeof FIXED_ACTIONS) => SCHOOL_ROLES.filter((r) => can(principal(r), action))
    expect(roles('students.documents.view')).toEqual(['parent', 'principal', 'admin', 'front_office'])
    expect(roles('students.documents.edit')).toEqual(['admin', 'front_office'])
    expect(roles('students.notes.view')).toEqual(['principal', 'admin', 'counsellor'])
    expect(roles('students.notes.edit')).toEqual(['principal', 'admin', 'counsellor'])
  })

  it('a fixed action with a record is also limited to the role’s scope: a parent sees only her own children', () => {
    expect(can(principal('parent'), 'students.documents.view', { studentId: 'stu-1' })).toBe(true)
    expect(can(principal('parent'), 'students.documents.view', { studentId: 'stu-2' })).toBe(false)
    expect(can(principal('parent'), 'students.documents.view', {})).toBe(false)
    // Whole-school roles reach any record; a teacher has no fixed student-file action at all.
    expect(can(principal('front_office'), 'students.documents.edit', { studentId: 'stu-2' })).toBe(true)
    expect(can(principal('teacher'), 'students.notes.view', { sectionId: 'sec-10a' })).toBe(false)
    // Without a record the role check alone decides (settings, audit, invites).
    expect(can(principal('admin'), 'settings.permissions.edit')).toBe(true)
  })

  it('switch off with the school’s Students view for roles in the table; front office keeps its grant', () => {
    const noStudents = { modules: { ...principal('counsellor').modules, stu: [] } }
    expect(can(principal('counsellor', noStudents), 'students.notes.view', { studentId: 'stu-2' })).toBe(false)
    expect(can(principal('parent', { modules: {} }), 'students.documents.view', { studentId: 'stu-1' })).toBe(false)
    expect(can(principal('front_office'), 'students.documents.view', { studentId: 'stu-2' })).toBe(true)
  })

  it('front office views students through a fixed grant, whatever the table says, and nothing else in it', () => {
    expect(can(principal('front_office'), 'students.view', { studentId: 'stu-2' })).toBe(true)
    expect(can(principal('front_office'), 'students.edit')).toBe(false)
    expect(can(principal('front_office'), 'finance.view')).toBe(false)
    const emptyTable = principalFor(
      'front_office',
      'school',
      {} as typeof DEFAULT_PERMISSIONS,
      DEFAULT_FIELD_PERMISSIONS,
      ids,
    )
    expect(emptyTable.modules).toEqual({ stu: ['view'], hos: ['view', 'edit'] })
  })
})

describe('can(): student leave and check-ins (Prompt 14)', () => {
  it('a parent applies only for her own children; only the class teacher decides, for her own sections', () => {
    expect(can(principal('parent'), 'attendance.leave.apply', { studentId: 'stu-1' })).toBe(true)
    expect(can(principal('parent'), 'attendance.leave.apply', { studentId: 'stu-2' })).toBe(false)
    expect(can(principal('teacher'), 'attendance.leave.decide', { sectionId: 'sec-10a' })).toBe(true)
    expect(can(principal('teacher'), 'attendance.leave.decide', { sectionId: 'sec-9b' })).toBe(false)
    for (const role of ['admin', 'principal', 'parent'] as const) {
      expect(can(principal(role), 'attendance.leave.decide', { sectionId: 'sec-10a' }), role).toBe(false)
    }
    // Switching Attendance off for parents (Settings) switches applying off too.
    expect(can(principal('parent', { modules: {} }), 'attendance.leave.apply', { studentId: 'stu-1' })).toBe(false)
  })

  it('every staff role checks in, only for their own record; parents never', () => {
    expect(can(principal('teacher', { staffId: 'stf-1' }), 'attendance.checkin', { staffId: 'stf-1' })).toBe(true)
    expect(can(principal('teacher', { staffId: 'stf-1' }), 'attendance.checkin', { staffId: 'stf-2' })).toBe(false)
    expect(can(principal('staff', { staffId: 'stf-1' }), 'attendance.checkin', { staffId: 'stf-1' })).toBe(true)
    expect(can(principal('parent'), 'attendance.checkin')).toBe(false)
  })
})

describe('can(): moderation and publishing (Prompt 26)', () => {
  const ACTIONS = ['academics.marks.moderate', 'academics.marks.approve', 'academics.results.publish'] as const

  it('a teacher, a parent and the accountant hold none of them', () => {
    for (const role of ['teacher', 'parent', 'accountant', 'counsellor', 'front_office', 'staff'] as SchoolRole[]) {
      for (const action of ACTIONS) expect(can(principal(role), action), `${role} ${action}`).toBe(false)
    }
  })

  it('the exam cell (the admin) moderates, approves and publishes; the principal approves and publishes, never edits a mark', () => {
    expect(ACTIONS.map((a) => can(principal('admin'), a))).toEqual([true, true, true])
    expect(ACTIONS.map((a) => can(principal('principal'), a))).toEqual([false, true, true])
    expect(PUBLISH_RESULTS).toBe('academics.results.publish')
  })

  it('each needs the school’s Academics level for the role: Edit for the admin, Approve for the principal', () => {
    const adminNoEdit = principal('admin', { modules: { ...DEFAULT_PERMISSIONS.admin, aca: ['view'] } })
    expect(ACTIONS.map((a) => can(adminNoEdit, a))).toEqual([false, false, false])
    const principalNoApprove = principal('principal', { modules: { ...DEFAULT_PERMISSIONS.principal, aca: ['view'] } })
    expect(ACTIONS.map((a) => can(principalNoApprove, a))).toEqual([false, false, false])
    // Giving the principal Edit doesn't make her a moderator: the action is the exam cell's.
    const principalEdit = principal('principal', {
      modules: { ...DEFAULT_PERMISSIONS.principal, aca: ['view', 'edit', 'approve'] },
    })
    expect(can(principalEdit, 'academics.marks.moderate')).toBe(false)
  })
})
