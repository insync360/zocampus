// The app's service worker (Prompts 34, 15 and 38). Registered by src/lib/pwa.ts in production builds only (a
// production build includes staging). It does three things:
//
// 1. Keeps the app shell (index.html, the entry script and stylesheet, the icons, an offline page) so the app opens
//    without a connection. Nothing from /api is ever read from or written to a cache: a person's data lives in the
//    page's memory only, and writes are never replayed from here (attendance has its own queue: Prompt 13).
// 2. Hands over to a new build cleanly: a new worker waits until the page tells it to take over (src/lib/swUpdate.ts
//    shows "Update available"), and a page that is online always gets the newest index.html whatever worker runs.
// 3. Shows web push notifications and opens the app at the notification's link when one is clicked (Prompt 15).
//
// scripts/pwa/vite-plugin.ts fills BUILD in at build time (between the two markers). As written here it is the
// development default; this file is not registered in `npm run dev`.

/* build:begin */
const BUILD = { version: 'dev', entry: [], precache: [], appName: 'Zocampus' }
/* build:end */

const CACHE_PREFIX = 'zocampus-app-'
const CACHE = CACHE_PREFIX + BUILD.version
// One key for the shell, whatever route was asked for: every client-side route is served the same index.html.
const SHELL_KEY = '/index.html'
const OFFLINE_KEY = '/offline.html'
// A phone on a network that accepts the request and never answers ("lie-fi") would wait for the browser's own
// timeout. After this long, a shell we already hold is shown instead.
const NAVIGATION_TIMEOUT_MS = 4000

// <routing> (src/lib/__tests__/sw-routing.test.ts runs these functions as they are written here)
/**
 * What the worker does with a request:
 * - 'pass': nothing. The browser handles it as if there were no worker (every API call, every write, other sites,
 *   Digital Asset Links, this script).
 * - 'shell': a page load of a client-side route: the network's index.html, else the kept one, else the offline page.
 * - 'file': a page load of a real file (a PDF, an image): the network, else the offline page. Never kept.
 * - 'asset': a content-hashed build file under /assets/: the kept copy, else the network (and keep it).
 * - 'precached': one of the build's shell files (icons, manifest, offline page): the kept copy, else the network.
 */
function routeOf(method, href, mode, origin, precache) {
  if (method !== 'GET') return 'pass'
  let url
  try {
    url = new URL(href)
  } catch {
    return 'pass'
  }
  if (url.origin !== origin) return 'pass'
  const path = url.pathname
  // The API, whatever asks for it: a fetch, a download link, a page load. Compared in lower case so /API/ is the
  // same refusal (the server would not route it, but nothing of it is kept either way).
  const lower = path.toLowerCase()
  if (lower === '/api' || lower.startsWith('/api/')) return 'pass'
  if (lower.startsWith('/.well-known/') || lower === '/sw.js') return 'pass'
  if (mode === 'navigate') {
    // The same rule as the CloudFront function (infra/modules/edge/spa_rewrite.js): a last segment without a dot is
    // a client-side route.
    const last = path.substring(path.lastIndexOf('/') + 1)
    return last.indexOf('.') === -1 ? 'shell' : 'file'
  }
  if (path.startsWith('/assets/')) return 'asset'
  if (precache.indexOf(path) !== -1) return 'precached'
  return 'pass'
}

/** Only our own index.html is kept as the shell: a plain 200 HTML answer from this origin, not a redirect's target. */
function isShellResponse(status, type, redirected, contentType) {
  return status === 200 && type === 'basic' && !redirected && /^text\/html\b/i.test(contentType || '')
}

/**
 * The page is the app's own index.html (its root element and an entry script from /assets/), not some other 200 HTML
 * answer such as an edge maintenance page, which must never become the kept shell.
 */
function isAppShellHtml(html) {
  return typeof html === 'string' && html.indexOf('<div id="root">') !== -1 && /<script[^>]+src="\/assets\//.test(html)
}

/** index.html belongs to this build when it loads this build's entry files (their names carry content hashes). */
function shellMatchesBuild(html, entry) {
  if (typeof html !== 'string' || entry.length === 0) return false
  return entry.every((path) => html.indexOf(path) !== -1)
}

// </routing>

const isShell = (response) =>
  isShellResponse(response.status, response.type, response.redirected, response.headers.get('content-type'))

