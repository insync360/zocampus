// Reads the demo school's seed data, server/db/seed/aarambh.json, as text.
//
// In development and tests this reads the file. The production build replaces this whole module with one that returns
// the file's contents embedded at build time (server/scripts/build.mjs), as it does for the migrations: the release
// archive that scripts/ops/seed-remote.sh runs dist/seed.js from holds dist/, not server/db.
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { migrationsDir } from '../migration-files'

/** server/db/seed/aarambh.json (next to server/db/migrations). */
export function aarambhJsonPath(): string {
  return join(dirname(migrationsDir()), 'seed', 'aarambh.json')
}

export function readAarambhJson(): string {
  return readFileSync(aarambhJsonPath(), 'utf8')
}
