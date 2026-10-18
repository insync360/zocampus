// How the '@/mock' people selectors read the client cache in an API session (Prompt 9). The cache holds what the
// API owns (names, sections, guardians, staff records); fields owned by modules still on the mock (attendance %, fee
// status, transport, salary structure) come from the mock store for the people it knows, or from the cache's
// extras for people added through the API. Results are memoized on the two stores' states, so selectors stay cheap.
import type { Guardian, Section, Staff, StaffProfile, Student } from '@/mock/types'
import { staff as fixtureStaff } from '@/mock/data/staff'
import { useDataStore } from '@/store/data'
import { usePeopleCache, type PeopleCacheState, type StaffCore, type StudentCore } from '@/store/peopleCache'

const cache = () => usePeopleCache.getState()
const live = () => useDataStore.getState()

/**
 * Leave balances moved to the API (Prompt 28): they are the HR cache's (getLeaveBalance, leaveBalanceSummary), never
 * the staff record's. A staff member merged from the API carries zeros here, and no screen reads them.
 */
const NO_LEAVE_BALANCE = { CL: 0, SL: 0, EL: 0 }

function memo<T>(compute: (c: PeopleCacheState, students: Student[], extraStaff: Staff[]) => T): () => T {
  let key: [PeopleCacheState, Student[], Staff[]] | null = null
  let value: T
  return () => {
    const c = cache()
    const { students, extraStaff } = live()
    if (!key || key[0] !== c || key[1] !== students || key[2] !== extraStaff) {
      value = compute(c, students, extraStaff)
      key = [c, students, extraStaff]
    }
    return value
  }
}

function mergeStudent(core: StudentCore, c: PeopleCacheState, mock: Map<string, Student>, siblings: Map<string, string[]>): Student {
  const known = mock.get(core.id)
  const extras = c.studentExtras[core.id]
  return {
    attendancePct: 0,
    feeStatus: 'due',
    // A student the mock doesn't know (every student of a real school) has no attendance or fee figure until the
    // API's arrive (src/data/dashboards, the parent's own days): screens print "—", never 0% or "Due".
    ...(known
      ? { photoUrl: known.photoUrl, routeId: known.routeId, stopName: known.stopName, attendancePct: known.attendancePct, feeStatus: known.feeStatus }
      : { attendanceDays: 0, feeKnown: false }),
    ...extras,
    ...core,
    siblingIds: siblings.get(core.id) ?? known?.siblingIds ?? [],
  }
}

/** Students who share a guardian, from the cache (when the whole list is there). */
function siblingsOf(c: PeopleCacheState): Map<string, string[]> {
  const out = new Map<string, string[]>()
  if (!c.loaded.students) return out
  const byGuardian = new Map<string, string[]>()
  for (const id of c.studentOrder) {
    for (const g of c.students[id]?.guardianIds ?? []) byGuardian.set(g, [...(byGuardian.get(g) ?? []), id])
  }
  for (const id of c.studentOrder) {
    const sibs = new Set<string>()
    for (const g of c.students[id]?.guardianIds ?? []) for (const other of byGuardian.get(g) ?? []) if (other !== id) sibs.add(other)
    out.set(id, [...sibs])
  }
  return out
}

const mergedStudents = memo((c, students) => {
  const mock = new Map(students.map((s) => [s.id, s] as const))
  const siblings = siblingsOf(c)
  const list = c.studentOrder.map((id) => c.students[id]).filter((s): s is StudentCore => Boolean(s))
  const merged = list.map((core) => mergeStudent(core, c, mock, siblings))
  const byId = new Map(merged.map((s) => [s.id, s] as const))
  // Prompt 34: students who have left aren't listed, but are still found by id (the profile, a reinstatement).
  for (const core of Object.values(c.students)) if (!byId.has(core.id)) byId.set(core.id, mergeStudent(core, c, mock, siblings))
  return { list: merged, byId }
})

