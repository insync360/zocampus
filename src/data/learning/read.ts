// What the '@/mock' selectors read in an API session for homework and syllabus (Prompt 24). Plain reads of the learning
// cache (src/store/learningCache.ts); the selectors decide when the cache is the answer.
import { useLearningCache } from '@/store/learningCache'
import { useTimetableCache } from '@/store/timetableCache'
import { apiIdOf as peopleApiIdOf } from '@/data/people/read'

const cache = () => useLearningCache.getState()

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** The API's id for an app id (a section, subject, teacher or student; bridged demo records have mock ids). */
export function learningApiIdOf(appId: string): string | undefined {
  return cache().apiId[appId] ?? useTimetableCache.getState().apiId[appId] ?? peopleApiIdOf(appId) ?? (UUID.test(appId) ? appId : undefined)
}

/** The app's id for an API id the learning cache has seen (a link's ?section=), else the id itself. */
export const learningAppIdOf = (apiId: string) => cache().appId[apiId] ?? useTimetableCache.getState().appId[apiId] ?? apiId

export const homeworkSectionLoaded = (sectionId: string) => cache().homeworkSections.includes(sectionId)
export const cachedSectionHomework = (sectionId: string) => Object.values(cache().homework).filter((h) => h.sectionId === sectionId)
export const cachedHomeworkEntry = (id: string) => cache().homework[id]
/** The homework ids ticked done for a parent's child, or undefined when that child's list isn't loaded. */
export const cachedChildDone = (childId: string): string[] | undefined => cache().childDone[childId]

export const plansLoaded = () => cache().plansLoaded
export const cachedPlans = () => cache().plans
export const cachedPlanMeta = (id: string) => cache().planMeta[id]
export const cachedLearningToday = () => cache().today
export const cachedWeekStart = () => cache().weekStart
