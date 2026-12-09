// Marks typed but not yet saved, kept per paper so leaving the screen, switching tab or the app being killed does not
// lose them. They live in AsyncStorage until the paper is saved or submitted (or the teacher discards them), and are
// dropped when someone signs out. Keyed by school and paper: another school's or person's draft never shows here.
import AsyncStorage from '@react-native-async-storage/async-storage'
import { create } from 'zustand'
import { createJSONStorage, persist } from 'zustand/middleware'
import { usePrefs } from '../../store/prefs'
import type { RowEdits } from './marks'

export const MARKS_DRAFTS_KEY = 'zocampus.marks-drafts'
export const NO_EDITS: RowEdits = {}

interface DraftsState {
  drafts: Record<string, RowEdits>
  set: (key: string, edits: RowEdits) => void
  clear: (key: string) => void
  clearAll: () => void
}

export const useMarksDrafts = create<DraftsState>()(
  persist(
    (set) => ({
      drafts: {},
      set: (key, edits) =>
        set((s) => {
          const drafts = { ...s.drafts }
          if (Object.keys(edits).length) drafts[key] = edits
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
    }),
    {
      name: MARKS_DRAFTS_KEY,
      version: 1,
      storage: createJSONStorage(() => AsyncStorage),
      partialize: (s) => ({ drafts: s.drafts }) as DraftsState,
    },
  ),
)

/** The store key for a paper in the signed-in school. */
export const draftKey = (paperId: string) => `${usePrefs.getState().school?.subdomain ?? ''}|${paperId}`

// Signing out drops every unsaved draft (they belong to the person who typed them).
usePrefs.subscribe((s, prev) => {
  if (prev.role && !s.role) useMarksDrafts.getState().clearAll()
})
