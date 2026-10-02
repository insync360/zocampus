// The production build (server/scripts/build.mjs), built into a temporary directory.
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { readMigrationFiles, type MigrationFile } from '../db/migration-files'
import { parseMigrations } from '../db/migrator'

const outdir = mkdtempSync(join(tmpdir(), 'school-os-build-'))

beforeAll(async () => {
  const buildScript = pathToFileURL(join(import.meta.dirname, '..', '..', 'scripts', 'build.mjs')).href
  const { serverBuildOptions } = (await import(/* @vite-ignore */ buildScript)) as {
    serverBuildOptions: (overrides: Record<string, unknown>) => { entryPoints: Record<string, string> }
  }
  const { build } = await import('esbuild')
  const defaults = serverBuildOptions({})
  await build(
    serverBuildOptions({
      entryPoints: { ...defaults.entryPoints, 'migration-files': 'src/db/migration-files.ts' },
      outdir,
      logLevel: 'silent',
    }),
  )
}, 60_000)

afterAll(() => rmSync(outdir, { recursive: true, force: true }))

describe('server build', () => {
  it('embeds exactly the migration files in the repository, byte for byte (same checksums)', async () => {
    const bundled = (await import(/* @vite-ignore */ pathToFileURL(join(outdir, 'migration-files.js')).href)) as {
      readMigrationFiles: () => MigrationFile[]
    }
    const fromDisk = parseMigrations(readMigrationFiles()).map(({ name, checksum }) => ({ name, checksum }))
    const embedded = parseMigrations(bundled.readMigrationFiles()).map(({ name, checksum }) => ({ name, checksum }))
    expect(embedded).toEqual(fromDisk)
    expect(embedded.length).toBeGreaterThan(0)
  })

  it('does not read the migrations directory at runtime', () => {
    expect(readFileSync(join(outdir, 'migrate.js'), 'utf8')).not.toContain('readdirSync')
    expect(readFileSync(join(outdir, 'index.js'), 'utf8')).not.toContain('readdirSync')
  })

  it('bundles Sentry into a lazily loaded chunk and imports no @sentry package at runtime', () => {
    const files = readdirSync(outdir, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.js'))
    for (const file of files) {
      const code = readFileSync(join(outdir, file), 'utf8')
      expect(code).not.toMatch(/from ["']@sentry\//)
      expect(code).not.toMatch(/import\(["']@sentry/)
      expect(code).not.toMatch(/require\(["']@sentry/)
    }
    const index = readFileSync(join(outdir, 'index.js'), 'utf8')
    expect(index).toMatch(/import\(["']\.\/chunks\//)
  })
})
