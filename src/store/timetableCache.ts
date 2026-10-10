// The client cache for the timetable from the API (Prompt 12, docs/backend/ui-migration-pattern.md). Loaders
// (src/data/timetable/loaders.ts) fetch through TanStack Query and write normalized records here; the '@/mock'
// timetable selectors (getSectionTimetable, getTodayPeriods, getTeacherTimetable, getSubstitutions …) read it in a
// real (API) session. A dev-switcher session never touches it.
//
// Records are in the app's shapes (src/mock/types.ts) and keyed by app ids: for the demo school the mock's own keys
// ("sec-10a", "stf-priya", "sub-mat"), so modules still on the mock keep matching; otherwise the API's UUIDs. A
// lesson's app id is "tt-<section>-<day>-<period>", as the mock's are.
import { create } from 'zustand'
import type { BellPeriod, Section, Subject, Substitution, TimetableSettings, TimetableSlot } from '@/mock/types'

/** A teacher named on the timetable (names only). */
export interface TimetableTeacherRef {
  id: string
  employeeId: string
  name: string
  designation: string
  /** Subjects they teach here (app ids). */
  subjectIds: string[]
}

export interface IdPair {
  appId: string
  apiId: string
}

export interface TimetableBundle {
  slots: TimetableSlot[]
  substitutions: Substitution[]
  sections: Section[]
  subjects: Subject[]
  teachers: TimetableTeacherRef[]
  ids: IdPair[]
  /** The school's bell schedule, when the response carries it (Prompt 27: Teacher Today's timeline). */
  bells?: BellPeriod[]
}

export interface SchoolBundle extends TimetableBundle {
  subjectTeachers: Record<string, Record<string, string>>
  settings: TimetableSettings
}

/** One free teacher for a period (Substitutions), as the API ranks them. */
export interface FreeTeacherRow {
  teacherId: string
  load: number
  sameSubject: boolean
}

export interface TimetableCacheState {
  /** Bumped by reset(): a load that started before a sign-out or role switch must not write into the new session. */
  generation: number
  slots: Record<string, TimetableSlot>
  substitutions: Record<string, Substitution>
  subjectTeachers: Record<string, Record<string, string>>
  settings: TimetableSettings | null
  /** This year's sections, in the API's order (the console's whole list, or what a teacher's week touches). */
  sections: Section[]
  subjects: Record<string, Subject>
  teachers: Record<string, TimetableTeacherRef>
  /** Every teacher, in the API's order (the console's list). */
  teacherOrder: string[]
  apiId: Record<string, string>
  appId: Record<string, string>
  loaded: {
    /** The whole school's week (the console). */
    school: boolean
    /** Sections whose week is loaded. */
    sections: string[]
    /** Teachers whose week is loaded (app ids). */
    teachers: string[]
    /** Dates whose substitutions are loaded whole. */
    dates: string[]
  }
  /** Free teachers, keyed "date|period|subjectId". */
  free: Record<string, FreeTeacherRow[]>

  /** The school's bell schedule as the API gave it; null until a load that carries it answers. */
  bells: BellPeriod[] | null
  ingestSchool: (bundle: SchoolBundle, dates: string[]) => void
  ingestSection: (sectionId: string, bundle: TimetableBundle) => void
  ingestTeacher: (teacherId: string, bundle: TimetableBundle) => void
  ingestDay: (date: string, substitutions: Substitution[]) => void
  setFree: (key: string, rows: FreeTeacherRow[]) => void
  /** The week of `sectionIds` after a save (their lessons replaced). */
  replaceSections: (sectionIds: string[], slots: TimetableSlot[]) => void
  putSubstitution: (sub: Substitution) => void
  dropSubstitution: (id: string) => void
  markNotified: (date: string) => void
  putSubjectTeacher: (sectionId: string, subjectId: string, teacherId: string | null) => void
  putSettings: (settings: TimetableSettings) => void
  reset: () => void
}

const empty = () => ({
  slots: {},
  substitutions: {},
  subjectTeachers: {},
  settings: null,
  sections: [],
  subjects: {},
  teachers: {},
  teacherOrder: [],
  apiId: {},
  appId: {},
  loaded: { school: false, sections: [], teachers: [], dates: [] },
  free: {},
  bells: null,
})

