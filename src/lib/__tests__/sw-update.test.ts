// Moving to a new build (Prompt 38): a waiting worker takes over quietly only when the page already runs its build,
// otherwise the person is offered "Update"; nobody is handed over blind, and the page reloads once, only on request.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  applyUpdate,
  askBuild,
  decideTakeover,
  decideWaiting,
  pageEntryOf,
  resetUpdateStateForTests,
  subscribeUpdate,
  updateState,
  watchForUpdates,
  type WorkerBuild,
} from '../swUpdate'

const OLD: WorkerBuild = { version: 'aaaa', entry: ['/assets/index-old.js', '/assets/index-old.css'] }
const NEW: WorkerBuild = { version: 'bbbb', entry: ['/assets/index-new.js', '/assets/index-new.css'] }

describe('a worker that is waiting', () => {
  it('takes over quietly when the page already runs its build', () => {
    expect(decideWaiting('/assets/index-new.js', NEW)).toBe('activate')
  })

  it('is offered as an update when the page runs an older build', () => {
    expect(decideWaiting('/assets/index-old.js', NEW)).toBe('offer')
  })

  it('is never activated blind: an unknown worker or an unknown page is offered', () => {
    expect(decideWaiting('/assets/index-new.js', null)).toBe('offer')
    expect(decideWaiting(null, NEW)).toBe('offer')
  })
})

describe('a worker that took over', () => {
  it('reloads when this window asked for the update', () => {
    expect(decideTakeover({ requested: true, hadController: true, pageEntry: '/assets/index-old.js', controller: NEW })).toBe('reload')
  })

  it('does nothing on the very first install', () => {
    expect(decideTakeover({ requested: false, hadController: false, pageEntry: '/assets/index-new.js', controller: NEW })).toBe('none')
    expect(decideTakeover({ requested: false, hadController: false, pageEntry: null, controller: null })).toBe('none')
  })

  it('does nothing when it is the page’s own build', () => {
    expect(decideTakeover({ requested: false, hadController: true, pageEntry: '/assets/index-new.js', controller: NEW })).toBe('none')
  })

  it('offers a reload when another window switched this one to a build it does not run', () => {
    expect(decideTakeover({ requested: false, hadController: true, pageEntry: '/assets/index-old.js', controller: NEW })).toBe('offer')
    expect(decideTakeover({ requested: false, hadController: true, pageEntry: '/assets/index-old.js', controller: null })).toBe('offer')
  })
})

describe('the page’s own build', () => {
  const doc = (src: string | null) => ({
    querySelector: (selector: string) => {
      expect(selector).toBe('script[type="module"][src^="/assets/"]')
      return src === null ? null : ({ getAttribute: () => src } as unknown as Element)
    },
  })

  it('is its entry script, without any query', () => {
    expect(pageEntryOf(doc('/assets/index-abc123.js'))).toBe('/assets/index-abc123.js')
    expect(pageEntryOf(doc('/assets/index-abc123.js?v=1'))).toBe('/assets/index-abc123.js')
  })

  it('is unknown in development, where there is no built entry', () => {
    expect(pageEntryOf(doc(null))).toBeNull()
  })
})

describe('asking a worker which build it is', () => {
  it('returns what the worker answers', async () => {
    const worker = {
      postMessage: (message: unknown, transfer: Transferable[]) => {
        expect(message).toEqual({ type: 'GET_BUILD' })
        ;(transfer[0] as MessagePort).postMessage(NEW)
      },
    }
    expect(await askBuild(worker as unknown as ServiceWorker)).toEqual(NEW)
  })

  it('returns null for a worker that never answers (the first version had no such message)', async () => {
    vi.useRealTimers()
    expect(await askBuild({ postMessage: () => undefined } as unknown as ServiceWorker, 20)).toBeNull()
  })

  it('returns null for an answer that is not a build, or a worker that throws', async () => {
    const odd = { postMessage: (_m: unknown, transfer: Transferable[]) => (transfer[0] as MessagePort).postMessage({ entry: 'x' }) }
    expect(await askBuild(odd as unknown as ServiceWorker)).toBeNull()
    const broken = {
      postMessage: () => {
        throw new Error('gone')
      },
    }
    expect(await askBuild(broken as unknown as ServiceWorker)).toBeNull()
  })
})

