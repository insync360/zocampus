// The client cache for fee setup from the API (Prompt 16, docs/backend/ui-migration-pattern.md). The Structure tab's
// loader (src/data/fees/loaders.ts) fetches GET /v1/fees/setup and writes it here; the '@/mock' fee-setup selectors
// (getFeeSetup, getRouteFees, getFeeSetupClasses …) read it in a real (API) session. A dev-switcher session never
// touches it. It keeps the API's answer as it came (paise, API ids); src/data/fees/read.ts turns it into the app's
// shapes (rupees, the demo's route ids).
import { create } from 'zustand'
import type { ApiClassFees, ApiFeeSetup, ApiInstalmentPlan, ApiRouteFee } from '@shared/fee-setup'

export interface FeesCacheState {
  /** Bumped by reset(): a load that started before a sign-out or role switch must not write into the new session. */
  generation: number
  /** The current year's setup, once loaded. */
  setup: ApiFeeSetup | null
  /** An instalment plan set for a class that has no structure yet (saved with its first head), by class id. */
  draftPlans: Record<string, ApiInstalmentPlan[]>

  ingestSetup: (setup: ApiFeeSetup) => void
  /** One class after a structure save (its new version). */
  putClass: (cls: ApiClassFees) => void
  /** One route after its fee was saved. */
  putRoute: (route: ApiRouteFee) => void
  setDraftPlan: (classId: string, plan: ApiInstalmentPlan[]) => void
  reset: () => void
}

export const useFeesCache = create<FeesCacheState>()((set) => ({
  generation: 0,
  setup: null,
  draftPlans: {},
  ingestSetup: (setup) => set({ setup }),
  putClass: (cls) =>
    set((s) => (s.setup ? { setup: { ...s.setup, classes: s.setup.classes.map((c) => (c.classId === cls.classId ? cls : c)) } } : {})),
  putRoute: (route) =>
    set((s) => (s.setup ? { setup: { ...s.setup, routeFees: s.setup.routeFees.map((r) => (r.id === route.id ? route : r)) } } : {})),
  setDraftPlan: (classId, plan) => set((s) => ({ draftPlans: { ...s.draftPlans, [classId]: plan } })),
  reset: () => set((s) => ({ generation: s.generation + 1, setup: null, draftPlans: {} })),
}))
