// `npm run twa:manifest`: writes apps/android-twa/twa-manifest.json, the file Bubblewrap builds the Android project
// from, out of shared/appIdentity.ts, the school list and the release number. Run it after changing any of those;
// scripts/pwa/__tests__/install-files.test.ts fails while the committed file is out of date.
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildTwaManifest, type TwaRelease } from '../../shared/installApp.ts'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
export const TWA_DIR = join(ROOT, 'apps/android-twa')

export function twaManifestText(dir: string = TWA_DIR): string {
  const schools = (JSON.parse(readFileSync(join(dir, 'schools.json'), 'utf8')) as { schools: string[] }).schools
  const release = JSON.parse(readFileSync(join(dir, 'release.json'), 'utf8')) as TwaRelease
  return `${JSON.stringify(buildTwaManifest(schools, release), null, 2)}\n`
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  writeFileSync(join(TWA_DIR, 'twa-manifest.json'), twaManifestText())
  console.log('Wrote apps/android-twa/twa-manifest.json')
}
