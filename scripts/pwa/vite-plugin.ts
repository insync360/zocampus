// Writes the install files into every build (Prompt 38), from shared/appIdentity.ts:
//
// - /manifest.webmanifest (shared/installApp.ts buildWebManifest), also served by `npm run dev`;
// - /.well-known/assetlinks.json, from the signing fingerprints in apps/android-twa/signing-fingerprints.json;
// - /.well-known/apple-app-site-association (iOS universal links), with a placeholder Team ID that
//   scripts/deploy/publish-app.sh replaces with APPLE_TEAM_ID, or the file isn't published at all;
// - /sw.js with this build's version, entry files and offline list filled in (sw-build.ts).
//
// All three go out through the usual publish script as plain files in the app bucket: no infrastructure change.
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import type { Plugin } from 'vite'
import { APP_IDENTITY } from '../../shared/appIdentity.ts'
import {
  APPLE_TEAM_ID_PLACEHOLDER,
  buildAppleAppSiteAssociation,
  buildAssetLinks,
  buildWebManifest,
} from '../../shared/installApp.ts'
import { buildVersion, entryOf, fillServiceWorker, SHELL_FILES } from './sw-build.ts'

export const MANIFEST_PATH = 'manifest.webmanifest'
export const ASSET_LINKS_PATH = '.well-known/assetlinks.json'
/** No extension: Apple requires exactly this name. The publish step uploads it as application/json. */
export const APPLE_APP_SITE_ASSOCIATION_PATH = '.well-known/apple-app-site-association'
export const FINGERPRINTS_FILE = 'apps/android-twa/signing-fingerprints.json'

/** The signing certificates the website vouches for. Public values; the keys themselves never enter the repo. */
export function readFingerprints(root: string): string[] {
  const file = join(root, FINGERPRINTS_FILE)
  const parsed: unknown = JSON.parse(readFileSync(file, 'utf8'))
  const list = (parsed as { sha256?: unknown }).sha256
  if (!Array.isArray(list) || list.some((f) => typeof f !== 'string')) {
    throw new Error(`${file}: expected { "sha256": ["AA:BB:…"] }`)
  }
  return list as string[]
}

function filesUnder(dir: string, base = dir): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name)
    return statSync(path).isDirectory() ? filesUnder(path, base) : [relative(base, path).replace(/\\/g, '/')]
  })
}

export function installFiles(): Plugin {
  let root = process.cwd()
  let outDir = 'dist'
  let building = false
  const manifestText = () => `${JSON.stringify(buildWebManifest(APP_IDENTITY), null, 2)}\n`
  const assetLinksText = () => `${JSON.stringify(buildAssetLinks(readFingerprints(root), APP_IDENTITY), null, 2)}\n`
  const appleText = () =>
    `${JSON.stringify(buildAppleAppSiteAssociation(APPLE_TEAM_ID_PLACEHOLDER, APP_IDENTITY), null, 2)}\n`
  return {
    name: 'school-os:install-files',
    configResolved(config) {
      root = config.root
      outDir = resolve(config.root, config.build.outDir)
      building = config.command === 'build'
    },
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const path = (req.url ?? '').split('?')[0]
        if (path === `/${MANIFEST_PATH}`) {
          res.setHeader('Content-Type', 'application/manifest+json')
          res.end(manifestText())
        } else if (path === `/${ASSET_LINKS_PATH}`) {
          res.setHeader('Content-Type', 'application/json')
          res.end(assetLinksText())
        } else if (path === `/${APPLE_APP_SITE_ASSOCIATION_PATH}`) {
          res.setHeader('Content-Type', 'application/json')
          res.end(appleText())
        } else next()
      })
    },
    generateBundle() {
      this.emitFile({ type: 'asset', fileName: MANIFEST_PATH, source: manifestText() })
      this.emitFile({ type: 'asset', fileName: ASSET_LINKS_PATH, source: assetLinksText() })
      this.emitFile({ type: 'asset', fileName: APPLE_APP_SITE_ASSOCIATION_PATH, source: appleText() })
    },
    // After Vite has copied public/ into the build: now every served file exists and can be hashed.
    closeBundle() {
      if (!building) return
      const source = readFileSync(join(root, 'public/sw.js'), 'utf8')
      const html = readFileSync(join(outDir, 'index.html'), 'utf8')
      const entry = entryOf(html)
      const files = new Map<string, Uint8Array>()
      for (const name of filesUnder(outDir)) {
        // The worker itself is hashed from its source, without the build block it is about to receive.
        if (name !== 'sw.js') files.set(name, readFileSync(join(outDir, name)))
      }
      const precache = [...SHELL_FILES, ...entry]
      const missing = precache.filter((p) => !files.has(p.slice(1)))
      if (missing.length > 0) throw new Error(`The build lacks files the service worker keeps: ${missing.join(', ')}`)
      writeFileSync(
        join(outDir, 'sw.js'),
        fillServiceWorker(source, {
          version: buildVersion(files, source),
          entry,
          precache,
          appName: APP_IDENTITY.name,
        }),
      )
    },
  }
}
