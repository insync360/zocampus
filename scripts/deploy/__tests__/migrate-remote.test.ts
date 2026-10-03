// Runs migrate-remote.sh as the deploy workflow (and the first-migration operator) does, against a fake `aws` and a
// fake `session-manager-plugin` first on PATH. The fake `aws ssm start-session` opens a real local TCP port (the
// "tunnel"), and the release archive's dist/migrate.js is a fake that records the settings it was given. Checks: who
// signs in (migrator with IAM, or the master user's password from Secrets Manager, never printed), that TLS is
// pointed at the archive's CA bundle and the database's real host, that the tunnel goes through the named Session
// document on a healthy instance and is closed afterwards, and the no-instance and failure exits.
import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import net from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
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

const FAKE_AWS = `#!/usr/bin/env bash
echo "aws $*" >>"$FAKE_LOG"
case "$1 $2" in
  "ssm get-parameters")
    printf '/school-os/test/app/DB_HOST\\t${DB_HOST}\\n/school-os/test/app/DB_NAME\\tschool_os\\n/school-os/test/app/DB_PORT\\t5432\\n'
    ;;
  "autoscaling describe-auto-scaling-groups") echo "\${FAKE_INSTANCE:-None}" ;;
  "ssm start-session")
    port=""
    for arg in "$@"; do case "$arg" in localPortNumber=*) port="\${arg#localPortNumber=}" ;; esac; done
    echo "Starting session with SessionId: fake-123"
    echo "Port $port opened for sessionId fake-123."
    echo "Waiting for connections..."
    exec node -e 'require("net").createServer((s)=>s.end()).listen(+process.argv[1],"127.0.0.1")' "$port"
    ;;
  "ssm get-parameter") echo "arn:aws:secretsmanager:ap-south-1:111122223333:secret:rds!db-abc" ;;
  "secretsmanager get-secret-value") echo '{"username":"school_os_admin","password":"${MASTER_PASSWORD}"}' ;;
  *) echo "fake aws: unsupported: $*" >&2; exit 1 ;;
esac
`

// Records the settings migrate.js got (never the password itself), checks the tunnel is open while it runs.
const FAKE_MIGRATE = `
import { writeFileSync } from 'node:fs'
import net from 'node:net'
const e = process.env
const open = await new Promise((resolve) => {
  const c = net.connect(+e.DB_TUNNEL_PORT, e.DB_TUNNEL_HOST).once('connect', () => { c.destroy(); resolve(true) }).once('error', () => resolve(false))
})
const keys = ['NODE_ENV', 'RELEASE_SHA', 'AWS_REGION', 'DB_HOST', 'DB_PORT', 'DB_NAME', 'DB_SSL_CA', 'DB_TUNNEL_HOST',
  'DB_TUNNEL_PORT', 'MIGRATION_DB_AUTH', 'MIGRATION_DB_USER', 'DATABASE_URL', 'MIGRATION_DATABASE_URL', 'DB_AUTH']
writeFileSync(e.FAKE_OUT, JSON.stringify({
  ...Object.fromEntries(keys.map((k) => [k, e[k]])),
  passwordGiven: e.MIGRATION_DB_PASSWORD !== undefined,
  passwordMatches: e.MIGRATION_DB_PASSWORD === '${MASTER_PASSWORD}',
  tunnelOpen: open,
}))
process.exit(Number(e.FAKE_MIGRATE_EXIT || 0))
`

const dirs: string[] = []
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true })
})

function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'migrate-remote-'))
  dirs.push(dir)
  const bin = join(dir, 'bin')
  mkdirSync(bin)
  writeFileSync(join(bin, 'aws'), FAKE_AWS)
  writeFileSync(join(bin, 'session-manager-plugin'), '#!/usr/bin/env bash\necho 1.2.0\n')
  chmodSync(join(bin, 'aws'), 0o755)
  chmodSync(join(bin, 'session-manager-plugin'), 0o755)
  // The release archive: package.json, dist/migrate.js, certs/rds-global-bundle.pem, REVISION.
  const pkg = join(dir, 'pkg')
  mkdirSync(join(pkg, 'dist'), { recursive: true })
  mkdirSync(join(pkg, 'certs'))
  writeFileSync(join(pkg, 'package.json'), '{"type":"module"}\n')
  writeFileSync(join(pkg, 'dist', 'migrate.js'), FAKE_MIGRATE)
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

