// The warden's marks taken but not yet submitted, kept per roll call (school, building and night) so a phone call that
// sends the app to the background, Android killing it, or an accidental Back never loses them. They live in
// AsyncStorage until a Submit puts them in the outbox (src/data/staff/outbox.ts) or the warden discards them, and are
// dropped when someone signs out. A write the server refused for a fixable reason (a boarder no longer on the list, a
// note missing) is put back here, minus the boarders it named, so the warden can check and submit again.
// Same pattern as src/data/staff/marksDrafts.ts.
import AsyncStorage from '@react-native-async-storage/async-storage'
import { create } from 'zustand'
import { createJSONStorage, persist } from 'zustand/middleware'
import { nightOf, type RollcallMarksInput } from '@shared/hostel-rollcall'
import { usePrefs } from '../../store/prefs'
import type { LocalMarks } from './hostelView'

export const ROLLCALL_DRAFTS_KEY = 'zocampus.rollcall-drafts'
export const NO_MARKS: LocalMarks = {}

interface RollcallDraftsState {
  drafts: Record<string, LocalMarks>
  set: (key: string, marks: LocalMarks) => void
  clear: (key: string) => void
  clearAll: () => void
  /** Drops drafts for nights before yesterday (as of `nowMs`): nothing of them can be sent any more. */
  sweep: (nowMs: number) => void
}

const DAY_MS = 24 * 60 * 60 * 1000

/** The night ("YYYY-MM-DD") a draft key ("school|buildingId:night") is for. */
const nightOfKey = (key: string) => key.slice(key.lastIndexOf(':') + 1)

export const useRollcallDrafts = create<RollcallDraftsState>()(
  persist(
    (set) => ({
      drafts: {},
      set: (key, marks) =>
        set((s) => {
          const drafts = { ...s.drafts }
          if (Object.keys(marks).length) drafts[key] = marks
          else delete drafts[key]
          return { drafts }
        }),
      clear: (key) =>
        set((s) => {
          const drafts = { ...s.drafts }
          delete drafts[key]
          return { drafts }
        }),
      clearAll: () => set({ drafts: {} }),
      sweep: (nowMs) =>
        set((s) => {
          const yesterday = nightOf(new Date(nowMs - DAY_MS))
          const drafts = Object.fromEntries(Object.entries(s.drafts).filter(([key]) => nightOfKey(key) >= yesterday))
          return Object.keys(drafts).length === Object.keys(s.drafts).length ? s : { drafts }
        }),
    }),
    {
      name: ROLLCALL_DRAFTS_KEY,
      version: 1,
      storage: createJSONStorage(() => AsyncStorage),
      partialize: (s) => ({ drafts: s.drafts }) as RollcallDraftsState,
      // Nothing else sweeps old drafts: drop those for nights before yesterday each time the app reads them back.
      onRehydrateStorage: () => (state) => state?.sweep(Date.now()),
    },
  ),
)

/** The store key for a roll call ("buildingId:night") in a school (its subdomain; the signed-in one by default). */
export const rollcallDraftKey = (target: string, school = usePrefs.getState().school?.subdomain ?? '') =>
  `${school}|${target}`

/**
 * The marks of a refused write put back into the draft, so the warden can fix and resend them: every mark of the
 * refused body (the warden's own later edits win), minus the boarders the server named (no longer on the list).
 */
export function restoreRefusedMarks(key: string, marks: RollcallMarksInput['marks'], drop: readonly string[]): void {
  const current = useRollcallDrafts.getState().drafts[key] ?? NO_MARKS
  const next: LocalMarks = {}
  for (const m of marks) next[m.studentId] = m.note === undefined ? { mark: m.mark } : { mark: m.mark, note: m.note }
  Object.assign(next, current)
  for (const id of drop) delete next[id]
  useRollcallDrafts.getState().set(key, next)
}

// Signing out drops every unsent draft (they belong to the person who took them).
usePrefs.subscribe((s, prev) => {
  if (prev.role && !s.role) useRollcallDrafts.getState().clearAll()
})
