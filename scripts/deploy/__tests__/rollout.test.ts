// Runs the rollout scripts (instance-refresh.sh, recover-rollout.sh, smoke.sh) as the deploy workflow does, against a
// fake `aws` and a fake `curl` put first on PATH. The fake S3 is a directory; every aws call is appended to a log, so
// the tests can check the ORDER of operations: server/current must be reverted before a refresh is cancelled, and a
// production rollback refresh starts only after that.
import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it, vi } from 'vitest'

const DEPLOY_DIR = fileURLToPath(new URL('..', import.meta.url))
const GIT_BASH = 'C:/Program Files/Git/bin/bash.exe'
// On Windows, plain "bash" may resolve to WSL; use Git Bash, which the scripts are written for (as on CI's Linux).
const BASH = process.platform === 'win32' ? GIT_BASH : 'bash'
const canRun = process.platform !== 'win32' || existsSync(GIT_BASH)

// Every test runs a script to completion with spawnSync, so its time is the cost of the 10-40 processes the script
// and the fakes start (polling is off: REFRESH_POLL_SECONDS=0, and the timeout cases use a deadline of 0). There is no
// waiting on a clock, but that cost is not bounded by anything Vitest controls: Git Bash on Windows spends ~30 ms per
// process when idle and several times that while other suites load the machine, which pushed single tests past
// Vitest's default 5 s. spawnSync blocks the event loop, so Vitest's timer can't stop a script anyway; the bound that
// works is spawnSync's own timeout, which kills a hung script. The tests get that same budget.
const SCRIPT_TIMEOUT_MS = 30_000
vi.setConfig({ testTimeout: 2 * SCRIPT_TIMEOUT_MS }) // a test runs at most two scripts

const PREPEND_FAKES =
  'if command -v cygpath >/dev/null; then fakes="$(cygpath -u "$FAKE_BIN")"; else fakes="$FAKE_BIN"; fi; ' +
  'PATH="$fakes:$PATH" exec bash "$0" "$@"'

const BUCKET = 'school-os-test-deploy'
const ASG = 'school-os-test-app'
const OLD = 'a'.repeat(40)
const NEW = 'b'.repeat(40)

const FAKE_AWS = `#!/usr/bin/env bash
# Minimal fake of the AWS CLI calls the deploy scripts make.
echo "aws $*" >>"$FAKE_LOG"
state="$FAKE_STATE"
case "$1 $2" in
  "s3 cp")
    src="$3"; dst="$4"
    if [[ "$src" == "-" ]]; then
      key="\${dst#s3://}"
      if [[ -n "$FAKE_FAIL_PUT_CURRENT" && "$key" == */server/current ]]; then
        echo "An error occurred (AccessDenied) when calling the PutObject operation: Access Denied" >&2; exit 1
      fi
      mkdir -p "$state/s3/$(dirname "$key")"; cat >"$state/s3/$key"
    elif [[ "$src" == s3://* ]]; then
      key="\${src#s3://}"
      if [[ ! -f "$state/s3/$key" ]]; then
        echo "An error occurred (404) when calling the HeadObject operation: Not Found" >&2; exit 1
      fi
      if [[ "$dst" == "-" ]]; then cat "$state/s3/$key"; else cp "$state/s3/$key" "$dst"; fi
    else
      key="\${dst#s3://}"; mkdir -p "$state/s3/$(dirname "$key")"; cp "$src" "$state/s3/$key"
    fi
    ;;
  "autoscaling describe-auto-scaling-groups") cat "$state/desired" ;;
  "autoscaling describe-instance-refreshes")
    status="$(cat "$state/refresh_status" 2>/dev/null || echo None)"
    if [[ "$*" == *--instance-refresh-ids* ]]; then printf '%s\\t50\\tfake reason\\n' "$status"; else echo "$status"; fi
    ;;
  "autoscaling start-instance-refresh")
    n=$(( $(cat "$state/starts" 2>/dev/null || echo 0) + 1 )); echo "$n" >"$state/starts"
    echo "\${FAKE_START_STATUS:-InProgress}" >"$state/refresh_status"
    echo "refresh-$n"
    ;;
  "autoscaling cancel-instance-refresh") echo Cancelled >"$state/refresh_status" ;;
  *) echo "fake aws: unsupported: $*" >&2; exit 1 ;;
esac
`

