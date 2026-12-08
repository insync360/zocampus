// The deletion steps (release.sh prune, publish-app.sh prune) and the CloudFront invalidation (invalidate-app.sh),
// run against a fake `aws` put first on PATH, as rollout.test.ts does. The fake prints its text output with CRLF line
// endings, the way the Windows AWS CLI (aws.exe under Git Bash) does: on 3 Oct 2026 a staging deploy run from Windows
// saw every key end in \r, matched none of them against the keep-list, and "pruned" the live files. These tests pin
// that the prunes keep the current, verified and keep-listed objects, delete only true stale keys (without a \r),
// refuse keys holding a control character, and that the invalidation wait never runs on an empty id.
import { spawnSync } from 'node:child_process'
import {
  appendFileSync,
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it, vi } from 'vitest'

const DEPLOY_DIR = fileURLToPath(new URL('..', import.meta.url))
const GIT_BASH = 'C:/Program Files/Git/bin/bash.exe'
const BASH = process.platform === 'win32' ? GIT_BASH : 'bash'
const canRun = process.platform !== 'win32' || existsSync(GIT_BASH)

// Same budget as rollout.test.ts: spawnSync's own timeout is the bound that works (see the note there).
const SCRIPT_TIMEOUT_MS = 30_000
vi.setConfig({ testTimeout: 2 * SCRIPT_TIMEOUT_MS })

const PREPEND_FAKES =
  'if command -v cygpath >/dev/null; then fakes="$(cygpath -u "$FAKE_BIN")"; else fakes="$FAKE_BIN"; fi; ' +
  'PATH="$fakes:$PATH" exec bash "$0" "$@"'

const DEPLOY_BUCKET = 'school-os-test-deploy'
const APP_BUCKET = 'school-os-test-app'

// The fake S3 is a directory: state/s3/<bucket>/<key>. Keys that can't be file names on Windows (control characters)
// go in state/extra-keys/<bucket>, one per line, and are only ever listed. Text output ends lines with CRLF unless
// FAKE_CRLF is empty, and every call is logged (rm targets and invalidation details on lines of their own).
const FAKE_AWS = `#!/usr/bin/env bash
echo "aws $*" >>"$FAKE_LOG"
state="$FAKE_STATE"
eol=$'\\r\\n'; [[ -z "\${FAKE_CRLF-1}" ]] && eol=$'\\n'
arg() { local name="$1"; shift; while (($#)); do if [[ "$1" == "$name" ]]; then echo "$2"; return; fi; shift; done; }
case "$1 $2" in
  "s3 cp")
    src="$3"; dst="$4"
    key="\${src#s3://}"
    if [[ "$src" != s3://* || "$dst" != "-" ]]; then echo "fake aws: unsupported: $*" >&2; exit 1; fi
    if [[ -n "\${FAKE_DENY:-}" && "$key" == *"/$FAKE_DENY" ]]; then
      echo "An error occurred (403) when calling the HeadObject operation: Forbidden" >&2; exit 1
    fi
    if [[ ! -f "$state/s3/$key" ]]; then
      echo "An error occurred (404) when calling the HeadObject operation: Not Found" >&2; exit 1
    fi
    cat "$state/s3/$key"
    ;;
  "s3 rm")
    key="\${3#s3://}"
    printf 'rm %s\\n' "\${key#*/}" >>"$FAKE_LOG"
    rm -f "$state/s3/$key"
    ;;
  "s3api list-objects-v2")
    if [[ -n "\${FAKE_LIST_FAIL:-}" ]]; then
      echo "An error occurred (AccessDenied) when calling the ListObjectsV2 operation: Access Denied" >&2; exit 254
    fi
    bucket="$(arg --bucket "$@")"; prefix="$(arg --prefix "$@")"
    keys="$( (cd "$state/s3/$bucket" && find . -type f | sed 's#^\\./##')
      if [[ -f "$state/extra-keys/$bucket" ]]; then cat "$state/extra-keys/$bucket"; fi )"
    found=0
    while IFS= read -r key; do
      [[ -n "$key" && "$key" == "$prefix"* ]] || continue
      printf '%s%s' "$key" "$eol"; found=1
    done < <(sort <<<"$keys")
    if ((found == 0)); then printf 'None%s' "$eol"; fi
    ;;
  "cloudfront create-invalidation")
    echo "create: MSYS_NO_PATHCONV=\${MSYS_NO_PATHCONV:-} paths=$6 $7" >>"$FAKE_LOG"
    printf '%s%s' "\${FAKE_INVALIDATION_ID-I2J0ABCDEF1234}" "$eol"
    ;;
  "cloudfront wait")
    echo "wait: id=[$(arg --id "$@")]" >>"$FAKE_LOG"
    ;;
  *) echo "fake aws: unsupported: $*" >&2; exit 1 ;;
esac
`

