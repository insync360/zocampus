// Loaders for the people screens (Prompt 9). Each screen calls one hook; it fetches through TanStack Query, writes the
// normalized records into the people cache (src/store/peopleCache.ts) and reports a Loader for <LoadGate>. In a mock
// session nothing is fetched and the loader is ready at once (the selectors read the mock store).
//
// The fetch-and-fill functions (load*) are plain async functions, so they are unit-tested without React.
import { useQuery, type UseQueryResult } from '@tanstack/react-query'
import { ApiError } from '@/lib/api'
import { usePeopleCache } from '@/store/peopleCache'
import { useSession } from '@/store/session'
import { useDataSource } from '@/data/source'
import { combineLoaders, fromQuery, READY, type Loader } from '@/data/loader'
import { bridgeFor } from './bridge'
import { peopleApi, type PeopleApi } from './api'
import { healthFrom, noteFrom, sectionsBundle, staffBundle, staffDocumentFrom, studentBundle, studentDocumentFrom } from './normalize'
import { apiIdOf } from './read'

export const peopleKeys = {
  all: ['people'] as const,
  students: ['people', 'students'] as const,
  sections: ['people', 'sections'] as const,
  roster: ['people', 'students', 'roster'] as const,
  children: ['people', 'students', 'children'] as const,
  /** Prompt 34: students who have left (withdrawn, graduated). Under `students`, so a people write refreshes it. */
  former: ['people', 'students', 'former'] as const,
  staffList: ['people', 'staff'] as const,
  student: (apiId: string) => ['people', 'student', apiId] as const,
  staff: (apiId: string) => ['people', 'staff', apiId] as const,
}

const bridge = () => bridgeFor(useSession.getState().school?.subdomain)

/** Thrown when the session changed while a load was in flight: its answer belongs to the previous person. */
export class StaleLoadError extends Error {
  override name = 'StaleLoadError'
}

/**
 * The cache for one load. Taken when the load starts; once a sign-out or role switch resets the cache, every write
 * through it throws instead of filling the new session's cache with the previous person's records.
 */
export function loadCache() {
  const generation = usePeopleCache.getState().generation
  return () => {
    const state = usePeopleCache.getState()
    if (state.generation !== generation) throw new StaleLoadError('The session changed during the load.')
    return state
  }
}

// ── Fetch and fill ───────────────────────────────────────────────────────────────────────────────────────────────

/** Every student in the caller's scope (the console's list). */
export async function loadStudents(api: PeopleApi = peopleApi): Promise<number> {
  const cache = loadCache()
  const list = await api.allStudents()
  cache().ingestStudents(studentBundle(list, bridge()), { all: true })
  return list.length
}

/** The caller's sections. */
export async function loadSections(api: PeopleApi = peopleApi): Promise<number> {
  const cache = loadCache()
  const list = await api.sections()
  const { sections, ids } = sectionsBundle(list, bridge(), (staffApiId) => cache().appId[staffApiId] ?? staffApiId)
  cache().ingestSections(sections, ids)
  return list.length
}

/** A teacher's students: her sections, then everyone in them (the API scopes the list to her sections). */
export async function loadRoster(api: PeopleApi = peopleApi): Promise<number> {
  const cache = loadCache()
  await loadSections(api)
  const list = await api.allStudents()
  cache().ingestStudents(studentBundle(list, bridge()), { rosters: cache().scopedSectionIds })
  return list.length
}

/** A parent's children (the API scopes the list to them). */
export async function loadChildren(api: PeopleApi = peopleApi): Promise<number> {
  const cache = loadCache()
  const list = await api.allStudents()
  cache().ingestStudents(studentBundle(list, bridge()), { children: true })
  return list.length
}

/** Prompt 34: one row of the "Former students" list. */
export interface FormerStudent {
  /** The app's id (the profile's address). */
  id: string
  name: string
  admissionNo: string
  status: 'withdrawn' | 'graduated'
}

/**
 * Students who have left: withdrawn, or graduated at a year rollover (Prompt 34). They aren't in the school's list
 * of students, so they are put in the cache beside it (found by id, never listed), which is how the profile of someone
 * who left still opens (their history, the transfer certificate, a reinstatement).
 */
