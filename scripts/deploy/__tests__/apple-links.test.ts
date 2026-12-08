// publish-app.sh activate and iOS universal links (native app Phase 5a): the build carries
// .well-known/apple-app-site-association with a placeholder Team ID. The bucket gets it only with APPLE_TEAM_ID set,
// with the placeholder replaced (and the staging bundle id on staging's bucket), as application/json. Without the
// Team ID nothing is published; a malformed Team ID or file stops the publish before any upload. Run against a fake
// `aws` put first on PATH, as in asset-links.test.ts.
import { spawnSync } from 'node:child_process'
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it, vi } from 'vitest'
import mobileConfig from '../../../apps/mobile/app.config'
import { APPLE_TEAM_ID_PLACEHOLDER, buildAppleAppSiteAssociation } from '../../../shared/installApp'
import { APPLE_APP_SITE_ASSOCIATION_PATH } from '../../pwa/vite-plugin'

const ROOT = fileURLToPath(new URL('../../..', import.meta.url))
const GIT_BASH = 'C:/Program Files/Git/bin/bash.exe'
const BASH = process.platform === 'win32' ? GIT_BASH : 'bash'
const canRun = process.platform !== 'win32' || existsSync(GIT_BASH)
const SCRIPT_TIMEOUT_MS = 30_000
vi.setConfig({ testTimeout: 2 * SCRIPT_TIMEOUT_MS })

const PREPEND_FAKES =
  'if command -v cygpath >/dev/null; then fakes="$(cygpath -u "$FAKE_BIN")"; else fakes="$FAKE_BIN"; fi; ' +
  'PATH="$fakes:$PATH" exec bash "$0" "$@"'

const AASA = APPLE_APP_SITE_ASSOCIATION_PATH
const STAGING = 'school-os-staging-app-405804178358'
const PRODUCTION = 'school-os-production-app-405804178358'
const TEAM = 'AB12CD34EF'
/** What the build writes (scripts/pwa/vite-plugin.ts). */
const BUILT = `${JSON.stringify(buildAppleAppSiteAssociation(APPLE_TEAM_ID_PLACEHOLDER), null, 2)}\n`

type Aasa = ReturnType<typeof buildAppleAppSiteAssociation>

function mobile(variant: 'staging' | 'production') {
  const before = process.env.APP_VARIANT
  process.env.APP_VARIANT = variant
  try {
    return mobileConfig({ config: {} } as Parameters<typeof mobileConfig>[0])
  } finally {
    if (before === undefined) delete process.env.APP_VARIANT
    else process.env.APP_VARIANT = before
  }
}

// Logs each call; `s3 cp` to the Apple key keeps a copy of the file, and a recursive copy that doesn't exclude the
// Apple file would upload the build's own (placeholder) copy: that is kept too, so a test can see it.
const FAKE_AWS = `#!/usr/bin/env bash
echo "$*" >>"$FAKE_LOG"
[[ "$1 $2" == "s3 cp" ]] || exit 0
src="$3" dest="$4"
shift 4
if [[ "$dest" == */${AASA} ]]; then cp "$src" "$FAKE_AASA"; exit 0; fi
recursive=0 excluded=0 prev=""
for a in "$@"; do
  [[ "$a" == --recursive ]] && recursive=1
  if [[ "$prev" == --exclude && ( "$a" == "${AASA}" || "$a" == "*" ) ]]; then excluded=1; fi
  prev="$a"
done
if ((recursive && !excluded)) && [[ -f "$src/${AASA}" ]]; then cp "$src/${AASA}" "$FAKE_AASA"; fi
`

function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'apple-links-'))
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
  put(`dist/${AASA}`, BUILT)
  for (const f of ['assetlinks.json', 'signing-fingerprints.json']) {
    put(`apps/android-twa/staging/${f}`, readFileSync(join(ROOT, 'apps/android-twa/staging', f), 'utf8'))
  }
  const activate = (bucket: string, team?: string) => {
    const env: Record<string, string | undefined> = {
      ...process.env,
      FAKE_BIN: join(dir, 'bin'),
      FAKE_LOG: join(dir, 'log'),
      FAKE_AASA: join(dir, 'uploaded-aasa'),
    }
    delete env.APPLE_TEAM_ID
    if (team !== undefined) env.APPLE_TEAM_ID = team
    const r = spawnSync(
      BASH,
      ['-c', PREPEND_FAKES, join(dir, 'scripts/deploy/publish-app.sh'), 'activate', join(dir, 'dist'), bucket],
      { encoding: 'utf8', timeout: SCRIPT_TIMEOUT_MS, env },
    )
    return { code: r.status, out: `${r.stdout}${r.stderr}` }
  }
  const calls = () => readFileSync(join(dir, 'log'), 'utf8').split('\n').filter(Boolean)
  const uploaded = (): Aasa | null =>
    existsSync(join(dir, 'uploaded-aasa'))
      ? (JSON.parse(readFileSync(join(dir, 'uploaded-aasa'), 'utf8')) as Aasa)
      : null
  return { dir, put, activate, calls, uploaded }
}

