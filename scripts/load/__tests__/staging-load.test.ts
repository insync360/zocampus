// Prompt 37: staging-load.sh only ever prints its plan without --confirm and LOAD_TEST_CONFIRM=staging, refuses CI
// and the variables that would move its target, and refuses a database host that is not staging's before it opens a
// tunnel. Run against a fake `aws` first on PATH that records every call.
import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, describe, expect, it } from 'vitest'

const LOAD_DIR = fileURLToPath(new URL('..', import.meta.url))
const GIT_BASH = 'C:/Program Files/Git/bin/bash.exe'
const BASH = process.platform === 'win32' ? GIT_BASH : 'bash'
const canRun = process.platform !== 'win32' || existsSync(GIT_BASH)
const PREPEND_FAKES =
  'if command -v cygpath >/dev/null; then fakes="$(cygpath -u "$FAKE_BIN")"; else fakes="$FAKE_BIN"; fi; ' +
  'PATH="$fakes:$PATH" exec bash "$0" "$@"'

const FAKE_AWS = `#!/usr/bin/env bash
echo "aws $*" >>"$FAKE_LOG"
case "$1 $2" in
  "ssm get-parameters") printf '/x/app/DB_HOST\\t%s\\n/x/app/DB_NAME\\tschool_os\\n/x/app/DB_PORT\\t5432\\n' "$FAKE_DB_HOST" ;;
  *) echo "fake aws: unexpected: $*" >&2; exit 1 ;;
esac
`

const dirs: string[] = []
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true })
})

function run(args: string[], env: Record<string, string> = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'staging-load-'))
  dirs.push(dir)
  const bin = join(dir, 'bin')
  mkdirSync(bin)
  writeFileSync(join(bin, 'aws'), FAKE_AWS)
  writeFileSync(join(bin, 'session-manager-plugin'), '#!/usr/bin/env bash\necho 1.2.0\n')
  for (const name of ['aws', 'session-manager-plugin']) chmodSync(join(bin, name), 0o755)
  writeFileSync(join(dir, 'log'), '')
  const result = spawnSync(BASH, ['-c', PREPEND_FAKES, join(LOAD_DIR, 'staging-load.sh'), ...args], {
    cwd: dir,
    encoding: 'utf8',
    timeout: 60_000,
    env: {
      ...process.env,
      FAKE_BIN: bin,
      FAKE_LOG: join(dir, 'log'),
      FAKE_DB_HOST: 'school-os-staging.abc.ap-south-1.rds.amazonaws.com',
      GITHUB_ACTIONS: '',
      LOAD_TEST_CONFIRM: '',
      ...env,
    },
  })
  const calls = readFileSync(join(dir, 'log'), 'utf8').trim().split('\n').filter(Boolean)
  return { status: result.status, stdout: result.stdout, stderr: result.stderr, calls }
}

describe.skipIf(!canRun)('staging-load.sh', { timeout: 60_000 }, () => {
  it('prints the plan by default and for every step without --confirm, touching nothing', () => {
    for (const args of [[], ['plan'], ['seed'], ['run'], ['cleanup'], ['status']]) {
      const result = run(args)
      expect(result.status, result.stderr).toBe(0)
      expect(result.stdout).toContain('PLAN ONLY')
      expect(result.stdout).toContain('https://loadtest-NN.staging.zocampus.in')
      expect(result.calls).toEqual([])
    }
  })

  it('refuses --confirm without LOAD_TEST_CONFIRM=staging', () => {
    for (const value of ['', 'yes', 'production']) {
      const result = run(['seed', '--confirm'], { LOAD_TEST_CONFIRM: value, MANIFEST_OUT: 'm.json' })
      expect(result.status).toBe(2)
      expect(result.stderr).toContain('LOAD_TEST_CONFIRM=staging')
      expect(result.calls).toEqual([])
    }
  })

  it('refuses CI, and every variable that would move its target', () => {
    expect(run(['seed', '--confirm'], { GITHUB_ACTIONS: 'true', LOAD_TEST_CONFIRM: 'staging' }).status).toBe(2)
    for (const name of ['ASG_NAME', 'DB_TUNNEL_DOCUMENT', 'PARAM_ROOT', 'BASE_URLS', 'BASE_DOMAIN']) {
      const result = run(['status', '--confirm'], { [name]: 'school-os-production', LOAD_TEST_CONFIRM: 'staging' })
      expect(result.status).toBe(2)
      expect(result.calls).toEqual([])
    }
  })

  it('refuses a database host that is not staging’s, before any tunnel opens', () => {
    const result = run(['status', '--confirm'], {
      LOAD_TEST_CONFIRM: 'staging',
      FAKE_DB_HOST: 'school-os-production.abc.ap-south-1.rds.amazonaws.com',
    })
    expect(result.status).toBe(2)
    expect(result.stderr).toContain("not staging's database")
    expect(result.calls.some((c) => c.startsWith('aws ssm start-session'))).toBe(false)
    expect(result.calls.every((c) => c.includes('/school-os/staging/'))).toBe(true)
  })

  it('needs MANIFEST_OUT to seed, and MANIFEST to run', () => {
    expect(run(['seed', '--confirm'], { LOAD_TEST_CONFIRM: 'staging' }).stderr).toContain('MANIFEST_OUT')
    expect(run(['run', '--confirm'], { LOAD_TEST_CONFIRM: 'staging' }).stderr).toContain('MANIFEST')
  })

  it('rejects a school count outside 1 to 20', () => {
    expect(run(['plan', '--schools', '21']).status).toBe(2)
    expect(run(['plan', '--schools', '0']).status).toBe(2)
  })
})