const FAKE_CURL = `#!/usr/bin/env bash
url="\${*: -1}"
case "$url" in
  */api/health) [[ -n "$FAKE_HEALTH" ]] || exit 22; echo "$FAKE_HEALTH" ;;
  *) echo '<!doctype html><div id="root"></div>' ;;
esac
`

// Stores server-<sha>.tgz in the fake deploy bucket, with or without the RDS CA bundle.
function storeRelease(state: string, sha: string, withCerts: boolean) {
  const pkg = join(state, `pkg-${sha.slice(0, 4)}`)
  mkdirSync(join(pkg, 'dist'), { recursive: true })
  writeFileSync(join(pkg, 'dist', 'index.js'), '')
  if (withCerts) {
    mkdirSync(join(pkg, 'certs'))
    writeFileSync(join(pkg, 'certs', 'rds-global-bundle.pem'), '-----BEGIN CERTIFICATE-----\n')
  }
  const r = spawnSync(BASH, ['-c', `tar -czf s3/${BUCKET}/server/server-${sha}.tgz -C pkg-${sha.slice(0, 4)} .`], {
    cwd: state,
    encoding: 'utf8',
  })
  expect(r.status, r.stderr).toBe(0)
}

function setup(
  opts: { current?: string; desired?: string; refreshStatus?: string; archives?: Record<string, boolean> } = {},
) {
  const dir = mkdtempSync(join(tmpdir(), 'rollout-'))
  const bin = join(dir, 'bin')
  const state = join(dir, 'state')
  mkdirSync(bin)
  mkdirSync(join(state, 's3', BUCKET, 'server'), { recursive: true })
  for (const [name, body] of [
    ['aws', FAKE_AWS],
    ['curl', FAKE_CURL],
  ] as const) {
    writeFileSync(join(bin, name), body.replace(/\r\n/g, '\n'))
    chmodSync(join(bin, name), 0o755)
  }
  writeFileSync(join(state, 'desired'), `${opts.desired ?? '2'}\n`)
  if (opts.current) writeFileSync(join(state, 's3', BUCKET, 'server', 'current'), `${opts.current}\n`)
  if (opts.refreshStatus) writeFileSync(join(state, 'refresh_status'), `${opts.refreshStatus}\n`)
  writeFileSync(join(dir, 'log'), '')
  // Release archives in the fake bucket: by default OLD is a build that signs in with IAM (a valid revert target).
  for (const [sha, withCerts] of Object.entries(opts.archives ?? { [OLD]: true })) storeRelease(state, sha, withCerts)

  const run = (script: string, args: string[], env: Record<string, string> = {}) => {
    // The fakes go first on PATH from inside bash: Git for Windows' bash.exe launcher prepends its own bin
    // directories (which hold a real curl) to whatever PATH it is given.
    const result = spawnSync(BASH, ['-c', PREPEND_FAKES, join(DEPLOY_DIR, script), ...args], {
      encoding: 'utf8',
      timeout: SCRIPT_TIMEOUT_MS,
      env: {
        ...process.env,
        FAKE_BIN: bin,
        FAKE_LOG: join(dir, 'log'),
        FAKE_STATE: state,
        REFRESH_POLL_SECONDS: '0',
        SMOKE_DELAY_SECONDS: '0',
        GITHUB_OUTPUT: '',
        ...env,
      },
    })
    return { code: result.status, out: `${result.stdout}${result.stderr}` }
  }
  const log = () => readFileSync(join(dir, 'log'), 'utf8').split('\n').filter(Boolean)
  const current = () => readFileSync(join(state, 's3', BUCKET, 'server', 'current'), 'utf8').trim()
  const object = (key: string) => {
    const path = join(state, 's3', BUCKET, ...key.split('/'))
    return existsSync(path) ? readFileSync(path, 'utf8') : null
  }
  const starts = () => (existsSync(join(state, 'starts')) ? Number(readFileSync(join(state, 'starts'), 'utf8')) : 0)
  return { run, log, current, starts, object, state }
}

