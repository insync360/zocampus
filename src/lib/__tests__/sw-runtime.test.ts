// The service worker's event handlers (Prompt 38), run as written in public/sw.js against small fakes of the worker
// globals (caches, fetch, clients), so install, activate and the request strategies are tested, not only routeOf:
// the install refuses another build's index.html; a page load is network first, falls back to the kept shell when
// offline, slow (4 s) or failing (5xx), and to the offline page with no shell; only the app's own HTML is kept;
// /api is never answered; activate drops older caches.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import source from '../../../public/sw.js?raw'

const ORIGIN = 'https://aarambh.zocampus.in'
const ENTRY = ['/assets/index-new.js', '/assets/index-new.css']
const BUILD = { version: 'v2', entry: ENTRY, precache: ['/offline.html', '/logo.svg', ...ENTRY], appName: 'ZoCampus' }
// As Vite writes it (crossorigin included).
const SHELL_V2 =
  '<div id="root"></div><script type="module" crossorigin src="/assets/index-new.js"></script><link rel="stylesheet" crossorigin href="/assets/index-new.css">'
const SHELL_V1 = '<div id="root"></div><script type="module" src="/assets/index-old.js"></script>'

class FakeResponse {
  readonly headers: Headers
  constructor(
    readonly body: string,
    readonly status = 200,
    contentType = 'text/html; charset=utf-8',
    readonly type = 'basic',
    readonly redirected = false,
  ) {
    this.headers = new Headers({ 'content-type': contentType })
  }
  /** Like a real body, it can be read once, and a used response can't be cloned. */
  private used = false
  clone() {
    if (this.used) throw new TypeError('Response body is already used')
    return new FakeResponse(this.body, this.status, this.headers.get('content-type') ?? '', this.type, this.redirected)
  }
  async text() {
    if (this.used) throw new TypeError('Response body is already used')
    this.used = true
    return this.body
  }
  static error() {
    return new FakeResponse('', 0, '', 'error')
  }
}

const keyOf = (r: string | { url: string }) => new URL(typeof r === 'string' ? r : r.url, ORIGIN).href

class FakeCaches {
  readonly stores = new Map<string, Map<string, FakeResponse>>()
  constructor(private readonly fetch: (r: { url: string }) => Promise<FakeResponse>) {}
  async keys() {
    return [...this.stores.keys()]
  }
  async delete(name: string) {
    return this.stores.delete(name)
  }
  async open(name: string) {
    const store = this.stores.get(name) ?? new Map<string, FakeResponse>()
    this.stores.set(name, store)
    const fetch = this.fetch
    return {
      match: async (r: string | { url: string }) => store.get(keyOf(r))?.clone(),
      put: async (r: string | { url: string }, response: FakeResponse) => void store.set(keyOf(r), response),
      addAll: async (requests: { url: string }[]) => {
        for (const request of requests) {
          const response = await fetch(request)
          if (response.status !== 200) throw new Error(`addAll: ${request.url} ${response.status}`)
          store.set(keyOf(request), response)
        }
      },
    }
  }
}

type Handler = (event: Record<string, unknown>) => void

