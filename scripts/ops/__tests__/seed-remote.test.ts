// Runs seed-remote.sh as an operator would, against a fake `aws` and a fake `session-manager-plugin` first on PATH
// (the same fakes as migrate-remote.test.ts: `aws ssm start-session` opens a real local TCP port as the "tunnel"), with
// a release archive whose dist/seed.js is a fake that records what it was given. Checks: the environment guards
// (staging only; production only with --production-demo-school and never with sign-ins or --reset), that app_user and
// platform_app each sign in with a token minted for them, that DEMO_STAFF_PASSWORD is read from /ops/ and reaches node
// only through its environment (never printed, never on a command line, CRLF-free), that node gets no AWS credentials,
// and that the tunnel is closed afterwards.
import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import net from 'node:net'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, describe, expect, it } from 'vitest'

const OPS_DIR = fileURLToPath(new URL('..', import.meta.url))
const GIT_BASH = 'C:/Program Files/Git/bin/bash.exe'
const BASH = process.platform === 'win32' ? GIT_BASH : 'bash'
const canRun = process.platform !== 'win32' || existsSync(GIT_BASH)

const PREPEND_FAKES =
  'if command -v cygpath >/dev/null; then fakes="$(cygpath -u "$FAKE_BIN")"; else fakes="$FAKE_BIN"; fi; ' +
  'PATH="$fakes:$PATH" exec bash "$0" "$@"'

const SHA = 'e'.repeat(40)
const DB_HOST = 'school-os-staging.abc.ap-south-1.rds.amazonaws.com'
const DEMO_PASSWORD = 'Demo-staff-pw-0123456789'
const token = (user: string) => `${DB_HOST}:5432/?Action=connect&DBUser=${user}&X-Amz-Signature=fake`

const FAKE_AWS = `#!/usr/bin/env bash
# FAKE_CRLF: answer like the Windows AWS CLI (aws.exe under Git Bash), which ends every output line with CRLF.
if [[ -n "\${FAKE_CRLF:-}" ]]; then
  exec > >(while IFS= read -r line || [[ -n "$line" ]]; do printf '%s\\r\\n' "$line"; done)
fi
echo "aws $*" >>"$FAKE_LOG"
case "$1 $2" in
  "ssm get-parameters")
    printf '/x/app/DB_HOST\\t${DB_HOST}\\n/x/app/DB_NAME\\tschool_os\\n/x/app/DB_PORT\\t5432\\n'
    ;;
  "autoscaling describe-auto-scaling-groups") echo "\${FAKE_INSTANCE:-None}" ;;
  "ssm start-session")
    port=""
    for arg in "$@"; do case "$arg" in localPortNumber=*) port="\${arg#localPortNumber=}" ;; esac; done
    echo "Starting session with SessionId: ops-test-0abc123def"
    echo "Waiting for connections..."
    exec node -e 'require("net").createServer((s)=>s.end()).listen(+process.argv[1],"127.0.0.1")' "$port"
    ;;
  "ssm terminate-session") exit 0 ;;
  "rds generate-db-auth-token")
    user=""
    while [[ $# -gt 0 ]]; do if [[ "$1" == "--username" ]]; then user="$2"; fi; shift; done
    echo "${DB_HOST}:5432/?Action=connect&DBUser=$user&X-Amz-Signature=fake"
    ;;
  "ssm get-parameter")
    if [[ -n "\${FAKE_NO_DEMO_PASSWORD:-}" ]]; then
      echo "An error occurred (ParameterNotFound) when calling the GetParameter operation:" >&2
      exit 254
    fi
    echo '${DEMO_PASSWORD}'
    ;;
  *) echo "fake aws: unsupported: $*" >&2; exit 1 ;;
esac
`