const isPointerWrite = (line: string) =>
  line === `aws s3 cp - s3://${BUCKET}/server/current --content-type text/plain --no-progress`
const indexOf = (lines: string[], pred: (l: string) => boolean) => lines.findIndex(pred)

describe.runIf(canRun)('instance-refresh.sh failure handling', () => {
  it('reverts server/current BEFORE cancelling a refresh that times out', () => {
    const t = setup({ current: NEW })
    const r = t.run('instance-refresh.sh', [ASG, '100', '200'], {
      REFRESH_TIMEOUT_SECONDS: '0',
      REVERT_BUCKET: BUCKET,
      REVERT_TO_SHA: OLD,
      FAKE_START_STATUS: 'InProgress',
    })
    expect(r.code, r.out).toBe(1)
    expect(r.out).toContain('did not finish in time')
    expect(t.current()).toBe(OLD)
    const lines = t.log()
    const revert = indexOf(lines, isPointerWrite)
    const cancel = indexOf(lines, (l) => l.startsWith('aws autoscaling cancel-instance-refresh'))
    expect(revert).toBeGreaterThan(-1)
    expect(cancel).toBeGreaterThan(revert)
  })

  it('reverts server/current when the refresh ends as Failed', () => {
    const t = setup({ current: NEW })
    const r = t.run('instance-refresh.sh', [ASG, '100', '200'], {
      REVERT_BUCKET: BUCKET,
      REVERT_TO_SHA: OLD,
      FAKE_START_STATUS: 'Failed',
    })
    expect(r.code, r.out).toBe(1)
    expect(t.current()).toBe(OLD)
  })

  it('leaves server/current alone when no revert target is given (rollbacks)', () => {
    const t = setup({ current: NEW })
    const r = t.run('instance-refresh.sh', [ASG, '100', '200'], { FAKE_START_STATUS: 'Failed' })
    expect(r.code, r.out).toBe(1)
    expect(t.current()).toBe(NEW)
  })

  it('passes MaxHealthyPercentage and succeeds', () => {
    const t = setup({ current: NEW })
    const r = t.run('instance-refresh.sh', [ASG, '100', '200'], { FAKE_START_STATUS: 'Successful' })
    expect(r.code, r.out).toBe(0)
    expect(t.log().some((l) => l.includes('"MinHealthyPercentage":100,"MaxHealthyPercentage":200'))).toBe(true)
  })

  it('still cancels a timed-out refresh when the pointer revert fails, and exits non-zero', () => {
    const t = setup({ current: NEW })
    const r = t.run('instance-refresh.sh', [ASG, '100', '200'], {
      REFRESH_TIMEOUT_SECONDS: '0',
      REVERT_BUCKET: BUCKET,
      REVERT_TO_SHA: OLD,
      FAKE_START_STATUS: 'InProgress',
      FAKE_FAIL_PUT_CURRENT: '1',
    })
    expect(r.code, r.out).toBe(1)
    expect(r.out).toContain('did not finish in time')
    expect(t.current()).toBe(NEW)
    expect(t.log().some((l) => l.startsWith('aws autoscaling cancel-instance-refresh'))).toBe(true)
    expect(r.out).toContain('NOT reverted')
  })

  it('rejects 50/200 (AWS allows at most 100 points between min and max)', () => {
    const t = setup()
    expect(t.run('instance-refresh.sh', [ASG, '50', '200']).code).toBe(2)
    expect(t.log()).toEqual([])
  })
})

