// The client cache for people from the API (Prompt 9, docs/backend/ui-migration-pattern.md). Loaders
// (src/data/people/loaders.ts) fetch through TanStack Query and write the normalized records here; the '@/mock'
// selectors (getStudent, getStudentsBySection, getAllStaff, getGuardian …) read it when the session is a real (API)
// session. A dev-switcher session never touches it: the selectors read the mock store as before.
//
// Records are in the app's shapes (src/mock/types.ts). Ids are the app's ids: for the demo school the mock's own keys
// (so modules that are still on the mock keep finding their records; src/data/people/bridge.ts), otherwise the API's
// UUIDs. `apiId` maps an app id back to the API's id for calls.
//
// Fields owned by modules that haven't moved to the API yet (attendance %, fee status, transport, leave balances,
// salary structures) are not here: the selectors read them from the mock store, or from `studentExtras` /
// `staffExtras` for people the mock doesn't know (added through the API this session).
import { create } from 'zustand'
import type { Guardian, Section, Staff, StaffDocumentFile, StaffProfile, Student, StudentDocument, StudentHealth, StudentNote } from '@/mock/types'

export type StudentCore = Pick<Student, 'id' | 'admissionNo' | 'firstName' | 'lastName' | 'sectionId' | 'rollNo' | 'dob' | 'gender' | 'house' | 'guardianIds' | 'apaarId' | 'status'> & {
  /** The latest office note's date, for the list's "Last remark" column. */
  lastNoteOn?: string
}
export type StaffCore = Pick<Staff, 'id' | 'employeeId' | 'name' | 'type' | 'department' | 'designation' | 'joiningDate'> & {
  /** Monthly basic pay in rupees; undefined when the salaries field rule hides it. */
  basic?: number
  /** Sections they are class teacher of (app ids). */
  classTeacherOf: string[]
}
export type StaffProfileCore = Pick<StaffProfile, 'staffId' | 'employmentType' | 'status' | 'phone' | 'email' | 'qualification'> &
  Partial<Pick<StaffProfile, 'reportingTo' | 'lastDay'>>

/** Module-owned fields kept for students the mock store doesn't know (added through the API). */
export type StudentExtras = Partial<Pick<Student, 'routeId' | 'stopName' | 'attendancePct' | 'attendanceDays' | 'feeStatus' | 'feeKnown' | 'photoUrl'>>
/** Module-owned fields kept for staff the mock doesn't know. */
export type StaffExtras = Partial<Pick<Staff, 'subjectIds' | 'sectionIds' | 'attendancePct' | 'attendanceDays' | 'leaveBalance' | 'salary'>>

export interface IdPair {
  appId: string
  apiId: string
}

export interface StudentBundle {
  students: StudentCore[]
  guardians: Guardian[]
  sections: Section[]
  ids: IdPair[]
}

export interface StaffBundle {
  staff: StaffCore[]
  profiles: StaffProfileCore[]
  ids: IdPair[]
}

export interface PeopleCacheState {
  /** Bumped by reset(): a load that started before a sign-out or role switch must not write into the new session. */
  generation: number
  students: Record<string, StudentCore>
  /** The order the API listed them in (then anything fetched on its own). */
  studentOrder: string[]
  guardians: Record<string, Guardian>
  sections: Record<string, Section>
  staff: Record<string, StaffCore>
  staffOrder: string[]
  staffProfiles: Record<string, StaffProfileCore>
  /** App id → API id, and back. */
  apiId: Record<string, string>
  appId: Record<string, string>
  /** What has been loaded whole, so list selectors know the cache (not the mock) is the answer. */
  loaded: {
    /** Every student in the caller's scope (the admin list). */
    students: boolean
    /** Sections whose roster is loaded (a teacher's sections, or all of them with `students`). */
    rosters: string[]
    /** The caller's sections (GET /v1/sections). */
    sections: boolean
    staff: boolean
    /** A parent's children. */
    children: boolean
  }
  /** A parent's children (app ids), in the API's order. */
  childIds: string[]
  /** The caller's sections (GET /v1/sections), in the API's order. */
  scopedSectionIds: string[]
  /** Added through the app this session, newest first ("New" pill), as the mock does. */
  newStudentIds: string[]
  newStaffIds: string[]
  notes: Record<string, StudentNote[]>
  health: Record<string, StudentHealth>
  documents: Record<string, StudentDocument[]>
  staffDocuments: Record<string, StaffDocumentFile[]>
  studentExtras: Record<string, StudentExtras>
  staffExtras: Record<string, StaffExtras>

