// The service worker opens a push notification's link on a click (public/sw.js, Prompt 15). The link comes inside the
// push payload, so the worker checks it before opening anything: only a path on the app's own origin, else the home
// page. This runs the worker's own safeDeepLink, cut from public/sw.js between its markers, so the test can't drift
// from the code that ships.
import { describe, expect, it } from 'vitest'
import { absentAlertLink, isAppPath } from '@shared/notifications'
// The file as it ships (Vite's ?raw import: its text, not its code).
import source from '../../../public/sw.js?raw'

const block = /\/\/ <deep-link>[^\n]*\n([\s\S]*?)\/\/ <\/deep-link>/.exec(source)?.[1]
const safeDeepLink = new Function(`${block}; return safeDeepLink`)() as (raw: unknown, origin: string) => string

const ORIGIN = 'https://aarambh.zocampus.in'

describe('the service worker’s click link', () => {
  it('is cut from public/sw.js', () => {
    expect(block).toContain('function safeDeepLink')
  })

  it('opens app paths on the same origin, keeping the query and fragment', () => {
    expect(safeDeepLink('/parent/attendance?child=abc', ORIGIN)).toBe('/parent/attendance?child=abc')
    expect(safeDeepLink(absentAlertLink('019d4657-0000-79ad-8e97-6931839fbec2'), ORIGIN)).toBe(
      '/parent/attendance?child=019d4657-0000-79ad-8e97-6931839fbec2',
    )
    expect(safeDeepLink(`${ORIGIN}/parent/inbox#top`, ORIGIN)).toBe('/parent/inbox#top')
    expect(safeDeepLink('/', ORIGIN)).toBe('/')
  })

  it('sends anything that would leave the app to the home page', () => {
    for (const raw of [
      'https://evil.example/phish',
      '//evil.example/phish', // protocol-relative: another host
      '/\\evil.example', // a backslash is read as a slash
      '\\\\evil.example',
      'javascript:alert(1)',
      'data:text/html,<script>alert(1)</script>',
      'http://aarambh.zocampus.in/parent', // another scheme is another origin
      'https://aarambh.zocampus.in.evil.example/',
      'https://user@evil.example/',
      '/parent\nattendance',
      '\t//evil.example',
      '',
      'x'.repeat(600),
      undefined,
      null,
      42,
      { url: '/parent' },
    ]) {
      expect(safeDeepLink(raw, ORIGIN), String(raw)).toBe('/')
    }
  })

  it('agrees with the server’s rule for the links it writes', () => {
    for (const path of ['/parent/attendance?child=1', '/parent', '/staff/attendance']) {
      expect(isAppPath(path)).toBe(true)
      expect(safeDeepLink(path, ORIGIN)).toBe(path)
    }
    for (const path of ['//evil.example', '/\\evil.example', 'https://evil.example', 'javascript:alert(1)']) {
      expect(isAppPath(path)).toBe(false)
      expect(safeDeepLink(path, ORIGIN)).toBe('/')
    }
  })
})
