// Runs migrate-remote.sh as the deploy workflow (and the first-migration operator) does, against a fake `aws` and a
// fake `session-manager-plugin` first on PATH. The fake `aws ssm start-session` opens a real local TCP port (the
// "tunnel"), and the release archive's dist/migrate.js is a fake that records the environment it was given. Checks:
// who signs in (migrator with a token the script minted, or the master user's password from Secrets Manager, never
// printed), that the release's code gets no AWS credentials, that TLS is pointed at the archive's CA bundle and the
// database's real host, that the tunnel goes through the named Session document and is closed afterwards, that
// parameter names reach `aws` untouched on Git Bash (MSYS path conversion off), and the failure exits.
import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import net from 'node:net'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, describe, expect, it } from 'vitest'

const DEPLOY_DIR = fileURLToPath(new URL('..', import.meta.url))
const GIT_BASH = 'C:/Program Files/Git/bin/bash.exe'
const BASH = process.platform === 'win32' ? GIT_BASH : 'bash'
const canRun = process.platform !== 'win32' || existsSync(GIT_BASH)

const PREPEND_FAKES =
  'if command -v cygpath >/dev/null; then fakes="$(cygpath -u "$FAKE_BIN")"; else fakes="$FAKE_BIN"; fi; ' +
  'PATH="$fakes:$PATH" exec bash "$0" "$@"'

const SHA = 'd'.repeat(40)
const DB_HOST = 'school-os-test.abc.ap-south-1.rds.amazonaws.com'
const MASTER_PASSWORD = 'Sup3r-secret-master-pw'
const IAM_TOKEN = `${DB_HOST}:5432/?Action=connect&DBUser=migrator&X-Amz-Signature=fake`

const FAKE_AWS = `#!/usr/bin/env bash
# FAKE_CRLF: answer like the Windows AWS CLI (aws.exe under Git Bash), which ends every output line with CRLF.
# (bash builtins, not sed: MSYS sed drops carriage returns.)
if [[ -n "\${FAKE_CRLF:-}" ]]; then
  exec > >(while IFS= read -r line || [[ -n "$line" ]]; do printf '%s\\r\\n' "$line"; done)
fi
echo "aws $*" >>"$FAKE_LOG"
echo "msys: MSYS_NO_PATHCONV=\${MSYS_NO_PATHCONV:-} MSYS2_ARG_CONV_EXCL=\${MSYS2_ARG_CONV_EXCL:-}" >>"$FAKE_LOG"
case "$1 $2" in
  "ssm get-parameters")
    printf '/school-os/test/app/DB_HOST\\t${DB_HOST}\\n/school-os/test/app/DB_NAME\\tschool_os\\n/school-os/test/app/DB_PORT\\t5432\\n'
    ;;
  "autoscaling describe-auto-scaling-groups") echo "\${FAKE_INSTANCE:-None}" ;;
  "ssm start-session")
    port=""
    for arg in "$@"; do case "$arg" in localPortNumber=*) port="\${arg#localPortNumber=}" ;; esac; done
    echo "Starting session with SessionId: gha-test-0abc123def"
    echo "Port $port opened for sessionId gha-test-0abc123def."
    echo "Waiting for connections..."
    exec node -e 'require("net").createServer((s)=>s.end()).listen(+process.argv[1],"127.0.0.1")' "$port"
    ;;
  "ssm terminate-session") exit "\${FAKE_TERMINATE_EXIT:-0}" ;;
  "rds generate-db-auth-token")
    # The first token is IAM_TOKEN; re-mints get a suffix, so the test can see the file rotate.
    n=$(( $(cat "$FAKE_LOG.count" 2>/dev/null || echo 0) + 1 )); echo "$n" >"$FAKE_LOG.count"
    if [[ "$n" == 1 ]]; then echo '${IAM_TOKEN}'; else echo '${IAM_TOKEN}'"-$n"; fi
    ;;
  "ssm get-parameter") echo "arn:aws:secretsmanager:ap-south-1:111122223333:secret:rds!db-abc" ;;
  "secretsmanager get-secret-value") echo "\${FAKE_SECRET:-{\\"username\\":\\"school_os_admin\\",\\"password\\":\\"${MASTER_PASSWORD}\\"}}" ;;
  *) echo "fake aws: unsupported: $*" >&2; exit 1 ;;
esac
`

