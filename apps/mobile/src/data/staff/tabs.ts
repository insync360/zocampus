// The staff app's tabs per role. They follow the web's menus (src/components/shell/nav.ts NAV) and the same module and
// menu rules (shared/modules.ts, shared/menus.ts hasMenu): a module the school switched off, or a menu it took away
// from the role, hides its tab. Differences from the web, by ruling: no Ask AI (S-R1), and the principal also gets Me,
// since leave and payslips are for all staff. A hidden tab is never the security: the API refuses what can() refuses.
//
// Admissions (field visits, Phase 4) follows the person, not a module menu: a sales executive always has it (with Me),
// and any other staff role gets it when GET /v1/me says `admissionsField: true` (their "Admissions visits" switch is on
// and the school has Admissions on).
//
// Hostel (the night roll call) follows the person too: a warden always has it (with Me), and any other staff role gets
// it when GET /v1/me lists `hostelBuildingIds` (they are warden of a building). Hostel works in the app only, so no
// role has its menu: only the school's switch (module `hos`) hides it.
import { useQuery } from '@tanstack/react-query'
import { useMemo } from 'react'
import type { MenuSwitches } from '@shared/menus'
import { hasMenu } from '@shared/menus'
import type { ModuleKey } from '@shared/modules'
import type { SchoolStatus } from '@shared/platform'
import { api } from '../../api/client'
import { useMe } from '../me'

export type StaffRole = 'teacher' | 'principal' | 'staff' | 'sales_executive' | 'warden'

export type TabName =
  | 'today'
  | 'attendance'
  | 'class'
  | 'marks'
  | 'students'
  | 'me'
  | 'academics'
  | 'people'
  | 'money'
  | 'admissions'
  | 'hostel'

/** Each tab's route under app/(staff), its label (shell namespace) and the module it belongs to (none: always shown). */
export const STAFF_TABS: Record<TabName, { route: string; labelKey: string; module?: ModuleKey }> = {
  today: { route: 'index', labelKey: 'nav.today' },
  attendance: { route: 'attendance', labelKey: 'nav.attendance', module: 'att' },
  class: { route: 'class/index', labelKey: 'nav.class', module: 'aca' },
  marks: { route: 'marks/index', labelKey: 'nav.marks', module: 'aca' },
  students: { route: 'students/index', labelKey: 'nav.students', module: 'stu' },
  me: { route: 'me/index', labelKey: 'nav.me' },
  academics: { route: 'academics/index', labelKey: 'nav.academics', module: 'aca' },
  people: { route: 'people/index', labelKey: 'nav.people' },
  money: { route: 'money/index', labelKey: 'nav.money', module: 'fin' },
  // No module here: whether it shows is the person's (admissionsField), which already folds in the school's switch.
  admissions: { route: 'admissions', labelKey: 'nav.admissions' },
  // Its module is checked on its own (no role has the Hostel menu: the warden's work is in the app).
  hostel: { route: 'hostel', labelKey: 'nav.hostel', module: 'hos' },
}

/** Each role's tabs in order, before the school's choices. */
const ROLE_TABS: Record<StaffRole, readonly TabName[]> = {
  teacher: ['today', 'attendance', 'class', 'marks', 'students', 'me'],
  principal: ['today', 'academics', 'people', 'money', 'me'],
  staff: ['today', 'me'],
  // Field visits are the whole job: Admissions and Me, no Today (the app opens on Admissions, src/session.ts homeFor).
  sales_executive: ['admissions', 'me'],
  // The night roll call is the whole job: Hostel and Me (the app opens on Hostel, src/session.ts homeFor).
  warden: ['hostel', 'me'],
}

/** What decides the tabs besides the role: the school's modules (GET /v1/school) and its menu choices. */
export interface StaffTabRules {
  /** Absent or missing a key: that module counts as on (until the school's status has loaded). */
  modules?: Partial<Record<ModuleKey, boolean>>
  menus?: MenuSwitches
  /** GET /v1/me `admissionsField`: this person records admissions visits (absent or false: they don't). */
  admissionsField?: boolean
  /** GET /v1/me `hostelBuildingIds`: the buildings this person is warden of (absent or empty: none). */
  hostelBuildingIds?: readonly string[]
}

export function staffTabsFor(role: StaffRole, rules: StaffTabRules): TabName[] {
  const modules = rules.modules ?? {}
  const menus = rules.menus ?? {}
  const base = ROLE_TABS[role]
  // Anyone else with the switch on: their own tabs plus Admissions, then Hostel for a listed warden, just before Me.
  const extra: TabName[] = []
  if (rules.admissionsField && !base.includes('admissions')) extra.push('admissions')
  if ((rules.hostelBuildingIds?.length ?? 0) > 0 && !base.includes('hostel')) extra.push('hostel')
  const tabs: readonly TabName[] = extra.length
    ? [...base.filter((tab) => tab !== 'me'), ...extra, ...base.filter((tab) => tab === 'me')]
    : base
  return tabs.filter((tab) => {
    const module = STAFF_TABS[tab].module
    if (tab === 'hostel') return modules.hos !== false
    return !module || (modules[module] !== false && hasMenu(module, role, menus))
  })
}

export const SCHOOL_STATUS_KEY = ['school', 'status'] as const

/** GET /v1/school: which modules are on and the menu choices (also read by the web shell). About the school, not a year. */
export function useSchoolStatus() {
  return useQuery({
    queryKey: SCHOOL_STATUS_KEY,
    queryFn: () => api.get<SchoolStatus>('/v1/school', { currentYear: true }),
  })
}

/** The signed-in role's tabs, after the school's choices (every tab of the role until those have loaded). */
export function useStaffTabs(role: StaffRole): TabName[] {
  const status = useSchoolStatus()
  const me = useMe()
  const modules = status.data?.modules
  const menus = status.data?.menus
  const admissionsField = me.data?.admissionsField === true
  const hostelBuildingIds = me.data?.hostelBuildingIds
  // One array per answer, so effects that depend on the tabs (the pending-link opener) don't rerun every render.
  return useMemo(
    () => staffTabsFor(role, { modules, menus, admissionsField, hostelBuildingIds }),
    [role, modules, menus, admissionsField, hostelBuildingIds],
  )
}