function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'prune-'))
  const bin = join(dir, 'bin')
  const state = join(dir, 'state')
  mkdirSync(bin)
  mkdirSync(join(state, 'extra-keys'), { recursive: true })
  writeFileSync(join(bin, 'aws'), FAKE_AWS.replace(/\r\n/g, '\n'))
  chmodSync(join(bin, 'aws'), 0o755)
  writeFileSync(join(dir, 'log'), '')

  const put = (bucket: string, key: string, body = '') => {
    const path = join(state, 's3', bucket, ...key.split('/'))
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, body)
  }
  const has = (bucket: string, key: string) => existsSync(join(state, 's3', bucket, ...key.split('/')))
  const extraKey = (bucket: string, key: string) => appendFileSync(join(state, 'extra-keys', bucket), `${key}\n`)
  const run = (script: string, args: string[], env: Record<string, string> = {}) => {
    const result = spawnSync(BASH, ['-c', PREPEND_FAKES, join(DEPLOY_DIR, script), ...args], {
      encoding: 'utf8',
      timeout: SCRIPT_TIMEOUT_MS,
      env: { ...process.env, FAKE_BIN: bin, FAKE_LOG: join(dir, 'log'), FAKE_STATE: state, ...env },
    })
    return { code: result.status, out: `${result.stdout}${result.stderr}` }
  }
  const log = () => readFileSync(join(dir, 'log'), 'utf8').split('\n').filter(Boolean)
  // Every key an `aws s3 rm` was called on, exactly as the script passed it (a \r would stay in it).
  const removed = () =>
    log()
      .filter((l) => l.startsWith('rm '))
      .map((l) => l.slice(3))
  return { dir, put, has, extraKey, run, log, removed }
}

const sha = (c: string) => c.repeat(40)