describe.runIf(canRun)('recover-rollout.sh (job failed or cancelled mid-rollout)', () => {
  it('production: reverts the pointer, then cancels, then starts a rollback refresh', () => {
    const t = setup({ current: NEW, refreshStatus: 'InProgress' })
    const r = t.run('recover-rollout.sh', [ASG, BUCKET, OLD, '100', '200', 'true'], { FAKE_START_STATUS: 'Successful' })
    expect(r.code, r.out).toBe(0)
    expect(t.current()).toBe(OLD)
    const lines = t.log()
    const revert = indexOf(lines, isPointerWrite)
    const cancel = indexOf(lines, (l) => l.startsWith('aws autoscaling cancel-instance-refresh'))
    const start = indexOf(lines, (l) => l.startsWith('aws autoscaling start-instance-refresh'))
    expect(revert).toBeGreaterThan(-1)
    expect(cancel).toBeGreaterThan(revert)
    expect(start).toBeGreaterThan(cancel)
    expect(t.starts()).toBe(1)
  })

  it('staging: reverts the pointer and cancels, but starts no refresh', () => {
    const t = setup({ current: NEW, refreshStatus: 'InProgress' })
    const r = t.run('recover-rollout.sh', [ASG, BUCKET, OLD, '100', '200', 'false'])
    expect(r.code, r.out).toBe(0)
    expect(t.current()).toBe(OLD)
    expect(t.starts()).toBe(0)
    expect(r.out).toContain('server/current is back on')
  })

  it('fails when the automatic rollback refresh fails', () => {
    const t = setup({ current: NEW, refreshStatus: 'Failed' })
    const r = t.run('recover-rollout.sh', [ASG, BUCKET, OLD, '100', '200', 'true'], { FAKE_START_STATUS: 'Failed' })
    expect(r.code).toBe(1)
    expect(t.current()).toBe(OLD)
  })
})

describe.runIf(canRun)('recover-rollout.sh edge cases', () => {
  it('first deploy (no previous release): cancels the running refresh and leaves the pointer alone', () => {
    const t = setup({ current: NEW, refreshStatus: 'InProgress' })
    const r = t.run('recover-rollout.sh', [ASG, BUCKET, '', '100', '200', 'true'])
    expect(r.code, r.out).toBe(0)
    expect(t.current()).toBe(NEW)
    expect(t.log().some((l) => l.startsWith('aws autoscaling cancel-instance-refresh'))).toBe(true)
    expect(t.log().some(isPointerWrite)).toBe(false)
    expect(t.starts()).toBe(0)
  })

  it('is a no-op on the pointer when it already points at the previous release (record failed half-way)', () => {
    const t = setup({ current: OLD, refreshStatus: 'Successful' })
    const r = t.run('recover-rollout.sh', [ASG, BUCKET, OLD, '100', '200', 'false'])
    expect(r.code, r.out).toBe(0)
    expect(t.log().some(isPointerWrite)).toBe(false)
    expect(t.log().some((l) => l.startsWith('aws autoscaling cancel-instance-refresh'))).toBe(false)
  })

  it('when the revert fails: still cancels, skips the rollback refresh, exits non-zero', () => {
    const t = setup({ current: NEW, refreshStatus: 'InProgress' })
    const r = t.run('recover-rollout.sh', [ASG, BUCKET, OLD, '100', '200', 'true'], { FAKE_FAIL_PUT_CURRENT: '1' })
    expect(r.code).toBe(1)
    expect(t.current()).toBe(NEW)
    expect(t.log().some((l) => l.startsWith('aws autoscaling cancel-instance-refresh'))).toBe(true)
    expect(t.starts()).toBe(0)
  })
})

describe.runIf(canRun)('release.sh verify checksums', () => {
  const SERVER_SUM = '1'.repeat(64)
  const APP_SUM = '2'.repeat(64)

  it('writes server/verified.sha256 before server/verified', () => {
    const t = setup()
    const r = t.run('release.sh', ['verify', BUCKET, NEW, SERVER_SUM, APP_SUM])
    expect(r.code, r.out).toBe(0)
    expect(t.object('server/verified.sha256')).toBe(`${NEW} ${SERVER_SUM} ${APP_SUM}\n`)
    expect(t.object('server/verified')).toBe(`${NEW}\n`)
    const lines = t.log()
    expect(indexOf(lines, (l) => l.includes('server/verified.sha256'))).toBeLessThan(
      indexOf(lines, (l) => l.includes(`s3://${BUCKET}/server/verified `)),
    )
    expect(t.run('release.sh', ['verified-sums', BUCKET]).out.trim()).toBe(`${NEW} ${SERVER_SUM} ${APP_SUM}`)
  })

  it('rejects malformed checksums', () => {
    const t = setup()
    expect(t.run('release.sh', ['verify', BUCKET, NEW, 'abc', APP_SUM]).code).toBe(2)
    expect(t.object('server/verified')).toBeNull()
  })
})

