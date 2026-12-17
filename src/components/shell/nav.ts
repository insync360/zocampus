import {
  Banknote,
  BookOpen,
  BedDouble,
  Bus,
  CalendarCheck,
  CalendarClock,
  ChartColumn,
  CircleUserRound,
  ClipboardCheck,
  ClipboardList,
  DoorOpen,
  GraduationCap,
  HandCoins,
  House,
  IdCard,
  Inbox,
  LayoutDashboard,
  Library,
  Megaphone,
  Presentation,
  ReceiptIndianRupee,
  Settings,
  Sparkles,
  Sun,
  UserPlus,
  Users,
  Wallet,
  WandSparkles,
  type LucideIcon,
} from 'lucide-react'
import { hasMenu, menuGrantable, type MenuSwitches } from '@shared/menus'
import type { SchoolRole } from '@shared/auth'
import type { ModuleKey } from '@/lib/design'
import type { ShellKey } from '@/i18n'
import type { AppRole } from '@/store'

export interface NavItem {
  label: string
  /** Parent and staff menus are translated (Prompt 31); console items keep `label` in English. */
  labelKey?: ShellKey
  to: string
  icon: LucideIcon
  /** Hidden when this module is switched off. Also colours the admin dot. */
  module?: ModuleKey
  /** Shows the unread inbox count. */
  badge?: 'inbox'
}

export interface NavGroup {
  label?: string
  /** Portal menus are translated; console group labels keep `label` in English. */
  labelKey?: ShellKey
  items: NavItem[]
  /** Pinned to the bottom of the sidebar. */
  bottom?: boolean
}

export type Portal = 'parent' | 'staff' | 'admin'

// Console items are shared by admin and accountant.
const A = {
  dashboard: { label: 'Dashboard', to: '/admin', icon: LayoutDashboard },
  admissions: { label: 'Admissions', labelKey: 'nav.admissions', to: '/admin/admissions', icon: UserPlus, module: 'adm' },
  students: { label: 'Students', labelKey: 'nav.students', to: '/admin/students', icon: GraduationCap, module: 'stu' },
  staff: { label: 'Staff', labelKey: 'nav.staff', to: '/admin/staff', icon: IdCard, module: 'hr' },
  attendance: { label: 'Attendance', labelKey: 'nav.attendance', to: '/admin/attendance', icon: CalendarCheck, module: 'att' },
  timetable: { label: 'Timetable', labelKey: 'nav.timetable', to: '/admin/timetable', icon: CalendarClock, module: 'aca' },
  academics: { label: 'Academics', labelKey: 'nav.academics', to: '/admin/academics', icon: BookOpen, module: 'aca' },
  exams: { label: 'Exams', labelKey: 'nav.exams', to: '/admin/exams', icon: ClipboardCheck, module: 'aca' },
  communication: { label: 'Communication', labelKey: 'nav.communication', to: '/admin/communication', icon: Megaphone, module: 'com' },
  fees: { label: 'Fees', labelKey: 'nav.fees', to: '/admin/fees', icon: ReceiptIndianRupee, module: 'fin' },
  // Not in either menu until the expense register is built (owner, 4 Dec 2026: hide it until the first schools are live).
  expenses: { label: 'Expenses', labelKey: 'nav.expenses', to: '/admin/expenses', icon: Banknote, module: 'fin' },
  payroll: { label: 'Payroll', labelKey: 'nav.payroll', to: '/admin/hr', icon: HandCoins, module: 'hr' },
  transport: { label: 'Transport', labelKey: 'nav.transport', to: '/admin/transport', icon: Bus, module: 'ops' },
  library: { label: 'Library', labelKey: 'nav.library', to: '/admin/library', icon: Library, module: 'ops' },
  gate: { label: 'Gate', labelKey: 'nav.gate', to: '/admin/gate', icon: DoorOpen, module: 'ops' },
  hostel: { label: 'Hostel', labelKey: 'nav.hostel', to: '/admin/hostel', icon: BedDouble, module: 'hos' },
  reports: { label: 'Reports', labelKey: 'nav.reports', to: '/admin/reports', icon: ChartColumn, module: 'rep' },
  settings: { label: 'Settings', to: '/admin/settings', icon: Settings },
  setup: { label: 'Setup wizard', to: '/admin/setup', icon: WandSparkles },
} satisfies Record<string, NavItem>

const today: NavItem = { label: 'Today', labelKey: 'nav.today', to: '/staff', icon: Sun }
const me: NavItem = { label: 'Me', labelKey: 'nav.me', to: '/staff/me', icon: CircleUserRound }