  ingestStudents: (bundle: StudentBundle, loaded?: { all?: boolean; rosters?: string[]; children?: boolean }) => void
  ingestSections: (sections: Section[], ids: IdPair[]) => void
  ingestStaff: (bundle: StaffBundle, loaded?: { all?: boolean }) => void
  setNotes: (studentId: string, notes: StudentNote[]) => void
  setHealth: (studentId: string, health: StudentHealth) => void
  setDocuments: (studentId: string, documents: StudentDocument[]) => void
  setStaffDocuments: (staffId: string, documents: StaffDocumentFile[]) => void
  markNewStudent: (id: string) => void
  markNewStaff: (id: string) => void
  setStudentExtras: (id: string, extras: StudentExtras) => void
  setStaffExtras: (id: string, extras: StaffExtras) => void
  /** Many at once (Prompt 27's per-person figures): one update however large the school. */
  mergeExtras: (students: Record<string, StudentExtras>, staff: Record<string, StaffExtras>) => void
  /** Forget everything (sign-out, another person or school). */
  reset: () => void
}

const empty = () => ({
  students: {},
  studentOrder: [],
  guardians: {},
  sections: {},
  staff: {},
  staffOrder: [],
  staffProfiles: {},
  apiId: {},
  appId: {},
  loaded: { students: false, rosters: [], sections: false, staff: false, children: false },
  childIds: [],
  scopedSectionIds: [],
  newStudentIds: [],
  newStaffIds: [],
  notes: {},
  health: {},
  documents: {},
  staffDocuments: {},
  studentExtras: {},
  staffExtras: {},
})

function withIds(state: Pick<PeopleCacheState, 'apiId' | 'appId'>, ids: IdPair[]) {
  if (!ids.length) return {}
  const apiId = { ...state.apiId }
  const appId = { ...state.appId }
  for (const { appId: app, apiId: api } of ids) {
    apiId[app] = api
    appId[api] = app
  }
  return { apiId, appId }
}

const byId = <T extends { id: string }>(current: Record<string, T>, rows: T[]) => {
  const next = { ...current }
  for (const row of rows) next[row.id] = row
  return next
}

/** Keeps `first` in its order, then appends ids not seen yet. */
const mergeOrder = (first: string[], rest: string[]) => {
  const seen = new Set(first)
  return [...first, ...rest.filter((id) => !seen.has(id))]
}