// Records the environment migrate.js got (never the password itself), checks the tunnel is open while it runs. Its
// environment is stripped by the script, so the output path and exit code are baked in at setup.
function fakeMigrate(outFile: string, exitCode: number, waitForRotation: boolean) {
  return `
import { readFileSync, writeFileSync } from 'node:fs'
import net from 'node:net'
const e = process.env
const open = await new Promise((resolve) => {
  const c = net.connect(+e.DB_TUNNEL_PORT, e.DB_TUNNEL_HOST).once('connect', () => { c.destroy(); resolve(true) }).once('error', () => resolve(false))
})
// The token file: read now, and (when asked) again until the script's refresher has rotated it.
const file = e.MIGRATION_DB_PASSWORD_FILE
const first = file ? readFileSync(file, 'utf8') : undefined
let later = first
if (file && ${waitForRotation}) {
  const until = Date.now() + 15000
  while (Date.now() < until && later === first) {
    await new Promise((resolve) => setTimeout(resolve, 200))
    try { later = readFileSync(file, 'utf8') } catch {}
  }
}
const keys = ['NODE_ENV', 'RELEASE_SHA', 'DB_HOST', 'DB_PORT', 'DB_NAME', 'DB_SSL_CA', 'DB_TUNNEL_HOST', 'DB_TUNNEL_PORT',
  'MIGRATION_DB_AUTH', 'MIGRATION_DB_USER', 'DATABASE_URL', 'MIGRATION_DATABASE_URL', 'DB_AUTH', 'HOME']
writeFileSync(${JSON.stringify(outFile)}, JSON.stringify({
  ...Object.fromEntries(keys.map((k) => [k, e[k]])),
  awsVariables: Object.keys(e).filter((k) => k.toUpperCase().startsWith('AWS_')),
  actionsVariables: Object.keys(e).filter((k) => k.toUpperCase().startsWith('ACTIONS_')),
  passwordInEnv: e.MIGRATION_DB_PASSWORD !== undefined,
  tokenFirst: first,
  tokenLater: later,
  allVariables: Object.keys(e),
  password: first === ${JSON.stringify(IAM_TOKEN)} ? 'token-file'
    : e.MIGRATION_DB_PASSWORD === ${JSON.stringify(MASTER_PASSWORD)} ? 'master' : e.MIGRATION_DB_PASSWORD ? 'other' : 'none',
  tunnelOpen: open,
}))
process.exit(${exitCode})
`
}

const dirs: string[] = []
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true })
})

// A fake sudo: logs its arguments (to a baked-in path: node's environment is stripped), pretends `true`, `chown` and
// `test` (the user can't read GITHUB_ENV), and otherwise runs the command with only the --preserve-env names, like
// sudo's env_reset does.
function fakeSudo(log: string) {
  return `#!/usr/bin/env bash
echo "sudo $*" >>${JSON.stringify(log.replace(/\\/g, '/'))}
keep=""
while [[ $# -gt 0 && "$1" != "--" ]]; do
  case "$1" in --preserve-env=*) keep="\${1#--preserve-env=}" ;; -u) shift ;; esac
  shift
done
shift
case "$1" in true|chown) exit 0 ;; test) exit 1 ;; esac
args=()
IFS=, read -ra names <<<"$keep"
for n in "\${names[@]}"; do if [[ -n "\${!n+x}" ]]; then args+=("$n=\${!n}"); fi; done
exec env -i "\${args[@]}" "$@"
`
}

function setup({ migrateExit = 0, waitForRotation = false }: { migrateExit?: number; waitForRotation?: boolean } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'migrate-remote-'))
  dirs.push(dir)
  const bin = join(dir, 'bin')
  mkdirSync(bin)
  writeFileSync(join(bin, 'aws'), FAKE_AWS)
  writeFileSync(join(bin, 'session-manager-plugin'), '#!/usr/bin/env bash\necho 1.2.0\n')
  writeFileSync(join(bin, 'sudo'), fakeSudo(join(dir, 'log')))
  writeFileSync(
    join(bin, 'taskkill'),
    '#!/usr/bin/env bash\necho "taskkill $*" >>"$FAKE_LOG"\nexit "${FAKE_TASKKILL_EXIT:-0}"\n',
  )
  chmodSync(join(bin, 'sudo'), 0o755)
  chmodSync(join(bin, 'taskkill'), 0o755)
  chmodSync(join(bin, 'aws'), 0o755)
  chmodSync(join(bin, 'session-manager-plugin'), 0o755)
  // The release archive: package.json, dist/migrate.js, certs/rds-global-bundle.pem, REVISION.
  const pkg = join(dir, 'pkg')
  mkdirSync(join(pkg, 'dist'), { recursive: true })
  mkdirSync(join(pkg, 'certs'))
  writeFileSync(join(pkg, 'package.json'), '{"type":"module"}\n')
  writeFileSync(join(pkg, 'dist', 'migrate.js'), fakeMigrate(join(dir, 'out.json'), migrateExit, waitForRotation))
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

