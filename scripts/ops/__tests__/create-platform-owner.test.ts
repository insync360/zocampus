// Runs create-platform-owner.sh as an operator would, against a fake `aws` and a fake `session-manager-plugin` first
// on PATH (as seed-remote.test.ts does: `aws ssm start-session` opens a real local TCP port as the "tunnel"), with a
// release archive whose dist/platform-owner.js is a fake that records what it was given and prints a link. Checks: the
// environment guards (staging or production only, never in GitHub Actions, no overrides), that only platform_app gets
// a minted token, that APP_BASE_URL comes from the environment's /app/ parameters, that stdout carries the link and
// nothing else, that node gets an allowlisted environment (no AWS credentials, no local URLs, no demo passwords), that
// a refusal (exit 2) passes through, and that the tunnel is closed afterwards.
import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import net from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, describe, expect, it } from 'vitest'

const OPS_DIR = fileURLToPath(new URL('..', import.meta.url))
const GIT_BASH = 'C:/Program Files/Git/bin/bash.exe'
const BASH = process.platform === 'win32' ? GIT_BASH : 'bash'
const canRun = process.platform !== 'win32' || existsSync(GIT_BASH)

const PREPEND_FAKES =
  'if command -v cygpath >/dev/null; then fakes="$(cygpath -u "$FAKE_BIN")"; else fakes="$FAKE_BIN"; fi; ' +
  'PATH="$fakes:$PATH" exec bash "$0" "$@"'

const SHA = 'f'.repeat(40)
const DB_HOST = 'school-os-staging.abc.ap-south-1.rds.amazonaws.com'
const APP_BASE_URL = 'https://d111abc.cloudfront.net'
const FAKE_TOKEN = 'T'.repeat(43)
const LINK = `${APP_BASE_URL}/platform/enrol#token=${FAKE_TOKEN}`

const FAKE_AWS = `#!/usr/bin/env bash
if [[ -n "\${FAKE_CRLF:-}" ]]; then
  exec > >(while IFS= read -r line || [[ -n "$line" ]]; do printf '%s\\r\\n' "$line"; done)
fi
echo "aws $*" >>"$FAKE_LOG"
case "$1 $2" in
  "ssm get-parameters")
    printf '/x/app/DB_HOST\\t${DB_HOST}\\n/x/app/DB_NAME\\tschool_os\\n/x/app/DB_PORT\\t5432\\n'
    ;;
  "ssm get-parameter") echo "\${FAKE_APP_BASE_URL-${APP_BASE_URL}}" ;;
  "autoscaling describe-auto-scaling-groups") echo "\${FAKE_INSTANCE:-None}" ;;
  "ssm start-session")
    port=""
    for arg in "$@"; do case "$arg" in localPortNumber=*) port="\${arg#localPortNumber=}" ;; esac; done
    echo "Starting session with SessionId: ops-test-0owner"
    echo "Waiting for connections..."
    exec node -e 'require("net").createServer((s)=>s.end()).listen(+process.argv[1],"127.0.0.1")' "$port"
    ;;
  "ssm terminate-session") exit 0 ;;
  "rds generate-db-auth-token")
    user=""
    while [[ $# -gt 0 ]]; do if [[ "$1" == "--username" ]]; then user="$2"; fi; shift; done
    echo "${DB_HOST}:5432/?Action=connect&DBUser=$user&X-Amz-Signature=fake"
    ;;
  *) echo "fake aws: unsupported: $*" >&2; exit 1 ;;
esac
`

// Records what platform-owner.js got, prints the link to stdout and a log line to stderr, and exits as told.
function fakeOwner(outFile: string, exitCode: number) {
  return `
import { readFileSync, writeFileSync } from 'node:fs'
import net from 'node:net'
const e = process.env
const open = await new Promise((resolve) => {
  const c = net.connect(+e.DB_TUNNEL_PORT, e.DB_TUNNEL_HOST).once('connect', () => { c.destroy(); resolve(true) }).once('error', () => resolve(false))
})
const read = (file) => { try { return readFileSync(file, 'utf8') } catch { return undefined } }
writeFileSync(${JSON.stringify(outFile)}, JSON.stringify({
  NODE_ENV: e.NODE_ENV, APP_ENV: e.APP_ENV, APP_BASE_URL: e.APP_BASE_URL, OPS_DB_AUTH: e.OPS_DB_AUTH,
  OPS_PLATFORM_DB_USER: e.OPS_PLATFORM_DB_USER, DB_HOST: e.DB_HOST, DB_TUNNEL_PORT: e.DB_TUNNEL_PORT,
  platformToken: read(e.OPS_PLATFORM_DB_PASSWORD_FILE),
  argv: process.argv.slice(2),
  allVariables: Object.keys(e),
  tunnelOpen: open,
}))
if (${exitCode} === 0) process.stdout.write(${JSON.stringify(`${LINK}\n`)})
process.stderr.write('{"level":"info","msg":"enrolment link issued","recipient":"g***@zocampus.in"}\\n')
process.exit(${exitCode})
`
}