describe.runIf(canRun)('release.sh prune with the Windows CLI (CRLF output)', () => {
  // 14 releases 0..d deployed in order (d newest). keep = 10 keeps 4..d. The current release is 1 (an operator's
  // rollback whose history line was lost), verified is 2: both outside the newest 10, both must survive.
  // 0 and 3 are true stale releases; e and f are archives with no history line at all.
  const deployed = '0123456789abcd'.split('')
  const build = (opts: { historyCrlf?: boolean } = {}) => {
    const t = setup()
    const nl = opts.historyCrlf ? '\r\n' : '\n'
    const history = deployed
      .map((c, i) => `2026-10-0${1 + Math.floor(i / 7)}T0${i % 7}:00:00Z\t${sha(c)}\tdeploy\tci\thttps://x/runs/${i}`)
      .join(nl)
    t.put(DEPLOY_BUCKET, 'server/history', `${history}${nl}`)
    t.put(DEPLOY_BUCKET, 'server/current', `${sha('1')}\r\n`)
    t.put(DEPLOY_BUCKET, 'server/verified', `${sha('2')}\n`)
    for (const c of [...deployed, 'e', 'f']) {
      t.put(DEPLOY_BUCKET, `server/server-${sha(c)}.tgz`, 'tgz')
      t.put(DEPLOY_BUCKET, `app/app-${sha(c)}.tgz`, 'tgz')
    }
    t.put(DEPLOY_BUCKET, 'server/server-notes.txt', 'not an archive')
    return t
  }
  const expectedStale = ['0', '3', 'e', 'f'].flatMap((c) => [`server/server-${sha(c)}.tgz`, `app/app-${sha(c)}.tgz`])

  it('keeps current, verified and the newest 10; deletes only the true stale archives, without a \\r', () => {
    const t = build({ historyCrlf: true })
    const r = t.run('release.sh', ['prune', DEPLOY_BUCKET, '10'])
    expect(r.code, r.out).toBe(0)
    expect(t.removed().sort()).toEqual([...expectedStale].sort())
    expect(t.removed().some((k) => /[\r\n]/.test(k))).toBe(false)
    for (const c of '12456789abcd'.split('')) {
      expect(t.has(DEPLOY_BUCKET, `server/server-${sha(c)}.tgz`)).toBe(true)
      expect(t.has(DEPLOY_BUCKET, `app/app-${sha(c)}.tgz`)).toBe(true)
    }
    expect(t.has(DEPLOY_BUCKET, 'server/server-notes.txt')).toBe(true)
    expect(r.out).toContain('Skipped server/server-notes.txt (not a release archive)')
    expect(r.out).not.toMatch(/Pruned [^\n]*\r/)
  })

  it('also works with LF output (the Linux runners)', () => {
    const t = build()
    const r = t.run('release.sh', ['prune', DEPLOY_BUCKET, '10'], { FAKE_CRLF: '' })
    expect(r.code, r.out).toBe(0)
    expect(t.removed().sort()).toEqual([...expectedStale].sort())
  })

  it('refuses a key holding a control character, still prunes the rest, and exits 1', () => {
    const t = build()
    const bad = `server/server-${sha('0').slice(0, 39)}\u0001.tgz`
    t.extraKey(DEPLOY_BUCKET, bad)
    const r = t.run('release.sh', ['prune', DEPLOY_BUCKET, '10'])
    expect(r.code, r.out).toBe(1)
    expect(r.out).toContain('refusing to delete a key with a control character')
    expect(t.removed()).not.toContain(bad)
    expect(t.removed().sort()).toEqual([...expectedStale].sort())
  })

  it("prunes nothing under a prefix whose listing lacks the current release's archive", () => {
    const t = build()
    // The app archive of the current release is gone: the app/ listing can't be trusted, so nothing goes there.
    rmSync(join(t.dir, 'state', 's3', DEPLOY_BUCKET, 'app', `app-${sha('1')}.tgz`))
    const r = t.run('release.sh', ['prune', DEPLOY_BUCKET, '10'])
    expect(r.code, r.out).toBe(1)
    expect(r.out).toContain('lacks the current release')
    expect(t.removed().filter((k) => k.startsWith('app/'))).toEqual([])
    expect(t.removed().filter((k) => k.startsWith('server/')).length).toBe(4)
  })

  it('refuses to prune when server/current is not a sha', () => {
    const t = build()
    t.put(DEPLOY_BUCKET, 'server/current', 'garbage\n')
    const r = t.run('release.sh', ['prune', DEPLOY_BUCKET, '10'])
    expect(r.code, r.out).toBe(1)
    expect(r.out).toContain('nothing pruned')
    expect(t.removed()).toEqual([])
  })

  it('refuses to prune when server/verified is not a sha', () => {
    const t = build()
    t.put(DEPLOY_BUCKET, 'server/verified', 'garbage\n')
    const r = t.run('release.sh', ['prune', DEPLOY_BUCKET, '10'])
    expect(r.code, r.out).toBe(1)
    expect(r.out).toContain('server/verified holds')
    expect(t.removed()).toEqual([])
  })

  it.each(['server/current', 'server/verified', 'server/history'])(
    'deletes nothing when reading %s fails with anything but a 404 (access denied)',
    (key) => {
      const t = build()
      const r = t.run('release.sh', ['prune', DEPLOY_BUCKET, '10'], { FAKE_DENY: key })
      expect(r.code, r.out).not.toBe(0)
      expect(r.out).toContain('Forbidden')
      expect(t.removed()).toEqual([])
    },
  )

  it('deletes nothing when the listing fails', () => {
    const t = build()
    const r = t.run('release.sh', ['prune', DEPLOY_BUCKET, '10'], { FAKE_LIST_FAIL: '1' })
    expect(r.code, r.out).not.toBe(0)
    expect(t.removed()).toEqual([])
  })

  it.each(['0', 'abc', '-1'])('rejects keep = %s', (keep) => {
    const t = build()
    const r = t.run('release.sh', ['prune', DEPLOY_BUCKET, keep])
    expect(r.code, r.out).toBe(2)
    expect(t.removed()).toEqual([])
  })

  it('refuses when the history is missing but server/current is set', () => {
    const t = build()
    rmSync(join(t.dir, 'state', 's3', DEPLOY_BUCKET, 'server', 'history'))
    const r = t.run('release.sh', ['prune', DEPLOY_BUCKET, '10'])
    expect(r.code, r.out).toBe(1)
    expect(r.out).toContain('server/history is empty or missing')
    expect(t.removed()).toEqual([])
  })

  it('refuses when a history line has no full sha (it would drop that release from the keep-list)', () => {
    const t = build()
    const history = readFileSync(join(t.dir, 'state', 's3', DEPLOY_BUCKET, 'server', 'history'), 'utf8')
    t.put(DEPLOY_BUCKET, 'server/history', history.replace(`\t${sha('9')}\t`, `\t${sha('9').slice(1)}\t`))
    const r = t.run('release.sh', ['prune', DEPLOY_BUCKET, '10'])
    expect(r.code, r.out).toBe(1)
    expect(r.out).toContain('has no full git sha')
    expect(t.removed()).toEqual([])
  })

  it('accepts a sha field with stray spaces around it', () => {
    const t = build()
    const history = readFileSync(join(t.dir, 'state', 's3', DEPLOY_BUCKET, 'server', 'history'), 'utf8')
    t.put(DEPLOY_BUCKET, 'server/history', history.replace(`\t${sha('9')}\t`, `\t ${sha('9')} \t`))
    const r = t.run('release.sh', ['prune', DEPLOY_BUCKET, '10'])
    expect(r.code, r.out).toBe(0)
    expect(t.removed().sort()).toEqual([...expectedStale].sort())
  })

  it('refuses when the history lacks the current sha', () => {
    const t = build()
    t.put(DEPLOY_BUCKET, 'server/current', `${sha('e')}\n`)
    const r = t.run('release.sh', ['prune', DEPLOY_BUCKET, '10'])
    expect(r.code, r.out).toBe(1)
    expect(r.out).toContain('does not contain the current release')
    expect(t.removed()).toEqual([])
  })
})

