// The timetable store actions as API mutations (Prompt 12). Same names as the mock store's actions (updateTimetable,
// setSubjectTeacher, saveTimetableSettings, assignSubstitute, removeSubstitute, notifySubstitutes), but async: in an
// API session each one calls the API (which checks clashes and permissions again), puts the answer in the timetable
// cache and invalidates the timetable queries; in a mock session it runs the store action, as before.
import { useMemo } from 'react'
import type { QueryClient } from '@tanstack/react-query'
import type { CellBody, CellRefBody, NotifyResult, TimetableDay } from '@shared/timetable'
import type { Substitution, TimetableSettings, TimetableSlot } from '@/mock/types'
import { useDataStore } from '@/store/data'
import { useSession } from '@/store/session'
import { useTimetableCache } from '@/store/timetableCache'
import { queryClient as appQueryClient } from '@/data/queryClient'
import { useDataSource, type DataSource } from '@/data/source'
import { bridgeFor, DEMO_SCHOOL } from '@/data/people/bridge'
import { NotOnSchoolOsError } from '@/data/people/actions'
import { timetableApi, type TimetableApi } from './api'
import { loadCache, timetableKeys } from './loaders'
import { idMap, settingsFrom, slotFrom, substitutionFrom } from './normalize'

export interface CellRef {
  sectionId: string
  day: number
  period: number
}

export interface TimetableActions {
  /** Writes lessons (each replaces its cell) and empties cells, in one save. A clash is refused (the API's 409). */
  updateTimetable: (cells: TimetableSlot[], clear?: CellRef[]) => Promise<void>
  setSubjectTeacher: (sectionId: string, subjectId: string, teacherId: string) => Promise<void>
  saveTimetableSettings: (settings: TimetableSettings) => Promise<void>
  /** One substitute per date + section + period (replaces an earlier one). */
  assignSubstitute: (s: Omit<Substitution, 'id' | 'assignedAt' | 'notified'>) => Promise<void>
  removeSubstitute: (id: string) => Promise<void>
  /** Sends a date's unsent substitutions to the teachers (through the message gateway in an API session). */
  notifySubstitutes: (date: string) => Promise<NotifyResult | null>
}

function mockActions(): TimetableActions {
  const store = () => useDataStore.getState()
  return {
    updateTimetable: async (cells, clear) => store().updateTimetable(cells, clear),
    setSubjectTeacher: async (sectionId, subjectId, teacherId) => store().setSubjectTeacher(sectionId, subjectId, teacherId),
    saveTimetableSettings: async (settings) => store().saveTimetableSettings(settings),
    assignSubstitute: async (s) => store().assignSubstitute(s),
    removeSubstitute: async (id) => store().removeSubstitute(id),
    notifySubstitutes: async (date) => {
      store().notifySubstitutes(date)
      return null
    },
  }
}

export function apiActions(api: TimetableApi = timetableApi, client: QueryClient = appQueryClient): TimetableActions {
  const cache = () => useTimetableCache.getState()
  const need = (appId: string, what: string) => {
    const id = cache().apiId[appId]
    if (!id) throw new NotOnSchoolOsError(`This ${what} isn't on School OS. Reload the page and try again.`)
    return id
  }
  const subdomain = () => useSession.getState().school?.subdomain
  /** API ids → app ids, from what the cache already knows (every id a write answers with was loaded before). */
  const map = () => idMap({ sections: [], subjects: [], teachers: [] }, bridgeFor(subdomain()), subdomain() === DEMO_SCHOOL, cache().appId)
  const refresh = () => client.invalidateQueries({ queryKey: timetableKeys.all })
  const ref = (c: CellRef): CellRefBody => ({ sectionId: need(c.sectionId, 'section'), day: c.day as TimetableDay, period: c.period })
  return {
    updateTimetable: async (cells, clear = []) => {
      const live = loadCache()
      const body = {
        cells: cells.map(
          (t): CellBody => ({
            ...ref(t),
            subjectId: need(t.subjectId, 'subject'),
            teacherId: need(t.teacherId, 'teacher'),
            room: t.room || null,
          }),
        ),
        clear: clear.map(ref),
      }
      const saved = await api.saveCells(body)
      const m = map()
      live().replaceSections(saved.sectionIds.map(m.section), saved.slots.map((s) => slotFrom(s, m)))
      await refresh()
    },
    setSubjectTeacher: async (sectionId, subjectId, teacherId) => {
      const live = loadCache()
      await api.setSubjectTeacher({ sectionId: need(sectionId, 'section'), subjectId: need(subjectId, 'subject'), teacherId: teacherId ? need(teacherId, 'teacher') : null })
      live().putSubjectTeacher(sectionId, subjectId, teacherId || null)
      await refresh()
    },
    saveTimetableSettings: async (settings) => {
      const live = loadCache()
      const saved = await api.saveSettings({ ...settings, workingDays: [...settings.workingDays] as TimetableDay[] })
      live().putSettings(settingsFrom(saved))
      await refresh()
    },
    assignSubstitute: async (s) => {
      const live = loadCache()
      const row = await api.assignSubstitute({ date: s.date, sectionId: need(s.sectionId, 'section'), period: s.period, substituteId: need(s.substituteId, 'teacher') })
      live().putSubstitution(substitutionFrom(row, map()))
      await refresh()
    },
    removeSubstitute: async (id) => {
      const live = loadCache()
      await api.removeSubstitute(id)
      live().dropSubstitution(id)
      await refresh()
    },
    notifySubstitutes: async (date) => {
      const live = loadCache()
      const result = await api.notify(date)
      live().markNotified(date)
      await refresh()
      return result
    },
  }
}

export function timetableActions(source: DataSource): TimetableActions {
  return source === 'api' ? apiActions() : mockActions()
}

/** The timetable actions for the current session's data source. */
export function useTimetableActions(): TimetableActions {
  const source = useDataSource()
  return useMemo(() => timetableActions(source), [source])
}
