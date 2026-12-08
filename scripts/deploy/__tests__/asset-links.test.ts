// publish-app.sh activate and the Android test app: only staging's own app bucket gets the file that trusts the test
// app's signing key (apps/android-twa/staging/assetlinks.json). Production receives the very archive staging verified,
// so the test key must never be in a build. Run against a fake `aws` put first on PATH, as in prune.test.ts.
import { spawnSync } from 'node:child_process'
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it, vi } from 'vitest'
import mobileConfig from '../../../apps/mobile/app.config'
import { APP_IDENTITY, STAGING_APP_IDENTITY } from '../../../shared/appIdentity'
import { buildAssetLinks } from '../../../shared/installApp'
import { readFingerprints } from '../../pwa/vite-plugin'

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
/** Play's app-signing key (the TWA and the native app are the same Play listing, in.zocampus.app). */
const PLAY_KEYS = readFingerprints(ROOT)
/** The test key that signs the staging apps (the TWA test app and the native staging build). */
const STAGING_KEYS = (
  JSON.parse(readFileSync(join(ROOT, 'apps/android-twa/staging/signing-fingerprints.json'), 'utf8')) as {
    sha256: string[]
  }
).sha256
const STAGING_KEYS_FILE = readFileSync(join(ROOT, 'apps/android-twa/staging/signing-fingerprints.json'), 'utf8')
/** What the production build writes to dist/.well-known/assetlinks.json (scripts/pwa/vite-plugin.ts). */
const PRODUCTION_LINKS = `${JSON.stringify(buildAssetLinks(PLAY_KEYS, APP_IDENTITY), null, 2)}\n`

type Statement = {
  relation: string[]
  target: { namespace: string; package_name: string; sha256_cert_fingerprints: string[] }
}

/** The native app's Android package in a variant (apps/mobile/app.config.ts). */
function nativePackage(variant: 'staging' | 'production'): string {
  const before = process.env.APP_VARIANT
  process.env.APP_VARIANT = variant
  try {
    return mobileConfig({ config: {} } as Parameters<typeof mobileConfig>[0]).android!.package!
  } finally {
    if (before === undefined) delete process.env.APP_VARIANT
    else process.env.APP_VARIANT = before
  }
}

// A fake `aws` that logs its arguments and keeps a copy of whatever `s3 cp` would put at .well-known/assetlinks.json:
// either the file copied there by name, or the build's own when a recursive copy doesn't exclude it.
const FAKE_AWS = `#!/usr/bin/env bash
echo "$*" >>"$FAKE_LOG"
[[ "$1 $2" == "s3 cp" ]] || exit 0
src="$3" dest="$4"
shift 4
if [[ "$dest" == */${LINKS} ]]; then cp "$src" "$FAKE_LINKS"; exit 0; fi
recursive=0 excluded=0 prev=""
for a in "$@"; do
  [[ "$a" == --recursive ]] && recursive=1
  if [[ "$prev" == --exclude && ( "$a" == "${LINKS}" || "$a" == "*" ) ]]; then excluded=1; fi
  prev="$a"
done
if ((recursive && !excluded)) && [[ -f "$src/${LINKS}" ]]; then cp "$src/${LINKS}" "$FAKE_LINKS"; fi
`