function mergeStaff(core: StaffCore, c: PeopleCacheState, extraStaff: Staff[]): Staff {
  const known = fixtureStaff.find((s) => s.id === core.id) ?? extraStaff.find((s) => s.id === core.id)
  const extras = c.staffExtras[core.id]
  return {
    id: core.id,
    employeeId: core.employeeId,
    name: core.name,
    type: core.type,
    department: core.department,
    designation: core.designation,
    joiningDate: core.joiningDate,
    subjectIds: known?.subjectIds ?? extras?.subjectIds ?? [],
    sectionIds: known?.sectionIds ?? extras?.sectionIds ?? core.classTeacherOf,
    // Prompt 27: the API's figure (this year's recorded days) over the mock's; none yet prints "—".
    attendancePct: extras?.attendancePct ?? known?.attendancePct ?? 0,
    ...(extras?.attendanceDays !== undefined ? { attendanceDays: extras.attendanceDays } : known ? {} : { attendanceDays: 0 }),
    leaveBalance: NO_LEAVE_BALANCE,
    salary: {
      // Hidden by the salaries field rule: 0 (the Payroll tab is hidden for those roles too).
      basic: core.basic ?? 0,
      allowances: known?.salary.allowances ?? extras?.salary?.allowances ?? [],
      deductions: known?.salary.deductions ?? extras?.salary?.deductions ?? [],
    },
  }
}

const mergedStaff = memo((c, _students, extraStaff) => {
  const list = c.staffOrder.map((id) => c.staff[id]).filter((s): s is StaffCore => Boolean(s))
  const merged = list.map((core) => mergeStaff(core, c, extraStaff))
  return { list: merged, byId: new Map(merged.map((s) => [s.id, s] as const)) }
})

// ── What the selectors call ──────────────────────────────────────────────────────────────────────────────────────

export const cachedStudents = (): Student[] => mergedStudents().list
export const cachedStudent = (id: string): Student | undefined => mergedStudents().byId.get(id)
export const cachedGuardian = (id: string): Guardian | undefined => cache().guardians[id]
export const cachedSection = (id: string): Section | undefined => cache().sections[id]
export const cachedStaffList = (): Staff[] => mergedStaff().list
export const cachedStaff = (id: string): Staff | undefined => mergedStaff().byId.get(id)

/** The staff profile: the API's employment details over the mock's (appraisal date, attendance source). */
export function cachedStaffProfile(id: string): StaffProfile | undefined {
  const core = cache().staffProfiles[id]
  if (!core) return undefined
  const known = live().staffProfiles.find((p) => p.staffId === id)
  return { attendanceSource: 'Biometric device 1', ...known, ...core }
}

/** Whether the cache answers a list question (otherwise the selectors fall back to the mock store). */
export const studentsLoaded = () => cache().loaded.students
export const rosterLoaded = (sectionId: string) => cache().loaded.students || cache().loaded.rosters.includes(sectionId)
export const childrenLoaded = () => cache().loaded.children
export const staffLoaded = () => cache().loaded.staff

/** The caller's sections from GET /v1/sections (app ids), or null before they load. */
export const cachedScopedSectionIds = (): string[] | null => (cache().loaded.sections ? cache().scopedSectionIds : null)

/** Latest office-note date per student, from the list. */
export function cachedLastNoteDates(): Map<string, string> {
  const out = new Map<string, string>()
  for (const s of Object.values(cache().students)) if (s.lastNoteOn) out.set(s.id, s.lastNoteOn)
  return out
}

/** A parent's children (their own session), in the API's order. */
export const cachedChildren = (): Student[] => cache().childIds.map(cachedStudent).filter((s): s is Student => Boolean(s))

/** The API's id for an app id (bridged demo records have mock ids). */
export function apiIdOf(appId: string): string | undefined {
  return cache().apiId[appId] ?? (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(appId) ? appId : undefined)
}