export const NAV: Record<AppRole, NavGroup[]> = {
  parent: [
    {
      items: [
        { label: 'Home', labelKey: 'nav.home', to: '/parent', icon: House },
        { label: 'Attendance', labelKey: 'nav.attendance', to: '/parent/attendance', icon: CalendarCheck, module: 'att' },
        { label: 'Learning', labelKey: 'nav.learning', to: '/parent/learning', icon: BookOpen, module: 'aca' },
        { label: 'Fees', labelKey: 'nav.fees', to: '/parent/fees', icon: Wallet, module: 'fin' },
        { label: 'Inbox', labelKey: 'nav.inbox', to: '/parent/inbox', icon: Inbox, module: 'com', badge: 'inbox' },
      ],
    },
  ],
  teacher: [
    {
      items: [
        today,
        { label: 'Attendance', labelKey: 'nav.attendance', to: '/staff/attendance', icon: CalendarCheck, module: 'att' },
        { label: 'Class', labelKey: 'nav.class', to: '/staff/class', icon: Presentation, module: 'aca' },
        { label: 'Marks', labelKey: 'nav.marks', to: '/staff/class/marks', icon: ClipboardList, module: 'aca' },
        { label: 'Students', labelKey: 'nav.students', to: '/staff/students', icon: GraduationCap, module: 'stu' },
        me,
      ],
    },
  ],
  principal: [
    {
      items: [
        today,
        { label: 'Academics', labelKey: 'nav.academics', to: '/staff/academics', icon: BookOpen, module: 'aca' },
        { label: 'People', labelKey: 'nav.people', to: '/staff/people', icon: Users },
        { label: 'Money', labelKey: 'nav.money', to: '/staff/money', icon: Wallet, module: 'fin' },
        // Owner, 8 Dec 2026: the principal sees Admissions by default (DEFAULT_MENU_ROLES.adm).
        A.admissions,
        A.hostel,
        { label: 'Ask AI', labelKey: 'nav.askAi', to: '/staff/ask', icon: Sparkles, module: 'ai' },
      ],
    },
  ],
  staff: [{ items: [today, me] }],
  admin: [
    { label: 'Overview', items: [A.dashboard] },
    { label: 'Grow', items: [A.admissions] },
    { label: 'Run the day', items: [A.students, A.staff, A.attendance, A.timetable, A.academics, A.exams, A.communication] },
    { label: 'Money', items: [A.fees, A.payroll] },
    { label: 'Operate', items: [A.transport, A.library, A.gate, A.hostel, A.reports] },
    { bottom: true, items: [A.settings, A.setup] },
  ],
  accountant: [
    { label: 'Overview', items: [A.dashboard] },
    { label: 'Money', items: [A.fees, A.payroll] },
    { label: 'Operate', items: [A.hostel, A.reports] },
    { bottom: true, items: [A.settings] },
  ],
}

export const PORTAL_ROLES: Record<Portal, AppRole[]> = {
  parent: ['parent'],
  staff: ['teacher', 'principal', 'staff'],
  admin: ['admin', 'accountant'],
}

/** What decides a menu besides the role: the modules that are on, and the school's choices of who gets each. */
export interface MenuChoices {
  activeModules: Partial<Record<ModuleKey, boolean>>
  menuRoles: MenuSwitches
  /** The server's role (front office and the counsellor use the admin portal); the app role otherwise. */
  schoolRole: SchoolRole
}

/**
 * The office's pages for modules the role's own menu doesn't have and the school may give it (Settings → Modules).
 * Every one of them, given or not.
 */
function officeExtras(role: AppRole, schoolRole: SchoolRole): NavItem[] {
  const own = new Set(NAV[role].flatMap((g) => g.items.map((i) => i.module)))
  return (Object.values(A) as NavItem[]).filter((i) => i.module && !own.has(i.module) && menuGrantable(i.module, schoolRole))
}

/** The office menu page at exactly this path (a student's profile, linked from other pages, is not one). */
export function officePage(pathname: string): NavItem | undefined {
  return (Object.values(A) as NavItem[]).find((i) => i.to === pathname.replace(/\/+$/, ''))
}

/** Every menu item the role could have, whatever is switched on. */
function allNav(role: AppRole, schoolRole: SchoolRole): NavGroup[] {
  const extras = officeExtras(role, schoolRole)
  if (!extras.length) return NAV[role]
  const group: NavGroup = { label: 'More', labelKey: 'nav.more', items: extras }
  const bottom = NAV[role].findIndex((g) => g.bottom)
  return bottom < 0 ? [...NAV[role], group] : [...NAV[role].slice(0, bottom), group, ...NAV[role].slice(bottom)]
}

/** The role's menu: without switched-off modules and without the menus the school took away, with those it gave. */
export function visibleNav(role: AppRole, { activeModules, menuRoles, schoolRole }: MenuChoices): NavGroup[] {
  return allNav(role, schoolRole)
    .map((g) => ({
      ...g,
      items: g.items.filter((i) => !i.module || (activeModules[i.module] !== false && hasMenu(i.module, schoolRole, menuRoles))),
    }))
    .filter((g) => g.items.length > 0)
}

/** The item whose path is the longest match for the current URL (so Marks beats Class on /staff/class/marks). */
export function findActiveItem(groups: NavGroup[], pathname: string): NavItem | undefined {
  let best: NavItem | undefined
  for (const item of groups.flatMap((g) => g.items)) {
    const match = pathname === item.to || pathname.startsWith(`${item.to}/`)
    if (match && (!best || item.to.length > best.to.length)) best = item
  }
  return best
}

/** Every path a portal serves (union across its roles), for route generation. */
export function portalPaths(portal: Portal): string[] {
  const paths = PORTAL_ROLES[portal].flatMap((r) => NAV[r].flatMap((g) => g.items.map((i) => i.to)))
  return [...new Set(paths)]
}