export async function loadFormerStudents(api: PeopleApi = peopleApi): Promise<FormerStudent[]> {
  const cache = loadCache()
  const [withdrawn, graduated] = await Promise.all([api.allStudents({ status: 'withdrawn' }), api.allStudents({ status: 'graduated' })])
  const list = [...withdrawn, ...graduated]
  const bundle = studentBundle(list, bridge())
  cache().ingestStudents(bundle)
  return list
    .map((s, i) => ({
      id: bundle.students[i]!.id,
      name: [s.firstName, s.lastName ?? ''].join(' ').trim(),
      admissionNo: s.admissionNo,
      status: s.status === 'graduated' ? ('graduated' as const) : ('withdrawn' as const),
    }))
    .sort((a, b) => a.name.localeCompare(b.name, 'en', { sensitivity: 'base' }) || a.admissionNo.localeCompare(b.admissionNo))
}

/** Everyone on the staff. */
export async function loadStaff(api: PeopleApi = peopleApi): Promise<number> {
  const cache = loadCache()
  const list = await api.allStaff()
  cache().ingestStaff(staffBundle(list, bridge(), cache().appId), { all: true })
  return list.length
}

/**
 * One student's file: the record, office notes, health and documents. A record the API refuses or doesn't have
 * (403, 404) loads as missing, so the screen shows its own "not found" state rather than an error.
 */
export async function loadStudentFile(appId: string, api: PeopleApi = peopleApi): Promise<boolean> {
  const cache = loadCache()
  const id = apiIdOf(appId)
  if (!id) return false
  try {
    // Office notes and documents have their own permissions (a teacher sees the student, not the office's file):
    // a refusal of one part loads it as empty, not the whole file as missing.
    const part = <T,>(load: Promise<T>, empty: T) => load.catch((error: unknown) => (error instanceof ApiError && error.status === 403 ? empty : Promise.reject(error)))
    const [student, notes, health, documents] = await Promise.all([
      api.student(id),
      part(api.notes(id), []),
      api.health(id),
      part(api.studentDocuments.list(id), []),
    ])
    cache().ingestStudents(studentBundle([student], bridge()))
    cache().setNotes(appId, notes.map((n) => noteFrom(n, appId)))
    cache().setHealth(appId, healthFrom(health, appId))
    cache().setDocuments(appId, documents.map((d) => studentDocumentFrom(d, appId)))
    return true
  } catch (error) {
    if (error instanceof ApiError && (error.status === 403 || error.status === 404)) return false
    throw error
  }
}

/** One staff member's record and documents (403 / 404 load as missing). */
export async function loadStaffFile(appId: string, api: PeopleApi = peopleApi): Promise<boolean> {
  const cache = loadCache()
  const id = apiIdOf(appId)
  if (!id) return false
  try {
    const [member, documents] = await Promise.all([
      api.staff(id),
      api.staffDocuments.list(id).catch((error: unknown) => (error instanceof ApiError && error.status === 403 ? [] : Promise.reject(error))),
    ])
    cache().ingestStaff(staffBundle([member], bridge(), cache().appId))
    cache().setStaffDocuments(appId, documents.map((d) => staffDocumentFrom(d, appId)))
    return true
  } catch (error) {
    if (error instanceof ApiError && (error.status === 403 || error.status === 404)) return false
    throw error
  }
}

// ── Hooks ────────────────────────────────────────────────────────────────────────────────────────────────────────

function useApiQuery<T>(key: readonly unknown[], load: () => Promise<T>, enabled = true): UseQueryResult<T> {
  const source = useDataSource()
  return useQuery({ queryKey: key, queryFn: load, enabled: source === 'api' && enabled })
}

/** /admin/students and the dialogs on it: every student, and the sections (Add student offers them). */
export function useStudentsListLoader(): Loader {
  const source = useDataSource()
  const students = useApiQuery(peopleKeys.students, () => loadStudents())
  const sections = useApiQuery(peopleKeys.sections, () => loadSections())
  return source === 'api' ? combineLoaders(fromQuery(students), fromQuery(sections)) : READY
}