describe.runIf(canRun)('publish-app.sh prune with the Windows CLI (CRLF output)', () => {
  const build = () => {
    const t = setup()
    const dist = join(t.dir, 'dist')
    const prev = join(t.dir, 'prev')
    for (const [root, files] of [
      [dist, ['index.html', 'sw.js', 'manifest.webmanifest', 'logo.svg', 'assets/index-new.js']],
      [prev, ['index.html', 'sw.js', 'assets/index-old.js']],
    ] as const) {
      for (const f of files) {
        mkdirSync(dirname(join(root, f)), { recursive: true })
        writeFileSync(join(root, f), '')
      }
    }
    for (const key of [
      'index.html',
      'sw.js',
      'manifest.webmanifest',
      'logo.svg',
      'assets/index-new.js',
      'assets/index-old.js',
      'assets/index-older.js',
      'stale.txt',
    ])
      t.put(APP_BUCKET, key)
    return { ...t, dist, prev }
  }

  it('keeps every file of this build and the previous one; deletes only true stale keys, without a \\r', () => {
    const t = build()
    const r = t.run('publish-app.sh', ['prune', t.dist, APP_BUCKET, t.prev])
    expect(r.code, r.out).toBe(0)
    expect(t.removed().sort()).toEqual(['assets/index-older.js', 'stale.txt'])
    for (const key of [
      'index.html',
      'sw.js',
      'manifest.webmanifest',
      'logo.svg',
      'assets/index-new.js',
      'assets/index-old.js',
    ])
      expect(t.has(APP_BUCKET, key)).toBe(true)
    expect(r.out).not.toMatch(/Deleted [^\n]*\r/)
  })

  it('refuses a key holding a control character, still deletes the rest, and exits 1', () => {
    const t = build()
    t.extraKey(APP_BUCKET, 'assets/odd\u0007.js')
    const r = t.run('publish-app.sh', ['prune', t.dist, APP_BUCKET, t.prev])
    expect(r.code, r.out).toBe(1)
    expect(r.out).toContain('refusing to delete a key with a control character')
    expect(t.removed().sort()).toEqual(['assets/index-older.js', 'stale.txt'])
  })

  it("deletes nothing when the listing lacks this build's index.html", () => {
    const t = build()
    rmSync(join(t.dir, 'state', 's3', APP_BUCKET, 'index.html'))
    const r = t.run('publish-app.sh', ['prune', t.dist, APP_BUCKET, t.prev])
    expect(r.code, r.out).toBe(1)
    expect(r.out).toContain('nothing deleted')
    expect(t.removed()).toEqual([])
  })

  it('deletes nothing when the listing lacks any other file of this build', () => {
    const t = build()
    rmSync(join(t.dir, 'state', 's3', APP_BUCKET, 'sw.js'))
    const r = t.run('publish-app.sh', ['prune', t.dist, APP_BUCKET, t.prev])
    expect(r.code, r.out).toBe(1)
    expect(r.out).toContain('lacks sw.js')
    expect(t.removed()).toEqual([])
  })

  it('still prunes when the listing lacks only the Apple file (not published without APPLE_TEAM_ID), and keeps it', () => {
    const t = build()
    const aasa = '.well-known/apple-app-site-association'
    mkdirSync(join(t.dist, '.well-known'), { recursive: true })
    writeFileSync(join(t.dist, aasa), '{}')
    let r = t.run('publish-app.sh', ['prune', t.dist, APP_BUCKET, t.prev])
    expect(r.code, r.out).toBe(0)
    expect(t.removed().sort()).toEqual(['assets/index-older.js', 'stale.txt'])
    // Once published, it is this build's file and is kept.
    t.put(APP_BUCKET, aasa)
    r = t.run('publish-app.sh', ['prune', t.dist, APP_BUCKET, t.prev])
    expect(r.code, r.out).toBe(0)
    expect(t.removed()).not.toContain(aasa)
    expect(t.has(APP_BUCKET, aasa)).toBe(true)
  })

  it('deletes nothing when the listing fails', () => {
    const t = build()
    const r = t.run('publish-app.sh', ['prune', t.dist, APP_BUCKET, t.prev], { FAKE_LIST_FAIL: '1' })
    expect(r.code, r.out).not.toBe(0)
    expect(t.removed()).toEqual([])
  })

  it('deletes nothing when the previous build dir it was given does not exist', () => {
    const t = build()
    const r = t.run('publish-app.sh', ['prune', t.dist, APP_BUCKET, join(t.dir, 'no-such-dir')])
    expect(r.code, r.out).toBe(1)
    expect(r.out).toContain('does not exist')
    expect(t.removed()).toEqual([])
  })

  it('compares names exactly: keeps a "-" file of the build, deletes stale keys with dashes and spaces as listed', () => {
    const t = build()
    writeFileSync(join(t.dist, '-dash.js'), '')
    t.put(APP_BUCKET, '-dash.js')
    t.put(APP_BUCKET, '--version')
    t.extraKey(APP_BUCKET, ' spaced stale.js')
    const r = t.run('publish-app.sh', ['prune', t.dist, APP_BUCKET, t.prev])
    expect(r.code, r.out).toBe(0)
    expect(t.removed().sort()).toEqual([' spaced stale.js', '--version', 'assets/index-older.js', 'stale.txt'].sort())
    expect(t.has(APP_BUCKET, '-dash.js')).toBe(true)
  })
})

