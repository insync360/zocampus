// Fills the service worker in for one build (Prompt 38). public/sw.js is written by hand; at build time the lines
// between its two markers get this build's facts: a version (a hash of everything the build serves), the entry files
// index.html loads, and the files to keep for offline use. Pure functions, so tests can run them on text.
import { createHash } from 'node:crypto'
import { SHELL_FILES } from '../../shared/installApp.ts'

export { SHELL_FILES }

export interface SwBuild {
  /** Changes whenever anything the build serves changes: a new version is a new cache and an "Update available". */
  version: string
  /** The /assets/ files index.html loads. A page and a worker are the same build when these agree. */
  entry: string[]
  /** Kept at install, beside index.html itself. */
  precache: string[]
  /** The notification title when a push carries none. */
  appName: string
}

const BLOCK = /\/\* build:begin \*\/[\s\S]*?\/\* build:end \*\//

/** The /assets/ files a built index.html loads (script, stylesheet, modulepreload), in order, once each. */
export function entryOf(html: string): string[] {
  const found = new Set<string>()
  for (const match of html.matchAll(/\b(?:src|href)="(\/assets\/[^"?#]+)"/g)) found.add(match[1]!)
  return [...found]
}

/**
 * One version for the whole build: the name and bytes of every file it serves, and the worker's own source (without
 * the block this fills in).
 */
export function buildVersion(files: ReadonlyMap<string, string | Uint8Array>, workerSource: string): string {
  const hash = createHash('sha256')
  for (const name of [...files.keys()].sort()) {
    hash.update(name)
    hash.update('\0')
    hash.update(files.get(name)!)
    hash.update('\0')
  }
  hash.update(workerSource.replace(BLOCK, ''))
  return hash.digest('hex').slice(0, 16)
}

/** public/sw.js with this build's facts between its markers. Throws if the markers are gone. */
export function fillServiceWorker(source: string, build: SwBuild): string {
  if (!BLOCK.test(source)) throw new Error('public/sw.js has lost its /* build:begin */ … /* build:end */ block')
  if (build.entry.length === 0) throw new Error('index.html loads nothing from /assets/: is this a production build?')
  const bad = [...build.entry, ...build.precache].filter((p) => !/^\/[\w./-]+$/.test(p) || p.includes('..'))
  if (bad.length > 0) throw new Error(`Not plain paths: ${bad.join(', ')}`)
  return source.replace(BLOCK, () => `/* build:begin */\nconst BUILD = ${JSON.stringify(build)}\n/* build:end */`)
}
