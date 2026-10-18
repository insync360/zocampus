// Moving the app to a new build without stranding anyone on an old one (Prompt 38). The service worker
// (public/sw.js) never takes over a page by itself: a new worker waits. This module decides what to do about a
// waiting worker and wires those decisions to the browser. The rules are pure (tested in
// src/lib/__tests__/sw-update.test.ts); `watchForUpdates` is the thin wiring.
//
// A page and a worker are "the same build" when the page's entry script is one the worker's build loads. The page
// reads its own from the document; the worker answers GET_BUILD with its list.
//
// - The page already runs the waiting build (it loaded the new index.html from the network): let the worker take
//   over quietly. Nothing on screen changes.
// - The page runs an older build: show "Update available". The person picks the moment (they may be half-way through
//   a register); "Update" hands over and reloads.
// - A worker of another build took over this page without being asked (another window of the app updated): the same
//   offer, and "Update" reloads.
//
// Even a person who never presses "Update" is not stuck: every page load that reaches the network gets the newest
// index.html whatever worker is active, and a waiting worker takes over once every window of the app has closed.

export interface WorkerBuild {
  version: string
  entry: string[]
}

export type UpdateDecision = 'none' | 'activate' | 'offer'

/** What to do about a worker that has installed and is waiting. `waiting` is null when it didn't say what it is. */
export function decideWaiting(pageEntry: string | null, waiting: WorkerBuild | null): UpdateDecision {
  // An unknown worker (it didn't answer): never hand a page over blind. The person decides.
  if (!waiting || !pageEntry) return 'offer'
  return waiting.entry.includes(pageEntry) ? 'activate' : 'offer'
}

export type TakeoverDecision = 'none' | 'reload' | 'offer'

/** What to do when a different worker starts controlling this page. */
export function decideTakeover(input: {
  /** The person pressed "Update" in this window. */
  requested: boolean
  /** The page had a worker before this one (false: the very first install claiming the page). */
  hadController: boolean
  pageEntry: string | null
  controller: WorkerBuild | null
}): TakeoverDecision {
  if (input.requested) return 'reload'
  if (!input.hadController) return 'none'
  if (input.controller && input.pageEntry && input.controller.entry.includes(input.pageEntry)) return 'none'
  return 'offer'
}

/** The entry script this page was loaded with: /assets/index-<hash>.js in a production build. */
export function pageEntryOf(doc: Pick<Document, 'querySelector'>): string | null {
  const src = doc.querySelector('script[type="module"][src^="/assets/"]')?.getAttribute('src')
  return src ? src.split(/[?#]/)[0]! : null
}

function isBuild(value: unknown): value is WorkerBuild {
  if (typeof value !== 'object' || value === null) return false
  const { version, entry } = value as { version?: unknown; entry?: unknown }
  return typeof version === 'string' && Array.isArray(entry) && entry.every((e) => typeof e === 'string')
}

/** Asks a worker which build it is. Null if it doesn't answer in time (an older worker has no such message). */
export function askBuild(worker: Pick<ServiceWorker, 'postMessage'>, timeoutMs = 2_000): Promise<WorkerBuild | null> {
  return new Promise((resolve) => {
    const channel = new MessageChannel()
    const done = (build: WorkerBuild | null) => {
      clearTimeout(timer)
      channel.port1.close()
      resolve(build)
    }
    const timer = setTimeout(() => done(null), timeoutMs)
    channel.port1.onmessage = (event) => done(isBuild(event.data) ? event.data : null)
    try {
      worker.postMessage({ type: 'GET_BUILD' }, [channel.port2])
    } catch {
      done(null)
    }
  })
}

// ── Wiring ───────────────────────────────────────────────────────────────────────────────────────────────────────────

export type UpdateState = 'none' | 'available' | 'updating'

let state: UpdateState = 'none'
let apply: (() => void) | null = null
const listeners = new Set<() => void>()

function setState(next: UpdateState, action: (() => void) | null = apply) {
  state = next
  apply = action
  listeners.forEach((l) => l())
}

export function subscribeUpdate(onChange: () => void): () => void {
  listeners.add(onChange)
  return () => listeners.delete(onChange)
}

export const updateState = (): UpdateState => state

/** Tests only: back to "no update", as on a fresh page load. */
export function resetUpdateStateForTests(): void {
  setState('none', null)
}

/** "Update" was pressed: hand over to the new build and reload. */
export function applyUpdate(): void {
  if (state !== 'available' || !apply) return
  const action = apply
  setState('updating', null)
  action()
}

const CHECK_EVERY_MS = 60 * 60 * 1000
const CHECK_GAP_MS = 60 * 1000
/** If the new worker hasn't taken over this long after "Update", reload anyway: the network has the new build. */
const HANDOVER_TIMEOUT_MS = 4_000

/**
 * Watches one registration: decides about a waiting worker now and whenever one finishes installing, looks for a new
 * build when the app comes back to the front and hourly (an installed app can stay open for days), and reloads once
 * when the person asked for the update.
 */
export function watchForUpdates(
  registration: ServiceWorkerRegistration,
  env: { container: ServiceWorkerContainer; document: Document; reload: () => void } = {
    container: navigator.serviceWorker,
    document,
    reload: () => window.location.reload(),
  },
): void {
  const { container } = env
  let requested = false
  let reloaded = false
  let hadController = container.controller !== null
  const reloadOnce = () => {
    if (reloaded) return
    reloaded = true
    env.reload()
  }

  async function consider(waiting: ServiceWorker | null) {
    // Without a controller this is the first install: it activates by itself, there is nothing to hand over.
    if (!waiting || !container.controller) return
    const decision = decideWaiting(pageEntryOf(env.document), await askBuild(waiting))
    if (registration.waiting !== waiting) return
    if (decision === 'activate') {
      waiting.postMessage({ type: 'SKIP_WAITING' })
      // An offer made for an older worker is moot now: this page already runs the build taking over.
      if (state === 'available') setState('none', null)
    }
    // A newer worker replaces an offer made for an older one, so "Update" never talks to a worker that is gone.
    else if (state === 'none' || state === 'available') {
      setState('available', () => {
        requested = true
        waiting.postMessage({ type: 'SKIP_WAITING' })
        setTimeout(reloadOnce, HANDOVER_TIMEOUT_MS)
      })
    }
  }

  const followInstall = (installing: ServiceWorker | null) => {
    installing?.addEventListener('statechange', () => {
      if (installing.state === 'installed') void consider(registration.waiting)
    })
  }
  void consider(registration.waiting)
  // A worker that started installing before this watch began (its updatefound has already fired).
  followInstall(registration.installing)
  registration.addEventListener('updatefound', () => followInstall(registration.installing))

  container.addEventListener('controllerchange', () => {
    const before = hadController
    hadController = true
    if (requested) return reloadOnce()
    const controller = container.controller
    if (!controller) return
    void askBuild(controller).then((build) => {
      const decision = decideTakeover({ requested, hadController: before, pageEntry: pageEntryOf(env.document), controller: build })
      if (decision === 'reload') reloadOnce()
      else if (decision === 'offer' && state === 'none') setState('available', reloadOnce)
    })
  })

  let lastCheck = Date.now()
  const check = () => {
    if (Date.now() - lastCheck < CHECK_GAP_MS) return
    lastCheck = Date.now()
    registration.update().catch(() => undefined)
  }
  env.document.addEventListener('visibilitychange', () => {
    if (env.document.visibilityState === 'visible') check()
  })
  setInterval(check, CHECK_EVERY_MS)
}