// Records what seed.js got (never the password itself: only whether it matched), and that the tunnel is open.
function fakeSeed(outFile: string, exitCode: number) {
  return `
import { readFileSync, writeFileSync } from 'node:fs'
import net from 'node:net'
const e = process.env
const open = await new Promise((resolve) => {
  const c = net.connect(+e.DB_TUNNEL_PORT, e.DB_TUNNEL_HOST).once('connect', () => { c.destroy(); resolve(true) }).once('error', () => resolve(false))
})
const read = (file) => { try { return readFileSync(file, 'utf8') } catch { return undefined } }
const keys = ['NODE_ENV', 'APP_ENV', 'RELEASE_SHA', 'DB_HOST', 'DB_PORT', 'DB_NAME', 'DB_SSL_CA', 'DB_TUNNEL_HOST',
  'DB_TUNNEL_PORT', 'SEED_DB_AUTH', 'SEED_APP_DB_USER', 'SEED_PLATFORM_DB_USER', 'DATABASE_URL', 'PLATFORM_DATABASE_URL',
  'HOME']
writeFileSync(${JSON.stringify(outFile)}, JSON.stringify({
  ...Object.fromEntries(keys.map((k) => [k, e[k]])),
  argv: process.argv.slice(2),
  appToken: read(e.SEED_APP_DB_PASSWORD_FILE),
  platformToken: read(e.SEED_PLATFORM_DB_PASSWORD_FILE),
  demoPassword: e.DEMO_STAFF_PASSWORD === undefined ? 'none'
    : e.DEMO_STAFF_PASSWORD === ${JSON.stringify(DEMO_PASSWORD)} ? 'match' : 'other',
  awsVariables: Object.keys(e).filter((k) => k.toUpperCase().startsWith('AWS_')),
  actionsVariables: Object.keys(e).filter((k) => k.toUpperCase().startsWith('ACTIONS_')),
  allVariables: Object.keys(e),
  tunnelOpen: open,
}))
process.exit(${exitCode})
`
}

const dirs: string[] = []
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true })
})

function setup({ seedExit = 0 }: { seedExit?: number } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'seed-remote-'))
  dirs.push(dir)
  const bin = join(dir, 'bin')
  mkdirSync(bin)
  writeFileSync(join(bin, 'aws'), FAKE_AWS)
  writeFileSync(join(bin, 'session-manager-plugin'), '#!/usr/bin/env bash\necho 1.2.0\n')
  writeFileSync(join(bin, 'taskkill'), '#!/usr/bin/env bash\nexit 0\n')
  for (const name of ['aws', 'session-manager-plugin', 'taskkill']) chmodSync(join(bin, name), 0o755)
  const pkg = join(dir, 'pkg')
  mkdirSync(join(pkg, 'dist'), { recursive: true })
  mkdirSync(join(pkg, 'certs'))
  writeFileSync(join(pkg, 'package.json'), '{"type":"module"}\n')
  writeFileSync(join(pkg, 'dist', 'seed.js'), fakeSeed(join(dir, 'out.json'), seedExit))
  writeFileSync(join(pkg, 'dist', 'migrate.js'), '')
  writeFileSync(
    join(pkg, 'certs', 'rds-global-bundle.pem'),
    '-----BEGIN CERTIFICATE-----\nAAAA\n-----END CERTIFICATE-----\n',
  )
  writeFileSync(join(pkg, 'REVISION'), `${SHA}\n`)
  const tar = spawnSync(BASH, ['-c', `tar -czf server-${SHA}.tgz -C pkg .`], { cwd: dir, encoding: 'utf8' })
  expect(tar.status, tar.stderr).toBe(0)
  writeFileSync(join(dir, 'log'), '')
  return { dir, bin }
}

// A free port from the OS's ephemeral range for each run's tunnel, so this suite never races migrate-remote.test.ts
// (running in parallel) for the scripts' default ports from 15432.
function freePort(): string {
  const result = spawnSync(
    process.execPath,
    ['-e', 'const s=require("net").createServer().listen(0,"127.0.0.1",()=>{console.log(s.address().port);s.close()})'],
    { encoding: 'utf8' },
  )
  return result.stdout.trim()
}

