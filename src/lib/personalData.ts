// What this device must forget when a person's session ends (Prompt 38). The app keeps a person's data in memory
// only (src/data/queryClient.ts clears that), and the service worker keeps only the build's own static files. This
// is the rest, and a guard on the rule:
//
// - notifications still on screen ("Ananya was marked absent") are closed: the next person to pick up the phone
//   shouldn't read them;
// - the count on the app's icon is cleared;
// - Cache Storage is swept: any cache that isn't the app's own goes, and inside the app's cache anything that isn't
//   a static build file goes. The worker never puts such an entry there (public/sw.js routeOf); this makes sure a
//   mistake in a later change can't leave one behind after sign-out.
//
// Attendance saved offline (Prompt 13) stays in its queue on purpose: it is kept per person and school, only that
// person's session sends it, and dropping it would lose a register.

/** The service worker's caches (public/sw.js CACHE_PREFIX). */
export const APP_CACHE_PREFIX = 'zocampus-app-'

/** A kept entry that is one of the build's static files: same origin, no query, a known static path. */
export function isStaticCacheEntry(href: string, origin: string): boolean {
  let url: URL
  try {
    url = new URL(href)
  } catch {
    return false
  }
  if (url.origin !== origin || url.search !== '') return false
  const path = url.pathname
  if (path.includes('..') || path.toLowerCase().startsWith('/api')) return false
  return (
    path === '/index.html' ||
    path === '/offline.html' ||
    path === '/manifest.webmanifest' ||
    path === '/logo.svg' ||
    path === '/icon-maskable.svg' ||
    path.startsWith('/assets/') ||
    path.startsWith('/icons/')
  )
}

export interface PersonalDataEnv {
  origin: string
  caches?: Pick<CacheStorage, 'keys' | 'open' | 'delete'>
  registration?: () => Promise<Pick<ServiceWorkerRegistration, 'getNotifications'> | undefined>
  clearBadge?: () => Promise<void>
}

function browserEnv(): PersonalDataEnv {
  const nav = typeof navigator === 'undefined' ? undefined : (navigator as Navigator & { clearAppBadge?: () => Promise<void> })
  return {
    origin: typeof location === 'undefined' ? '' : location.origin,
    caches: typeof caches === 'undefined' ? undefined : caches,
    registration: nav && 'serviceWorker' in nav ? () => nav.serviceWorker.getRegistration() : undefined,
    clearBadge: nav && typeof nav.clearAppBadge === 'function' ? () => nav.clearAppBadge!() : undefined,
  }
}

export interface ClearedPersonalData {
  notificationsClosed: number
  cachesDeleted: string[]
  entriesDeleted: string[]
}

/** Forgets what the device holds of the person who was signed in. Never throws: sign-out goes on regardless. */
export async function clearPersonalData(env: PersonalDataEnv = browserEnv()): Promise<ClearedPersonalData> {
  const result: ClearedPersonalData = { notificationsClosed: 0, cachesDeleted: [], entriesDeleted: [] }
  try {
    const registration = await env.registration?.()
    for (const notification of (await registration?.getNotifications()) ?? []) {
      notification.close()
      result.notificationsClosed += 1
    }
  } catch {
    // No worker, or the browser refused: nothing shown that we can close.
  }
  try {
    await env.clearBadge?.()
  } catch {
    // Not an installed app, or no badge support.
  }
  try {
    for (const name of (await env.caches?.keys()) ?? []) {
      if (!name.startsWith(APP_CACHE_PREFIX)) {
        if (await env.caches!.delete(name)) result.cachesDeleted.push(name)
        continue
      }
      const cache = await env.caches!.open(name)
      for (const request of await cache.keys()) {
        if (isStaticCacheEntry(request.url, env.origin)) continue
        if (await cache.delete(request)) result.entriesDeleted.push(request.url)
      }
    }
  } catch {
    // Cache Storage is unavailable (private mode): nothing is kept there either.
  }
  return result
}
