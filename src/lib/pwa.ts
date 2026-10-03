// Progressive web app support (Prompt 34): a manifest, an app-shell service worker and an
// "Install app" item in the user menu. The service worker only runs in a production build —
// in `npm run dev` it would cache Vite's modules and fight hot reload.
import { useSyncExternalStore } from 'react'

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

/** Already running as an installed app, so there is nothing to install. */
export function isStandalone(): boolean {
  if (typeof window === 'undefined') return false
  return (
    window.matchMedia?.('(display-mode: standalone)').matches === true ||
    (navigator as Navigator & { standalone?: boolean }).standalone === true
  )
}

/**
 * iPhone or iPad Safari (Prompt 15): no install prompt there, so the parent portal shows the "Add to Home Screen"
 * steps instead. Web push works on iOS 16.4+ only once the app is installed. Chrome, Firefox and Edge on iOS say so
 * in their user agent (CriOS, FxiOS, EdgiOS) and can't install web apps the same way.
 */
export function isIosSafari(): boolean {
  if (typeof navigator === 'undefined') return false
  const ua = navigator.userAgent
  const ios = /iPad|iPhone|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
  return ios && /Safari/.test(ua) && !/CriOS|FxiOS|EdgiOS|OPiOS/.test(ua)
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

/** Caches the app shell so School OS opens offline. Production builds only. */
export function registerServiceWorker() {
  if (typeof window === 'undefined' || !('serviceWorker' in navigator)) return
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => {
      /* Offline support is a bonus; the app works without it. */
    })
  })
}