function run(
  { dir, bin }: { dir: string; bin: string },
  args: string[],
  env: Record<string, string> = {},
): { status: number | null; stdout: string; stderr: string; log: string; out?: Record<string, unknown> } {
  const result = spawnSync(BASH, ['-c', PREPEND_FAKES, join(DEPLOY_DIR, 'migrate-remote.sh'), ...args], {
    cwd: dir,
    encoding: 'utf8',
    timeout: 60_000,
    env: {
      ...process.env,
      FAKE_BIN: bin,
      FAKE_LOG: join(dir, 'log'),
      FAKE_OUT: join(dir, 'out.json'),
      FAKE_INSTANCE: 'i-0abc123',
      TUNNEL_WAIT_SECONDS: '20',
      // A developer's local URLs must not leak into the migration.
      DATABASE_URL: 'postgres://app_user:app_user_dev@localhost:5432/school_os',
      MIGRATION_DATABASE_URL: 'postgres://school_os:school_os_dev@localhost:5432/school_os',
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
  it('migrates as migrator with IAM through the SSM tunnel, then closes it', async () => {
    const ctx = setup()
    const result = run(ctx, [`server-${SHA}.tgz`, 'test'])
    expect(result.status, result.stderr).toBe(0)
    expect(result.stdout).toContain(`Migrating test with release ${SHA} as migrator`)
    const out = result.out!
    expect(out).toMatchObject({
      NODE_ENV: 'production',
      RELEASE_SHA: SHA,
      AWS_REGION: 'ap-south-1',
      DB_HOST,
      DB_PORT: '5432',
      DB_NAME: 'school_os',
      DB_TUNNEL_HOST: '127.0.0.1',
      MIGRATION_DB_AUTH: 'iam',
      MIGRATION_DB_USER: 'migrator',
      passwordGiven: false,
      tunnelOpen: true,
    })
    expect(out.DATABASE_URL).toBeUndefined()
    expect(out.MIGRATION_DATABASE_URL).toBeUndefined()
    expect(String(out.DB_SSL_CA)).toMatch(/certs[\\/]rds-global-bundle\.pem$/)
    // Through the fixed-destination Session document, on a healthy instance of the group.
    expect(result.log).toMatch(
      /aws ssm start-session --region ap-south-1 --target i-0abc123 --document-name school-os-test-db-tunnel --parameters localPortNumber=\d+/,
    )
    expect(result.log).toContain('--auto-scaling-group-names school-os-test-app')
    expect(result.log).not.toContain('secretsmanager')
    expect(await portIsClosed(Number(out.DB_TUNNEL_PORT))).toBe(true)
  }, 90_000)

  it('runs the first migration as the master user without ever printing the password', async () => {
    const ctx = setup()
    const result = run(ctx, [`server-${SHA}.tgz`, 'test', '--as', 'master'])
    expect(result.status, result.stderr).toBe(0)
    expect(result.out).toMatchObject({
      MIGRATION_DB_AUTH: 'password',
      MIGRATION_DB_USER: 'school_os_admin',
      passwordGiven: true,
      passwordMatches: true,
    })
    expect(result.log).toContain(
      'aws ssm get-parameter --region ap-south-1 --name /school-os/test/infra/db_master_secret_arn',
    )
    expect(result.stdout + result.stderr).not.toContain(MASTER_PASSWORD)
    expect(await portIsClosed(Number(result.out!.DB_TUNNEL_PORT))).toBe(true)
  }, 90_000)

  it('stops with exit 3 when no app server is running (staging at night)', () => {
    const ctx = setup()
    const result = run(ctx, [`server-${SHA}.tgz`, 'test'], { FAKE_INSTANCE: 'None' })
    expect(result.status).toBe(3)
    expect(result.stderr).toContain('no running app server')
    expect(result.log).not.toContain('start-session')
    expect(result.out).toBeUndefined()
  }, 90_000)

  it('fails when migrate.js fails, and still closes the tunnel', async () => {
    const ctx = setup()
    const result = run(ctx, [`server-${SHA}.tgz`, 'test'], { FAKE_MIGRATE_EXIT: '1' })
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('migrate.js failed (exit 1)')
    expect(await portIsClosed(Number(result.out!.DB_TUNNEL_PORT))).toBe(true)
  }, 90_000)

  it('rejects bad usage', () => {
    const ctx = setup()
    expect(run(ctx, []).status).toBe(2)
    expect(run(ctx, [`server-${SHA}.tgz`, 'Test Env']).status).toBe(2)
    expect(run(ctx, [`server-${SHA}.tgz`, 'test', '--as', 'root']).status).toBe(2)
    expect(run(ctx, ['missing.tgz', 'test']).status).toBe(2)
  }, 90_000)
})
