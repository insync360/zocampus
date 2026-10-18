// Runs restore-drill.sh as an operator would, against a fake `aws` first on PATH that records every call and answers
// like RDS and SSM. Checks: a dry run (the default) makes no call that changes anything; production needs two flags;
// every created instance is tagged and named as a drill; the only delete is of a tagged drill instance; the teardown
// command is always printed; and --verify runs the release's checks through two tunnels with a token per database
// and no AWS credentials in node's environment.
import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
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

// FAKE_DRILL_TAGS: "ok" (the default: tagged as the drill it is), "none", or "other" (another drill's id).
const FAKE_AWS = `#!/usr/bin/env bash
echo "aws $*" >>"$FAKE_LOG"
args="$*"
case "$1 $2" in
  "rds describe-db-instances")
    id=""
    while [[ $# -gt 0 ]]; do if [[ "$1" == "--db-instance-identifier" ]]; then id="$2"; fi; shift; done
    case "$args" in
      *DBInstanceClass*) printf 'db.t4g.small\\tschool-os-x\\tsg-1,sg-2\\tschool-os-x-pg16\\t2026-10-18T03:55:00+00:00\\t%s.abc.ap-south-1.rds.amazonaws.com\\n' "$id" ;;
      *DBInstanceStatus*) echo "\${FAKE_STATE:-available}" ;;
      *Endpoint.Address*) echo "$id.abc.ap-south-1.rds.amazonaws.com" ;;
      *DBInstanceArn*) echo "arn:aws:rds:ap-south-1:111122223333:db:$id" ;;
      *) echo "fake aws: unsupported describe: $args" >&2; exit 1 ;;
    esac
    ;;
  "rds list-tags-for-resource")
    arn=""
    while [[ $# -gt 0 ]]; do if [[ "$1" == "--resource-name" ]]; then arn="$2"; fi; shift; done
    id="\${arn##*:}"
    case "\${FAKE_DRILL_TAGS:-ok}" in
      ok) printf 'Purpose\\trestore-drill\\nDrillId\\t%s\\n' "$id" ;;
      other) printf 'Purpose\\trestore-drill\\nDrillId\\tschool-os-staging-drill-20260101t000000z\\n' ;;
      none) ;;
    esac
    ;;
  "rds restore-db-instance-to-point-in-time") echo '{}' ;;
  "rds delete-db-instance") if [[ -n "\${FAKE_DELETE_FAILS:-}" ]]; then echo 'InvalidDBInstanceState' >&2; exit 254; fi; echo '{}' ;;
  "rds generate-db-auth-token")
    host="" user=""
    while [[ $# -gt 0 ]]; do
      case "$1" in --hostname) host="$2" ;; --username) user="$2" ;; esac
      shift
    done
    echo "$host:5432/?Action=connect&DBUser=$user&X-Amz-Signature=fake"
    ;;
  "ssm get-parameters")
    printf '/x/app/DB_HOST\\tschool-os-staging.abc.ap-south-1.rds.amazonaws.com\\n/x/app/DB_NAME\\tschool_os\\n/x/app/DB_PORT\\t5432\\n'
    ;;
  "autoscaling describe-auto-scaling-groups") echo "\${FAKE_INSTANCE:-i-0abc123}" ;;
  "ssm start-session")
    port="$(printf '%s' "$args" | sed -n 's/.*localPortNumber=\\([0-9]*\\).*/\\1/p')"
    echo "Starting session with SessionId: ops-test-$port"
    echo "Waiting for connections..."
    exec node -e 'require("net").createServer((s)=>s.end()).listen(+process.argv[1],"127.0.0.1")' "$port"
    ;;
  "ssm terminate-session") exit 0 ;;
  *) echo "fake aws: unsupported: $*" >&2; exit 1 ;;
esac
`

function fakeVerify(outFile: string, exitCode: number) {
  return `
import { readFileSync, writeFileSync } from 'node:fs'
const e = process.env
const read = (file) => { try { return readFileSync(file, 'utf8') } catch { return undefined } }
writeFileSync(${JSON.stringify(outFile)}, JSON.stringify({
  env: Object.fromEntries(Object.entries(e).filter(([k]) => k.startsWith('VERIFY_') || k.startsWith('DB_'))),
  owner: read(e.VERIFY_OWNER_DB_PASSWORD_FILE), app: read(e.VERIFY_APP_DB_PASSWORD_FILE),
  source: read(e.VERIFY_SOURCE_DB_PASSWORD_FILE),
  awsVariables: Object.keys(e).filter((k) => k.toUpperCase().startsWith('AWS_')),
}))
console.log(${exitCode} ? 'FAIL  row counts' : 'PASS  every check')
process.exit(${exitCode})
`
}