describe.runIf(canRun)('smoke.sh release check', () => {
  it('passes when /api/health reports the deployed sha', () => {
    const t = setup()
    const r = t.run('smoke.sh', ['d123.cloudfront.net', 'true', NEW], {
      FAKE_HEALTH: `{"status":"ok","release":"${NEW}"}`,
    })
    expect(r.code, r.out).toBe(0)
  })

  it('fails on the placeholder', () => {
    const t = setup()
    const r = t.run('smoke.sh', ['d123.cloudfront.net', 'true', NEW], {
      FAKE_HEALTH: '{"status":"ok","release":"placeholder"}',
      SMOKE_ATTEMPTS: '2',
    })
    expect(r.code).toBe(1)
    expect(r.out).toContain("release is 'placeholder'")
  })

  it('fails when the old build still answers', () => {
    const t = setup()
    const r = t.run('smoke.sh', ['d123.cloudfront.net', 'true', NEW], {
      FAKE_HEALTH: `{"release": "${OLD}"}`,
      SMOKE_ATTEMPTS: '2',
    })
    expect(r.code).toBe(1)
  })

  it('fails when /api/health has no release field', () => {
    const t = setup()
    const r = t.run('smoke.sh', ['d123.cloudfront.net', 'true', NEW], {
      FAKE_HEALTH: '{"status":"ok"}',
      SMOKE_ATTEMPTS: '1',
    })
    expect(r.code).toBe(1)
  })
})

describe.runIf(canRun)('release.sh compatible (no rollback to a build from before IAM sign-in)', () => {
  it('accepts a release that ships the RDS CA bundle', () => {
    const t = setup({ archives: { [NEW]: true } })
    const r = t.run('release.sh', ['compatible', BUCKET, NEW])
    expect(r.code, r.out).toBe(0)
    expect(r.out).toContain('signs in to the database with IAM tokens')
  })

  it('refuses a release from before IAM sign-in (no certs/ in its archive)', () => {
    const t = setup({ archives: { [OLD]: false } })
    const r = t.run('release.sh', ['compatible', BUCKET, OLD])
    expect(r.code).toBe(1)
    expect(r.out).toContain(`release ${OLD} predates RDS IAM sign-in`)
  })

  it('fails when the archive is missing, and on a malformed sha', () => {
    const t = setup({ archives: {} })
    expect(t.run('release.sh', ['compatible', BUCKET, NEW]).code).toBe(1)
    expect(t.run('release.sh', ['compatible', BUCKET, 'nope']).code).toBe(2)
  })
})

describe.runIf(canRun)('recover-rollout.sh never reverts to a build from before IAM sign-in', () => {
  it('skips the revert and the rollback refresh, cancels the running refresh, and fails', () => {
    const t = setup({ current: NEW, refreshStatus: 'InProgress', archives: { [OLD]: false } })
    const r = t.run('recover-rollout.sh', [ASG, BUCKET, OLD, '100', '200', 'true'])
    expect(r.code).toBe(1)
    expect(r.out).toContain(`Not reverting to ${OLD}`)
    expect(t.current()).toBe(NEW)
    expect(t.log().some(isPointerWrite)).toBe(false)
    expect(t.log().some((l) => l.startsWith('aws autoscaling cancel-instance-refresh'))).toBe(true)
    expect(t.starts()).toBe(0)
  })
})

describe('deploy.yml', () => {
  const workflow = readFileSync(
    fileURLToPath(new URL('../../../.github/workflows/deploy.yml', import.meta.url)),
    'utf8',
  )

  it('checks a rollback target with release.sh compatible, right after release.sh check', () => {
    expect(workflow).toMatch(
      /release\.sh check "\$DEPLOY_BUCKET" "\$SHA"\n\s*# [^\n]*\n\s*bash scripts\/deploy\/release\.sh compatible "\$DEPLOY_BUCKET" "\$SHA"/,
    )
  })

  it('runs the migrate step as a separate unprivileged user', () => {
    expect(workflow).toContain('MIGRATE_RUN_AS: school-os-migrate')
    expect(workflow).toMatch(/useradd --system[^\n]*"\$MIGRATE_RUN_AS"/)
  })
})
