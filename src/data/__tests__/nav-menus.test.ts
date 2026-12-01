import { describe, expect, it } from 'vitest'
import { SCHOOL_ROLES, type SchoolRole } from '@shared/auth'
import { DEFAULT_MENU_ROLES, type MenuSwitches } from '@shared/menus'
import { MODULE_KEYS, type ModuleKey } from '@shared/modules'
import { NAV, visibleNav } from '@/components/shell/nav'
import { APP_ROLE_OF } from '@/store/session'

const menu = (schoolRole: SchoolRole, menuRoles: MenuSwitches = {}, off: ModuleKey[] = []) =>
  visibleNav(APP_ROLE_OF[schoolRole], {
    schoolRole,
    menuRoles,
    activeModules: Object.fromEntries(off.map((m) => [m, false])),
  })
const paths = (...args: Parameters<typeof menu>) => menu(...args).flatMap((g) => g.items.map((i) => i.to))

describe('menus by role', () => {
  it('the default roles of each module are exactly the built-in menus', () => {
    for (const role of SCHOOL_ROLES) {
      const own = new Set(NAV[APP_ROLE_OF[role]].flatMap((g) => g.items.map((i) => i.module)))
      for (const m of MODULE_KEYS) expect([role, m, DEFAULT_MENU_ROLES[m].includes(role)]).toEqual([role, m, own.has(m)])
    }
  })

  it('without choices every role has its built-in menu, unchanged', () => {
    for (const role of SCHOOL_ROLES) expect(menu(role)).toEqual(NAV[APP_ROLE_OF[role]])
  })

  it('a given module adds its office pages, above Settings', () => {
    const groups = menu('accountant', { stu: { accountant: true }, ops: { accountant: true } })
    expect(groups.find((g) => g.label === 'More')?.items.map((i) => i.to)).toEqual([
      '/admin/students',
      '/admin/transport',
      '/admin/library',
      '/admin/gate',
    ])
    expect(groups.at(-1)?.bottom).toBe(true)
    expect(paths('principal', { stu: { principal: true } })).toContain('/admin/students')
  })

  it('taking a module away hides its menus for that role only', () => {
    const choices: MenuSwitches = { fin: { counsellor: false } }
    expect(paths('counsellor', choices)).not.toContain('/admin/fees')
    expect(paths('admin', choices)).toContain('/admin/fees')
    expect(paths('parent', { fin: { parent: false } })).not.toContain('/parent/fees')
  })

  it('a module that is off stays off whoever has its menus; a teacher never gets office pages', () => {
    expect(paths('accountant', { stu: { accountant: true } }, ['stu'])).not.toContain('/admin/students')
    expect(paths('teacher', { fin: { teacher: true } })).toEqual(NAV.teacher.flatMap((g) => g.items.map((i) => i.to)))
  })
})
