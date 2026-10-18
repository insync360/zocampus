// What the service worker does with each request (Prompt 38). These run the worker's own functions, cut from
// public/sw.js between its markers (as sw-deep-link.test.ts does), so the test can't drift from the code that ships.
// The rule that matters most: nothing from /api is ever answered from, or written to, a cache.
import { describe, expect, it } from 'vitest'
// The file as it ships (Vite's ?raw import: its text, not its code).
import source from '../../../public/sw.js?raw'

const block = /\/\/ <routing>[^\n]*\n([\s\S]*?)\/\/ <\/routing>/.exec(source)?.[1]
const { routeOf, isShellResponse, shellMatchesBuild } = new Function(
  `${block}; return { routeOf, isShellResponse, shellMatchesBuild }`,
)() as {
  routeOf: (method: string, href: string, mode: string, origin: string, precache: string[]) => string
  isShellResponse: (status: number, type: string, redirected: boolean, contentType: string | null) => boolean
  shellMatchesBuild: (html: unknown, entry: string[]) => boolean
}

const ORIGIN = 'https://aarambh.zocampus.in'
const PRECACHE = ['/offline.html', '/manifest.webmanifest', '/logo.svg', '/icons/icon-192.png', '/assets/index-abc.js']
const route = (path: string, mode = 'cors', method = 'GET') => routeOf(method, `${ORIGIN}${path}`, mode, ORIGIN, PRECACHE)

describe('the service worker’s routing', () => {
  it('is cut from public/sw.js', () => {
    expect(block).toContain('function routeOf')
  })

  it('never touches the API: fetches, page loads, downloads, any method, any spelling', () => {
    for (const path of [
      '/api/v1/me',
      '/api/v1/fees/receipts/123.pdf',
      '/api/v1/attendance/registers?date=2026-09-10',
      '/api/health',
      '/api',
      '/API/v1/me',
      '/Api/v1/students',
    ]) {
      for (const mode of ['cors', 'same-origin', 'navigate', 'no-cors']) {
        expect(route(path, mode), `${path} ${mode}`).toBe('pass')
      }
    }
  })

  it('never touches a write, wherever it goes (nothing is queued or replayed from here)', () => {
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS']) {
      expect(route('/api/v1/attendance/registers', 'cors', method)).toBe('pass')
      expect(route('/parent/fees', 'navigate', method)).toBe('pass')
      expect(route('/assets/index-abc.js', 'cors', method)).toBe('pass')
    }
  })

  it('never touches another site, Digital Asset Links or its own script', () => {
    expect(routeOf('GET', 'https://fonts.googleapis.com/css2?family=Noto+Sans', 'cors', ORIGIN, PRECACHE)).toBe('pass')
    expect(routeOf('GET', 'https://pilot.zocampus.in/assets/index-abc.js', 'cors', ORIGIN, PRECACHE)).toBe('pass')
    expect(routeOf('GET', 'http://aarambh.zocampus.in/assets/index-abc.js', 'cors', ORIGIN, PRECACHE)).toBe('pass')
    expect(route('/.well-known/assetlinks.json')).toBe('pass')
    expect(route('/.well-known/assetlinks.json', 'navigate')).toBe('pass')
    expect(route('/sw.js')).toBe('pass')
    expect(routeOf('GET', 'not a url', 'cors', ORIGIN, PRECACHE)).toBe('pass')
  })

  it('serves the app shell for page loads of client-side routes, as the CloudFront function does', () => {
    for (const path of ['/', '/parent', '/parent/attendance?child=abc', '/staff/attendance/mark/sec-10a', '/sign-in', '/print/receipt/1']) {
      expect(route(path, 'navigate'), path).toBe('shell')
    }
  })

  it('never serves the shell in place of a real file', () => {
    for (const path of ['/logo.svg', '/offline.html', '/manifest.webmanifest', '/assets/index-abc.js', '/files/report.pdf']) {
      expect(route(path, 'navigate'), path).toBe('file')
    }
  })

  it('keeps hashed build files and the build’s own shell files, and nothing else', () => {
    expect(route('/assets/index-abc.js', 'cors')).toBe('asset')
    expect(route('/assets/ParentFees-9f3.js', 'cors')).toBe('asset')
    expect(route('/logo.svg', 'no-cors')).toBe('precached')
    expect(route('/manifest.webmanifest')).toBe('precached')
    // Not on the build's list: left to the browser.
    expect(route('/icons/unknown.png', 'no-cors')).toBe('pass')
    expect(route('/screenshots/phone-1-home.png', 'no-cors')).toBe('pass')
    expect(route('/parent', 'cors')).toBe('pass') // a fetch of a route, not a page load
  })
})

describe('what may be kept as the shell', () => {
  it('is a plain 200 HTML answer from this origin', () => {
    expect(isShellResponse(200, 'basic', false, 'text/html; charset=utf-8')).toBe(true)
    expect(isShellResponse(200, 'basic', false, 'text/html')).toBe(true)
  })

  it('is never an error, a redirect’s target, another origin’s answer, or something that is not HTML', () => {
    expect(isShellResponse(404, 'basic', false, 'text/html')).toBe(false)
    expect(isShellResponse(503, 'basic', false, 'text/html')).toBe(false)
    expect(isShellResponse(200, 'basic', true, 'text/html')).toBe(false)
    expect(isShellResponse(200, 'opaque', false, 'text/html')).toBe(false)
    expect(isShellResponse(200, 'cors', false, 'text/html')).toBe(false)
    expect(isShellResponse(200, 'basic', false, 'application/json')).toBe(false)
    expect(isShellResponse(200, 'basic', false, 'application/pdf')).toBe(false)
    expect(isShellResponse(200, 'basic', false, null)).toBe(false)
  })
})

describe('whether index.html is this build', () => {
  const html = '<script type="module" src="/assets/index-new.js"></script><link rel="stylesheet" href="/assets/index-new.css">'

  it('is when it loads every entry file of the build', () => {
    expect(shellMatchesBuild(html, ['/assets/index-new.js', '/assets/index-new.css'])).toBe(true)
  })

  it('is not when it is the previous build’s page, or nothing is known', () => {
    expect(shellMatchesBuild(html, ['/assets/index-newer.js', '/assets/index-new.css'])).toBe(false)
    expect(shellMatchesBuild(html, [])).toBe(false)
    expect(shellMatchesBuild(undefined, ['/assets/index-new.js'])).toBe(false)
  })
})

describe('the worker as written', () => {
  it('never calls skipWaiting at install: a new build waits for the page to ask', () => {
    const install = /addEventListener\('install'[\s\S]*?\n}\)\n/.exec(source)?.[0] ?? ''
    expect(install).toContain('cache.put(SHELL_KEY')
    expect(install.replace(/\/\/.*$/gm, '')).not.toContain('skipWaiting')
    expect(source).toMatch(/data\.type === 'SKIP_WAITING'/)
  })

  it('answers the fetch event only through routeOf', () => {
    const fetchHandler = /addEventListener\('fetch'[\s\S]*?\n}\)\n/.exec(source)?.[0] ?? ''
    expect(fetchHandler).toContain("if (route === 'pass') return")
    expect(fetchHandler.indexOf("if (route === 'pass') return")).toBeLessThan(fetchHandler.indexOf('respondWith'))
  })

  it('has the block the build fills in', () => {
    expect(source).toMatch(/\/\* build:begin \*\/[\s\S]*const BUILD = [\s\S]*\/\* build:end \*\//)
  })
})
