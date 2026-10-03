import { create } from 'zustand'
import type { MeResponse, SchoolRole } from '@shared/auth'
import type { MyPermissions } from '@shared/permissions'
import { createJSONStorage, persist } from 'zustand/middleware'
import { MODULE_KEYS, type AccentRole, type ModuleKey } from '@/lib/design'
import { sections, subjects } from '@/mock/data/school'
import { staff } from '@/mock/data/staff'
import { guardians, students } from '@/mock/data/students'
import { DEMO_SCHOOL } from '@/data/people/bridge'

/** The five accent roles plus non-teaching staff, who use the staff portal in the teacher accent. */
export type AppRole = AccentRole | 'staff'

export const accentOf = (role: AppRole): AccentRole => (role === 'staff' ? 'teacher' : role)

export type UiLanguage = 'en' | 'hi' | 'kn'

export interface CurrentUser {
  id: string
  name: string
  /** One line under the name, e.g. "Mathematics · Class teacher 10-A". */
  title: string
  kind: 'guardian' | 'staff'
}

export interface RoleProfile {
  role: AppRole
  label: string
  user: CurrentUser
  /** Where the role lands after switching. */
  home: string
  summary: string
}

const label = (sectionId: string) => {
  const s = sections.find((x) => x.id === sectionId)!
  return `${s.className}-${s.sectionName}`
}

function staffUser(id: string, title?: string): CurrentUser {
  const s = staff.find((x) => x.id === id)!
  return { id, name: s.name, title: title ?? s.designation, kind: 'staff' }
}

function teacherTitle(id: string) {
  const s = staff.find((x) => x.id === id)!
  const subject = subjects.find((x) => x.id === s.subjectIds[0])?.name
  const classOf = sections.find((x) => x.classTeacherId === id)
  return [subject, classOf && `Class teacher ${label(classOf.id)}`].filter(Boolean).join(' · ')
}

function parentUser(guardianId: string): CurrentUser {
  const g = guardians.find((x) => x.id === guardianId)!
  const children = students.filter((s) => s.guardianIds.includes(guardianId))
  return {
    id: g.id,
    name: g.name,
    title: `Parent of ${children.map((c) => `${c.firstName} (${label(c.sectionId)})`).join(' and ')}`,
    kind: 'guardian',
  }
}

export const ROLE_PROFILES: Record<AppRole, RoleProfile> = {
  parent: { role: 'parent', label: 'Parent', user: parentUser('gdn-suresh'), home: '/parent', summary: 'Attendance, homework, marks, fees and messages for both children.' },
  teacher: { role: 'teacher', label: 'Teacher', user: staffUser('stf-priya', teacherTitle('stf-priya')), home: '/staff', summary: "Today's periods, attendance, syllabus, homework, marks and leave." },
  principal: { role: 'principal', label: 'Principal', user: staffUser('stf-meera'), home: '/staff', summary: 'Alerts, academics, people and money across the whole school.' },
  staff: { role: 'staff', label: 'Non-teaching staff', user: staffUser('stf-mary'), home: '/staff', summary: 'Own attendance, leave and payslips.' },
  admin: { role: 'admin', label: 'Admin', user: staffUser('stf-ramesh'), home: '/admin', summary: 'Students, staff, attendance registers, timetable, exams and communication.' },
  accountant: { role: 'accountant', label: 'Accountant', user: staffUser('stf-shalini'), home: '/admin/fees', summary: 'Fees counter, collections, dues and receipts.' },
}

/** The server's roles (shared/auth.ts) as the UI's portals: front office and counsellor work in the admin console. */
export const APP_ROLE_OF: Record<SchoolRole, AppRole> = {
  parent: 'parent',
  teacher: 'teacher',
  principal: 'principal',
  staff: 'staff',
  admin: 'admin',
  accountant: 'accountant',
  front_office: 'admin',
  counsellor: 'admin',
}

const compactPhone = (phone: string) => phone.replace(/[\s()-]/g, '')

/**
 * The signed-in person as the screens know them. Until Prompt 9 moves the screens onto the API, they read the mock
 * (src/mock), so the person is matched to their mock record: staff by employee id, parents by phone (the demo
 * school's seed is the mock). Only in the demo school: anyone else gets their real name and an id no mock selector
 * knows (empty screens), and staff are known by their staff record's id, as the API's records name them (Prompt 12:
 * a teacher's own timetable is keyed by it).
 */
export function userFromMe(me: MeResponse): { user: CurrentUser; firstChild: string | null } {
  const demo = me.school.subdomain === DEMO_SCHOOL
  if (me.activeRole === 'parent') {
    const g = demo && me.user.phone ? guardians.find((x) => compactPhone(x.phone) === me.user.phone) : undefined
    if (g) {
      const firstChild = students.find((x) => x.guardianIds.includes(g.id))?.id ?? null
      return { user: parentUser(g.id), firstChild }
    }
    return { user: { id: me.user.id, name: me.user.name, title: '', kind: 'guardian' }, firstChild: null }
  }
  const s = demo && me.staff ? staff.find((x) => x.employeeId === me.staff!.employeeId) : undefined
  if (s) {
    const title = me.activeRole === 'teacher' ? teacherTitle(s.id) || s.designation : s.designation
    return { user: staffUser(s.id, title), firstChild: null }
  }
  return {
    user: { id: me.staff?.id ?? me.user.id, name: me.user.name, title: me.staff?.designation ?? '', kind: 'staff' },
    firstChild: null,
  }
}

/** A user's first language: a parent gets the language on their guardian record; staff start in English. */
export function defaultLanguageFor(user: CurrentUser): UiLanguage {
  if (user.kind === 'guardian') return guardians.find((g) => g.id === user.id)?.language ?? 'en'
  return 'en'
}

