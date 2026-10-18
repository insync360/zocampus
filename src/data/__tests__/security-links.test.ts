// Links the app follows from an API answer (Prompt 36): a school's address for the sign-in ticket, and a download
// link opened in a new tab. Neither may become another site or a script.
import { afterEach, describe, expect, it } from 'vitest'
import { safeDownloadUrl } from '@/data/openLink'
import { schoolAddress } from '@/lib/authApi'

const ORIGIN = 'https://aarambh.zocampus.in'

describe('safeDownloadUrl', () => {
  it('opens presigned https links and this origin’s own paths', () => {
    expect(safeDownloadUrl('https://b.s3.ap-south-1.amazonaws.com/k?X-Amz-Signature=1', ORIGIN)).toBe(
      'https://b.s3.ap-south-1.amazonaws.com/k?X-Amz-Signature=1',
    )
    expect(safeDownloadUrl('/api/dev/files/abc', 'http://localhost:5191')).toBe('http://localhost:5191/api/dev/files/abc')
  })

  it('refuses scripts, data, blobs and plain http elsewhere', () => {
    for (const raw of [
      'javascript:alert(1)',
      ' JavaScript:alert(1)',
      'data:text/html,<script>alert(1)</script>',
      'blob:https://aarambh.zocampus.in/x',
      'http://evil.example/x',
      'vbscript:x',
    ]) {
      expect(safeDownloadUrl(raw, ORIGIN), raw).toBeNull()
    }
  })
})

describe('schoolAddress', () => {
  const original = globalThis.window
  afterEach(() => {
    globalThis.window = original
  })
  const at = (href: string) => {
    const url = new URL(href)
    globalThis.window = {
      location: { protocol: url.protocol, hostname: url.hostname, port: url.port, search: '' },
      sessionStorage: { getItem: () => null, setItem: () => undefined },
      localStorage: { getItem: () => null, setItem: () => undefined },
    } as unknown as Window & typeof globalThis
  }

  it('builds the school’s own address with the ticket in the fragment, encoded', () => {
    at('https://zocampus.in/sign-in')
    expect(schoolAddress('aarambh', 'a b#c&d')).toBe('https://aarambh.zocampus.in/sign-in#ticket=a%20b%23c%26d')
  })

  it('refuses a label that is a host or a path', () => {
    at('https://zocampus.in/sign-in')
    for (const label of ['evil.com/', 'evil.com', 'a/b', 'a.b', '', 'APP', '-x']) {
      expect(() => schoolAddress(label, 't'), label).toThrow(/not a school label/)
    }
  })
})
