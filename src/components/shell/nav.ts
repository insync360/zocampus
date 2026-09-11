import {
  Banknote,
  BookOpen,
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
  items: NavItem[]
  /** Pinned to the bottom of the sidebar. */
  bottom?: boolean
}

export type Portal = 'parent' | 'staff' | 'admin'

// Console items are shared by admin and accountant.
const A = {
  dashboard: { label: 'Dashboard', to: '/admin', icon: LayoutDashboard },
  admissions: { label: 'Admissions', to: '/admin/admissions', icon: UserPlus, module: 'adm' },
  students: { label: 'Students', to: '/admin/students', icon: GraduationCap, module: 'stu' },
  staff: { label: 'Staff', to: '/admin/staff', icon: IdCard, module: 'hr' },
  attendance: { label: 'Attendance', to: '/admin/attendance', icon: CalendarCheck, module: 'att' },
  timetable: { label: 'Timetable', to: '/admin/timetable', icon: CalendarClock, module: 'aca' },
  academics: { label: 'Academics', to: '/admin/academics', icon: BookOpen, module: 'aca' },
  exams: { label: 'Exams', to: '/admin/exams', icon: ClipboardCheck, module: 'aca' },
  communication: { label: 'Communication', to: '/admin/communication', icon: Megaphone, module: 'com' },
  fees: { label: 'Fees', to: '/admin/fees', icon: ReceiptIndianRupee, module: 'fin' },
  expenses: { label: 'Expenses', to: '/admin/expenses', icon: Banknote, module: 'fin' },
  payroll: { label: 'Payroll', to: '/admin/hr', icon: HandCoins, module: 'hr' },
  transport: { label: 'Transport', to: '/admin/transport', icon: Bus, module: 'ops' },
  library: { label: 'Library', to: '/admin/library', icon: Library, module: 'ops' },
  gate: { label: 'Gate', to: '/admin/gate', icon: DoorOpen, module: 'ops' },
  reports: { label: 'Reports', to: '/admin/reports', icon: ChartColumn, module: 'rep' },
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
        { label: 'Ask AI', labelKey: 'nav.askAi', to: '/staff/ask', icon: Sparkles, module: 'ai' },
      ],
    },
  ],
  staff: [{ items: [today, me] }],
  admin: [
    { label: 'Overview', items: [A.dashboard] },
    { label: 'Grow', items: [A.admissions] },
    { label: 'Run the day', items: [A.students, A.staff, A.attendance, A.timetable, A.academics, A.exams, A.communication] },
    { label: 'Money', items: [A.fees, A.expenses, A.payroll] },
    { label: 'Operate', items: [A.transport, A.library, A.gate, A.reports] },
    { bottom: true, items: [A.settings, A.setup] },
  ],
  accountant: [
    { label: 'Overview', items: [A.dashboard] },
    { label: 'Money', items: [A.fees, A.expenses, A.payroll] },
    { label: 'Operate', items: [A.reports] },
    { bottom: true, items: [A.settings] },
  ],
}

export const PORTAL_ROLES: Record<Portal, AppRole[]> = {
  parent: ['parent'],
  staff: ['teacher', 'principal', 'staff'],
  admin: ['admin', 'accountant'],
}

/** Groups with switched-off modules removed. */
export function visibleNav(role: AppRole, activeModules: Partial<Record<ModuleKey, boolean>>): NavGroup[] {
  return NAV[role]
    .map((g) => ({ ...g, items: g.items.filter((i) => !i.module || activeModules[i.module] !== false) }))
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
