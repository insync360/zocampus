// The CloudFront header (infra/modules/edge, Prompt 36) and the build's meta tag carry the same policy: this reads the
// Terraform's list of directives back and compares it with appCsp({ form: 'header' }), so the two never drift.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { appCsp, PERMISSIONS_POLICY } from '../csp'

const EDGE = readFileSync(join(__dirname, '../../../infra/modules/edge/main.tf'), 'utf8')
const ORIGIN = 'https://school-os-staging-files-111122223333.s3.ap-south-1.amazonaws.com'

describe('the CloudFront app headers', () => {
  it('send exactly the app’s CSP', () => {
    const block = /app_csp = var\.app_csp_files_origin == null \? null : join\("; ", \[([\s\S]*?)\]\)/.exec(EDGE)
    expect(block).not.toBeNull()
    const directives = [...block![1]!.matchAll(/^\s*"(.*)",?\s*$/gm)].map((m) =>
      m[1]!.replace('${coalesce(var.app_csp_files_origin, "-")}', ORIGIN),
    )
    expect(directives.join('; ')).toBe(appCsp({ filesOrigin: ORIGIN, form: 'header' }))
  })

  it('send the same Permissions-Policy', () => {
    const value = /app_permissions_policy = "(.*)"\n/.exec(EDGE)?.[1]?.replaceAll('\\"', '"')
    expect(value).toBe(PERMISSIONS_POLICY)
  })
})
