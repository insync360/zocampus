// The app's small, non-secret preferences, kept in AsyncStorage: language, the chosen school, the install's device
// id, and who is signed in (role and roles, for routing on launch). Tokens never come here: src/api/tokens.ts keeps
// them in expo-secure-store.
import AsyncStorage from '@react-native-async-storage/async-storage'
import { randomUUID } from 'expo-crypto'
import { create } from 'zustand'
import { createJSONStorage, persist } from 'zustand/middleware'
import type { AppRole } from '@shared/app-auth'
import type { Lang } from '@shared/locales'

export interface SavedSchool {
  subdomain: string
  name: string
}

export interface PrefsState {
  language: Lang
  school: SavedSchool | null
  /** A v4 UUID made once per install (X-Device-Id). It survives sign-out and changing school. */
  deviceId: string
  /** The role the app lands in, and every app role held, from the last sign-in or refresh. Null when signed out. */
  role: AppRole | null
  roles: AppRole[]
  /** Notification permission has been asked for once on this install (the app never asks again). */
  pushAsked: boolean
  setLanguage: (language: Lang) => void
  setSchool: (school: SavedSchool | null) => void
  setSession: (role: AppRole, roles: AppRole[]) => void
  clearSession: () => void
  setPushAsked: () => void
}

const STORAGE_KEY = 'zocampus.prefs'

type Saved = Pick<PrefsState, 'language' | 'school' | 'deviceId' | 'role' | 'roles' | 'pushAsked'>

export function createPrefsStore() {
  const store = create<PrefsState>()(
    persist(
      (set) => ({
        language: 'en',
        school: null,
        deviceId: randomUUID(),
        role: null,
        roles: [],
        pushAsked: false,
        setLanguage: (language) => set({ language }),
        setSchool: (school) => set({ school }),
        setSession: (role, roles) => set({ role, roles }),
        clearSession: () => set({ role: null, roles: [] }),
        setPushAsked: () => set({ pushAsked: true }),
      }),
      {
        name: STORAGE_KEY,
        version: 1,
        storage: createJSONStorage(() => AsyncStorage),
        partialize: (s): Saved => ({
          language: s.language,
          school: s.school,
          deviceId: s.deviceId,
          role: s.role,
          roles: s.roles,
          pushAsked: s.pushAsked,
        }),
      },
    ),
  )
  // The first launch has nothing saved: write the new device id straight away, so the next launch reads the same one
  // (zustand only writes on a change).
  store.persist.onFinishHydration((s) => store.setState({ deviceId: s.deviceId }))
  return store
}

export const usePrefs = createPrefsStore()

export type PrefsStore = typeof usePrefs

/** Resolves once the saved preferences are loaded: read the device id or school only after this. */
export function prefsReady(store: PrefsStore = usePrefs): Promise<void> {
  if (store.persist.hasHydrated()) return Promise.resolve()
  return new Promise((resolve) => {
    const stop = store.persist.onFinishHydration(() => {
      stop()
      resolve()
    })
  })
}