describe('the Apple file in the build', () => {
  it('names the production app under the placeholder, for the portals the Android app opens', () => {
    const aasa = JSON.parse(BUILT) as Aasa
    expect(aasa.applinks.details).toHaveLength(1)
    expect(aasa.applinks.details[0]!.appIDs).toEqual([
      `${APPLE_TEAM_ID_PLACEHOLDER}.${mobile('production').ios!.bundleIdentifier}`,
    ])
    const data = mobile('production').android!.intentFilters![0]!.data as { pathPrefix: string }[]
    const androidPaths = data.map((d) => d.pathPrefix)
    const components = aasa.applinks.details[0]!.components.map((c) => c['/'])
    expect(components).toEqual(androidPaths.flatMap((p) => [p, `${p}/*`]))
  })

  it('refuses a Team ID that is not ten upper-case letters and digits', () => {
    for (const bad of ['', 'ab12cd34ef', 'AB12CD34E', 'AB12CD34EFG', 'AB12CD34E!']) {
      expect(() => buildAppleAppSiteAssociation(bad), bad).toThrow(/Team ID/)
    }
    expect(buildAppleAppSiteAssociation(TEAM).applinks.details[0]!.appIDs).toEqual([`${TEAM}.in.zocampus.app`])
  })
})

describe.runIf(canRun)('publish-app.sh activate and the Apple file', () => {
  it('production gets the production app under the real Team ID, as JSON, before index.html', () => {
    const t = setup()
    const r = t.activate(PRODUCTION, TEAM)
    expect(r.code, r.out).toBe(0)
    const aasa = t.uploaded()
    expect(aasa?.applinks.details[0]!.appIDs).toEqual([`${TEAM}.${mobile('production').ios!.bundleIdentifier}`])
    expect(JSON.stringify(aasa)).not.toContain(APPLE_TEAM_ID_PLACEHOLDER)
    const call = t.calls().find((c) => c.includes(`s3://${PRODUCTION}/${AASA}`))
    expect(call).toContain('--content-type application/json')
    expect(call).toContain('--cache-control no-cache')
    expect(t.calls().find((c) => c.includes('--recursive'))).toContain(`--exclude ${AASA}`)
    expect(t.calls().at(-1)).toContain('index.html')
  })

  it('staging gets the staging app, never the production one', () => {
    const t = setup()
    const r = t.activate(STAGING, TEAM)
    expect(r.code, r.out).toBe(0)
    expect(t.uploaded()?.applinks.details[0]!.appIDs).toEqual([`${TEAM}.${mobile('staging').ios!.bundleIdentifier}`])
  })

  it('without APPLE_TEAM_ID publishes no Apple file (never the placeholder), warns, and publishes the rest', () => {
    for (const team of [undefined, '']) {
      const t = setup()
      const r = t.activate(PRODUCTION, team)
      expect(r.code, r.out).toBe(0)
      expect(r.out).toContain('::warning::APPLE_TEAM_ID is not set')
      expect(t.uploaded()).toBeNull()
      expect(t.calls().join('\n')).not.toContain(`s3://${PRODUCTION}/${AASA}`)
      expect(t.calls().at(-1)).toContain('index.html')
    }
  })

  it('stops before uploading anything when APPLE_TEAM_ID is malformed', () => {
    for (const team of ['ab12cd34ef', 'AB12CD34E', 'AB12CD34EF ', APPLE_TEAM_ID_PLACEHOLDER, 'AB12CD34EF;ls']) {
      const t = setup()
      const r = t.activate(PRODUCTION, team)
      expect(r.code, `${team}: ${r.out}`).toBe(1)
      expect(r.out).toContain('APPLE_TEAM_ID is not an Apple Team ID')
      expect(t.calls(), team).toEqual([])
    }
  })

  it('stops before uploading anything when the build’s Apple file is not the placeholder file', () => {
    const built = JSON.parse(BUILT) as Aasa
    for (const body of [
      '',
      'not json',
      '{}',
      JSON.stringify({ applinks: { details: [] } }),
      BUILT.replace(APPLE_TEAM_ID_PLACEHOLDER, 'ZZ99ZZ99ZZ'),
      BUILT.replace('in.zocampus.app', 'in.zocampus.app.staging'),
      JSON.stringify({ applinks: { details: [built.applinks.details[0], built.applinks.details[0]] } }),
      JSON.stringify({ applinks: { details: [{ ...built.applinks.details[0], components: [] }] } }),
    ]) {
      const t = setup()
      t.put(`dist/${AASA}`, body)
      const r = t.activate(PRODUCTION, TEAM)
      expect(r.code, `${body}: ${r.out}`).toBe(1)
      expect(r.out).toContain('apple-app-site-association')
      expect(t.calls(), body).toEqual([])
    }
  })

  it('publishes a build that has no Apple file (an older build, rolled back) without one', () => {
    const t = setup()
    rmSync(join(t.dir, 'dist', AASA))
    const r = t.activate(PRODUCTION, TEAM)
    expect(r.code, r.out).toBe(0)
    expect(t.uploaded()).toBeNull()
  })
})