// ── The wiring, against a small fake of the browser's service worker objects ─────────────────────────────────────────

class Target {
  private readonly handlers = new Map<string, (() => void)[]>()
  addEventListener(type: string, handler: () => void) {
    this.handlers.set(type, [...(this.handlers.get(type) ?? []), handler])
  }
  fire(type: string) {
    for (const handler of this.handlers.get(type) ?? []) handler()
  }
}

class FakeWorker extends Target {
  state = 'installed'
  readonly messages: string[] = []
  constructor(
    private readonly build: WorkerBuild | null,
    private readonly onSkip: () => void = () => undefined,
  ) {
    super()
  }
  postMessage(message: { type: string }, transfer?: Transferable[]) {
    this.messages.push(message.type)
    if (message.type === 'GET_BUILD' && this.build) (transfer![0] as MessagePort).postMessage(this.build)
    if (message.type === 'SKIP_WAITING') this.onSkip()
  }
}

function browser(pageEntry: string | null, controller: FakeWorker | null) {
  const container = Object.assign(new Target(), { controller })
  const registration = Object.assign(new Target(), {
    waiting: null as FakeWorker | null,
    installing: null as FakeWorker | null,
    update: vi.fn(() => Promise.resolve()),
  })
  const document = Object.assign(new Target(), {
    visibilityState: 'visible',
    querySelector: () => (pageEntry ? { getAttribute: () => pageEntry } : null),
  })
  const reload = vi.fn()
  const watch = () =>
    watchForUpdates(registration as unknown as ServiceWorkerRegistration, {
      container: container as unknown as ServiceWorkerContainer,
      document: document as unknown as Document,
      reload,
    })
  /** The new worker takes control, as the browser does after skipWaiting. */
  const takeOver = (worker: FakeWorker) => {
    container.controller = worker
    registration.waiting = null
    container.fire('controllerchange')
  }
  return { container, registration, document, reload, watch, takeOver }
}

// MessageChannel answers arrive as macrotasks; waiting on a message of our own is never faked by the timer mocks.
const tick = () =>
  new Promise<void>((resolve) => {
    const channel = new MessageChannel()
    channel.port1.onmessage = () => {
      channel.port1.close()
      resolve()
    }
    channel.port2.postMessage(0)
  })
const settle = async () => {
  for (let i = 0; i < 5; i++) await tick()
}

// The hourly check is an interval: faked, so no test leaves one running.
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout', 'Date'] })
  resetUpdateStateForTests()
})
afterEach(() => {
  vi.useRealTimers()
})

describe('watching a registration', () => {
  it('offers "Update" when a new build is waiting, then hands over and reloads once when the person presses it', async () => {
    const b = browser('/assets/index-old.js', new FakeWorker(OLD))
    const waiting = new FakeWorker(NEW, () => b.takeOver(waiting))
    b.registration.waiting = waiting
    const seen: string[] = []
    const stop = subscribeUpdate(() => seen.push(updateState()))
    b.watch()
    await settle()
    expect(updateState()).toBe('available')
    expect(waiting.messages).toEqual(['GET_BUILD']) // not activated without being asked
    expect(b.reload).not.toHaveBeenCalled()

    applyUpdate()
    expect(waiting.messages).toEqual(['GET_BUILD', 'SKIP_WAITING'])
    expect(updateState()).toBe('updating')
    expect(b.reload).toHaveBeenCalledTimes(1)
    b.container.fire('controllerchange') // a second takeover never reloads again
    expect(b.reload).toHaveBeenCalledTimes(1)
    expect(seen).toEqual(['available', 'updating'])
    stop()
  })
})

