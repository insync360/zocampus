// The app's Content Security Policy (Prompt 36): strict for scripts, only the two third parties we use, in every
// build as a meta tag, and the same policy in the CloudFront headers the infrastructure would send.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { appCsp, appSecurityHeaders, cspMetaTag, S3_REGION_ORIGIN } from '../csp'
import { withCspMeta } from '../vite-plugin'

const ROOT = join(__dirname, '../../..')
const directives = (policy: string) =>
  new Map(
    policy
      .split(';')
      .map((d) => d.trim().split(/\s+/))
      .map(([name, ...values]) => [name!, values]),
  )

describe('the app’s CSP', () => {
  const header = directives(
    appCsp({ filesOrigin: 'https://school-os-production-files.s3.ap-south-1.amazonaws.com', form: 'header' }),
  )

  it('allows no inline script and no eval, and no wildcard script source', () => {
    const scripts = header.get('script-src')!
    expect(scripts).not.toContain("'unsafe-inline'")
    expect(scripts).not.toContain("'unsafe-eval'")
    expect(scripts.some((s) => s.includes('*'))).toBe(false)
    expect(scripts).toEqual(["'self'", 'https://checkout.razorpay.com'])
  })

  it('names only Google Fonts and Razorpay as third parties (and the files bucket for uploads)', () => {
    const hosts = [...header.values()].flat().filter((v) => v.startsWith('https://'))
    const unexpected = hosts.filter(
      (h) =>
        !/^https:\/\/(fonts\.googleapis\.com|fonts\.gstatic\.com|[a-z-]+\.razorpay\.com)$/.test(h) &&
        h !== 'https://school-os-production-files.s3.ap-south-1.amazonaws.com',
    )
    expect(unexpected).toEqual([])
  })

  it('locks down objects, base and forms, and (as a header) framing', () => {
    expect(header.get('object-src')).toEqual(["'none'"])
    expect(header.get('base-uri')).toEqual(["'none'"])
    expect(header.get('form-action')).toEqual(["'self'"])
    expect(header.get('frame-ancestors')).toEqual(["'none'"])
    expect(header.get('default-src')).toEqual(["'self'"])
  })

  it('the meta form leaves out frame-ancestors (ignored in a meta tag), and allows uploads to the region’s buckets', () => {
    const meta = directives(appCsp({ filesOrigin: S3_REGION_ORIGIN, form: 'meta' }))
    expect(meta.has('frame-ancestors')).toBe(false)
    expect(meta.get('connect-src')).toContain(S3_REGION_ORIGIN)
  })

  it('goes at the top of <head> (after the charset), before the font stylesheet it governs', () => {
    const html = withCspMeta(readFileSync(join(ROOT, 'index.html'), 'utf8'))
    const at = html.indexOf(cspMetaTag())
    expect(at).toBeGreaterThan(html.indexOf('<meta charset'))
    expect(html.indexOf('<meta charset')).toBeLessThan(1024)
    expect(at).toBeLessThan(html.indexOf('fonts.googleapis.com/css2'))
    expect(() => withCspMeta('<html><body></body></html>')).toThrow(/no <head>/)
  })

  it('index.html and the offline page have no inline script or event handler for the policy to block', () => {
    for (const file of ['index.html', 'public/offline.html']) {
      const html = readFileSync(join(ROOT, file), 'utf8')
      const inline = [...html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>/gi)]
      expect(inline, file).toEqual([])
      expect(/\son[a-z]+\s*=/i.test(html), file).toBe(false)
    }
  })

  it('the headers for the app’s pages', () => {
    const headers = appSecurityHeaders(S3_REGION_ORIGIN)
    expect(headers['Strict-Transport-Security']).toMatch(/max-age=63072000; includeSubDomains/)
    expect(headers['X-Content-Type-Options']).toBe('nosniff')
    expect(headers['X-Frame-Options']).toBe('DENY')
    expect(headers['Referrer-Policy']).toBe('strict-origin-when-cross-origin')
    expect(headers['Permissions-Policy']).toMatch(/camera=\(\)/)
    expect(headers['Permissions-Policy']).toMatch(/geolocation=\(\)/)
  })
})