function worker(network: (url: string) => Promise<FakeResponse>) {
  const handlers = new Map<string, Handler>()
  const requested: string[] = []
  const fetch = (r: string | { url: string }) => {
    const url = keyOf(r)
    requested.push(new URL(url).pathname)
    return network(new URL(url).pathname)
  }
  const caches = new FakeCaches(fetch)
  const self = {
    location: { origin: ORIGIN },
    addEventListener: (type: string, handler: Handler) => handlers.set(type, handler),
    clients: { claim: vi.fn(async () => undefined) },
    skipWaiting: vi.fn(async () => undefined),
  }
  class FakeRequest {
    readonly url: string
    constructor(url: string) {
      this.url = keyOf(url)
    }
  }
  const filled = source.replace(/\/\* build:begin \*\/[\s\S]*?\/\* build:end \*\//, `const BUILD = ${JSON.stringify(BUILD)}`)
  new Function('self', 'caches', 'fetch', 'Request', 'Response', filled)(self, caches, fetch, FakeRequest, FakeResponse)

  async function lifecycle(type: 'install' | 'activate') {
    let done: Promise<unknown> = Promise.resolve()
    handlers.get(type)!({ waitUntil: (p: Promise<unknown>) => (done = p) })
    return done
  }
  function request(path: string, mode = 'cors', method = 'GET') {
    let response: Promise<FakeResponse> | undefined
    const background: Promise<unknown>[] = []
    handlers.get('fetch')!({
      request: { url: `${ORIGIN}${path}`, mode, method },
      respondWith: (r: Promise<FakeResponse>) => (response = r),
      waitUntil: (p: Promise<unknown>) => background.push(p),
    })
    return { response, background }
  }
  const cache = () => caches.stores.get('zocampus-app-v2')
  return { caches, cache, lifecycle, request, requested, self }
}

const files: Record<string, FakeResponse> = {
  '/offline.html': new FakeResponse('<h1>You’re offline</h1>'),
  '/logo.svg': new FakeResponse('<svg/>', 200, 'image/svg+xml'),
  '/assets/index-new.js': new FakeResponse('js', 200, 'text/javascript'),
  '/assets/index-new.css': new FakeResponse('css', 200, 'text/css'),
}
const site = (index: string) => async (path: string) =>
  path === '/index.html' || !path.slice(path.lastIndexOf('/') + 1).includes('.')
    ? new FakeResponse(index)
    : (files[path]?.clone() ?? new FakeResponse('denied', 403, 'application/xml'))

async function installed(network = site(SHELL_V2)) {
  const w = worker(network)
  await w.lifecycle('install')
  return w
}

describe('install', () => {
  it('keeps this build’s index.html, the offline page and the entry files', async () => {
    const w = await installed()
    expect([...w.cache()!.keys()].map((k) => new URL(k).pathname).sort()).toEqual(
      ['/index.html', '/offline.html', '/logo.svg', ...ENTRY].sort(),
    )
    expect(w.self.skipWaiting).not.toHaveBeenCalled()
  })

  it('refuses while the previous build’s index.html is still served (the deploy is half way)', async () => {
    const w = worker(site(SHELL_V1))
    await expect(w.lifecycle('install')).rejects.toThrow(/not this build/)
    expect(w.cache()?.has(`${ORIGIN}/index.html`) ?? false).toBe(false)
  })

  it('refuses when index.html does not load', async () => {
    const w = worker(async () => new FakeResponse('down', 503))
    await expect(w.lifecycle('install')).rejects.toThrow(/did not load/)
  })
})

describe('activate', () => {
  it('drops every other cache and takes the open windows', async () => {
    const w = await installed()
    await w.caches.open('zocampus-app-v1')
    await w.caches.open('school-os-shell-v1')
    await w.lifecycle('activate')
    expect(await w.caches.keys()).toEqual(['zocampus-app-v2'])
    expect(w.self.clients.claim).toHaveBeenCalled()
  })
})

describe('requests', () => {
  beforeEach(() => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }))
  afterEach(() => vi.useRealTimers())

  it('never answers /api or writes', async () => {
    const w = await installed()
    for (const [path, mode, method] of [
      ['/api/v1/me', 'cors', 'GET'],
      ['/api/v1/receipts/1.pdf', 'navigate', 'GET'],
      ['/api/v1/attendance/registers', 'cors', 'POST'],
      ['/parent', 'navigate', 'POST'],
    ]) {
      expect(w.request(path!, mode, method).response, path).toBeUndefined()
    }
  })

  it('loads an app route from the network when online, and keeps the newer shell', async () => {
    const w = await installed()
    expect((await w.request('/parent/fees', 'navigate').response!).body).toBe(SHELL_V2)
    // A later deploy, before this worker is replaced: the network's page wins and becomes the kept one.
    const newer = SHELL_V2.replace('index-new.css', 'index-newer.css')
    const online = worker(site(newer))
    for (const [name, store] of w.caches.stores) online.caches.stores.set(name, store)
    const r = online.request('/parent', 'navigate')
    expect((await r.response!).body).toBe(newer)
    await Promise.all(r.background)
    expect(online.cache()!.get(`${ORIGIN}/index.html`)!.body).toBe(newer)
  })

  it('opens the kept shell offline, and the offline page when no shell is kept', async () => {
    const w = await installed()
    const offline = worker(async () => {
      throw new TypeError('Failed to fetch')
    })
    for (const [name, store] of w.caches.stores) offline.caches.stores.set(name, store)
    expect((await offline.request('/parent/attendance', 'navigate').response!).body).toBe(SHELL_V2)
    offline.cache()!.delete(`${ORIGIN}/index.html`)
    expect((await offline.request('/parent/attendance', 'navigate').response!).body).toBe('<h1>You’re offline</h1>')
    expect((await offline.request('/files/report.pdf', 'navigate').response!).body).toBe('<h1>You’re offline</h1>')
  })

  it('shows the kept shell after 4 s on a network that never answers, then still keeps the late answer', async () => {
    const w = await installed()
    let answer: (r: FakeResponse) => void = () => undefined
    const slow = worker(() => new Promise((resolve) => (answer = resolve)))
    for (const [name, store] of w.caches.stores) slow.caches.stores.set(name, store)
    const { response, background } = slow.request('/parent', 'navigate')
    let settled = false
    void response!.then(() => (settled = true))
    await vi.advanceTimersByTimeAsync(3_900)
    expect(settled).toBe(false)
    await vi.advanceTimersByTimeAsync(200)
    expect((await response!).body).toBe(SHELL_V2)
    const later = SHELL_V2.replace('index-new.css', 'index-later.css')
    answer(new FakeResponse(later))
    await Promise.all(background)
    expect(slow.cache()!.get(`${ORIGIN}/index.html`)!.body).toBe(later)
  })

  it('shows the kept shell when the edge fails with a 5xx, but passes a 404 through', async () => {
    const w = await installed()
    const failing = worker(async () => new FakeResponse('<h1>502</h1>', 502))
    for (const [name, store] of w.caches.stores) failing.caches.stores.set(name, store)
    expect((await failing.request('/parent', 'navigate').response!).body).toBe(SHELL_V2)
    const missing = worker(async () => new FakeResponse('nope', 404))
    for (const [name, store] of w.caches.stores) missing.caches.stores.set(name, store)
    expect((await missing.request('/parent', 'navigate').response!).status).toBe(404)
  })

  it('never keeps an HTML page that is not the app (an edge maintenance page)', async () => {
    const w = await installed()
    const maintenance = worker(async () => new FakeResponse('<h1>Back soon</h1>'))
    for (const [name, store] of w.caches.stores) maintenance.caches.stores.set(name, store)
    const r = maintenance.request('/parent', 'navigate')
    expect((await r.response!).body).toBe('<h1>Back soon</h1>')
    await Promise.all(r.background)
    expect(maintenance.cache()!.get(`${ORIGIN}/index.html`)!.body).toBe(SHELL_V2)
  })

  it('serves hashed assets from the cache first, and keeps chunks loaded later', async () => {
    const w = await installed()
    const before = w.requested.length
    expect((await w.request('/assets/index-new.js').response!).body).toBe('js')
    expect(w.requested.length).toBe(before)
    files['/assets/Fees-abc.js'] = new FakeResponse('chunk', 200, 'text/javascript')
    expect((await w.request('/assets/Fees-abc.js').response!).body).toBe('chunk')
    expect(w.cache()!.has(`${ORIGIN}/assets/Fees-abc.js`)).toBe(true)
    // A refused asset (403 from the bucket) is never kept.
    await w.request('/assets/gone-123.js').response
    expect(w.cache()!.has(`${ORIGIN}/assets/gone-123.js`)).toBe(false)
  })
})