/** /admin/students/:id: the list (siblings, and the id's API id after a reload), then the student's file. */
export function useStudentProfileLoader(appId: string): Loader {
  const source = useDataSource()
  const list = useApiQuery(peopleKeys.students, () => loadStudents())
  const listed = list.isSuccess ? apiIdOf(appId) : undefined
  // Prompt 34: an id the list doesn't know may be a student who has left (the demo's bridged ids after a reload).
  const lookFurther = list.isSuccess && !listed
  const former = useApiQuery(peopleKeys.former, () => loadFormerStudents(), lookFurther)
  const resolved = listed ?? (lookFurther && former.isSuccess ? apiIdOf(appId) : undefined)
  const file = useApiQuery(peopleKeys.student(resolved ?? appId), () => loadStudentFile(appId), Boolean(resolved))
  if (source !== 'api') return READY
  return combineLoaders(fromQuery(list), lookFurther ? fromQuery(former) : READY, resolved ? fromQuery(file) : READY)
}

/** Prompt 34: the students list's "Former students" panel (asked for when it opens). */
export function useFormerStudents(enabled: boolean): { data: FormerStudent[] | undefined; loading: boolean; failed: boolean; retry: () => void } {
  const source = useDataSource()
  const query = useApiQuery(peopleKeys.former, () => loadFormerStudents(), enabled)
  if (source !== 'api') return { data: undefined, loading: false, failed: false, retry: () => undefined }
  return { data: query.data, loading: enabled && query.isPending, failed: query.isError && query.data === undefined, retry: () => void query.refetch() }
}

/** /staff/students: the teacher's sections and students; with an id, that student's file too. */
export function useTeacherStudentsLoader(appId?: string): Loader {
  const source = useDataSource()
  const roster = useApiQuery(peopleKeys.roster, () => loadRoster())
  const resolved = roster.isSuccess && appId ? apiIdOf(appId) : undefined
  const file = useApiQuery(peopleKeys.student(resolved ?? appId ?? ''), () => loadStudentFile(appId!), Boolean(resolved))
  if (source !== 'api') return READY
  return combineLoaders(fromQuery(roster), resolved ? fromQuery(file) : READY)
}

/** The parent's child switcher (and every parent page through it). */
export function useChildrenLoader(): Loader {
  const source = useDataSource()
  const role = useSession((s) => s.currentRole)
  const children = useApiQuery(peopleKeys.children, () => loadChildren(), role === 'parent')
  return source === 'api' && role === 'parent' ? fromQuery(children) : READY
}

/** /admin/staff: everyone on the staff. */
export function useStaffListLoader(): Loader {
  const source = useDataSource()
  const staff = useApiQuery(peopleKeys.staffList, () => loadStaff())
  return source === 'api' ? fromQuery(staff) : READY
}

/** /admin/staff/:id: the directory (for reporting lines and the id after a reload), then the person's file. */
export function useStaffProfileLoader(appId: string): Loader {
  const source = useDataSource()
  const list = useApiQuery(peopleKeys.staffList, () => loadStaff())
  const resolved = list.isSuccess ? apiIdOf(appId) : undefined
  const file = useApiQuery(peopleKeys.staff(resolved ?? appId), () => loadStaffFile(appId), Boolean(resolved))
  if (source !== 'api') return READY
  return combineLoaders(fromQuery(list), resolved ? fromQuery(file) : READY)
}

/**
 * Prompt 34: the sections of the year being worked in, for a form that offers them outside the students list (the
 * profile's "Reinstate student"). Not a gate: the form shows them when they arrive (getScopedSectionIds).
 */
export function useSectionsStatus(enabled = true): { loading: boolean; failed: boolean; retry: () => void } {
  const source = useDataSource()
  const query = useApiQuery(peopleKeys.sections, () => loadSections(), enabled)
  if (source !== 'api') return { loading: false, failed: false, retry: () => undefined }
  return { loading: enabled && query.isPending, failed: query.isError && query.data === undefined, retry: () => void query.refetch() }
}
