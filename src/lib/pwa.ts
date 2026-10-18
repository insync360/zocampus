// Progressive web app support (Prompt 34): a manifest, an app-shell service worker and an
// "Install app" item in the user menu. The service worker only runs in a production build —
// in `npm run dev` it would cache Vite's modules and fight hot reload.
// Prompt 38: the install rules live in ./install, the update rules in ./swUpdate; this file holds the browser state.
import { useSyncExternalStore } from 'react'
import { openedFromApp } from './appHome'
import { platformOf, type InstallPlatform } from './install'
import { applyUpdate, subscribeUpdate, updateState, watchForUpdates, type UpdateState } from './swUpdate'

/** The browser's install prompt, kept from the moment it fires so the menu item can use it later. */
interface InstallPromptEvent extends Event {
  prompt: () => Promise<void>
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>
}

let deferred: InstallPromptEvent | null = null
const listeners = new Set<() => void>()
const emit = () => listeners.forEach((l) => l())

if (typeof window !== 'undefined') {
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault()
    deferred = e as InstallPromptEvent
    emit()
  })
  window.addEventListener('appinstalled', () => {
    deferred = null
    emit()
  })
}

function subscribe(onChange: () => void) {
  listeners.add(onChange)
  return () => listeners.delete(onChange)
}

/** True once the browser has offered an install prompt this session. */
export function useCanInstall(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => deferred !== null,
    () => false,
  )
}

/**
 * Already running as an installed app, so there is nothing to install: the home-screen app (standalone display, or
 * iOS's navigator.standalone) or the Play app (which also reports standalone; `openedFromApp` covers the case where
 * it fell back to a browser tab).
 */
export function isStandalone(): boolean {
  if (typeof window === 'undefined') return false
  return (
    window.matchMedia?.('(display-mode: standalone)').matches === true ||
    window.matchMedia?.('(display-mode: fullscreen)').matches === true ||
    (navigator as Navigator & { standalone?: boolean }).standalone === true ||
    openedFromApp()
  )
}

/** Which install route this browser has (Prompt 38). */
export function installPlatform(): InstallPlatform {
  if (typeof navigator === 'undefined') return 'other'
  return platformOf(navigator.userAgent, navigator.platform, navigator.maxTouchPoints)
}

/**
 * iPhone or iPad Safari (Prompt 15): no install prompt there, so the app shows the "Add to Home Screen" steps
 * instead. Web push works on iOS 16.4+ only once the app is installed.
 */
export function isIosSafari(): boolean {
  return installPlatform() === 'ios-safari'
}

/** Shows the browser's install prompt. Returns true if the user accepted, false if there was nothing to show. */
export async function promptInstall(): Promise<boolean> {
  if (!deferred) return false
  const event = deferred
  deferred = null
  emit()
  await event.prompt()
  const { outcome } = await event.userChoice
  return outcome === 'accepted'
}

/**
 * Registers the service worker (production builds only): the app shell opens offline, and web push arrives. The
 * browser re-checks /sw.js itself, bypassing its HTTP cache, on every visit (updateViaCache: none); the rest of the
 * hand-over to a new build is in ./swUpdate.
 */
export function registerServiceWorker() {
  if (typeof window === 'undefined' || !('serviceWorker' in navigator)) return
  window.addEventListener('load', () => {
    navigator.serviceWorker
      .register('/sw.js', { updateViaCache: 'none' })
      .then((registration) => watchForUpdates(registration))
      .catch(() => {
        /* Offline support is a bonus; the app works without it. */
      })
  })
}

/** Whether a newer build is ready ("available"), or being switched to ("updating"). */
export function useUpdateState(): UpdateState {
  return useSyncExternalStore(subscribeUpdate, updateState, () => 'none')
}

export { applyUpdate }

/** The unread count on the installed app's icon, where the platform shows one (0 clears it). Never throws. */
export function setAppBadge(count: number): void {
  const nav = navigator as Navigator & { setAppBadge?: (n?: number) => Promise<void>; clearAppBadge?: () => Promise<void> }
  try {
    if (count > 0) void nav.setAppBadge?.(count).catch(() => undefined)
    else void nav.clearAppBadge?.().catch(() => undefined)
  } catch {
    // No badge here.
  }
}
