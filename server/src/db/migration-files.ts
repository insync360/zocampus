// Reads the SQL migration files from server/db/migrations.
//
// In development and tests this reads the directory. The production build replaces this whole module with one that
// returns the files' contents embedded at build time (server/scripts/build.mjs), because the release archive the
// servers boot from holds only dist/, package.json and node_modules (docs/backend/deploy.md), not server/db.
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

export interface MigrationFile {
  filename: string
  sql: string
}

/** server/db/migrations, found by walking up from this file. */
export function migrationsDir(): string {
  let dir = dirname(fileURLToPath(import.meta.url))
  for (;;) {
    const candidate = join(dir, 'db', 'migrations')
    if (existsSync(candidate)) return candidate
    const parent = dirname(dir)
    if (parent === dir) throw new Error('Could not find the db/migrations directory')
    dir = parent
  }
}

export function readMigrationFiles(): MigrationFile[] {
  const dir = migrationsDir()
  return readdirSync(dir)
    .filter((filename) => filename.endsWith('.sql'))
    .sort()
    .map((filename) => ({ filename, sql: readFileSync(join(dir, filename), 'utf8') }))
}
