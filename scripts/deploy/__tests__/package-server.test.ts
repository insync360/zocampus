// Runs package-server.sh as the deploy workflow does, with a fake `npm` first on PATH (no network): the fake writes a
// node_modules tree big enough that the archive listing overflows a pipe buffer, which is what made the script's last
// line (`tar -tzf … | head`) die of SIGPIPE (exit 141) under `set -o pipefail`.
import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, describe, expect, it } from 'vitest'

const DEPLOY_DIR = fileURLToPath(new URL('..', import.meta.url))
const GIT_BASH = 'C:/Program Files/Git/bin/bash.exe'
// On Windows, plain "bash" may resolve to WSL; use Git Bash, which the scripts are written for (as on CI's Linux).
const BASH = process.platform === 'win32' ? GIT_BASH : 'bash'
const canRun = process.platform !== 'win32' || existsSync(GIT_BASH)

const PREPEND_FAKES =
  'if command -v cygpath >/dev/null; then fakes="$(cygpath -u "$FAKE_BIN")"; else fakes="$FAKE_BIN"; fi; ' +
  'PATH="$fakes:$PATH" exec bash "$0" "$@"'

// `npm ci --omit=dev --workspace=…`: create a production node_modules with many files and long names.
const FAKE_NPM = `#!/usr/bin/env bash
echo "npm $*" >>"$FAKE_LOG"
for p in $(seq 1 40); do
  d="node_modules/fake-package-with-a-fairly-long-name-$p/lib/some/nested/directory"
  mkdir -p "$d"
  for f in $(seq 1 60); do : >"$d/module-file-with-a-long-descriptive-name-$f.js"; done
done
`

const SHA = 'c'.repeat(40)
const PEM = '-----BEGIN CERTIFICATE-----\nAAAA\n-----END CERTIFICATE-----\n'
const dirs: string[] = []
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true })
})

describe.skipIf(!canRun)('package-server.sh', () => {
  it('packages an archive with thousands of files and exits 0', () => {
    const dir = mkdtempSync(join(tmpdir(), 'package-server-'))
    dirs.push(dir)
    const repo = join(dir, 'repo')
    mkdirSync(join(repo, 'server', 'dist'), { recursive: true })
    writeFileSync(join(repo, 'package.json'), '{"name":"school-os","workspaces":["server"]}\n')
    writeFileSync(join(repo, 'package-lock.json'), '{}\n')
    writeFileSync(join(repo, 'server', 'package.json'), '{"name":"@school-os/server","type":"module"}\n')
    writeFileSync(join(repo, 'server', 'dist', 'index.js'), 'console.log("hi")\n')
    mkdirSync(join(repo, 'server', 'certs'))
    writeFileSync(join(repo, 'server', 'certs', 'rds-global-bundle.pem'), PEM)
    const bin = join(dir, 'bin')
    mkdirSync(bin)
    writeFileSync(join(bin, 'npm'), FAKE_NPM)
    chmodSync(join(bin, 'npm'), 0o755)
    const out = join(dir, 'out')

    const result = spawnSync(
      BASH,
      // Relative to the repo: Git Bash's tar would read "C:/..." as a remote host.
      ['-c', PREPEND_FAKES, join(DEPLOY_DIR, 'package-server.sh'), SHA, '../out'],
      {
        cwd: repo,
        encoding: 'utf8',
        timeout: 120_000,
        env: { ...process.env, FAKE_BIN: bin, FAKE_LOG: join(dir, 'log') },
      },
    )

    expect(result.status, result.stderr).toBe(0)
    expect(result.stdout).toContain(`Packaged ../out/server-${SHA}.tgz`)
    expect(existsSync(join(out, `server-${SHA}.tgz`))).toBe(true)
    // It still logs the first 20 entries of the listing (2,400 files: far more than a pipe buffer's worth of names).
    const listing = result.stdout.split('Packaged')[1]!.trim().split('\n').slice(1)
    expect(listing).toHaveLength(20)
    expect(listing.every((entry) => entry.startsWith('./'))).toBe(true)

    // The CA bundle ships at certs/rds-global-bundle.pem (DB_SSL_CA on the servers), byte for byte.
    const extracted = join(dir, 'extracted')
    mkdirSync(extracted)
    const untar = spawnSync(BASH, ['-c', `tar -xzf ../out/server-${SHA}.tgz -C ../extracted`], { cwd: repo })
    expect(untar.status).toBe(0)
    expect(readFileSync(join(extracted, 'certs', 'rds-global-bundle.pem'), 'utf8')).toBe(PEM)
    expect(existsSync(join(extracted, 'dist', 'index.js'))).toBe(true)
    expect(readFileSync(join(extracted, 'REVISION'), 'utf8').trim()).toBe(SHA)
  }, 180_000)

  function packageWith(setup: (repo: string, bin: string) => void) {
    const dir = mkdtempSync(join(tmpdir(), 'package-server-'))
    dirs.push(dir)
    const repo = join(dir, 'repo')
    mkdirSync(join(repo, 'server', 'dist'), { recursive: true })
    writeFileSync(join(repo, 'package.json'), '{"name":"school-os","workspaces":["server"]}\n')
    writeFileSync(join(repo, 'package-lock.json'), '{}\n')
    writeFileSync(join(repo, 'server', 'package.json'), '{"name":"@school-os/server","type":"module"}\n')
    writeFileSync(join(repo, 'server', 'dist', 'index.js'), 'console.log("hi")\n')
    const bin = join(dir, 'bin')
    mkdirSync(bin)
    writeFileSync(
      join(bin, 'npm'),
      '#!/usr/bin/env bash\nmkdir -p node_modules/pure/lib && : >node_modules/pure/lib/index.js\n',
    )
    chmodSync(join(bin, 'npm'), 0o755)
    setup(repo, bin)
    return spawnSync(BASH, ['-c', PREPEND_FAKES, join(DEPLOY_DIR, 'package-server.sh'), SHA, '../out'], {
      cwd: repo,
      encoding: 'utf8',
      timeout: 120_000,
      env: { ...process.env, FAKE_BIN: bin, FAKE_LOG: join(dir, 'log') },
    })
  }

  it('refuses to package without the RDS CA bundle', () => {
    const result = packageWith(() => {})
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('rds-global-bundle.pem is missing')
  }, 60_000)

  it('refuses to package a native addon', () => {
    const result = packageWith((repo, bin) => {
      mkdirSync(join(repo, 'server', 'certs'))
      writeFileSync(join(repo, 'server', 'certs', 'rds-global-bundle.pem'), PEM)
      writeFileSync(
        join(bin, 'npm'),
        '#!/usr/bin/env bash\nmkdir -p node_modules/native/build/Release && : >node_modules/native/build/Release/addon.node\n',
      )
    })
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('native modules in the production dependencies')
    expect(result.stderr).toContain('addon.node')
  }, 60_000)
})