const ALL_MODULES = Object.fromEntries(MODULE_KEYS.map((k) => [k, true])) as Record<ModuleKey, boolean>

const DAY_MS = 86_400_000
const IST_OFFSET_MS = (5 * 60 + 30) * 60 * 1000

/** Whole days from this device's date in India to the server's (0 when the server didn't say). */
export function dayOffsetFrom(serverToday: string | undefined, now: Date = new Date()): number {
  if (!serverToday || !/^\d{4}-\d{2}-\d{2}$/.test(serverToday)) return 0
  const deviceToday = new Date(now.getTime() + IST_OFFSET_MS).toISOString().slice(0, 10)
  return Math.round((Date.parse(`${serverToday}T00:00:00Z`) - Date.parse(`${deviceToday}T00:00:00Z`)) / DAY_MS)
}

/** Where the session came from: the dev role switcher (mock) or a real sign-in (server). */
export type SessionSource = 'mock' | 'server'

interface SessionState {
  source: SessionSource | null
  /** Server sessions: the role the session is in, every role the person holds here, and the school. */
  serverRole: SchoolRole | null
  serverRoles: SchoolRole[]
  school: { name: string; subdomain: string } | null
  /** Server sessions: the active role's permissions from /api/v1/me (Prompt 6), read again on every load. */
  permissions: MyPermissions | null
  /**
   * Server sessions: whole days between the server's date in India and this device's (from /api/v1/me's `today`), so
   * a real school's "today" follows the server even when the phone's clock is wrong (src/data/attendance/today.ts).
   */
  serverDayOffset: number
  currentRole: AppRole | null
  currentUser: CurrentUser | null
  /** Parents: which child the screens show. */
  selectedChildId: string | null
  activeModules: Record<ModuleKey, boolean>
  sidebarCollapsed: boolean
  /** The signed-in user's language: the one source of truth for the app language (see src/i18n). */
  language: UiLanguage
  /** Each user's chosen language, so switching roles restores it. */
  languageByUser: Record<string, UiLanguage>
  academicYear: string
  signInAs: (role: AppRole) => RoleProfile
  /** Takes the signed-in person from GET /api/v1/me. */
  applyServerSession: (me: MeResponse) => void
  signOut: () => void
  selectChild: (studentId: string) => void
  setModuleActive: (module: ModuleKey, active: boolean) => void
  toggleSidebar: () => void
  /** Sets the language for the signed-in user (user menu, Settings → Templates & languages, Ask AI). */
  setLanguage: (language: UiLanguage) => void
  setAcademicYear: (year: string) => void
}

/** Who is using the app, plus shell preferences. Persisted in localStorage so a reload keeps them. */
export const useSession = create<SessionState>()(
  persist(
    (set, get) => ({
      source: null,
      serverRole: null,
      serverRoles: [],
      school: null,
      permissions: null,
      serverDayOffset: 0,
      currentRole: null,
      currentUser: null,
      selectedChildId: null,
      activeModules: ALL_MODULES,
      sidebarCollapsed: false,
      language: 'en',
      languageByUser: {},
      academicYear: '2026-27',
      signInAs: (role) => {
        const profile = ROLE_PROFILES[role]
        const firstChild = role === 'parent' ? (students.find((s) => s.guardianIds.includes(profile.user.id))?.id ?? null) : null
        const language = get().languageByUser[profile.user.id] ?? defaultLanguageFor(profile.user)
        set({
          source: 'mock',
          serverRole: null,
          serverRoles: [],
          school: null,
          permissions: null,
          currentRole: role,
          currentUser: profile.user,
          selectedChildId: firstChild,
          language,
        })
        return profile
      },
      applyServerSession: (me) => {
        const { user, firstChild } = userFromMe(me)
        const sameUser = get().currentUser?.id === user.id && get().source === 'server'
        const language = get().languageByUser[user.id] ?? defaultLanguageFor(user)
        set({
          source: 'server',
          serverRole: me.activeRole,
          serverRoles: me.roles.map((r) => r.role),
          school: me.school,
          permissions: me.permissions ?? null,
          serverDayOffset: dayOffsetFrom(me.today),
          currentRole: APP_ROLE_OF[me.activeRole],
          currentUser: user,
          // Keep the child the parent was looking at across a reload.
          selectedChildId: sameUser && get().selectedChildId ? get().selectedChildId : firstChild,
          language,
        })
      },
      signOut: () =>
        set({ source: null, serverRole: null, serverRoles: [], school: null, permissions: null, currentRole: null, currentUser: null, selectedChildId: null }),
      selectChild: (studentId) => set({ selectedChildId: studentId }),
      setModuleActive: (module, active) => set((s) => ({ activeModules: { ...s.activeModules, [module]: active } })),
      toggleSidebar: () => set((s) => ({ sidebarCollapsed: !s.sidebarCollapsed })),
      setLanguage: (language) =>
        set((s) => ({ language, languageByUser: s.currentUser ? { ...s.languageByUser, [s.currentUser.id]: language } : s.languageByUser })),
      setAcademicYear: (academicYear) => set({ academicYear }),
    }),
    {
      name: 'school-os-session',
      storage: createJSONStorage(() => localStorage),
      partialize: ({ source, serverRole, serverRoles, school, permissions, serverDayOffset, currentRole, currentUser, selectedChildId, activeModules, sidebarCollapsed, language, languageByUser, academicYear }) => ({
        source,
        serverRole,
        serverRoles,
        school,
        permissions,
        serverDayOffset,
        currentRole,
        currentUser,
        selectedChildId,
        activeModules,
        sidebarCollapsed,
        language,
        languageByUser,
        academicYear,
      }),
    },
  ),
)