describe.runIf(canRun)('invalidate-app.sh', () => {
  // The fake is a bash script, which Git Bash never path-converts, so this proves the variable reaches the CLI's
  // environment (the real aws.exe reads it through MSYS), not the conversion itself; that was checked by hand with a
  // native exe echoing its argv: '/index.html' arrives unchanged only with MSYS_NO_PATHCONV=1.
  it('passes /index.html and / with MSYS path conversion off and waits on the id without its \\r', () => {
    const t = setup()
    const r = t.run('invalidate-app.sh', ['E1ABCDEF234567'])
    expect(r.code, r.out).toBe(0)
    expect(t.log()).toContain('create: MSYS_NO_PATHCONV=1 paths=/index.html /')
    expect(t.log()).toContain('wait: id=[I2J0ABCDEF1234]')
  })

  it.each([
    ['empty', ''],
    ['None', 'None'],
  ])('fails fast with a clear message on an %s invalidation id, without waiting', (_label, id) => {
    const t = setup()
    const r = t.run('invalidate-app.sh', ['E1ABCDEF234567'], { FAKE_INVALIDATION_ID: id })
    expect(r.code, r.out).toBe(1)
    expect(r.out).toContain('CloudFront returned no usable invalidation id')
    expect(t.log().some((l) => l.startsWith('aws cloudfront wait'))).toBe(false)
  })

  it('rejects a malformed distribution id', () => {
    const t = setup()
    const r = t.run('invalidate-app.sh', [''])
    expect(r.code).toBe(2)
    expect(t.log()).toEqual([])
  })
})

describe('deploy.yml', () => {
  const workflow = readFileSync(
    fileURLToPath(new URL('../../../.github/workflows/deploy.yml', import.meta.url)),
    'utf8',
  )

  it('invalidates CloudFront through invalidate-app.sh (path conversion off, empty-id guard)', () => {
    expect(workflow).toContain('bash scripts/deploy/invalidate-app.sh "$CLOUDFRONT_DISTRIBUTION_ID"')
    expect(workflow).not.toContain('aws cloudfront create-invalidation')
  })

  it("doesn't let a refusing prune skip the smoke test and the verified mark", () => {
    expect(workflow).toMatch(/id: app_prune\n\s*continue-on-error: true/)
    expect(workflow).toMatch(/id: release_prune\n\s*continue-on-error: true/)
    expect(workflow.indexOf('id: release_prune')).toBeLessThan(workflow.indexOf('- name: Mark the release verified'))
  })

  it('keeps the previous build unless its archive is really gone (a 404), never on another error', () => {
    expect(workflow).not.toMatch(/head-object[^\n]*>\/dev\/null 2>&1; then/)
    expect(workflow).toMatch(/elif grep -qE '404\|Not Found' <<<"\$err"; then/)
  })
})
