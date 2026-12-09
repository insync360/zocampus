// The app's small, non-secret preferences, kept in AsyncStorage: language, the chosen school, the install's device
// id, who is signed in (role and roles, for routing on launch) and a parent's selected child. Tokens never come
// here: src/api/tokens.ts keeps them in expo-secure-store.
import AsyncStorage from '@react-native-async-storage/async-storage'
import { randomUUID } from 'expo-crypto'
import { useEffect, useState } from 'react'
import { create } from 'zustand'
import { persist, type PersistStorage, type StorageValue } from 'zustand/middleware'
import type { AppRole } from '@shared/app-auth'
import type { Lang } from '@shared/locales'
import { reportError } from '../reporting'

export interface SavedSchool {
  subdomain: string
  name: string
}

/**
 * An online fee payment the app started and hasn't heard the end of from the server (Fees resumes polling it after a
 * restart). Whether it was paid is always asked of the server.
 */
export interface OpenOrder {
  orderId: string
  studentId: string
  /**
   * What Razorpay's checkout handed back, saved before it is first sent and kept until the server has taken it (or
   * refused it for good). While it is here a `failed` order isn't believed: the server only knows a later attempt
   * worked once it has this.
   */
  unsentReturn?: { providerPaymentId: string; signature: string }
  /** When the checkout reported a payment (ms): a `failed` within FAILED_GRACE_MS after it isn't believed yet. */
  returnedAt?: number
  /** The order's status in the server's last answer (unknown until the first one). */
  lastStatus?: string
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
  /** The child a parent's screens show (an id from GET /v1/me children). Cleared on sign-out. */
  selectedChildId: string | null
  /** The payment Fees is still waiting on the server's word for. Cleared on sign-out. */
  openOrder: OpenOrder | null
  /** Fingerprint unlock is on for this phone (src/lock). Per device, off by default, cleared on sign-out. */
  lockEnabled: boolean
  setLanguage: (language: Lang) => void
  setSchool: (school: SavedSchool | null) => void
  setSession: (role: AppRole, roles: AppRole[]) => void
  clearSession: () => void
  setPushAsked: () => void
  setSelectedChildId: (id: string | null) => void
  setOpenOrder: (order: OpenOrder | null) => void
  setLockEnabled: (enabled: boolean) => void
}

const STORAGE_KEY = 'zocampus.prefs'

type Saved = Pick<
  PrefsState,
  'language' | 'school' | 'deviceId' | 'role' | 'roles' | 'pushAsked' | 'selectedChildId' | 'openOrder' | 'lockEnabled'
>

/**
 * AsyncStorage as JSON, but saved prefs that can't be read (a failed read, a torn write, not JSON, not prefs) are
 * dropped and read as nothing saved. zustand's persist never marks the store hydrated when a read throws, and
 * everything that waits for the prefs (the splash, the lock gate, routing) would wait for ever. The person starts
 * again from the defaults (signed out, English); the report says only that it happened, never the value.
 */
const safeStorage: PersistStorage<Saved> = {
  getItem: async (name) => {
    try {
      const raw = await AsyncStorage.getItem(name)
      if (raw === null) return null
      const value: unknown = JSON.parse(raw)
      if (
        typeof value !== 'object' ||
        value === null ||
        typeof (value as { state?: unknown }).state !== 'object' ||
        (value as { state?: unknown }).state === null
      ) {
        throw new Error('saved prefs are not prefs')
      }
      return value as StorageValue<Saved>
    } catch (error) {
      reportError(new Error(`prefs unreadable (${error instanceof Error ? error.name : 'unknown'})`), 'prefs.hydrate')
      await AsyncStorage.removeItem(name).catch(() => undefined)
      return null
    }
  },
  setItem: (name, value) => AsyncStorage.setItem(name, JSON.stringify(value)),
  removeItem: (name) => AsyncStorage.removeItem(name),
}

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
        selectedChildId: null,
        openOrder: null,
        lockEnabled: false,
        setLanguage: (language) => set({ language }),
        setSchool: (school) => set({ school }),
        setSession: (role, roles) => set({ role, roles }),
        clearSession: () => set({ role: null, roles: [], selectedChildId: null, openOrder: null, lockEnabled: false }),
        setPushAsked: () => set({ pushAsked: true }),
        setSelectedChildId: (selectedChildId) => set({ selectedChildId }),
        setOpenOrder: (openOrder) => set({ openOrder }),
        setLockEnabled: (lockEnabled) => set({ lockEnabled }),
      }),
      {
        name: STORAGE_KEY,
        version: 1,
        storage: safeStorage,
        partialize: (s): Saved => ({
          language: s.language,
          school: s.school,
          deviceId: s.deviceId,
          role: s.role,
          roles: s.roles,
          pushAsked: s.pushAsked,
          selectedChildId: s.selectedChildId,
          openOrder: s.openOrder,
          lockEnabled: s.lockEnabled,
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

/** True once the saved preferences are loaded; re-renders when they arrive. */
export function usePrefsHydrated(store: PrefsStore = usePrefs): boolean {
  const [hydrated, setHydrated] = useState(() => store.persist.hasHydrated())
  useEffect(() => {
    if (store.persist.hasHydrated()) {
      setHydrated(true)
      return undefined
    }
    return store.persist.onFinishHydration(() => setHydrated(true))
  }, [store])
  return hydrated
}
