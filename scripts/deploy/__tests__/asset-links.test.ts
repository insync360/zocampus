// publish-app.sh activate and the Android test app: only staging's own app bucket gets the file that trusts the test
// app's signing key (apps/android-twa/staging/assetlinks.json). Production receives the very archive staging verified,
// so the test key must never be in a build. Run against a fake `aws` put first on PATH, as in prune.test.ts.
import { spawnSync } from 'node:child_process'
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it, vi } from 'vitest'

const ROOT = fileURLToPath(new URL('../../..', import.meta.url))
const GIT_BASH = 'C:/Program Files/Git/bin/bash.exe'
const BASH = process.platform === 'win32' ? GIT_BASH : 'bash'
const canRun = process.platform !== 'win32' || existsSync(GIT_BASH)
const SCRIPT_TIMEOUT_MS = 30_000
vi.setConfig({ testTimeout: 2 * SCRIPT_TIMEOUT_MS })

const PREPEND_FAKES =
  'if command -v cygpath >/dev/null; then fakes="$(cygpath -u "$FAKE_BIN")"; else fakes="$FAKE_BIN"; fi; ' +
  'PATH="$fakes:$PATH" exec bash "$0" "$@"'

const LINKS = '.well-known/assetlinks.json'
const STAGING = 'school-os-staging-app-405804178358'
const PRODUCTION = 'school-os-production-app-405804178358'

const GOOD = readFileSync(join(ROOT, 'apps/android-twa/staging/assetlinks.json'), 'utf8')
const KEY = /"([0-9A-F]{2}:){31}[0-9A-F]{2}"/

/** Copies the deploy scripts (and the staging links file) into a scratch repo, so a test can break the file. */
function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'asset-links-'))
  const put = (path: string, body: string) => {
    mkdirSync(dirname(join(dir, path)), { recursive: true })
    writeFileSync(join(dir, path), body)
  }
  cpSync(join(ROOT, 'scripts/deploy/publish-app.sh'), join(dir, 'scripts/deploy/publish-app.sh'))
  cpSync(join(ROOT, 'scripts/deploy/lib'), join(dir, 'scripts/deploy/lib'), { recursive: true })
  put('bin/aws', '#!/usr/bin/env bash\necho "$*" >>"$FAKE_LOG"\n')
  chmodSync(join(dir, 'bin/aws'), 0o755)
  put('log', '')
  put('dist/index.html', '<html></html>')
  put('dist/sw.js', '')
  put(`dist/${LINKS}`, '[]')
  put('dist/manifest.webmanifest', '{}')
  put('apps/android-twa/staging/assetlinks.json', GOOD)
  const activate = (bucket: string) => {
    const r = spawnSync(
      BASH,
      ['-c', PREPEND_FAKES, join(dir, 'scripts/deploy/publish-app.sh'), 'activate', join(dir, 'dist'), bucket],
      {
        encoding: 'utf8',
        timeout: SCRIPT_TIMEOUT_MS,
        env: { ...process.env, FAKE_BIN: join(dir, 'bin'), FAKE_LOG: join(dir, 'log') },
      },
    )
    return { code: r.status, out: `${r.stdout}${r.stderr}` }
  }
  const calls = () => readFileSync(join(dir, 'log'), 'utf8').split('\n').filter(Boolean)
  const linkCalls = () => calls().filter((c) => c.includes('staging/assetlinks.json'))
  return { dir, put, activate, calls, linkCalls }
}

describe.runIf(canRun)('publish-app.sh activate and the test app', () => {
  it('gives staging the test app’s links, never the build’s own, however often it is published', () => {
    const t = setup()
    for (const times of [1, 2]) {
      const r = t.activate(STAGING)
      expect(r.code, r.out).toBe(0)
      expect(t.linkCalls()).toHaveLength(times)
    }
    expect(t.linkCalls()[0]).toContain(`s3://${STAGING}/${LINKS}`)
    expect(t.linkCalls()[0]).toContain('--content-type application/json')
    expect(t.linkCalls()[0]).toContain('--cache-control no-cache')
    expect(t.calls().find((c) => c.includes('--recursive'))).toContain(`--exclude ${LINKS}`)
    // index.html still goes last: it is what switches people over.
    expect(t.calls().at(-1)).toContain('index.html')
  })

  it.each([
    PRODUCTION,
    'school-os-production-staging-app-405804178358',
    'my-school-os-staging-app-405804178358',
    'school-os-staging-app-405804178358-x',
    'school-os-staging-app',
    'school-os-staging-files-405804178358',
  ])('leaves %s with the build’s own links', (bucket) => {
    const t = setup()
    const r = t.activate(bucket)
    expect(r.code, r.out).toBe(0)
    expect(t.linkCalls()).toEqual([])
    expect(t.calls().join('\n')).not.toContain('assetlinks')
    expect(t.calls()[0]).toContain('--recursive')
    expect(t.calls().at(-1)).toContain('index.html')
  })

  it('stops before uploading anything when staging’s file is missing, empty or not the test app’s', () => {
    for (const body of [
      null,
      '',
      'not json',
      '[]',
      GOOD.slice(0, GOOD.indexOf('sha256')),
      `<<<<<<< HEAD\n${GOOD}`,
      GOOD.replace(KEY, ''),
      GOOD.replace(KEY, '"AA:BB"'),
      GOOD.replace('handle_all_urls', 'get_login_creds'),
      GOOD.replace('in.zocampus.app.staging', 'in.zocampus.app'),
    ]) {
      const t = setup()
      if (body === null) rmSync(join(t.dir, 'apps/android-twa/staging/assetlinks.json'))
      else t.put('apps/android-twa/staging/assetlinks.json', body)
      const r = t.activate(STAGING)
      expect(r.code, `${body}: ${r.out}`).toBe(1)
      expect(r.out).toContain('assetlinks.json')
      expect(t.calls(), String(body)).toEqual([])
    }
  })

  it('publishes to production even when staging’s file is missing', () => {
    const t = setup()
    rmSync(join(t.dir, 'apps/android-twa/staging/assetlinks.json'))
    const r = t.activate(PRODUCTION)
    expect(r.code, r.out).toBe(0)
  })
})
