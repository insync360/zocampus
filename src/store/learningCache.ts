// The client cache for Prompt 24's homework and syllabus from the API (docs/backend/ui-migration-pattern.md). Loaders
// (src/data/learning/loaders.ts) write here; the '@/mock' selectors (getHomework, getClassHomework, getHomeworkSeen,
// getHomeworkCompletion, getSyllabus, getTeacherPlans, getSchoolSyllabus …) read it in a real (API) session. A
// dev-switcher session never touches it. Records are in the app's shapes (src/mock/types.ts); sections, subjects and
// teachers carry app ids (the demo bridge keeps the mock's), homework and plan ids are the API's.
import { create } from 'zustand'
import type { Homework, SyllabusPlan } from '@/mock/types'

/** A homework with what the API says about it beyond the app's shape. */
export interface HomeworkEntry extends Homework {
  /** A stored file the reader may download (seeded homework names a file without one). */
  hasFile: boolean
  /** Staff: families who opened it, and the class size. */
  seen?: number
  total?: number
  /** Staff: the API ids of the students whose parents ticked it done. */
  doneStudentIds?: string[]
}

/** The server's figures for a plan (tracked rows have no chapters, so these are the only figures they have). */
export interface PlanMeta {
  tracked: boolean
  expectedPct: number
  actualPct: number
  gap: number
}

export interface IdPair {
  appId: string
  apiId: string
}

export interface LearningCacheState {
  /** Bumped by reset(): a load that started before a sign-out or role switch must not write into the new session. */
  generation: number
  homework: Record<string, HomeworkEntry>
  /** Sections (app ids) whose homework is loaded whole. */
  homeworkSections: string[]
  /** A parent's child (app id) → the homework ids ticked done for them. */
  childDone: Record<string, string[]>
  /** Homework the parent opened this session, per child ("child:homework"), so "seen" is sent once. */
  seenSent: string[]
  plans: SyllabusPlan[]
  planMeta: Record<string, PlanMeta>
  /** The server's day the plans' figures are for, and this week's Monday. */
  today: string | null
  weekStart: string | null
  plansLoaded: boolean
  apiId: Record<string, string>
  appId: Record<string, string>
  ingestHomework: (list: HomeworkEntry[], sectionIds: string[], ids: IdPair[]) => void
  ingestChildDone: (childId: string, homeworkIds: string[]) => void
  setDone: (childId: string, homeworkId: string, done: boolean) => void
  markSeenSent: (key: string) => void
  ingestPlans: (plans: SyllabusPlan[], meta: Record<string, PlanMeta>, today: string, weekStart: string, ids: IdPair[]) => void
  ingestPlan: (plan: SyllabusPlan, meta: PlanMeta, today: string, weekStart: string, ids: IdPair[]) => void
  reset: () => void
}

const empty = () => ({
  homework: {} as Record<string, HomeworkEntry>,
  homeworkSections: [] as string[],
  childDone: {} as Record<string, string[]>,
  seenSent: [] as string[],
  plans: [] as SyllabusPlan[],
  planMeta: {} as Record<string, PlanMeta>,
  today: null as string | null,
  weekStart: null as string | null,
  plansLoaded: false,
  apiId: {} as Record<string, string>,
  appId: {} as Record<string, string>,
})

function withIds(state: Pick<LearningCacheState, 'apiId' | 'appId'>, ids: IdPair[]) {
  if (!ids.length) return {}
  const apiId = { ...state.apiId }
  const appId = { ...state.appId }
  for (const pair of ids) {
    apiId[pair.appId] = pair.apiId
    appId[pair.apiId] = pair.appId
  }
  return { apiId, appId }
}

export const useLearningCache = create<LearningCacheState>()((set) => ({
  generation: 0,
  ...empty(),
  ingestHomework: (list, sectionIds, ids) =>
    set((s) => {
      // A whole section's load replaces what was cached for it (homework removed on the server goes too).
      const replaced = new Set(sectionIds)
      const homework = Object.fromEntries(Object.entries(s.homework).filter(([, h]) => !replaced.has(h.sectionId)))
      for (const h of list) homework[h.id] = h
      return {
        homework,
        homeworkSections: [...new Set([...s.homeworkSections, ...sectionIds])],
        ...withIds(s, ids),
      }
    }),
  ingestChildDone: (childId, homeworkIds) => set((s) => ({ childDone: { ...s.childDone, [childId]: homeworkIds } })),
  setDone: (childId, homeworkId, done) =>
    set((s) => {
      const current = (s.childDone[childId] ?? []).filter((id) => id !== homeworkId)
      return { childDone: { ...s.childDone, [childId]: done ? [...current, homeworkId] : current } }
    }),
  markSeenSent: (key) => set((s) => (s.seenSent.includes(key) ? s : { seenSent: [...s.seenSent, key] })),
  ingestPlans: (plans, meta, today, weekStart, ids) => set((s) => ({ plans, planMeta: meta, today, weekStart, plansLoaded: true, ...withIds(s, ids) })),
  ingestPlan: (plan, meta, today, weekStart, ids) =>
    set((s) => ({
      plans: [...s.plans.filter((p) => p.id !== plan.id), plan],
      planMeta: { ...s.planMeta, [plan.id]: meta },
      today,
      weekStart,
      ...withIds(s, ids),
    })),
  reset: () => set((s) => ({ generation: s.generation + 1, ...empty() })),
}))