const dirs: string[] = []
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true })
})

function setup({ verifyExit = 0 }: { verifyExit?: number } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'restore-drill-'))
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
  writeFileSync(join(pkg, 'dist', 'restore-verify.js'), fakeVerify(join(dir, 'out.json'), verifyExit))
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

function run(ctx: { dir: string; bin: string }, args: string[], env: Record<string, string> = {}) {
  const result = spawnSync(BASH, ['-c', PREPEND_FAKES, join(OPS_DIR, 'restore-drill.sh'), ...args], {
    cwd: ctx.dir,
    encoding: 'utf8',
    timeout: 90_000,
    env: {
      ...process.env,
      FAKE_BIN: ctx.bin,
      FAKE_LOG: join(ctx.dir, 'log'),
      POLL_SECONDS: '0',
      TUNNEL_WAIT_SECONDS: '20',
      LOCAL_PORT: freePort(),
      AWS_ACCESS_KEY_ID: 'AKIDCALLER',
      AWS_SECRET_ACCESS_KEY: 'caller-secret',
      AWS_PROFILE: 'operator',
      GITHUB_ACTIONS: '',
      ...env,
    },
  })
  const calls = readFileSync(join(ctx.dir, 'log'), 'utf8').trim().split('\n').filter(Boolean)
  const outFile = join(ctx.dir, 'out.json')
  return {
    status: result.status,
    stdout: result.stdout,
    stderr: result.stderr,
    calls,
    out: existsSync(outFile) ? JSON.parse(readFileSync(outFile, 'utf8')) : undefined,
  }
}

const MUTATING = /^aws (rds (restore|delete|create|modify|reboot|stop|start)|ec2 |s3 (rm|cp|mv)|s3api (put|delete))/
const DRILL = /school-os-staging-drill-\d{8}t\d{6}z/