export const usePeopleCache = create<PeopleCacheState>()((set) => ({
  ...empty(),
  generation: 0,

  ingestStudents: (bundle, loaded = {}) =>
    set((s) => {
      const listed = bundle.students.map((x) => x.id)
      // A whole list replaces the order (and drops students the API no longer lists in scope); a part adds to it.
      // Prompt 34: a student who has left (withdrawn, graduated) isn't in the school's list of students, but the
      // profile still opens them (their history, a reinstatement): they stay in `students` and out of the order.
      // (An archived year's list names them with the class they ended it in, so there they are listed like anyone.)
      const left = (x: StudentCore) => Boolean(x.status && x.status !== 'active')
      const listedIds = new Set(listed)
      const gone = new Set(bundle.students.filter((x) => left(x) && !x.sectionId).map((x) => x.id))
      const studentOrder = loaded.all
        ? mergeOrder(listed, s.newStudentIds.filter((id) => !listedIds.has(id) && s.students[id] && !left(s.students[id]!)))
        : mergeOrder(
            s.studentOrder.filter((id) => !gone.has(id)),
            listed.filter((id) => !gone.has(id)),
          )
      const students = loaded.all
        ? {
            ...Object.fromEntries(Object.values(s.students).filter((x) => left(x) && !listedIds.has(x.id)).map((x) => [x.id, x] as const)),
            ...Object.fromEntries(studentOrder.map((id) => [id, bundle.students.find((x) => x.id === id) ?? s.students[id]!] as const)),
          }
        : byId(s.students, bundle.students)
      return {
        students,
        studentOrder,
        guardians: byId(s.guardians, bundle.guardians),
        sections: byId(s.sections, bundle.sections),
        ...withIds(s, bundle.ids),
        childIds: loaded.children ? listed : s.childIds,
        loaded: {
          ...s.loaded,
          students: s.loaded.students || Boolean(loaded.all),
          rosters: [...new Set([...s.loaded.rosters, ...(loaded.rosters ?? []), ...(loaded.all ? bundle.students.map((x) => x.sectionId) : [])])],
          children: s.loaded.children || Boolean(loaded.children),
        },
      }
    }),

  ingestSections: (sections, ids) =>
    set((s) => ({ sections: byId(s.sections, sections), scopedSectionIds: sections.map((x) => x.id), ...withIds(s, ids), loaded: { ...s.loaded, sections: true } })),

  ingestStaff: (bundle, loaded = {}) =>
    set((s) => {
      const listed = bundle.staff.map((x) => x.id)
      const staffOrder = loaded.all ? mergeOrder(listed, s.newStaffIds.filter((id) => !listed.includes(id) && s.staff[id])) : mergeOrder(s.staffOrder, listed)
      const profiles = { ...s.staffProfiles }
      for (const p of bundle.profiles) profiles[p.staffId] = p
      return {
        staff: byId(s.staff, bundle.staff),
        staffOrder,
        staffProfiles: profiles,
        ...withIds(s, bundle.ids),
        loaded: { ...s.loaded, staff: s.loaded.staff || Boolean(loaded.all) },
      }
    }),

  setNotes: (studentId, notes) => set((s) => ({ notes: { ...s.notes, [studentId]: notes } })),
  setHealth: (studentId, health) => set((s) => ({ health: { ...s.health, [studentId]: health } })),
  setDocuments: (studentId, documents) => set((s) => ({ documents: { ...s.documents, [studentId]: documents } })),
  setStaffDocuments: (staffId, documents) => set((s) => ({ staffDocuments: { ...s.staffDocuments, [staffId]: documents } })),
  markNewStudent: (id) => set((s) => ({ newStudentIds: [id, ...s.newStudentIds.filter((x) => x !== id)] })),
  markNewStaff: (id) => set((s) => ({ newStaffIds: [id, ...s.newStaffIds.filter((x) => x !== id)] })),
  setStudentExtras: (id, extras) => set((s) => ({ studentExtras: { ...s.studentExtras, [id]: { ...s.studentExtras[id], ...extras } } })),
  setStaffExtras: (id, extras) => set((s) => ({ staffExtras: { ...s.staffExtras, [id]: { ...s.staffExtras[id], ...extras } } })),
  mergeExtras: (students, staff) =>
    set((s) => {
      const studentExtras = { ...s.studentExtras }
      for (const [id, extras] of Object.entries(students)) studentExtras[id] = { ...studentExtras[id], ...extras }
      const staffExtras = { ...s.staffExtras }
      for (const [id, extras] of Object.entries(staff)) staffExtras[id] = { ...staffExtras[id], ...extras }
      return { studentExtras, staffExtras }
    }),
  reset: () => set((s) => ({ ...empty(), generation: s.generation + 1 })),
}))
