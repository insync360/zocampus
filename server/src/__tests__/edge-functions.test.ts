// The CloudFront Functions in infra/modules/edge, run as plain JavaScript (cloudfront-js-2.0 is ES5-like: a global
// `handler(event)` that returns the request).
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

type Headers = Record<string, { value: string }>
type Handler = (event: { request: { uri: string; headers: Headers } }) => { uri: string; headers: Headers }

function load(file: string, fill: Record<string, string> = {}): Handler {
  let source = readFileSync(new URL(`../../../infra/modules/edge/${file}`, import.meta.url), 'utf8')
  // The same substitution Terraform makes (modules/edge main.tf, root_redirect_url).
  for (const [name, value] of Object.entries(fill))
    source = source.replace(`var ${name} = ''`, `var ${name} = '${value}'`)
  return new Function(`${source}; return handler`)() as Handler
}

describe('forwarded_host.js (/api/*, viewer request)', () => {
  const handler = load('forwarded_host.js')

  it("sets X-Forwarded-Host to the viewer's Host", () => {
    const out = handler({ request: { uri: '/api/v1/me', headers: { host: { value: 'aarambh.schoolos.in' } } } })
    expect(out.headers['x-forwarded-host']).toEqual({ value: 'aarambh.schoolos.in' })
    expect(out.uri).toBe('/api/v1/me')
  })

  it('overwrites a value the client sent, so it can be trusted', () => {
    const out = handler({
      request: {
        uri: '/api/v1/me',
        headers: { host: { value: 'aarambh.schoolos.in' }, 'x-forwarded-host': { value: 'other.schoolos.in' } },
      },
    })
    expect(out.headers['x-forwarded-host']).toEqual({ value: 'aarambh.schoolos.in' })
  })
})

describe('spa_rewrite.js (app, viewer request)', () => {
  const handler = load('spa_rewrite.js')
  const served = (uri: string) => handler({ request: { uri, headers: {} } }).uri

  it('serves the shell for client-side routes', () => {
    expect(served('/parent/fees')).toBe('/index.html')
    expect(served('/admin/students/123')).toBe('/index.html')
    expect(served('/')).toBe('/index.html')
  })

  it('passes real files through', () => {
    expect(served('/assets/index-abc.js')).toBe('/assets/index-abc.js')
    expect(served('/manifest.webmanifest')).toBe('/manifest.webmanifest')
  })

  // The iOS apple-app-site-association file has no extension: iOS must get the JSON itself, not index.html.
  it('never rewrites the well-known files, with or without an extension', () => {
    expect(served('/.well-known/apple-app-site-association')).toBe('/.well-known/apple-app-site-association')
    expect(served('/.well-known/assetlinks.json')).toBe('/.well-known/assetlinks.json')
  })

  it('still rewrites a route that only mentions well-known further down', () => {
    expect(served('/parent/.well-known/x')).toBe('/index.html')
  })
})

describe('spa_rewrite.js with the bare domain sent to www (production)', () => {
  const handler = load('spa_rewrite.js', { ROOT_HOST: 'zocampus.in', ROOT_REDIRECT: 'https://www.zocampus.in/' })
  const at = (host: string, uri: string) =>
    handler({ request: { uri, headers: { host: { value: host } } } }) as unknown as {
      statusCode?: number
      uri?: string
      headers: Record<string, { value: string }>
    }

  it("sends the bare domain's front page to the landing page", () => {
    const out = at('zocampus.in', '/')
    expect(out.statusCode).toBe(301)
    expect(out.headers.location).toEqual({ value: 'https://www.zocampus.in/' })
  })

  it('leaves every other path on the bare domain to the app', () => {
    expect(at('zocampus.in', '/platform').uri).toBe('/index.html')
    expect(at('zocampus.in', '/sign-in').uri).toBe('/index.html')
    expect(at('zocampus.in', '/.well-known/assetlinks.json').uri).toBe('/.well-known/assetlinks.json')
  })

  it("never redirects a school's or the app's own front page", () => {
    expect(at('aarambh.zocampus.in', '/').uri).toBe('/index.html')
    expect(at('app.zocampus.in', '/').uri).toBe('/index.html')
  })
})

describe('spa_rewrite.js with no redirect set (staging)', () => {
  it('serves the shell at the bare domain as before', () => {
    const handler = load('spa_rewrite.js')
    expect(handler({ request: { uri: '/', headers: { host: { value: 'staging.zocampus.in' } } } }).uri).toBe(
      '/index.html',
    )
  })
})
