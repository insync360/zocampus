// Fingerprint unlock: an app-level gate. The session tokens stay in SecureStore exactly as before; this only decides
// whether the screens are shown. A failed or cancelled prompt never signs anyone out. `enabled` lives in prefs (per
// phone, off by default, cleared on sign-out); `locked` lives here and starts true, so every cold start is locked.
import * as LocalAuthentication from 'expo-local-authentication'
import { create } from 'zustand'
import { t } from '../i18n'
import { usePrefs } from '../store/prefs'

/** The app locks when it comes back after at least this long in the background. */
export const LOCK_AFTER_BACKGROUND_MS = 60_000

interface LockState {
  enabled: boolean
  locked: boolean
  /** Unlock was turned off because the phone no longer has a fingerprint: shown once as a notice. */
  notice: boolean
  /** When the app went to the background (ms), until it is foregrounded again and the lock decision is made. */
  backgroundedAt: number | null
  enable(): Promise<boolean>
  disable(): void
  unlock(): Promise<boolean>
  lock(): void
  clearNotice(): void
  noteBackground(): void
  noteActive(): void
}

async function safe<T>(call: () => Promise<T>, fallback: T): Promise<T> {
  try {
    return await call()
  } catch {
    return fallback
  }
}

type BiometricStatus = 'ready' | 'none' | 'unknown'

/**
 * Whether the phone has fingerprint (or face) hardware with something enrolled. 'unknown' when the phone threw while
 * being asked (an activity that isn't ready yet): that is not the same as "nothing enrolled".
 */
async function biometricStatus(): Promise<BiometricStatus> {
  try {
    if (!(await LocalAuthentication.hasHardwareAsync())) return 'none'
    return (await LocalAuthentication.isEnrolledAsync()) ? 'ready' : 'none'
  } catch {
    return 'unknown'
  }
}

/** True when unlock can be offered: hardware present and something enrolled. */
export async function biometricsAvailable(): Promise<boolean> {
  return (await biometricStatus()) === 'ready'
}

/** The pending-link consumers (the parent and staff shells) take a link only when this is true. */
export function canTakeLinks(s: Pick<LockState, 'enabled' | 'locked' | 'backgroundedAt'>): boolean {
  return !s.enabled || (!s.locked && s.backgroundedAt === null)
}

/** The app is locked right now (unlock on and not yet unlocked). */
export function isLocked(s: Pick<LockState, 'enabled' | 'locked'>): boolean {
  return s.enabled && s.locked
}

/** True while no link may be taken: locked, or the app is away and may be about to lock. Re-renders on change. */
export function useCanTakeLinks(): boolean {
  return useLock(canTakeLinks)
}

/** One system prompt. The phone's own PIN or pattern is always accepted as a fallback. */
async function prompt(messageKey: string): Promise<boolean> {
  const result = await safe(
    () =>
      LocalAuthentication.authenticateAsync({
        promptMessage: t('shell', messageKey),
        disableDeviceFallback: false,
      }),
    { success: false as const, error: 'unknown' as const },
  )
  return result.success
}

let inflight: Promise<boolean> | null = null

export const useLock = create<LockState>()((set, get) => ({
  enabled: usePrefs.getState().lockEnabled,
  locked: true,
  notice: false,
  backgroundedAt: null,

  // Turning unlock on needs one successful prompt first, so nobody turns it on and then can't open the app.
  enable() {
    if (inflight) return Promise.resolve(false)
    // Guarded like unlock(): the phone's PIN screen can send the app to the background while the prompt is open.
    inflight = (async () => {
      if (!(await biometricsAvailable())) return false
      const ok = await prompt('native.lock.confirm')
      set({ backgroundedAt: null })
      if (!ok) return false
      usePrefs.getState().setLockEnabled(true)
      set({ locked: false })
      return true
    })().finally(() => {
      inflight = null
    })
    return inflight
  },

  disable() {
    usePrefs.getState().setLockEnabled(false)
  },

  unlock() {
    if (inflight) return inflight
    inflight = (async () => {
      // The fingerprints were removed after unlock was turned on: turn it off with a notice rather than lock the
      // person out of their own session.
      if ((await biometricStatus()) === 'none') {
        get().disable()
        set({ locked: false, notice: true, backgroundedAt: null })
        return true
      }
      const ok = await prompt('native.lock.prompt')
      set(ok ? { locked: false, backgroundedAt: null } : { backgroundedAt: null })
      return ok
    })().finally(() => {
      inflight = null
    })
    return inflight
  },

  lock() {
    set({ locked: true })
  },

  clearNotice() {
    set({ notice: false })
  },

  // The phone's own prompt can send the app to the background (the PIN screen on Android 10 and below), so these are
  // ignored while a prompt is open, and the clock is cleared when it ends.
  noteBackground() {
    if (inflight || get().backgroundedAt !== null) return
    set({ backgroundedAt: Date.now() })
  },

  noteActive() {
    if (inflight) return
    const left = get().backgroundedAt
    if (left === null) return
    const away = Date.now() - left >= LOCK_AFTER_BACKGROUND_MS
    set(away && get().enabled ? { backgroundedAt: null, locked: true } : { backgroundedAt: null })
  },
}))

// `enabled` follows prefs, including when they finish loading and when sign-out clears them.
usePrefs.subscribe((s) => {
  if (s.lockEnabled !== useLock.getState().enabled) useLock.setState({ enabled: s.lockEnabled })
})
