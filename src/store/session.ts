import { create } from 'zustand'
import { createJSONStorage, persist } from 'zustand/middleware'
import { MODULE_KEYS, type AccentRole, type ModuleKey } from '@/lib/design'
import { sections, subjects } from '@/mock/data/school'
import { staff } from '@/mock/data/staff'
import { guardians, students } from '@/mock/data/students'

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

/** A user's first language: a parent gets the language on their guardian record; staff start in English. */
export function defaultLanguageFor(user: CurrentUser): UiLanguage {
  if (user.kind === 'guardian') return guardians.find((g) => g.id === user.id)?.language ?? 'en'
  return 'en'
}

const ALL_MODULES = Object.fromEntries(MODULE_KEYS.map((k) => [k, true])) as Record<ModuleKey, boolean>

interface SessionState {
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
        set({ currentRole: role, currentUser: profile.user, selectedChildId: firstChild, language })
        return profile
      },
      signOut: () => set({ currentRole: null, currentUser: null, selectedChildId: null }),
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
      partialize: ({ currentRole, currentUser, selectedChildId, activeModules, sidebarCollapsed, language, languageByUser, academicYear }) => ({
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