const dirs: string[] = []
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true })
})

function setup({ exit = 0 }: { exit?: number } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'owner-remote-'))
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
  writeFileSync(join(pkg, 'dist', 'platform-owner.js'), fakeOwner(join(dir, 'out.json'), exit))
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

function freePort(): string {
  const result = spawnSync(
    process.execPath,
    ['-e', 'const s=require("net").createServer().listen(0,"127.0.0.1",()=>{console.log(s.address().port);s.close()})'],
    { encoding: 'utf8' },
  )
  return result.stdout.trim()
}

function run({ dir, bin }: { dir: string; bin: string }, args: string[], env: Record<string, string> = {}) {
  const result = spawnSync(BASH, ['-c', PREPEND_FAKES, join(OPS_DIR, 'create-platform-owner.sh'), ...args], {
    cwd: dir,
    encoding: 'utf8',
    timeout: 60_000,
    env: {
      ...process.env,
      FAKE_BIN: bin,
      FAKE_LOG: join(dir, 'log'),
      FAKE_INSTANCE: 'i-0abc123',
      TUNNEL_WAIT_SECONDS: '20',
      LOCAL_PORT: freePort(),
      AWS_ACCESS_KEY_ID: 'AKIDCALLER',
      AWS_SECRET_ACCESS_KEY: 'caller-secret',
      AWS_SESSION_TOKEN: 'caller-session',
      AWS_PROFILE: 'zocampus',
      DATABASE_URL: 'postgres://app_user:app_user_dev@localhost:5432/school_os',
      PLATFORM_DATABASE_URL: 'postgres://platform_app:platform_app_dev@localhost:5432/school_os',
      // The local demo owner's settings must never reach a real environment's run.
      DEMO_PLATFORM_PASSWORD: 'demo-platform-local-only',
      DEMO_PLATFORM_TOTP_SECRET: 'JBSWY3DPEHPK3PXP',
      APP_BASE_URL: 'http://localhost:5195',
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
    out: existsSync(outFile) ? (JSON.parse(readFileSync(outFile, 'utf8')) as Record<string, unknown>) : undefined,
  }
}

function portIsClosed(port: number) {
  return new Promise<boolean>((resolve) => {
    const c = net.connect(port, '127.0.0.1')
    c.once('connect', () => (c.destroy(), resolve(false))).once('error', () => resolve(true))
  })
}

const ARCHIVE = `server-${SHA}.tgz`
const OWNER = ['--email', 'ganesh@zocampus.in']

describe.skipIf(!canRun)('create-platform-owner.sh', () => {
  it('runs platform-owner.js on staging as platform_app only, with APP_BASE_URL from /app/', async () => {
    const result = run(setup(), [ARCHIVE, 'staging', ...OWNER, '--name', 'Ganesh P'])
    expect(result.status, result.stderr).toBe(0)
    expect(result.out).toMatchObject({
      NODE_ENV: 'production',
      APP_ENV: 'staging',
      APP_BASE_URL,
      OPS_DB_AUTH: 'password',
      OPS_PLATFORM_DB_USER: 'platform_app',
      DB_HOST,
      platformToken: `${DB_HOST}:5432/?Action=connect&DBUser=platform_app&X-Amz-Signature=fake`,
      argv: ['--email', 'ganesh@zocampus.in', '--name', 'Ganesh P'],
      tunnelOpen: true,
    })
    expect(result.log).toContain('--username platform_app')
    expect(result.log).not.toContain('--username app_user')
    expect(result.log).not.toContain('--username migrator')
    expect(result.log).toContain('aws ssm get-parameter --region ap-south-1 --name /school-os/staging/app/APP_BASE_URL')
    expect(result.log).not.toContain('/ops/')
    expect(result.log).toContain('aws ssm terminate-session --region ap-south-1 --session-id ops-test-0owner')
    expect(await portIsClosed(Number(result.out!.DB_TUNNEL_PORT))).toBe(true)
  }, 90_000)

  it('prints the link, and only the link, on stdout; progress and the log go to stderr', () => {
    const result = run(setup(), [ARCHIVE, 'staging', ...OWNER])
    expect(result.status, result.stderr).toBe(0)
    expect(result.stdout).toBe(`${LINK}\n`)
    expect(result.stderr).toContain('enrolment link issued')
    expect(result.stderr).toContain('Opening a tunnel')
    expect(result.stderr).not.toContain(FAKE_TOKEN)
  }, 90_000)

  it('gives node an allowlisted environment: no AWS credentials, local URLs or demo passwords', () => {
    const out = run(setup(), [ARCHIVE, 'staging', ...OWNER]).out!
    const names = out.allVariables as string[]
    expect(names.filter((k) => /^AWS_|^ACTIONS_/i.test(k))).toEqual([])
    expect(names).not.toContain('DATABASE_URL')
    expect(names).not.toContain('PLATFORM_DATABASE_URL')
    expect(names.filter((k) => k.startsWith('DEMO_'))).toEqual([])
    // The operator's local APP_BASE_URL never wins over the environment's own.
    expect(out.APP_BASE_URL).toBe(APP_BASE_URL)
  }, 90_000)

  it('passes --reissue through, and runs on production with --production', () => {
    const result = run(setup(), [ARCHIVE, 'production', ...OWNER, '--reissue', '--production'])
    expect(result.status, result.stderr).toBe(0)
    expect(result.out).toMatchObject({ APP_ENV: 'production', argv: [...OWNER, '--reissue'] })
    expect(result.log).toContain('/school-os/production/app/APP_BASE_URL')
  }, 90_000)

  it('copes with CRLF output from the Windows AWS CLI', () => {
    const result = run(setup(), [ARCHIVE, 'staging', ...OWNER], { FAKE_CRLF: '1' })
    expect(result.status, result.stderr).toBe(0)
    expect(JSON.stringify(result.out)).not.toContain('\\r')
    expect(result.out!.APP_BASE_URL).toBe(APP_BASE_URL)
  }, 90_000)

  it('passes a refusal through as exit 2, printing nothing on stdout', async () => {
    const result = run(setup({ exit: 2 }), [ARCHIVE, 'staging', ...OWNER])
    expect(result.status).toBe(2)
    expect(result.stdout).toBe('')
    expect(result.stderr).toContain('refused')
    expect(await portIsClosed(Number(result.out!.DB_TUNNEL_PORT))).toBe(true)
  }, 90_000)

  it('fails (exit 1) when platform-owner.js fails', () => {
    const result = run(setup({ exit: 1 }), [ARCHIVE, 'staging', ...OWNER])
    expect(result.status).toBe(1)
    expect(result.stdout).toBe('')
  }, 90_000)

  it('stops when APP_BASE_URL is missing or not https', () => {
    for (const value of ['', 'http://d111abc.cloudfront.net', 'None']) {
      const result = run(setup(), [ARCHIVE, 'staging', ...OWNER], { FAKE_APP_BASE_URL: value })
      expect(result.status, value).toBe(1)
      expect(result.out).toBeUndefined()
    }
  }, 90_000)

  it('refuses other environments, GitHub Actions and overrides, before calling AWS', () => {
    for (const [args, env] of <[string[], Record<string, string>][]>[
      [[ARCHIVE, 'dev', ...OWNER], {}],
      [[ARCHIVE, 'local', ...OWNER], {}],
      // Production only with --production, and the flag only with production.
      [[ARCHIVE, 'production', ...OWNER], {}],
      [[ARCHIVE, 'staging', ...OWNER, '--production'], {}],
      [[ARCHIVE, 'staging', ...OWNER], { GITHUB_ACTIONS: 'true' }],
      [[ARCHIVE, 'staging', ...OWNER], { PARAM_ROOT: '/school-os/production' }],
      [[ARCHIVE, 'staging', ...OWNER], { ASG_NAME: 'school-os-production-app' }],
      [[ARCHIVE, 'staging', ...OWNER], { DB_TUNNEL_DOCUMENT: 'school-os-production-db-tunnel' }],
    ]) {
      const result = run(setup(), args, env)
      expect(result.status, `${args.join(' ')} ${JSON.stringify(env)}`).toBe(2)
      expect(result.log).toBe('')
    }
  }, 90_000)

  it('rejects bad usage', () => {
    const ctx = setup()
    for (const args of [
      [],
      [ARCHIVE],
      [ARCHIVE, 'staging'],
      [ARCHIVE, 'staging', '--email'],
      [ARCHIVE, 'staging', '--email', '--reissue'],
      [ARCHIVE, 'staging', ...OWNER, '--bogus'],
      ['missing.tgz', 'staging', ...OWNER],
    ]) {
      expect(run(ctx, args).status, args.join(' ')).toBe(2)
    }
    expect(readFileSync(join(ctx.dir, 'log'), 'utf8')).toBe('')
  }, 90_000)

  it('stops with exit 3 when no app server is running', () => {
    const result = run(setup(), [ARCHIVE, 'staging', ...OWNER], { FAKE_INSTANCE: 'None' })
    expect(result.status).toBe(3)
    expect(result.log).not.toContain('start-session')
  }, 90_000)
})
