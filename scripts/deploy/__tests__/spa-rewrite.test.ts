// The CloudFront viewer-request function (infra/modules/edge/spa_rewrite.js), run in Node: client-side routes get the
// SPA shell, real files pass, and nothing under /.well-known/ is ever rewritten (the iOS apple-app-site-association
// file has no extension; iOS must get the JSON itself, not index.html).
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const SOURCE = readFileSync(
  fileURLToPath(new URL('../../../infra/modules/edge/spa_rewrite.js', import.meta.url)),
  'utf8',
)
type Request = { uri: string }
const handler = new Function(`${SOURCE}\nreturn handler`)() as (event: { request: Request }) => Request
const served = (uri: string) => handler({ request: { uri } }).uri

describe('spa_rewrite.js', () => {
  it('serves the shell for client-side routes', () => {
    expect(served('/parent/fees')).toBe('/index.html')
    expect(served('/admin/students/123')).toBe('/index.html')
    expect(served('/')).toBe('/index.html')
  })

  it('passes real files through', () => {
    expect(served('/assets/index-abc.js')).toBe('/assets/index-abc.js')
    expect(served('/manifest.webmanifest')).toBe('/manifest.webmanifest')
  })

  it('never rewrites the well-known files, with or without an extension', () => {
    expect(served('/.well-known/apple-app-site-association')).toBe('/.well-known/apple-app-site-association')
    expect(served('/.well-known/assetlinks.json')).toBe('/.well-known/assetlinks.json')
  })

  it('still rewrites a route that only mentions well-known further down', () => {
    expect(served('/parent/.well-known/x')).toBe('/index.html')
  })
})