function run(
  { dir, bin }: { dir: string; bin: string },
  args: string[],
  env: Record<string, string> = {},
  { cwd = dir, script = join(OPS_DIR, 'seed-remote.sh') }: { cwd?: string; script?: string } = {},
): { status: number | null; stdout: string; stderr: string; log: string; out?: Record<string, unknown> } {
  const result = spawnSync(BASH, ['-c', PREPEND_FAKES, script, ...args], {
    cwd,
    encoding: 'utf8',
    timeout: 60_000,
    env: {
      ...process.env,
      FAKE_BIN: bin,
      FAKE_LOG: join(dir, 'log'),
      FAKE_INSTANCE: 'i-0abc123',
      TUNNEL_WAIT_SECONDS: '20',
      LOCAL_PORT: freePort(),
      // The operator's AWS credentials (SSO) must not reach the release's code.
      AWS_ACCESS_KEY_ID: 'AKIDCALLER',
      AWS_SECRET_ACCESS_KEY: 'caller-secret',
      AWS_SESSION_TOKEN: 'caller-session',
      AWS_PROFILE: 'zocampus',
      ACTIONS_ID_TOKEN_REQUEST_TOKEN: 'oidc-request-token',
      // Nor a developer's local URLs, nor a local demo password.
      DATABASE_URL: 'postgres://app_user:app_user_dev@localhost:5432/school_os',
      PLATFORM_DATABASE_URL: 'postgres://platform_app:platform_app_dev@localhost:5432/school_os',
      DEMO_STAFF_PASSWORD: 'local-dev-password',
      // Nor the local demo platform owner: a real environment's first owner comes from create-platform-owner.sh.
      DEMO_PLATFORM_PASSWORD: 'demo-platform-local-only',
      DEMO_PLATFORM_TOTP_SECRET: 'JBSWY3DPEHPK3PXP',
      GITHUB_ACTIONS: '',
      ...env,
    },
  })
  const outFile = join(dir, 'out.json')
  return {
    status: result.status,
    stdout: result.stdout,
    stderr: result.stderr,
    log: readFileSync(join(dir, 'log'), 'utf8'),
    out: existsSync(outFile) ? JSON.parse(readFileSync(outFile, 'utf8')) : undefined,
  }
}

function portIsClosed(port: number) {
  return new Promise<boolean>((resolve) => {
    const c = net.connect(port, '127.0.0.1')
    c.once('connect', () => (c.destroy(), resolve(false))).once('error', () => resolve(true))
  })
}

const ARCHIVE = `server-${SHA}.tgz`

