// Loaders for Prompt 24's screens: Teacher Class (the class's homework and the teacher's plans), Parent Learning →
// Homework and Parent Home (a child's homework with the Done ticks), the principal's Academics, the console's academics
// pages, and the dashboards' syllabus widget and alerts (the school's plans). Each screen calls one hook; it fetches
// through TanStack Query, writes the normalized records into the cache (src/store/learningCache.ts) and reports a
// Loader for <LoadGate>. In a mock session nothing is fetched and the loader is ready at once.
//
// The fetch-and-fill functions (load*) are plain async functions, so they are unit-tested without React.
import { useQuery } from '@tanstack/react-query'
import type { HomeworkList, LearningRefs, SyllabusPlanResult } from '@shared/learning'
import { ApiError } from '@/lib/api'
import { useLearningCache } from '@/store/learningCache'
import { useSession } from '@/store/session'
import { useDataSource } from '@/data/source'
import { fromQuery, READY, type Loader } from '@/data/loader'
import { StaleLoadError } from '@/data/people/loaders'
import { bridgeFor, DEMO_SCHOOL } from '@/data/people/bridge'
import { learningApi, type LearningApi } from './api'
import { homeworkFrom, learningIdMap, planFrom, type LearningIdMap } from './normalize'
import { learningApiIdOf } from './read'

export const learningKeys = {
  all: ['learning'] as const,
  plans: ['learning', 'plans'] as const,
  plan: (id: string) => ['learning', 'plan', id] as const,
  homework: ['learning', 'homework'] as const,
  section: (sectionId: string) => ['learning', 'homework', 'section', sectionId] as const,
  child: (childId: string) => ['learning', 'homework', 'child', childId] as const,
}

/** The cache for one load: once a sign-out or role switch resets it, writes through this throw instead. */
export function learningLoadCache() {
  const generation = useLearningCache.getState().generation
  return () => {
    const state = useLearningCache.getState()
    if (state.generation !== generation) throw new StaleLoadError('The session changed during the load.')
    return state
  }
}

/** The id map for a response's refs (the demo bridge for the demo school). */
export function idMapFor(refs: LearningRefs): LearningIdMap {
  const subdomain = useSession.getState().school?.subdomain
  return learningIdMap(refs, bridgeFor(subdomain), subdomain === DEMO_SCHOOL, useLearningCache.getState().appId)
}

/** An app id's API id, or an error the screen can show (a class the API doesn't know). */
export function requireApiId(appId: string): string {
  const id = learningApiIdOf(appId)
  if (!id) throw new Error('This class or subject isn’t on School OS yet. Reload the page and try again.')
  return id
}

// ── Fetch and fill ───────────────────────────────────────────────────────────────────────────────────────────────

function ingestList(list: HomeworkList, sectionIds: string[] | null) {
  const m = idMapFor(list.refs)
  const entries = list.homework.map((h) => homeworkFrom(h, m))
  return { entries, sections: sectionIds ?? [...new Set(entries.map((e) => e.sectionId))], m }
}

/** A section's homework, every subject (Teacher Class; the teacher's student profiles). */
export async function loadSectionHomework(sectionAppId: string, api: LearningApi = learningApi): Promise<number> {
  const cache = learningLoadCache()
  let list: HomeworkList
  try {
    list = await api.sectionHomework(requireApiId(sectionAppId))
  } catch (error) {
    // A role that may not read this class's homework (a student profile outside her classes) sees none.
    if (error instanceof ApiError && error.status === 403) {
      cache().ingestHomework([], [sectionAppId], [])
      return 0
    }
    throw error
  }
  const { entries, m } = ingestList(list, null)
  cache().ingestHomework(entries, [sectionAppId], m.ids)
  return entries.length
}

/** A parent's child's homework with that child's Done ticks. */
export async function loadChildHomework(childAppId: string, sectionAppId: string, api: LearningApi = learningApi): Promise<number> {
  const cache = learningLoadCache()
  const list = await api.childHomework(requireApiId(childAppId))
  const { entries, m } = ingestList(list, null)
  cache().ingestHomework(entries, [sectionAppId], m.ids)
  cache().ingestChildDone(
    childAppId,
    list.homework.filter((h) => h.done).map((h) => h.id),
  )
  return entries.length
}

/** The plans in the caller's scope, with the server's day. A role that may not read them (the accountant) gets none. */
export async function loadPlans(api: LearningApi = learningApi, signal?: AbortSignal): Promise<number> {
  const cache = learningLoadCache()
  try {
    const list = await api.plans()
    // Cancelled (a write's refresh replaced this fetch): its figures may be older than the write's, so drop them.
    if (signal?.aborted) return list.plans.length
    const m = idMapFor(list.refs)
    const normalized = list.plans.map((p) => planFrom(p, m))
    cache().ingestPlans(
      normalized.map((n) => n.plan),
      Object.fromEntries(normalized.map((n) => [n.plan.id, n.meta])),
      list.today,
      list.weekStart,
      m.ids,
    )
    return list.plans.length
  } catch (error) {
    if (error instanceof ApiError && error.status === 403) {
      cache().ingestPlans([], {}, useLearningCache.getState().today ?? '', useLearningCache.getState().weekStart ?? '', [])
      return 0
    }
    throw error
  }
}

/** One plan's fresh state (every syllabus write answers with it). */
export function ingestPlanResult(result: SyllabusPlanResult) {
  const m = idMapFor(result.refs)
  const { plan, meta } = planFrom(result.plan, m)
  useLearningCache.getState().ingestPlan(plan, meta, result.today, result.weekStart, m.ids)
  return { plan, meta }
}

// ── Hooks ────────────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * The plans (the school's for whole-school roles, a teacher's own): Teacher Class and Today, the principal's Academics,
 * the console's academics pages, and the dashboards' syllabus widget and alerts. Pages that mustn't wait (the
 * dashboards, Teacher Today) call it without gating on the result.
 */
export function useSyllabusPlansLoader(enabled = true): Loader {
  const source = useDataSource()
  const role = useSession((s) => s.currentRole)
  const on = source === 'api' && enabled && role !== 'parent'
  const plans = useQuery({ queryKey: learningKeys.plans, queryFn: ({ signal }) => loadPlans(learningApi, signal), enabled: on })
  return on ? fromQuery(plans) : READY
}

/** A section's homework (Teacher Class's Homework tab). */
export function useSectionHomeworkLoader(sectionAppId: string | undefined, enabled = true): Loader {
  const source = useDataSource()
  const on = source === 'api' && enabled && Boolean(sectionAppId)
  const list = useQuery({ queryKey: learningKeys.section(sectionAppId ?? ''), queryFn: () => loadSectionHomework(sectionAppId!), enabled: on })
  return on ? fromQuery(list) : READY
}

/** A parent's selected child's homework (Learning → Homework, Parent Home's latest homework). */
export function useChildHomeworkLoader(childAppId: string | undefined, sectionAppId: string | undefined): Loader {
  const source = useDataSource()
  const on = source === 'api' && Boolean(childAppId && sectionAppId)
  const list = useQuery({
    queryKey: learningKeys.child(childAppId ?? ''),
    queryFn: () => loadChildHomework(childAppId!, sectionAppId!),
    enabled: on,
  })
  return on ? fromQuery(list) : READY
}
