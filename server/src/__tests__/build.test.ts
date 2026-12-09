// The production build (server/scripts/build.mjs), built into a temporary directory.
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { readMigrationFiles, type MigrationFile } from '../db/migration-files'
import { parseMigrations } from '../db/migrator'
import { readAarambhJson } from '../db/seed/seed-files'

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
      entryPoints: {
        ...defaults.entryPoints,
        'migration-files': 'src/db/migration-files.ts',
        'seed-files': 'src/db/seed/seed-files.ts',
      },
      outdir,
      logLevel: 'silent',
    }),
  )
}, 60_000)

afterAll(() => rmSync(outdir, { recursive: true, force: true }))

/** Static and dynamic import specifiers in an esbuild ESM output file. */
function importsOf(code: string): string[] {
  // A bare `import "x"` counts only at the start of a statement, so a string such as 'import' inside an array
  // (the admissions lead sources) isn't read as an import.
  const found = [...code.matchAll(/(?:\bfrom\s*|\bimport\s*\(\s*|(?:^|[;\n{}])\s*import\s*)["']([^"']+)["']/g)].map(
    (m) => m[1]!,
  )
  return [...new Set(found)]
}

/** The output file and every chunk it imports, transitively (paths relative to outdir). */
function reachableFiles(entry: string): Set<string> {
  const seen = new Set<string>()
  const visit = (file: string) => {
    if (seen.has(file)) return
    seen.add(file)
    for (const spec of importsOf(readFileSync(join(outdir, file), 'utf8'))) {
      if (spec.startsWith('.')) visit(join(dirname(file), spec).replace(/\\/g, '/'))
    }
  }
  visit(entry)
  return seen
}

function reachableCode(entry: string): string {
  return [...reachableFiles(entry)].map((file) => readFileSync(join(outdir, file), 'utf8')).join('\n')
}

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

  it('builds dist/seed.js with the demo school embedded, exactly as committed', async () => {
    const bundled = (await import(/* @vite-ignore */ pathToFileURL(join(outdir, 'seed-files.js')).href)) as {
      readAarambhJson: () => string
    }
    expect(bundled.readAarambhJson()).toBe(readAarambhJson())
    expect(JSON.parse(bundled.readAarambhJson()).school.key).toBe('aarambh')
    // The seed entry reaches the embedded copy (in itself or a chunk it imports), not the file on disk.
    const seedCode = reachableCode('seed.js')
    expect(seedCode).toContain('Aarambh Public School')
    expect(seedCode).not.toContain('aarambh.json')
    expect(seedCode).not.toContain('readdirSync')
  })

  it.each(['seed.js', 'platform-owner.js'])(
    'dist/%s imports only node built-ins, its runtime dependencies and its own chunks (no src/)',
    (entry) => {
      const serverPackage = JSON.parse(readFileSync(join(import.meta.dirname, '..', '..', 'package.json'), 'utf8')) as {
        dependencies: Record<string, string>
      }
      const dependencies = Object.keys(serverPackage.dependencies)
      const specifiers = [...reachableFiles(entry)].flatMap((file) =>
        importsOf(readFileSync(join(outdir, file), 'utf8')),
      )
      expect(specifiers.length).toBeGreaterThan(0)
      const unexpected = specifiers.filter(
        (s) =>
          !s.startsWith('node:') &&
          !/^\.\.?\/(chunks\/)?[\w.-]+\.js$/.test(s) &&
          !dependencies.some((d) => s === d || s.startsWith(`${d}/`)),
      )
      expect(unexpected).toEqual([])
      expect(specifiers.filter((s) => /(^|\/)src\//.test(s))).toEqual([])
    },
  )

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