/** Copies the deploy scripts (and the staging links file) into a scratch repo, so a test can break the file. */
function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'asset-links-'))
  const put = (path: string, body: string) => {
    mkdirSync(dirname(join(dir, path)), { recursive: true })
    writeFileSync(join(dir, path), body)
  }
  cpSync(join(ROOT, 'scripts/deploy/publish-app.sh'), join(dir, 'scripts/deploy/publish-app.sh'))
  cpSync(join(ROOT, 'scripts/deploy/lib'), join(dir, 'scripts/deploy/lib'), { recursive: true })
  put('bin/aws', FAKE_AWS)
  chmodSync(join(dir, 'bin/aws'), 0o755)
  put('log', '')
  put('dist/index.html', '<html></html>')
  put('dist/sw.js', '')
  put(`dist/${LINKS}`, PRODUCTION_LINKS)
  put('dist/manifest.webmanifest', '{}')
  put('apps/android-twa/staging/assetlinks.json', GOOD)
  put('apps/android-twa/staging/signing-fingerprints.json', STAGING_KEYS_FILE)
  const activate = (bucket: string) => {
    const r = spawnSync(
      BASH,
      ['-c', PREPEND_FAKES, join(dir, 'scripts/deploy/publish-app.sh'), 'activate', join(dir, 'dist'), bucket],
      {
        encoding: 'utf8',
        timeout: SCRIPT_TIMEOUT_MS,
        env: {
          ...process.env,
          FAKE_BIN: join(dir, 'bin'),
          FAKE_LOG: join(dir, 'log'),
          FAKE_LINKS: join(dir, 'uploaded-links'),
        },
      },
    )
    return { code: r.status, out: `${r.stdout}${r.stderr}` }
  }
  const calls = () => readFileSync(join(dir, 'log'), 'utf8').split('\n').filter(Boolean)
  const linkCalls = () => calls().filter((c) => c.includes('staging/assetlinks.json'))
  /** The assetlinks.json the bucket ended up with, or null when none was uploaded. */
  const uploadedLinks = (): Statement[] | null =>
    existsSync(join(dir, 'uploaded-links'))
      ? (JSON.parse(readFileSync(join(dir, 'uploaded-links'), 'utf8')) as Statement[])
      : null
  return { dir, put, activate, calls, linkCalls, uploadedLinks }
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

  it('publishes to production when staging’s links file is missing but its fingerprints can be read', () => {
    const t = setup()
    rmSync(join(t.dir, 'apps/android-twa/staging/assetlinks.json'))
    const r = t.activate(PRODUCTION)
    expect(r.code, r.out).toBe(0)
  })

  it('refuses to publish anywhere but staging when no staging fingerprint can be read to check against', () => {
    for (const keys of [null, '', '{ "sha256": [] }', 'not json']) {
      for (const links of [null, '[]']) {
        const t = setup()
        if (keys === null) rmSync(join(t.dir, 'apps/android-twa/staging/signing-fingerprints.json'))
        else t.put('apps/android-twa/staging/signing-fingerprints.json', keys)
        if (links === null) rmSync(join(t.dir, 'apps/android-twa/staging/assetlinks.json'))
        else t.put('apps/android-twa/staging/assetlinks.json', links)
        const r = t.activate(PRODUCTION)
        expect(r.code, `${keys} / ${links}: ${r.out}`).toBe(1)
        expect(r.out).toContain('::error::')
        expect(r.out).toContain('staging fingerprint')
        expect(t.calls()).toEqual([])
      }
    }
  })

  it('production gets the build’s links: the native app’s package with Play’s key, and never the test key', () => {
    const t = setup()
    const r = t.activate(PRODUCTION)
    expect(r.code, r.out).toBe(0)
    const links = t.uploadedLinks()
    expect(links).not.toBeNull()
    const statement = links!.find((s) => s.target.package_name === nativePackage('production'))
    expect(statement, JSON.stringify(links)).toBeDefined()
    expect(statement!.relation).toContain('delegate_permission/common.handle_all_urls')
    expect(PLAY_KEYS.length).toBeGreaterThan(0)
    expect(statement!.target.sha256_cert_fingerprints).toEqual(expect.arrayContaining(PLAY_KEYS))
    const text = JSON.stringify(links)
    for (const key of STAGING_KEYS) expect(text).not.toContain(key)
    expect(text).not.toContain(nativePackage('staging'))
  })

  it('staging gets the native staging package with the test key, and never Play’s key', () => {
    const t = setup()
    const r = t.activate(STAGING)
    expect(r.code, r.out).toBe(0)
    const links = t.uploadedLinks()
    expect(links).not.toBeNull()
    const statement = links!.find((s) => s.target.package_name === nativePackage('staging'))
    expect(statement, JSON.stringify(links)).toBeDefined()
    expect(statement!.target.sha256_cert_fingerprints).toEqual(expect.arrayContaining(STAGING_KEYS))
    const text = JSON.stringify(links)
    for (const key of PLAY_KEYS) expect(text).not.toContain(key)
    expect(links!.some((s) => s.target.package_name === nativePackage('production'))).toBe(false)
  })

  it('the TWA and the native app share each variant’s package, so one statement covers both', () => {
    expect(nativePackage('production')).toBe(APP_IDENTITY.packageId)
    expect(nativePackage('staging')).toBe(STAGING_APP_IDENTITY.packageId)
  })

  it('refuses to publish a build whose links carry the test key or the staging package anywhere but staging', () => {
    const staged = JSON.parse(GOOD) as Statement[]
    for (const body of [
      `${JSON.stringify([...(JSON.parse(PRODUCTION_LINKS) as Statement[]), ...staged], null, 2)}\n`,
      GOOD,
      PRODUCTION_LINKS.replace(PLAY_KEYS[0]!, STAGING_KEYS[0]!),
    ]) {
      for (const bucket of [PRODUCTION, 'school-os-staging-files-405804178358']) {
        const t = setup()
        t.put(`dist/${LINKS}`, body)
        const r = t.activate(bucket)
        expect(r.code, `${bucket}: ${r.out}`).toBe(1)
        expect(r.out).toContain('assetlinks.json')
        expect(t.calls()).toEqual([])
      }
    }
  })
})
