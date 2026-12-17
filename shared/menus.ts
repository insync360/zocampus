// Which roles get each module's menus (Settings → Modules). Every module has the roles that get its menus unless the
// school says otherwise (DEFAULT_MENU_ROLES: the app's built-in menus); the school's own choices live in
// schools.settings.menus ({ stu: { accountant: true } }: absent means the default).
//
// A menu only shows pages. What a role may read or change is the permission table (shared/permissions.ts), checked by
// the API on every request. So giving a role a menu also gives it View of the module when it has none
// (viewGrantsFor), and taking a menu away leaves the table alone: the module's data may be used elsewhere (the fee
// counter reads students).
import { DEFAULT_SCOPE, type SchoolRole } from './auth'
import { MODULE_KEYS, type ModuleKey } from './modules'
import { isMatrixRole, type MatrixRole, type PermissionMatrix } from './permissions'

/** The order roles are listed in. Every role a person can hold in a school. */
export const MENU_ROLES = [
  'principal',
  'admin',
  'accountant',
  'front_office',
  'counsellor',
  'teacher',
  'staff',
  'parent',
  // Phase 4: the sales executive works in the app only, so no module's menus are ever its (menuGrantable: scope 'self'
  // and no row in the permission table).
  'sales_executive',
  // Hostel: the warden works in the app only, so no module's menus are ever its (scope 'own_hostel').
  'warden',
] as const satisfies readonly SchoolRole[]

const OFFICE: readonly SchoolRole[] = ['admin', 'front_office', 'counsellor']

/** The roles whose built-in menus have the module (front office and the counsellor use the admin's menus). */
export const DEFAULT_MENU_ROLES: Record<ModuleKey, readonly SchoolRole[]> = {
  adm: [...OFFICE, 'principal'],
  stu: [...OFFICE, 'teacher'],
  att: [...OFFICE, 'teacher', 'parent'],
  aca: [...OFFICE, 'principal', 'teacher', 'parent'],
  fin: [...OFFICE, 'principal', 'accountant', 'parent'],
  hr: [...OFFICE, 'accountant'],
  com: [...OFFICE, 'parent'],
  ops: OFFICE,
  // Hostel: the admin's menu, front office (it allots beds), the accountant (fees) and the principal view it. The layout
  // controls are the admin's alone (hostel.layout.edit). The warden works in the app only.
  hos: ['admin', 'front_office', 'accountant', 'principal'],
  rep: [...OFFICE, 'accountant'],
  ai: ['principal'],
}

/** A school's own choices: role → on or off, per module. */
export type MenuSwitches = Partial<Record<ModuleKey, Partial<Record<SchoolRole, boolean>>>>

/**
 * Whether the school may give the role the module's menus at all. Its built-in ones, always. Otherwise the office's
 * pages, which show the whole school: only roles that work across the school and have a row in the permission table.
 * Teachers and parents reach their own classes and children only, and have no page for the rest; Ask AI is the
 * principal's.
 */
export function menuGrantable(module: ModuleKey, role: SchoolRole): boolean {
  if (DEFAULT_MENU_ROLES[module].includes(role)) return true
  return module !== 'ai' && DEFAULT_SCOPE[role] === 'school' && isMatrixRole(role)
}

/** Whether the role gets the module's menus. (The module must be on too: shared/modules.ts.) */
export function hasMenu(module: ModuleKey, role: SchoolRole, saved: MenuSwitches): boolean {
  if (!menuGrantable(module, role)) return false
  return saved[module]?.[role] ?? DEFAULT_MENU_ROLES[module].includes(role)
}

/** The roles a change would give a module's menus to although they can't have them, as "module.role". */
export function refusedMenus(changes: MenuSwitches): string[] {
  return MODULE_KEYS.flatMap((m) =>
    MENU_ROLES.filter((r) => changes[m]?.[r] === true && !menuGrantable(m, r)).map((r) => `${m}.${r}`),
  )
}

/** The saved choices after a change. */
export function mergeMenus(saved: MenuSwitches, changes: MenuSwitches): MenuSwitches {
  const next: MenuSwitches = {}
  for (const m of MODULE_KEYS) {
    const row = { ...saved[m], ...changes[m] }
    if (Object.keys(row).length) next[m] = row
  }
  return next
}

/**
 * The roles × modules a change must give View to, so the menus it gives open: those it turns on with no View yet. Never
 * for a built-in menu: switching one off and on again must leave what the role may read exactly as it was (a counsellor
 * has the Fees menu without View of Finance; a school may have cleared a role's View on purpose).
 */
export function viewGrantsFor(
  changes: MenuSwitches,
  before: MenuSwitches,
  matrix: PermissionMatrix,
): { role: MatrixRole; module: ModuleKey }[] {
  return MODULE_KEYS.flatMap((module) =>
    MENU_ROLES.filter(isMatrixRole)
      .filter(
        (role) =>
          changes[module]?.[role] === true &&
          !hasMenu(module, role, before) &&
          !DEFAULT_MENU_ROLES[module].includes(role) &&
          !(matrix[role][module] ?? []).includes('view'),
      )
      .map((role) => ({ role, module })),
  )
}

/** A school's saved choices from schools.settings.menus (the school's own JSON): only booleans for known pairs. */
export function parseMenuSwitches(value: unknown): MenuSwitches {
  const out: MenuSwitches = {}
  if (!value || typeof value !== 'object' || Array.isArray(value)) return out
  for (const m of MODULE_KEYS) {
    const row = (value as Record<string, unknown>)[m]
    if (!row || typeof row !== 'object' || Array.isArray(row)) continue
    for (const r of MENU_ROLES) {
      const v = (row as Record<string, unknown>)[r]
      if (typeof v === 'boolean') (out[m] ??= {})[r] = v
    }
  }
  return out
}