function withIds(state: Pick<TimetableCacheState, 'apiId' | 'appId'>, ids: IdPair[]) {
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

/** Keeps every section once: new ones replace old ones of the same id, in the order given. */
function mergeSections(current: Section[], incoming: Section[]): Section[] {
  const ids = new Set(incoming.map((s) => s.id))
  return [...current.filter((s) => !ids.has(s.id)), ...incoming]
}

function keep<T>(record: Record<string, T>, keepIt: (row: T) => boolean): Record<string, T> {
  return Object.fromEntries(Object.entries(record).filter(([, row]) => keepIt(row)))
}

/** The parts every bundle refreshes: names of sections, subjects and teachers, and the id maps. */
function refs(s: TimetableCacheState, bundle: TimetableBundle) {
  return {
    sections: mergeSections(s.sections, bundle.sections),
    subjects: byId(s.subjects, bundle.subjects),
    teachers: byId(s.teachers, bundle.teachers),
    ...withIds(s, bundle.ids),
    ...(bundle.bells ? { bells: bundle.bells } : {}),
  }
}

export const useTimetableCache = create<TimetableCacheState>()((set) => ({
  ...empty(),
  generation: 0,

  ingestSchool: (bundle, dates) =>
    set((s) => ({
      ...refs(s, bundle),
      // The whole school: its list replaces whatever partial loads put here.
      sections: bundle.sections,
      teacherOrder: bundle.teachers.map((t) => t.id),
      slots: Object.fromEntries(bundle.slots.map((t) => [t.id, t] as const)),
      substitutions: byId(
        keep(s.substitutions, (x) => !dates.includes(x.date)),
        bundle.substitutions,
      ),
      subjectTeachers: bundle.subjectTeachers,
      settings: bundle.settings,
      loaded: { ...s.loaded, school: true, dates: [...new Set([...s.loaded.dates, ...dates])] },
    })),

  ingestSection: (sectionId, bundle) =>
    set((s) => ({
      ...refs(s, bundle),
      slots: byId(
        keep(s.slots, (t) => t.sectionId !== sectionId),
        bundle.slots,
      ),
      substitutions: byId(
        keep(s.substitutions, (x) => x.sectionId !== sectionId),
        bundle.substitutions,
      ),
      loaded: { ...s.loaded, sections: [...new Set([...s.loaded.sections, sectionId])] },
    })),

  ingestTeacher: (teacherId, bundle) =>
    set((s) => ({
      ...refs(s, bundle),
      slots: byId(
        keep(s.slots, (t) => t.teacherId !== teacherId),
        bundle.slots,
      ),
      substitutions: byId(
        keep(s.substitutions, (x) => x.substituteId !== teacherId && x.absentTeacherId !== teacherId),
        bundle.substitutions,
      ),
      loaded: { ...s.loaded, teachers: [...new Set([...s.loaded.teachers, teacherId])] },
    })),

  ingestDay: (date, substitutions) =>
    set((s) => ({
      substitutions: byId(
        keep(s.substitutions, (x) => x.date !== date),
        substitutions,
      ),
      loaded: { ...s.loaded, dates: [...new Set([...s.loaded.dates, date])] },
    })),

  setFree: (key, rows) => set((s) => ({ free: { ...s.free, [key]: rows } })),

  replaceSections: (sectionIds, slots) =>
    set((s) => ({
      slots: byId(
        keep(s.slots, (t) => !sectionIds.includes(t.sectionId)),
        slots,
      ),
      // Who is free changes with the week.
      free: {},
    })),

  putSubstitution: (sub) =>
    set((s) => ({
      // One substitute per lesson and date: a new one replaces the old.
      substitutions: {
        ...keep(s.substitutions, (x) => x.id === sub.id || !(x.date === sub.date && x.sectionId === sub.sectionId && x.period === sub.period)),
        [sub.id]: sub,
      },
      free: {},
    })),

  dropSubstitution: (id) => set((s) => ({ substitutions: keep(s.substitutions, (x) => x.id !== id), free: {} })),

  markNotified: (date) =>
    set((s) => ({
      substitutions: Object.fromEntries(Object.entries(s.substitutions).map(([id, x]) => [id, x.date === date ? { ...x, notified: true } : x])),
    })),

  putSubjectTeacher: (sectionId, subjectId, teacherId) =>
    set((s) => {
      const row = { ...s.subjectTeachers[sectionId] }
      if (teacherId) row[subjectId] = teacherId
      else delete row[subjectId]
      return { subjectTeachers: { ...s.subjectTeachers, [sectionId]: row }, free: {} }
    }),

  putSettings: (settings) => set({ settings }),

  reset: () => set((s) => ({ ...empty(), generation: s.generation + 1 })),
}))
