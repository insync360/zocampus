// `npm run twa:manifest`: writes apps/android-twa/twa-manifest.json, the file Bubblewrap builds the Android project
// from, out of shared/appIdentity.ts, the school list and the release number, and the same for the staging test app
// (staging/twa-manifest.json, plus staging/assetlinks.json, which only staging serves). Run it after changing any of
// those; scripts/pwa/__tests__/install-files.test.ts fails while a committed file is out of date.
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { APP_IDENTITY, STAGING_APP_IDENTITY, type AppIdentity } from '../../shared/appIdentity.ts'
import { buildAssetLinks, buildTwaManifest, type TwaRelease } from '../../shared/installApp.ts'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
export const TWA_DIR = join(ROOT, 'apps/android-twa')

const json = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`

export function twaManifestText(dir: string = TWA_DIR, identity: AppIdentity = APP_IDENTITY): string {
  const schools = (JSON.parse(readFileSync(join(dir, 'schools.json'), 'utf8')) as { schools: string[] }).schools
  const release = JSON.parse(readFileSync(join(dir, 'release.json'), 'utf8')) as TwaRelease
  return json(buildTwaManifest(schools, release, identity))
}

export function stagingTwaManifestText(dir: string = TWA_DIR): string {
  return twaManifestText(dir, STAGING_APP_IDENTITY)
}

/** Staging's /.well-known/assetlinks.json: the test app and its test-only key, nothing else. */
export function stagingAssetLinksText(dir: string = TWA_DIR): string {
  const { sha256 } = JSON.parse(readFileSync(join(dir, 'staging/signing-fingerprints.json'), 'utf8')) as {
    sha256: string[]
  }
  return json(buildAssetLinks(sha256, STAGING_APP_IDENTITY))
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  for (const [file, text] of [
    ['twa-manifest.json', twaManifestText()],
    ['staging/twa-manifest.json', stagingTwaManifestText()],
    ['staging/assetlinks.json', stagingAssetLinksText()],
  ] as const) {
    writeFileSync(join(TWA_DIR, file), text)
    console.log(`Wrote apps/android-twa/${file}`)
  }
}
