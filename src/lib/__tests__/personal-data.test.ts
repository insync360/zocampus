// What a device forgets when a session ends (Prompt 38): shown notifications, the icon's count, and anything in
// Cache Storage that is not one of the build's static files. Run against small fakes of the browser objects.
import { describe, expect, it } from 'vitest'
import { SHELL_FILES } from '@shared/installApp'
import { APP_CACHE_PREFIX, clearPersonalData, isStaticCacheEntry, type PersonalDataEnv } from '../personalData'
// The worker's cache name must be the one this module leaves alone.
import source from '../../../public/sw.js?raw'

const ORIGIN = 'https://aarambh.zocampus.in'

class FakeCache {
  constructor(readonly urls: string[]) {}
  async keys() {
    return this.urls.map((url) => ({ url }) as Request)
  }
  async delete(request: RequestInfo | URL) {
    const url = (request as Request).url
    const at = this.urls.indexOf(url)
    if (at === -1) return false
    this.urls.splice(at, 1)
    return true
  }
}

function fakeCaches(initial: Record<string, string[]>) {
  const stores = new Map(Object.entries(initial).map(([name, urls]) => [name, new FakeCache([...urls])]))
  const caches = {
    keys: async () => [...stores.keys()],
    open: async (name: string) => stores.get(name)! as unknown as Cache,
    delete: async (name: string) => stores.delete(name),
  }
  return { caches, stores }
}

describe('a static cache entry', () => {
  it('is one of the build’s own files', () => {
    for (const path of ['/index.html', '/assets/index-abc.js', '/assets/ParentFees-9f3.css', '/icons/icon-192.png', ...SHELL_FILES]) {
      expect(isStaticCacheEntry(`${ORIGIN}${path}`, ORIGIN), path).toBe(true)
    }
  })

  it('is never an API answer, a page of a person’s data, another origin’s file, or anything with a query', () => {
    for (const href of [
      `${ORIGIN}/api/v1/me`,
      `${ORIGIN}/api/v1/fees/receipts/1.pdf`,
      `${ORIGIN}/API/v1/me`,
      `${ORIGIN}/`,
      `${ORIGIN}/parent/attendance`,
      `${ORIGIN}/parent/attendance?child=abc`,
      `${ORIGIN}/assets/index-abc.js?token=1`,
      `${ORIGIN}/assets/../api/v1/me`,
      'https://pilot.zocampus.in/assets/index-abc.js',
      'https://evil.example/index.html',
      'not a url',
    ]) {
      expect(isStaticCacheEntry(href, ORIGIN), href).toBe(false)
    }
  })

  it('agrees with the worker about the cache’s name', () => {
    expect(source).toContain(`const CACHE_PREFIX = '${APP_CACHE_PREFIX}'`)
  })
})

describe('clearing a person’s data from the device', () => {
  it('closes shown notifications and clears the icon’s count', async () => {
    const closed: string[] = []
    let badgeCleared = 0
    const env: PersonalDataEnv = {
      origin: ORIGIN,
      registration: async () => ({
        getNotifications: async () =>
          ['Ananya was marked absent', 'Fee receipt AY26-0412'].map(
            (title) => ({ title, close: () => closed.push(title) }) as unknown as Notification,
          ),
      }),
      clearBadge: async () => {
        badgeCleared += 1
      },
    }
    const result = await clearPersonalData(env)
    expect(closed).toEqual(['Ananya was marked absent', 'Fee receipt AY26-0412'])
    expect(result.notificationsClosed).toBe(2)
    expect(badgeCleared).toBe(1)
  })

  it('keeps the app shell so the app still opens offline, and removes everything else', async () => {
    const app = `${APP_CACHE_PREFIX}abc123`
    const { caches, stores } = fakeCaches({
      [app]: [
        `${ORIGIN}/index.html`,
        `${ORIGIN}/offline.html`,
        `${ORIGIN}/assets/index-abc.js`,
        `${ORIGIN}/icons/icon-192.png`,
        // What must never be there, and must not survive a sign-out if it ever is:
        `${ORIGIN}/api/v1/me`,
        `${ORIGIN}/api/v1/students/s1/attendance?month=2026-09`,
        `${ORIGIN}/parent/fees`,
      ],
      'school-os-shell-v1': [`${ORIGIN}/`],
      'some-library-cache': [`${ORIGIN}/api/v1/notifications`],
    })
    const result = await clearPersonalData({ origin: ORIGIN, caches: caches as unknown as CacheStorage })
    expect([...stores.keys()]).toEqual([app])
    expect(stores.get(app)!.urls).toEqual([
      `${ORIGIN}/index.html`,
      `${ORIGIN}/offline.html`,
      `${ORIGIN}/assets/index-abc.js`,
      `${ORIGIN}/icons/icon-192.png`,
    ])
    expect(result.cachesDeleted).toEqual(['school-os-shell-v1', 'some-library-cache'])
    expect(result.entriesDeleted).toEqual([
      `${ORIGIN}/api/v1/me`,
      `${ORIGIN}/api/v1/students/s1/attendance?month=2026-09`,
      `${ORIGIN}/parent/fees`,
    ])
  })

  it('never throws: sign-out goes on when the browser refuses', async () => {
    const failing = () => Promise.reject(new Error('refused'))
    const result = await clearPersonalData({
      origin: ORIGIN,
      caches: { keys: failing, open: failing, delete: failing } as unknown as CacheStorage,
      registration: failing,
      clearBadge: failing,
    })
    expect(result).toEqual({ notificationsClosed: 0, cachesDeleted: [], entriesDeleted: [] })
  })

  it('does nothing where there is no browser (tests, server rendering)', async () => {
    expect(await clearPersonalData({ origin: '' })).toEqual({ notificationsClosed: 0, cachesDeleted: [], entriesDeleted: [] })
    await expect(clearPersonalData()).resolves.toBeDefined()
  })
})