describe('watching a registration (quiet paths)', () => {
  it('lets a waiting worker of the page’s own build take over without a reload or a prompt', async () => {
    const b = browser('/assets/index-new.js', new FakeWorker(OLD))
    const waiting = new FakeWorker(NEW, () => b.takeOver(waiting))
    b.registration.waiting = waiting
    b.watch()
    await settle()
    expect(waiting.messages).toContain('SKIP_WAITING')
    expect(b.reload).not.toHaveBeenCalled()
    expect(updateState()).toBe('none')
  })

  it('does nothing on a first install (no worker controlled the page)', async () => {
    const b = browser('/assets/index-new.js', null)
    const first = new FakeWorker(NEW)
    b.registration.waiting = first
    b.watch()
    await settle()
    expect(first.messages).toEqual([])
    b.takeOver(first)
    await settle()
    expect(b.reload).not.toHaveBeenCalled()
    expect(updateState()).toBe('none')
  })

  it('notices a worker that finishes installing later', async () => {
    const b = browser('/assets/index-new.js', new FakeWorker(OLD))
    b.watch()
    const installing = new FakeWorker(NEW)
    installing.state = 'installing'
    b.registration.installing = installing
    b.registration.fire('updatefound')
    installing.state = 'installed'
    b.registration.waiting = installing
    installing.fire('statechange')
    await settle()
    expect(installing.messages).toEqual(['GET_BUILD', 'SKIP_WAITING'])
  })
})

describe('watching a registration (edges)', () => {
  it('reloads anyway if the new worker never takes over after "Update"', async () => {
    const b = browser('/assets/index-old.js', new FakeWorker(OLD))
    b.registration.waiting = new FakeWorker(NEW) // never takes control
    b.watch()
    await settle()
    applyUpdate()
    expect(b.reload).not.toHaveBeenCalled()
    vi.advanceTimersByTime(4_000)
    expect(b.reload).toHaveBeenCalledTimes(1)
  })

  it('offers a reload when another window switched this page to a build it does not run', async () => {
    const b = browser('/assets/index-old.js', new FakeWorker(OLD))
    b.watch()
    b.takeOver(new FakeWorker(NEW))
    await settle()
    expect(updateState()).toBe('available')
    expect(b.reload).not.toHaveBeenCalled()
    applyUpdate()
    expect(b.reload).toHaveBeenCalledTimes(1)
  })

  it('stays quiet when another window switched this page to its own build', async () => {
    const b = browser('/assets/index-new.js', new FakeWorker(OLD))
    b.watch()
    b.takeOver(new FakeWorker(NEW))
    await settle()
    expect(updateState()).toBe('none')
  })

  it('replaces an offer when a newer worker arrives, so "Update" talks to the live one', async () => {
    const b = browser('/assets/index-old.js', new FakeWorker(OLD))
    const first = new FakeWorker(NEW)
    b.registration.waiting = first
    b.watch()
    await settle()
    const newer = new FakeWorker({ version: 'cccc', entry: ['/assets/index-newer.js'] }, () => b.takeOver(newer))
    newer.state = 'installing'
    b.registration.installing = newer
    b.registration.fire('updatefound')
    newer.state = 'installed'
    b.registration.waiting = newer
    newer.fire('statechange')
    await settle()
    applyUpdate()
    expect(first.messages).not.toContain('SKIP_WAITING')
    expect(newer.messages).toContain('SKIP_WAITING')
    expect(b.reload).toHaveBeenCalledTimes(1)
  })

  it('follows a worker that was already installing when the watch began', async () => {
    const b = browser('/assets/index-new.js', new FakeWorker(OLD))
    const installing = new FakeWorker(NEW)
    installing.state = 'installing'
    b.registration.installing = installing
    b.watch()
    installing.state = 'installed'
    b.registration.waiting = installing
    installing.fire('statechange')
    await settle()
    expect(installing.messages).toEqual(['GET_BUILD', 'SKIP_WAITING'])
  })

  it('looks for a new build when the app comes back to the front (at most once a minute) and hourly', async () => {
    const b = browser('/assets/index-new.js', new FakeWorker(OLD))
    b.watch()
    b.document.fire('visibilitychange')
    expect(b.registration.update).not.toHaveBeenCalled() // just loaded
    vi.advanceTimersByTime(61_000)
    b.document.fire('visibilitychange')
    expect(b.registration.update).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(60 * 60 * 1000)
    expect(b.registration.update).toHaveBeenCalledTimes(2)
  })
})
