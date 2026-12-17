import { describe, expect, it } from 'vitest'
import { SCHOOL_ROLES } from '../auth'
import {
  DEFAULT_MENU_ROLES,
  hasMenu,
  menuGrantable,
  MENU_ROLES,
  mergeMenus,
  parseMenuSwitches,
  refusedMenus,
  viewGrantsFor,
} from '../menus'
import { MODULE_KEYS } from '../modules'
import { DEFAULT_PERMISSIONS } from '../permissions'

describe('menu roles', () => {
  it('list every role a person can hold', () => {
    expect([...MENU_ROLES].sort()).toEqual([...SCHOOL_ROLES].sort())
  })

  it('are the built-in menus until the school changes them', () => {
    for (const m of MODULE_KEYS) {
      for (const r of MENU_ROLES) expect(hasMenu(m, r, {})).toBe(DEFAULT_MENU_ROLES[m].includes(r))
    }
    expect(hasMenu('stu', 'accountant', {})).toBe(false)
    expect(hasMenu('stu', 'accountant', { stu: { accountant: true } })).toBe(true)
    expect(hasMenu('rep', 'accountant', { rep: { accountant: false } })).toBe(false)
  })

  it('Hostel menus are the admin, front office, accountant and principal; never the warden (app only)', () => {
    expect([...DEFAULT_MENU_ROLES.hos].sort()).toEqual(['accountant', 'admin', 'front_office', 'principal'])
    expect(hasMenu('hos', 'front_office', {})).toBe(true)
    expect(hasMenu('hos', 'counsellor', {})).toBe(false)
    expect(hasMenu('hos', 'admin', { hos: { admin: true } })).toBe(true)
    expect(hasMenu('hos', 'accountant', { hos: { accountant: true } })).toBe(true)
    expect(hasMenu('hos', 'teacher', { hos: { teacher: true } })).toBe(false)
    expect(hasMenu('hos', 'warden', { hos: { warden: true } })).toBe(false)
  })

  it('give office pages only to roles that work across the school', () => {
    expect(menuGrantable('stu', 'accountant')).toBe(true)
    expect(menuGrantable('hr', 'principal')).toBe(true)
    // A teacher reaches their own sections, a parent their own children, non-teaching staff themselves.
    expect(menuGrantable('fin', 'teacher')).toBe(false)
    expect(menuGrantable('hr', 'parent')).toBe(false)
    expect(menuGrantable('stu', 'staff')).toBe(false)
    expect(menuGrantable('ai', 'accountant')).toBe(false)
    // Saved by hand in the JSON: still never shown.
    expect(hasMenu('fin', 'teacher', { fin: { teacher: true } })).toBe(false)
  })

  it('refuse what cannot be given, and allow taking anything away', () => {
    expect(refusedMenus({ fin: { teacher: true, accountant: true }, ai: { admin: true } })).toEqual([
      'fin.teacher',
      'ai.admin',
    ])
    expect(refusedMenus({ fin: { teacher: false, parent: false } })).toEqual([])
  })

  it('merge a change into what is saved, cell by cell', () => {
    expect(
      mergeMenus(
        { stu: { accountant: true }, rep: { accountant: false } },
        { stu: { principal: true, accountant: false } },
      ),
    ).toEqual({ stu: { accountant: false, principal: true }, rep: { accountant: false } })
  })

  it('a new menu gives View where the role has none; nothing more', () => {
    const grants = (c: Parameters<typeof viewGrantsFor>[0], before = {}) =>
      viewGrantsFor(c, before, DEFAULT_PERMISSIONS)
    expect(grants({ com: { accountant: true } })).toEqual([{ role: 'accountant', module: 'com' }])
    // The accountant views students already.
    expect(grants({ stu: { accountant: true } })).toEqual([])
    expect(grants({ com: { accountant: false } })).toEqual([])
    // Already on (a built-in menu): nothing is given.
    expect(grants({ fin: { counsellor: true } })).toEqual([])
    // Off and on again: a built-in menu comes back with no new access.
    expect(grants({ fin: { counsellor: true } }, { fin: { counsellor: false } })).toEqual([])
    // Front office has no row in the permission table.
    expect(grants({ fin: { front_office: true } }, { fin: { front_office: false } })).toEqual([])
  })

  it('read only known booleans from the saved JSON', () => {
    expect(
      parseMenuSwitches({ stu: { accountant: true, owner: true, teacher: 'yes' }, zzz: { admin: true }, fin: [true] }),
    ).toEqual({ stu: { accountant: true } })
    expect(parseMenuSwitches(null)).toEqual({})
    expect(parseMenuSwitches([])).toEqual({})
  })
})