/** A free 127.0.0.1 port, asked of the OS (port 0) in a child process because run() is synchronous. */
function freePort(): string {
  const result = spawnSync(
    process.execPath,
    [
      '-e',
      'const s=require("net").createServer().listen(0,"127.0.0.1",()=>{process.stdout.write(String(s.address().port));s.close()})',
    ],
    { encoding: 'utf8' },
  )
  expect(result.stdout, result.stderr).toMatch(/^\d+$/)
  return result.stdout
}

function run(
  { dir, bin }: { dir: string; bin: string },
  args: string[],
  env: Record<string, string> = {},
  { cwd = dir, script = join(DEPLOY_DIR, 'migrate-remote.sh') }: { cwd?: string; script?: string } = {},
): { status: number | null; stdout: string; stderr: string; log: string; out?: Record<string, unknown> } {
  const result = spawnSync(BASH, ['-c', PREPEND_FAKES, script, ...args], {
    cwd,
    encoding: 'utf8',
    timeout: 60_000,
    env: {
      ...process.env,
      // Not on a GitHub runner unless the test says so: there `warn` prints ::warning:: to stdout, not stderr.
      GITHUB_ACTIONS: '',
      FAKE_BIN: bin,
      FAKE_LOG: join(dir, 'log'),
      FAKE_INSTANCE: 'i-0abc123',
      TUNNEL_WAIT_SECONDS: '20',
      // The caller's AWS credentials (the deploy role on the runner, SSO locally) must not reach the release's code.
      AWS_ACCESS_KEY_ID: 'AKIDCALLER',
      AWS_SECRET_ACCESS_KEY: 'caller-secret',
      AWS_SESSION_TOKEN: 'caller-session',
      AWS_PROFILE: 'zocampus',
      AWS_SHARED_CREDENTIALS_FILE: '/home/someone/.aws/credentials',
      AWS_CONFIG_FILE: '/home/someone/.aws/config',
      // Nor GitHub's OIDC request credentials (they could mint new AWS credentials).
      ACTIONS_ID_TOKEN_REQUEST_TOKEN: 'oidc-request-token',
      ACTIONS_ID_TOKEN_REQUEST_URL: 'https://token.actions.example/x',
      // Nor a developer's local URLs.
      DATABASE_URL: 'postgres://app_user:app_user_dev@localhost:5432/school_os',
      MIGRATION_DATABASE_URL: 'postgres://school_os:school_os_dev@localhost:5432/school_os',
      // A port the OS just handed out, not the script's default scan from 15432: parallel test runs (other worktrees)
      // would otherwise pick the same port between the script's free check and the fake tunnel listening on it.
      LOCAL_PORT: freePort(),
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

describe.skipIf(!canRun)('migrate-remote.sh', () => {
  it('migrates as migrator with a minted IAM token through the SSM tunnel, then closes it', async () => {
    const ctx = setup()
    const result = run(ctx, [`server-${SHA}.tgz`, 'test'])
    expect(result.status, result.stderr).toBe(0)
    expect(result.stdout).toContain(`Migrating test with release ${SHA} as migrator`)
    const out = result.out!
    expect(out).toMatchObject({
      NODE_ENV: 'production',
      RELEASE_SHA: SHA,
      DB_HOST,
      DB_PORT: '5432',
      DB_NAME: 'school_os',
      DB_TUNNEL_HOST: '127.0.0.1',
      MIGRATION_DB_AUTH: 'password',
      MIGRATION_DB_USER: 'migrator',
      password: 'token-file',
      passwordInEnv: false,
      tunnelOpen: true,
    })
    // The token is minted by the AWS CLI for the real host and port; node only receives it.
    expect(result.log).toContain(
      `aws rds generate-db-auth-token --region ap-south-1 --hostname ${DB_HOST} --port 5432 --username migrator`,
    )
    expect(String(out.DB_SSL_CA)).toMatch(/certs[\\/]rds-global-bundle\.pem$/)
    // Through the fixed-destination Session document, on an InService instance of the group.
    expect(result.log).toMatch(
      /aws ssm start-session --region ap-south-1 --target i-0abc123 --document-name school-os-test-db-tunnel --parameters localPortNumber=\d+/,
    )
    expect(result.log).toContain("Instances[?LifecycleState=='InService'] | [0].InstanceId")
    expect(result.log).not.toContain('HealthStatus')
    expect(result.log).toContain('--auto-scaling-group-names school-os-test-app')
    expect(result.log).not.toContain('secretsmanager')
    // The SSM session is terminated by id afterwards, and the local port is closed.
    expect(result.log).toContain('aws ssm terminate-session --region ap-south-1 --session-id gha-test-0abc123def')
    expect(await portIsClosed(Number(out.DB_TUNNEL_PORT))).toBe(true)
  }, 90_000)

  it('gives the release code no AWS credentials, config files or local URLs (an allowlisted environment)', () => {
    const out = run(setup(), [`server-${SHA}.tgz`, 'test']).out!
    expect(out.awsVariables).toEqual([])
    expect(out.actionsVariables).toEqual([])
    expect(out.DATABASE_URL).toBeUndefined()
    expect(out.MIGRATION_DATABASE_URL).toBeUndefined()
    // A throwaway HOME, so ~/.aws can't be found either.
    expect(String(out.HOME)).toMatch(/home$/)
    expect(String(out.HOME)).not.toBe(process.env.HOME)
    const allowed = new Set([
      'PATH',
      'HOME',
      'NODE_ENV',
      'RELEASE_SHA',
      'DB_HOST',
      'DB_PORT',
      'DB_NAME',
      'DB_SSL_CA',
      'DB_TUNNEL_HOST',
      'DB_TUNNEL_PORT',
      'MIGRATION_DB_AUTH',
      'MIGRATION_DB_USER',
      'MIGRATION_DB_PASSWORD',
      'MIGRATION_DB_PASSWORD_FILE',
      'SYSTEMROOT',
      'SystemRoot',
      'WINDIR',
      'TEMP',
      'TMP',
      'TMPDIR',
      'LANG',
    ])
    // Node and the OS may add a few of their own on Windows (e.g. =C: entries); none may carry credentials.
    const unexpected = (out.allVariables as string[]).filter((k) => !allowed.has(k) && !k.startsWith('='))
    expect(unexpected.filter((k) => /AWS|SECRET|TOKEN|KEY|PASS|DATABASE_URL/i.test(k))).toEqual([])
  }, 90_000)

  it('turns off MSYS path conversion, so parameter names reach aws unmodified on Git Bash', () => {
    const result = run(setup(), [`server-${SHA}.tgz`, 'test'])
    expect(result.status, result.stderr).toBe(0)
    expect(result.log).toContain(
      'aws ssm get-parameters --region ap-south-1 --names /school-os/test/app/DB_HOST /school-os/test/app/DB_PORT /school-os/test/app/DB_NAME',
    )
    const msys = result.log.split('\n').filter((line) => line.startsWith('msys: '))
    expect(msys.length).toBeGreaterThan(0)
    expect(msys.every((line) => line === 'msys: MSYS_NO_PATHCONV=1 MSYS2_ARG_CONV_EXCL=*')).toBe(true)
  }, 90_000)

  it('runs the first migration as the master user without ever printing the password', async () => {
    const result = run(setup(), [`server-${SHA}.tgz`, 'test', '--as', 'master'])
    expect(result.status, result.stderr).toBe(0)
    expect(result.out).toMatchObject({
      MIGRATION_DB_AUTH: 'password',
      MIGRATION_DB_USER: 'school_os_admin',
      password: 'master',
      awsVariables: [],
    })
    expect(result.log).toContain(
      'aws ssm get-parameter --region ap-south-1 --name /school-os/test/infra/db_master_secret_arn',
    )
    expect(result.log).not.toContain('generate-db-auth-token')
    expect(result.stdout + result.stderr).not.toContain(MASTER_PASSWORD)
    expect(await portIsClosed(Number(result.out!.DB_TUNNEL_PORT))).toBe(true)
  }, 90_000)

  it('re-mints the token into the file while the migration runs (no credentials for node)', () => {
    const result = run(setup({ waitForRotation: true }), [`server-${SHA}.tgz`, 'test'], { TOKEN_REFRESH_SECONDS: '1' })
    expect(result.status, result.stderr).toBe(0)
    expect(result.out).toMatchObject({ tokenFirst: IAM_TOKEN, passwordInEnv: false, awsVariables: [] })
    expect(String(result.out!.tokenLater)).toMatch(new RegExp(`^${IAM_TOKEN.replace(/[?.]/g, '\\$&')}-\\d+$`))
    expect(result.log.match(/generate-db-auth-token/g)!.length).toBeGreaterThanOrEqual(2)
  }, 90_000)

  it('masks every token in GitHub Actions logs', () => {
    const result = run(setup(), [`server-${SHA}.tgz`, 'test'], { GITHUB_ACTIONS: 'true' })
    expect(result.status, result.stderr).toBe(0)
    expect(result.stdout).toContain(`::add-mask::${IAM_TOKEN}`)
  }, 90_000)

  it('with MIGRATE_RUN_AS, runs node as that user through sudo with only the allowlisted variables', () => {
    const result = run(setup(), [`server-${SHA}.tgz`, 'test'], { MIGRATE_RUN_AS: 'school-os-migrate' })
    expect(result.status, result.stderr).toBe(0)
    const call = result.log.split('\n').find((l) => l.startsWith('sudo -n --preserve-env='))!
    expect(call).toMatch(/ -u school-os-migrate -- .*node(\.exe)? dist\/migrate\.js$/)
    const preserved = call.split(' ')[2]!.replace('--preserve-env=', '').split(',')
    expect(preserved).toContain('MIGRATION_DB_PASSWORD_FILE')
    expect(preserved).not.toContain('MIGRATION_DB_PASSWORD')
    expect(preserved.filter((n) => /^(AWS_|ACTIONS_)/i.test(n))).toEqual([])
    // The token file and the HOME are handed to that user; it is checked that it can't read GITHUB_ENV.
    expect(result.log).toMatch(/sudo -n -- chown school-os-migrate .*token\/\.next/)
    expect(result.log).toMatch(/sudo -n -- chown school-os-migrate .*home/)
    expect(result.out).toMatchObject({ password: 'token-file', awsVariables: [], actionsVariables: [] })
  }, 90_000)

  it('refuses a malformed MIGRATE_RUN_AS', () => {
    expect(run(setup(), [`server-${SHA}.tgz`, 'test'], { MIGRATE_RUN_AS: 'root; rm' }).status).toBe(2)
  }, 90_000)

  it('warns (does not hide it) when the SSM session cannot be terminated', () => {
    const result = run(setup(), [`server-${SHA}.tgz`, 'test'], { FAKE_TERMINATE_EXIT: '1' })
    expect(result.status, result.stderr).toBe(0)
    expect(result.stderr).toContain('warning: could not terminate SSM session gha-test-0abc123def')
  }, 90_000)

  it.runIf(process.platform === 'win32')(
    'Git Bash: kills the tunnel tree with taskkill /F /T /PID and reports a failure',
    () => {
      const ok = run(setup(), [`server-${SHA}.tgz`, 'test'])
      expect(ok.status, ok.stderr).toBe(0)
      expect(ok.log).toMatch(/^taskkill \/F \/T \/PID \d+$/m)
      const failed = run(setup(), [`server-${SHA}.tgz`, 'test'], { FAKE_TASKKILL_EXIT: '128' })
      expect(failed.status).toBe(0)
      expect(failed.stderr).toMatch(/warning: taskkill \/F \/T \/PID \d+ failed \(exit 128\)/)
    },
    90_000,
  )

  it('refuses a malformed master secret with a fixed message that never echoes it', () => {
    const result = run(setup(), [`server-${SHA}.tgz`, 'test', '--as', 'master'], {
      FAKE_SECRET: 'not json, but leaks-this-value',
    })
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('the master-password secret is not the JSON RDS writes')
    expect(result.stdout + result.stderr).not.toContain('leaks-this-value')
    expect(result.out).toBeUndefined()
  }, 90_000)

  it('stops with exit 3 when no app server is running (staging at night)', () => {
    const result = run(setup(), [`server-${SHA}.tgz`, 'test'], { FAKE_INSTANCE: 'None' })
    expect(result.status).toBe(3)
    expect(result.stderr).toContain('no running app server')
    expect(result.log).not.toContain('start-session')
    expect(result.out).toBeUndefined()
  }, 90_000)

  it('refuses a LOCAL_PORT that is already in use', async () => {
    const busy = net.createServer()
    await new Promise<void>((resolve) => busy.listen(0, '127.0.0.1', resolve))
    const port = (busy.address() as net.AddressInfo).port
    try {
      const result = run(setup(), [`server-${SHA}.tgz`, 'test'], { LOCAL_PORT: String(port) })
      expect(result.status).toBe(1)
      expect(result.stderr).toContain(`LOCAL_PORT ${port} is not a free local port`)
      expect(result.log).not.toContain('start-session')
    } finally {
      busy.close()
    }
  }, 90_000)

  it('fails when migrate.js fails, and still closes the tunnel', async () => {
    const result = run(setup({ migrateExit: 1 }), [`server-${SHA}.tgz`, 'test'])
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('migrate.js failed (exit 1)')
    expect(await portIsClosed(Number(result.out!.DB_TUNNEL_PORT))).toBe(true)
  }, 90_000)

  // Regression (staging bootstrap, 3 Oct 2026): aws.exe's CRLF output put a \r into DB_HOST and DB_NAME.
  it('copes with CRLF output from the Windows AWS CLI: every captured value is clean', () => {
    const result = run(setup(), [`server-${SHA}.tgz`, 'test'], { FAKE_CRLF: '1' })
    expect(result.status, result.stderr).toBe(0)
    expect(result.out).toMatchObject({
      DB_HOST,
      DB_PORT: '5432',
      DB_NAME: 'school_os',
      MIGRATION_DB_USER: 'migrator',
      tokenFirst: IAM_TOKEN, // the token file holds no \r
      password: 'token-file',
    })
    expect(JSON.stringify(result.out)).not.toContain('\\r')
    // The instance id and the SSM session id came through clean too.
    expect(result.log).toMatch(/--target i-0abc123 --document-name/)
    expect(result.log).toMatch(/terminate-session --region ap-south-1 --session-id gha-test-0abc123def$/m)
    expect(result.log).not.toContain('\r')

    const master = run(setup(), [`server-${SHA}.tgz`, 'test', '--as', 'master'], { FAKE_CRLF: '1' })
    expect(master.status, master.stderr).toBe(0)
    expect(master.out).toMatchObject({ MIGRATION_DB_USER: 'school_os_admin', password: 'master' })
  }, 90_000)

  it('--as master-iam signs the master in with an IAM token (its password stops working once 0002 commits)', () => {
    const result = run(setup(), [`server-${SHA}.tgz`, 'test', '--as', 'master-iam'], { FAKE_CRLF: '1' })
    expect(result.status, result.stderr).toBe(0)
    expect(result.log).toContain(
      `aws rds generate-db-auth-token --region ap-south-1 --hostname ${DB_HOST} --port 5432 --username school_os_admin`,
    )
    expect(result.out).toMatchObject({
      MIGRATION_DB_AUTH: 'password',
      MIGRATION_DB_USER: 'school_os_admin',
      password: 'token-file',
      passwordInEnv: false,
      awsVariables: [],
    })
    expect(result.stdout + result.stderr).not.toContain(MASTER_PASSWORD)
  }, 90_000)

  // Regression: the deploy workflow runs it as `bash scripts/deploy/migrate-remote.sh` from the repo root, so the
  // shared lib must be found from a relative, forward-slash path too (not only the absolute ones above).
  it('finds its shared lib when invoked by a relative path from the repo root (as the deploy workflow does)', () => {
    const ctx = setup()
    const result = run(
      ctx,
      // Relative too: GNU tar reads "C:/..." as a remote host.
      [relative(join(DEPLOY_DIR, '..', '..'), join(ctx.dir, `server-${SHA}.tgz`)).replace(/\\/g, '/'), 'test'],
      {},
      {
        cwd: join(DEPLOY_DIR, '..', '..'),
        script: 'scripts/deploy/migrate-remote.sh',
      },
    )
    expect(result.status, result.stderr).toBe(0)
    expect(result.out).toMatchObject({ MIGRATION_DB_USER: 'migrator', password: 'token-file' })
  }, 90_000)

  it('rejects bad usage', () => {
    const ctx = setup()
    expect(run(ctx, []).status).toBe(2)
    expect(run(ctx, [`server-${SHA}.tgz`, 'Test Env']).status).toBe(2)
    expect(run(ctx, [`server-${SHA}.tgz`, 'test', '--as', 'root']).status).toBe(2)
    expect(run(ctx, ['missing.tgz', 'test']).status).toBe(2)
  }, 90_000)
})