describe.skipIf(!canRun)('restore-drill.sh', { timeout: 120_000 }, () => {
  it('is a dry run by default: describes the source, prints the plan and the teardown, creates nothing', () => {
    const result = run(setup(), ['staging'])
    expect(result.status, result.stderr).toBe(0)
    expect(result.stdout).toContain('DRY RUN (nothing is created')
    expect(result.stdout).toMatch(/new instance\s+school-os-staging-drill-\d{8}t\d{6}z/)
    expect(result.stdout).toContain('Purpose=restore-drill')
    expect(result.stdout).toMatch(
      /teardown\s+bash scripts\/ops\/restore-drill.sh staging --teardown school-os-staging-drill-/,
    )
    expect(result.stdout).toContain('DRY RUN: nothing was created.')
    expect(result.calls.filter((c) => MUTATING.test(c))).toEqual([])
    expect(result.calls).toEqual([
      expect.stringMatching(/^aws rds describe-db-instances .*--db-instance-identifier school-os-staging /),
    ])
  })

  it('restores a tagged copy with --confirm, waits for it, and prints the teardown', () => {
    const result = run(setup(), ['staging', '--confirm'])
    expect(result.status, result.stderr).toBe(0)
    const restore = result.calls.find((c) => c.startsWith('aws rds restore-db-instance-to-point-in-time'))!
    expect(restore).toContain('--source-db-instance-identifier school-os-staging ')
    expect(restore).toMatch(/--target-db-instance-identifier school-os-staging-drill-\d{8}t\d{6}z /)
    expect(restore).toContain('--vpc-security-group-ids sg-1 sg-2 ')
    expect(restore).toContain('--use-latest-restorable-time')
    for (const tag of [
      'Key=Purpose,Value=restore-drill',
      'Key=Environment,Value=staging',
      'Key=CreatedBy,Value=restore-drill.sh',
    ]) {
      expect(restore).toContain(tag)
    }
    expect(restore).toMatch(/Key=DrillId,Value=school-os-staging-drill-\d{8}t\d{6}z/)
    expect(restore).toContain('--no-publicly-accessible')
    expect(restore).toContain('--no-deletion-protection')
    expect(result.stdout).toMatch(/Available after [\d.]+ min/)
    expect(result.stdout).toMatch(/--teardown school-os-staging-drill-\d{8}t\d{6}z --confirm/)
    // Nothing was deleted: --teardown-after was not given.
    expect(result.calls.some((c) => c.startsWith('aws rds delete-db-instance'))).toBe(false)
  })

  it('passes --restore-time through, and refuses a time that is not UTC', () => {
    const ok = run(setup(), ['staging', '--restore-time', '2026-10-18T03:00:00Z', '--confirm'])
    expect(ok.status, ok.stderr).toBe(0)
    expect(ok.calls.find((c) => c.includes('restore-db-instance'))).toContain('--restore-time 2026-10-18T03:00:00Z')
    const bad = run(setup(), ['staging', '--restore-time', '2026-10-18 09:00', '--confirm'])
    expect(bad.status).toBe(2)
    expect(bad.calls).toEqual([])
  })

  it('refuses production with --confirm alone, and with both flags restores from production', () => {
    const refused = run(setup(), ['production', '--confirm'])
    expect(refused.status).toBe(2)
    expect(refused.stderr).toContain('--production-drill')
    expect(refused.calls).toEqual([])
    const dry = run(setup(), ['production'])
    expect(dry.status, dry.stderr).toBe(0)
    expect(dry.calls.filter((c) => MUTATING.test(c))).toEqual([])
    const both = run(setup(), ['production', '--confirm', '--production-drill'])
    expect(both.status, both.stderr).toBe(0)
    const restore = both.calls.find((c) => c.includes('restore-db-instance'))!
    expect(restore).toMatch(
      /--source-db-instance-identifier school-os-production --target-db-instance-identifier school-os-production-drill-/,
    )
  })

  it('refuses any other environment, CI, and the variables that would bypass the guards', () => {
    expect(run(setup(), ['dev', '--confirm']).status).toBe(2)
    expect(run(setup(), ['staging', '--confirm'], { GITHUB_ACTIONS: 'true' }).status).toBe(2)
    for (const name of ['SOURCE_DB_INSTANCE', 'ASG_NAME', 'DB_TUNNEL_DOCUMENT', 'PARAM_ROOT']) {
      const result = run(setup(), ['staging', '--confirm'], { [name]: 'school-os-production' })
      expect(result.status).toBe(2)
      expect(result.calls).toEqual([])
    }
  })

  it('--teardown-after deletes the drill instance it made, and only that one', () => {
    const result = run(setup(), ['staging', '--confirm', '--teardown-after'])
    expect(result.status, result.stderr).toBe(0)
    const deletes = result.calls.filter((c) => c.startsWith('aws rds delete-db-instance'))
    expect(deletes).toHaveLength(1)
    expect(deletes[0]).toMatch(DRILL)
    expect(deletes[0]).toContain('--skip-final-snapshot --delete-automated-backups')
  })

  it('--teardown never deletes the real database or anything without the drill tags', () => {
    const real = run(setup(), ['staging', '--teardown', 'school-os-staging', '--confirm'])
    expect(real.status).toBe(2)
    expect(real.calls).toEqual([])
    const other = run(setup(), ['staging', '--teardown', 'school-os-production-drill-20261018t030000z', '--confirm'])
    expect(other.status).toBe(2)
    const id = 'school-os-staging-drill-20261018t030000z'
    for (const tags of ['none', 'other']) {
      const result = run(setup(), ['staging', '--teardown', id, '--confirm'], { FAKE_DRILL_TAGS: tags })
      expect(result.status).toBe(2)
      expect(result.calls.some((c) => c.startsWith('aws rds delete-db-instance'))).toBe(false)
    }
    const dry = run(setup(), ['staging', '--teardown', id])
    expect(dry.status).toBe(0)
    expect(dry.stdout).toContain('DRY RUN: would delete')
    expect(dry.calls.some((c) => c.startsWith('aws rds delete-db-instance'))).toBe(false)
    const done = run(setup(), ['staging', '--teardown', id, '--confirm'])
    expect(done.status, done.stderr).toBe(0)
    expect(done.calls.filter((c) => c.startsWith('aws rds delete-db-instance'))).toEqual([
      `aws rds delete-db-instance --region ap-south-1 --db-instance-identifier ${id} --skip-final-snapshot --delete-automated-backups`,
    ])
  })

  it('--verify runs the release checks through two tunnels, a token per database, and no AWS credentials', () => {
    const ctx = setup()
    const result = run(ctx, ['staging', '--confirm', '--verify', `server-${SHA}.tgz`])
    expect(result.status, result.stderr + result.stdout).toBe(0)
    expect(result.stdout).toContain('PASS  every check')
    const sessions = result.calls.filter((c) => c.startsWith('aws ssm start-session'))
    expect(sessions).toHaveLength(2)
    expect(sessions.some((c) => c.includes('--document-name school-os-staging-db-tunnel'))).toBe(true)
    const toCopy = sessions.find((c) => c.includes('AWS-StartPortForwardingSessionToRemoteHost'))!
    expect(toCopy).toMatch(
      /host=school-os-staging-drill-\d{8}t\d{6}z\.abc\.ap-south-1\.rds\.amazonaws\.com,portNumber=5432/,
    )
    const out = result.out!
    expect(out.owner).toMatch(/drill-.*DBUser=migrator/)
    expect(out.app).toMatch(/drill-.*DBUser=app_user/)
    expect(out.source).toMatch(/^school-os-staging\.abc.*DBUser=migrator/)
    expect(out.env.VERIFY_DB_AUTH).toBe('password')
    expect(out.env.DB_HOST).toMatch(DRILL)
    expect(out.env.VERIFY_SOURCE_DB_HOST).toBe('school-os-staging.abc.ap-south-1.rds.amazonaws.com')
    expect(out.awsVariables).toEqual([])
  })

  it('exits 4 when the copy fails verification, and still prints the teardown', () => {
    const result = run(setup({ verifyExit: 1 }), ['staging', '--confirm', '--verify', `server-${SHA}.tgz`])
    expect(result.status).toBe(4)
    expect(result.stderr).toContain('FAILED verification')
    expect(result.stdout).toMatch(/--teardown school-os-staging-drill-\d{8}t\d{6}z --confirm/)
  })
  it('checks what --verify needs before creating anything (staging off: exit 3, no restore)', () => {
    const result = run(setup(), ['staging', '--confirm', '--verify', `server-${SHA}.tgz`], { FAKE_INSTANCE: 'None' })
    expect(result.status).toBe(3)
    expect(result.calls.some((c) => c.includes('restore-db-instance'))).toBe(false)
    const missing = run(setup(), ['staging', '--confirm', '--verify', 'server-nope.tgz'])
    expect(missing.status).toBe(2)
    expect(missing.calls.some((c) => c.includes('restore-db-instance'))).toBe(false)
    expect(run(setup(), ['staging', '--verify', '--confirm']).status).toBe(2)
  })

  it('refuses a restore time after the latest restorable time, before creating anything', () => {
    const result = run(setup(), ['staging', '--restore-time', '2026-10-18T04:30:00Z', '--confirm'])
    expect(result.status).toBe(2)
    expect(result.stderr).toContain('after the latest restorable time')
    expect(result.calls.some((c) => c.includes('restore-db-instance'))).toBe(false)
  })

  it('reports a failed delete as a failure, and keeps the teardown reminder', () => {
    const result = run(setup(), ['staging', '--confirm', '--teardown-after'], { FAKE_DELETE_FAILS: '1' })
    expect(result.status, result.stdout + result.stderr + result.calls.join(' | ')).toBe(1)
    expect(result.stderr).toContain('the delete of school-os-staging-drill-')
    expect(result.stderr).toMatch(/may still be running[\s\S]*--teardown school-os-staging-drill-/)
  })

  it('stops waiting when the restore fails, and prints the teardown', () => {
    for (const state of ['incompatible-restore', 'restore-error', 'failed']) {
      const result = run(setup(), ['staging', '--confirm'], { FAKE_STATE: state })
      expect(result.status).toBe(1)
      expect(result.stderr).toContain(`ended in state ${state}`)
      expect(result.stderr).toMatch(/--teardown school-os-staging-drill-/)
    }
  })

  it('compares up to the latest restorable time it read before restoring', () => {
    const ctx = setup()
    const result = run(ctx, ['staging', '--confirm', '--verify', `server-${SHA}.tgz`])
    expect(result.status, result.stderr).toBe(0)
    expect(result.out.env.VERIFY_RESTORE_POINT).toBe('2026-10-18T03:55:00+00:00')
    const explicit = run(setup(), [
      'staging',
      '--restore-time',
      '2026-10-18T03:00:00Z',
      '--confirm',
      '--verify',
      `server-${SHA}.tgz`,
    ])
    expect(explicit.out.env.VERIFY_RESTORE_POINT).toBe('2026-10-18T03:00:00Z')
  })

  it('refuses --latest with --restore-time, and an option missing its value', () => {
    expect(run(setup(), ['staging', '--latest', '--restore-time', '2026-10-18T03:00:00Z']).status).toBe(2)
    for (const args of [
      ['staging', '--restore-time'],
      ['staging', '--verify'],
      ['staging', '--teardown'],
    ]) {
      const result = run(setup(), args)
      expect(result.status).toBe(2)
      expect(result.calls).toEqual([])
    }
  })
})