describe.skipIf(!canRun)('seed-remote.sh', () => {
  it('seeds staging as app_user and platform_app, each with its own minted token, with the demo sign-ins', async () => {
    const result = run(setup(), [ARCHIVE, 'staging'])
    expect(result.status, result.stderr).toBe(0)
    expect(result.stdout).toContain(`Seeding staging with release ${SHA}`)
    const out = result.out!
    expect(out).toMatchObject({
      NODE_ENV: 'production',
      APP_ENV: 'staging',
      RELEASE_SHA: SHA,
      DB_HOST,
      DB_PORT: '5432',
      DB_NAME: 'school_os',
      DB_TUNNEL_HOST: '127.0.0.1',
      SEED_DB_AUTH: 'password',
      SEED_APP_DB_USER: 'app_user',
      SEED_PLATFORM_DB_USER: 'platform_app',
      appToken: token('app_user'),
      platformToken: token('platform_app'),
      demoPassword: 'match',
      argv: ['--demo-school-only'],
      tunnelOpen: true,
    })
    expect(String(out.DB_SSL_CA)).toMatch(/certs[\\/]rds-global-bundle\.pem$/)
    for (const user of ['app_user', 'platform_app']) {
      expect(result.log).toContain(
        `aws rds generate-db-auth-token --region ap-south-1 --hostname ${DB_HOST} --port 5432 --username ${user}`,
      )
    }
    expect(result.log).not.toContain('--username migrator')
    // The password comes from /ops/ (decrypted with the operator's credentials); the DB settings from /app/.
    expect(result.log).toContain(
      'aws ssm get-parameter --region ap-south-1 --name /school-os/staging/ops/DEMO_STAFF_PASSWORD --with-decryption',
    )
    expect(result.log).toContain('--names /school-os/staging/app/DB_HOST')
    expect(result.log).toMatch(/--document-name school-os-staging-db-tunnel --parameters localPortNumber=\d+/)
    expect(result.log).toContain('aws ssm terminate-session --region ap-south-1 --session-id ops-test-0abc123def')
    expect(await portIsClosed(Number(out.DB_TUNNEL_PORT))).toBe(true)
  }, 90_000)

  it('never prints the demo password, and passes it to node only in its environment', () => {
    const result = run(setup(), [ARCHIVE, 'staging'])
    expect(result.status, result.stderr).toBe(0)
    expect(result.stdout + result.stderr).not.toContain(DEMO_PASSWORD)
    expect(JSON.stringify(result.out!.argv)).not.toContain(DEMO_PASSWORD)
    expect(result.out!.demoPassword).toBe('match')
  }, 90_000)

  it('gives the release code no AWS credentials, local URLs or other variables (an allowlisted environment)', () => {
    const out = run(setup(), [ARCHIVE, 'staging']).out!
    expect(out.awsVariables).toEqual([])
    expect(out.actionsVariables).toEqual([])
    expect(out.DATABASE_URL).toBeUndefined()
    expect(out.PLATFORM_DATABASE_URL).toBeUndefined()
    expect(String(out.HOME)).toMatch(/home$/)
    const allowed = new Set([
      'PATH',
      'HOME',
      'NODE_ENV',
      'APP_ENV',
      'RELEASE_SHA',
      'DB_HOST',
      'DB_PORT',
      'DB_NAME',
      'DB_SSL_CA',
      'DB_TUNNEL_HOST',
      'DB_TUNNEL_PORT',
      'SEED_DB_AUTH',
      'SEED_APP_DB_USER',
      'SEED_APP_DB_PASSWORD_FILE',
      'SEED_PLATFORM_DB_USER',
      'SEED_PLATFORM_DB_PASSWORD_FILE',
      'DEMO_STAFF_PASSWORD',
      'SYSTEMROOT',
      'SystemRoot',
      'WINDIR',
      'TEMP',
      'TMP',
      'TMPDIR',
      'LANG',
    ])
    const unexpected = (out.allVariables as string[]).filter((k) => !allowed.has(k) && !k.startsWith('='))
    expect(unexpected.filter((k) => /AWS|SECRET|TOKEN|KEY|PASS|DATABASE_URL/i.test(k))).toEqual([])
    expect((out.allVariables as string[]).filter((k) => k.startsWith('DEMO_PLATFORM'))).toEqual([])
  }, 90_000)

  it('copes with CRLF output from the Windows AWS CLI: the password and tokens arrive clean', () => {
    const result = run(setup(), [ARCHIVE, 'staging'], { FAKE_CRLF: '1' })
    expect(result.status, result.stderr).toBe(0)
    expect(result.out).toMatchObject({
      DB_HOST,
      DB_NAME: 'school_os',
      appToken: token('app_user'),
      platformToken: token('platform_app'),
      demoPassword: 'match',
    })
    expect(JSON.stringify(result.out)).not.toContain('\\r')
    expect(result.log).toMatch(/terminate-session --region ap-south-1 --session-id ops-test-0abc123def$/m)
    expect(result.stdout + result.stderr).not.toContain(DEMO_PASSWORD)
  }, 90_000)

  it('is safe to run again (the seed upserts): a second run does the same', () => {
    const ctx = setup()
    const first = run(ctx, [ARCHIVE, 'staging'])
    const second = run(ctx, [ARCHIVE, 'staging'])
    expect(first.status, first.stderr).toBe(0)
    expect(second.status, second.stderr).toBe(0)
    expect(second.out).toMatchObject({ argv: ['--demo-school-only'], demoPassword: 'match' })
  }, 120_000)

  it('passes --reset through on staging', () => {
    const result = run(setup(), [ARCHIVE, 'staging', '--reset'])
    expect(result.status, result.stderr).toBe(0)
    expect(result.out!.argv).toEqual(['--demo-school-only', '--reset'])
  }, 90_000)

  it('refuses production without --production-demo-school, before calling AWS', () => {
    const result = run(setup(), [ARCHIVE, 'production'])
    expect(result.status).toBe(2)
    expect(result.stderr).toContain('--production-demo-school')
    expect(result.log).toBe('')
    expect(result.out).toBeUndefined()
  }, 90_000)

  it('refuses any other environment, even with the flag', () => {
    for (const args of [
      [ARCHIVE, 'dev'],
      [ARCHIVE, 'dev', '--production-demo-school'],
      [ARCHIVE, 'staging', '--production-demo-school'],
    ]) {
      const result = run(setup(), args)
      expect(result.status, args.join(' ')).toBe(2)
      expect(result.log).toBe('')
    }
  }, 90_000)

  it('with --production-demo-school, loads the demo school in production without any sign-ins', () => {
    const result = run(setup(), [ARCHIVE, 'production', '--production-demo-school'])
    expect(result.status, result.stderr).toBe(0)
    expect(result.out).toMatchObject({
      APP_ENV: 'production',
      argv: ['--demo-school-only'],
      demoPassword: 'none',
      appToken: token('app_user'),
      platformToken: token('platform_app'),
      awsVariables: [],
    })
    // /ops/ is never read for production, and the operator's own DEMO_STAFF_PASSWORD never reaches node.
    expect(result.log).not.toContain('DEMO_STAFF_PASSWORD')
    expect(result.log).toContain('--names /school-os/production/app/DB_HOST')
  }, 90_000)

  it('refuses --reset outside staging', () => {
    const result = run(setup(), [ARCHIVE, 'production', '--production-demo-school', '--reset'])
    expect(result.status).toBe(2)
    expect(result.stderr).toContain('--reset')
    expect(result.log).toBe('')
  }, 90_000)

  it('refuses overrides that could point a staging run at another environment', () => {
    for (const env of <Record<string, string>[]>[
      { PARAM_ROOT: '/school-os/production' },
      { ASG_NAME: 'school-os-production-app' },
      { DB_TUNNEL_DOCUMENT: 'school-os-production-db-tunnel' },
    ]) {
      const result = run(setup(), [ARCHIVE, 'staging', '--reset'], env)
      expect(result.status, JSON.stringify(env)).toBe(2)
      expect(result.log).toBe('')
      expect(result.out).toBeUndefined()
    }
  }, 90_000)

  it('works when invoked by a relative, forward-slash path (as an operator types it)', () => {
    const ctx = setup()
    const repoRoot = join(OPS_DIR, '..', '..')
    const result = run(
      ctx,
      // Relative too: GNU tar reads "C:/..." as a remote host.
      [relative(repoRoot, join(ctx.dir, ARCHIVE)).replace(/\\/g, '/'), 'staging'],
      {},
      {
        cwd: repoRoot,
        script: 'scripts/ops/seed-remote.sh',
      },
    )
    expect(result.status, result.stderr).toBe(0)
    expect(result.out).toMatchObject({ demoPassword: 'match' })
  }, 90_000)

  it('refuses to run in GitHub Actions (the deploy role cannot and must not seed)', () => {
    const result = run(setup(), [ARCHIVE, 'staging'], { GITHUB_ACTIONS: 'true' })
    expect(result.status).toBe(2)
    expect(result.log).toBe('')
  }, 90_000)

  it('stops before seeding when staging has no demo password in /ops/', async () => {
    const result = run(setup(), [ARCHIVE, 'staging'], { FAKE_NO_DEMO_PASSWORD: '1' })
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('/school-os/staging/ops/DEMO_STAFF_PASSWORD')
    expect(result.out).toBeUndefined()
  }, 90_000)

  it('fails when seed.js fails, and still closes the tunnel', async () => {
    const result = run(setup({ seedExit: 1 }), [ARCHIVE, 'staging'])
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('seed.js failed (exit 1)')
    expect(await portIsClosed(Number(result.out!.DB_TUNNEL_PORT))).toBe(true)
  }, 90_000)

  it('stops with exit 3 when no app server is running (staging at night)', () => {
    const result = run(setup(), [ARCHIVE, 'staging'], { FAKE_INSTANCE: 'None' })
    expect(result.status).toBe(3)
    expect(result.log).not.toContain('start-session')
    expect(result.out).toBeUndefined()
  }, 90_000)

  it('rejects bad usage', () => {
    const ctx = setup()
    expect(run(ctx, []).status).toBe(2)
    expect(run(ctx, [ARCHIVE]).status).toBe(2)
    expect(run(ctx, [ARCHIVE, 'staging', '--bogus']).status).toBe(2)
    expect(run(ctx, ['missing.tgz', 'staging']).status).toBe(2)
  }, 90_000)
})
