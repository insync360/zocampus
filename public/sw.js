// App-shell service worker (Prompt 34). Registered by src/lib/pwa.ts in production builds only (a production build
// includes staging). It caches the app shell so the app opens offline, and (Prompt 15) shows web push notifications
// and opens the app at the notification's link when one is clicked.
const CACHE = 'school-os-shell-v1'
const SHELL = ['/', '/logo.svg', '/icon-maskable.svg', '/manifest.webmanifest']

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(SHELL)).then(() => self.skipWaiting()))
})

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  )
})

self.addEventListener('fetch', (event) => {
  const { request } = event
  if (request.method !== 'GET') return
  const url = new URL(request.url)
  if (url.origin !== self.location.origin) return

  // Every route is served by index.html: try the network, fall back to the cached shell offline.
  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then((response) => {
          const copy = response.clone()
          caches.open(CACHE).then((cache) => cache.put('/', copy))
          return response
        })
        .catch(() => caches.match('/').then((hit) => hit ?? Response.error())),
    )
    return
  }

  // Hashed build assets never change, so serve them from the cache first.
  event.respondWith(
    caches.match(request).then(
      (hit) =>
        hit ??
        fetch(request).then((response) => {
          if (response.ok && (url.pathname.startsWith('/assets/') || SHELL.includes(url.pathname))) {
            const copy = response.clone()
            caches.open(CACHE).then((cache) => cache.put(request, copy))
          }
          return response
        }),
    ),
  )
})

// ── Web push (Prompt 15) ─────────────────────────────────────────────────────────────────────────────────────────────
// The server sends { title, body, url, tag } (shared/notifications.ts PushPayload): only what the person sees in the
// app for that item. The tag is the notification's id, so a repeated push replaces the one already shown.

// <deep-link> (src/lib/__tests__/sw-deep-link.test.ts runs this function as it is written here)
/** The app path a click may open: the payload's url only if it stays on this origin, else the app's home. */
function safeDeepLink(raw, origin) {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > 512) return '/'
  // Backslashes and control characters are read as other hosts or stripped by some parsers: refuse them outright.
  if (/[\\\u0000-\u001f\u007f]/.test(raw)) return '/'
  let url
  try {
    url = new URL(raw, origin)
  } catch {
    return '/'
  }
  if (url.origin !== origin || (url.protocol !== 'https:' && url.protocol !== 'http:')) return '/'
  return url.pathname + url.search + url.hash
}
// </deep-link>

self.addEventListener('push', (event) => {
  let data = {}
  try {
    data = event.data ? event.data.json() : {}
  } catch {
    data = {}
  }
  const title = typeof data.title === 'string' && data.title ? data.title.slice(0, 120) : 'School OS'
  const options = {
    body: typeof data.body === 'string' ? data.body.slice(0, 300) : '',
    tag: typeof data.tag === 'string' && data.tag ? data.tag.slice(0, 64) : undefined,
    icon: '/icon-maskable.svg',
    badge: '/logo.svg',
    data: { url: safeDeepLink(data.url, self.location.origin) },
  }
  event.waitUntil(self.registration.showNotification(title, options))
})

self.addEventListener('notificationclick', (event) => {
  event.notification.close()
  const path = safeDeepLink(event.notification.data && event.notification.data.url, self.location.origin)
  const target = new URL(path, self.location.origin).href
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((windows) => {
      // An open window of the app: bring it forward and take it to the item; otherwise open one.
      const open = windows.find((w) => new URL(w.url).origin === self.location.origin)
      // navigate() refuses a window this worker doesn't control: open a new one then.
      if (open) {
        return open
          .focus()
          .then((w) => (w || open).navigate(target))
          .catch(() => self.clients.openWindow(target))
      }
      return self.clients.openWindow(target)
    }),
  )
})
