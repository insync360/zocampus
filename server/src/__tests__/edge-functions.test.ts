// The CloudFront Functions in infra/modules/edge, run as plain JavaScript (cloudfront-js-2.0 is ES5-like: a global
// `handler(event)` that returns the request).
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

type Headers = Record<string, { value: string }>
type Handler = (event: { request: { uri: string; headers: Headers } }) => { uri: string; headers: Headers }

function load(file: string): Handler {
  const source = readFileSync(new URL(`../../../infra/modules/edge/${file}`, import.meta.url), 'utf8')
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