// ── Install and hand-over ────────────────────────────────────────────────────────────────────────────────────────────

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE)
      // The deploy uploads this script a moment before index.html (scripts/deploy/publish-app.sh). If the old
      // index.html is still being served, this build is not live yet: fail the install, and the browser tries again
      // at its next update check. A worker never holds a shell from another build as its own.
      const shell = await fetch(SHELL_KEY, { cache: 'no-store' })
      if (!isShell(shell)) throw new Error('index.html did not load')
      if (BUILD.entry.length > 0 && !shellMatchesBuild(await shell.clone().text(), BUILD.entry)) {
        throw new Error('index.html is not this build yet')
      }
      await cache.put(SHELL_KEY, shell)
      await cache.addAll(BUILD.precache.map((path) => new Request(path, { cache: 'no-store' })))
      // No skipWaiting here. With no worker before this one the browser activates it at once; otherwise it waits
      // until the page asks (SKIP_WAITING below) or every window of the app has closed.
    })(),
  )
})

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      // Every other cache on this origin is ours and older (the first worker's "school-os-shell-v1" included).
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  )
})

self.addEventListener('message', (event) => {
  const data = event.data
  if (!data || typeof data.type !== 'string') return
  // Only this origin's own pages talk to the worker.
  if (event.origin && event.origin !== self.location.origin) return
  if (data.type === 'SKIP_WAITING') {
    event.waitUntil(self.skipWaiting())
  } else if (data.type === 'GET_BUILD' && event.ports && event.ports[0]) {
    event.ports[0].postMessage({ version: BUILD.version, entry: BUILD.entry })
  }
})

// ── Requests ─────────────────────────────────────────────────────────────────────────────────────────────────────────

async function offlinePage() {
  const cache = await caches.open(CACHE)
  return (await cache.match(OFFLINE_KEY)) || Response.error()
}

async function shellFor(event) {
  const cache = await caches.open(CACHE)
  const kept = await cache.match(SHELL_KEY)
  const fromNetwork = fetch(event.request).then(async (response) => {
    if (isShell(response)) {
      // Only the app's own page is kept; any other HTML is shown once and forgotten.
      if (isAppShellHtml(await response.clone().text())) await cache.put(SHELL_KEY, response.clone())
      return response
    }
    // The edge is failing (5xx): the shell we hold is better than its error page.
    if (response.status >= 500 && kept) return kept.clone()
    return response
  })
  if (!kept) return fromNetwork.catch(() => offlinePage())
  // Let a slow answer still refresh the kept shell after we have shown the old one.
  event.waitUntil(fromNetwork.catch(() => undefined))
  let timer
  const slow = new Promise((resolve) => {
    timer = setTimeout(() => resolve(kept.clone()), NAVIGATION_TIMEOUT_MS)
  })
  return Promise.race([fromNetwork.catch(() => kept.clone()), slow]).finally(() => clearTimeout(timer))
}

async function keptFirst(request, keep) {
  const cache = await caches.open(CACHE)
  const hit = await cache.match(request, { ignoreVary: true })
  if (hit) return hit
  const response = await fetch(request)
  if (keep && response.status === 200 && response.type === 'basic') await cache.put(request, response.clone())
  return response
}

self.addEventListener('fetch', (event) => {
  const { request } = event
  const route = routeOf(request.method, request.url, request.mode, self.location.origin, BUILD.precache)
  if (route === 'pass') return
  if (route === 'shell') event.respondWith(shellFor(event))
  else if (route === 'file') event.respondWith(fetch(request).catch(() => offlinePage()))
  // Hashed build files never change, so the kept copy is always right; chunks loaded later are kept as they arrive.
  else if (route === 'asset') event.respondWith(keptFirst(request, true))
  else event.respondWith(keptFirst(request, false))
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
  const title = typeof data.title === 'string' && data.title ? data.title.slice(0, 120) : BUILD.appName
  const options = {
    body: typeof data.body === 'string' ? data.body.slice(0, 300) : '',
    tag: typeof data.tag === 'string' && data.tag ? data.tag.slice(0, 64) : undefined,
    icon: '/icons/icon-192.png',
    // Android draws the badge as a white silhouette in the status bar: it has to be a transparent PNG.
    badge: '/icons/badge-96.png',
    data: { url: safeDeepLink(data.url, self.location.origin) },
  }
  event.waitUntil(
    self.registration.showNotification(title, options).then(() => {
      // A dot on the installed app's icon where the platform has one (the page sets the real count when it opens).
      if (self.navigator && typeof self.navigator.setAppBadge === 'function') {
        return self.navigator.setAppBadge().catch(() => undefined)
      }
      return undefined
    }),
  )
})

self.addEventListener('notificationclick', (event) => {
  event.notification.close()
  const path = safeDeepLink(event.notification.data && event.notification.data.url, self.location.origin)
  const target = new URL(path, self.location.origin).href
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((windows) => {
      // An open window of the app (the installed app's window included): bring it forward and take it to the item;
      // otherwise open one. In the Play app that is the app's own window, not a browser tab.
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
