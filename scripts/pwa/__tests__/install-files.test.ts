// The install files as they sit in the repo (Prompt 38): every icon and screenshot the manifest names exists with
// the pixel size it claims, index.html and the Android definition agree with shared/appIdentity.ts, the Play listing
// fits Play's limits, the service worker gets its build facts, and no signing key is in the tree.
import { execFileSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { APP_IDENTITY, STAGING_APP_IDENTITY } from '../../../shared/appIdentity'
import {
  APPLE_TOUCH_ICON,
  buildAssetLinks,
  buildWebManifest,
  INSTALL_ICONS,
  INSTALL_SCREENSHOTS,
  isSha256Fingerprint,
  NOTIFICATION_BADGE,
} from '../../../shared/installApp'
import { buildVersion, entryOf, fillServiceWorker, SHELL_FILES } from '../sw-build'
import { ASSET_LINKS_PATH, FINGERPRINTS_FILE, MANIFEST_PATH, readFingerprints } from '../vite-plugin'
import { stagingAssetLinksText, stagingTwaManifestText, twaManifestText } from '../write-twa-manifest'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..')
const read = (path: string) => readFileSync(join(ROOT, path), 'utf8')

/** Width and height from a PNG's header (the IHDR chunk is always first). */
function pngSize(path: string): { width: number; height: number } {
  const bytes = readFileSync(join(ROOT, path))
  expect(bytes.subarray(0, 8).toString('hex'), `${path} is a PNG`).toBe('89504e470d0a1a0a')
  expect(bytes.subarray(12, 16).toString('latin1')).toBe('IHDR')
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) }
}

describe('icons and screenshots', () => {
  it('every raster icon exists with the size the manifest gives it', () => {
    for (const icon of [...INSTALL_ICONS, APPLE_TOUCH_ICON, NOTIFICATION_BADGE]) {
      expect(pngSize(`public${icon.src}`), icon.src).toEqual({ width: icon.size, height: icon.size })
    }
  })

  it('every file the manifest names exists in public/', () => {
    const manifest = buildWebManifest()
    for (const { src } of [...manifest.icons, ...manifest.screenshots]) {
      expect(existsSync(join(ROOT, 'public', src)), src).toBe(true)
    }
  })

  it('every screenshot has the size the manifest gives it', () => {
    for (const shot of INSTALL_SCREENSHOTS) {
      expect(pngSize(`public${shot.src}`), shot.src).toEqual({ width: shot.width, height: shot.height })
    }
  })

  it('the vector icons are still the two the manifest lists', () => {
    expect(read('public/logo.svg')).toContain('<svg')
    expect(read('public/icon-maskable.svg')).toContain('<svg')
  })

  it('the Play listing art has Play’s sizes', () => {
    expect(pngSize('apps/android-twa/store/icon-512.png')).toEqual({ width: 512, height: 512 })
    expect(pngSize('apps/android-twa/store/feature-graphic-1024x500.png')).toEqual({ width: 1024, height: 500 })
    const shots = readdirSync(join(ROOT, 'apps/android-twa/store/screenshots')).filter((f) => f.endsWith('.png'))
    const phone = shots.filter((f) => f.startsWith('phone-'))
    // Play needs at least two phone screenshots, 16:9 or 9:16, each side 320 to 3840 px.
    expect(phone.length).toBeGreaterThanOrEqual(2)
    for (const file of phone) {
      expect(pngSize(`apps/android-twa/store/screenshots/${file}`), file).toEqual({ width: 1080, height: 1920 })
    }
  })
})

describe('index.html', () => {
  const html = read('index.html')

  it('links the manifest the build writes, and a PNG home-screen icon for iOS', () => {
    expect(html).toContain(`<link rel="manifest" href="/${MANIFEST_PATH}" />`)
    expect(html).toContain(`href="${APPLE_TOUCH_ICON.src}"`)
    expect(existsSync(join(ROOT, 'public', MANIFEST_PATH)), 'the manifest is generated, not a file in public/').toBe(
      false,
    )
  })

  it('names the installed app as the manifest does', () => {
    expect(html).toContain(`<meta name="apple-mobile-web-app-title" content="${APP_IDENTITY.shortName}" />`)
    expect(html).toContain(`<meta name="application-name" content="${APP_IDENTITY.name}" />`)
    expect(html).toContain(`<meta name="theme-color" content="${APP_IDENTITY.themeColor}" />`)
  })
})

describe('the offline page', () => {
  const html = read('public/offline.html')

  it('needs nothing from the network or from scripts', () => {
    expect(html).not.toMatch(/<script/i)
    expect(html).not.toMatch(/https?:\/\//)
    // Its one image is kept by the worker.
    const images = [...html.matchAll(/<img[^>]+src="([^"]+)"/g)].map((m) => m[1])
    expect(images).toEqual(['/logo.svg'])
    for (const src of images) expect(SHELL_FILES).toContain(src)
  })

  it('speaks the four app languages', () => {
    expect(html).toContain('You’re offline')
    expect(html).toContain('lang="hi"')
    expect(html).toContain('lang="kn"')
    expect(html).toContain('lang="te"')
    expect(html).toContain("'Noto Sans Telugu'")
  })
})

describe('the service worker’s build facts', () => {
  const source = read('public/sw.js')
  const html =
    '<link rel="modulepreload" href="/assets/vendor-1a2b.js"><script type="module" crossorigin src="/assets/index-9f8e.js"></script>' +
    '<link rel="stylesheet" crossorigin href="/assets/index-77aa.css"><link rel="icon" href="/logo.svg">'

  it('finds the entry files a built index.html loads', () => {
    expect(entryOf(html)).toEqual(['/assets/vendor-1a2b.js', '/assets/index-9f8e.js', '/assets/index-77aa.css'])
    expect(entryOf('<script type="module" src="/src/main.tsx"></script>')).toEqual([])
  })

  it('fills the block between the markers and nothing else', () => {
    const build = {
      version: 'abc123',
      entry: entryOf(html),
      precache: [...SHELL_FILES, ...entryOf(html)],
      appName: 'ZoCampus',
    }
    const filled = fillServiceWorker(source, build)
    expect(filled).toContain(`const BUILD = ${JSON.stringify(build)}`)
    expect(filled).not.toContain("version: 'dev'")
    const outside = (text: string) => text.replace(/\/\* build:begin \*\/[\s\S]*?\/\* build:end \*\//, '')
    expect(outside(filled)).toBe(outside(source))
    // What it produces is a script a browser can load.
    expect(() => new Function(filled.replace(/\bself\b/g, 'globalThis.__sw'))).not.toThrow()
  })

  it('refuses a build with no entry files, odd paths or a worker without the markers', () => {
    const build = { version: 'v', entry: ['/assets/a.js'], precache: ['/offline.html'], appName: 'ZoCampus' }
    expect(() => fillServiceWorker(source, { ...build, entry: [] })).toThrow(/production build/)
    expect(() => fillServiceWorker(source, { ...build, precache: ['/a b'] })).toThrow(/plain paths/)
    expect(() => fillServiceWorker(source, { ...build, entry: ['/assets/../api/v1/me'] })).toThrow(/plain paths/)
    expect(() => fillServiceWorker('self.addEventListener("fetch", () => {})', build)).toThrow(/build:begin/)
  })

  it('gives a new version when any served file or the worker changes, and the same one otherwise', () => {
    const files = new Map([
      ['index.html', '<html>1</html>'],
      ['assets/index-9f8e.js', 'console.log(1)'],
    ])
    const version = buildVersion(files, source)
    expect(version).toMatch(/^[0-9a-f]{16}$/)
    expect(buildVersion(new Map([...files].reverse()), source)).toBe(version)
    expect(buildVersion(new Map([...files, ['logo.svg', '<svg/>']]), source)).not.toBe(version)
    expect(buildVersion(new Map([...files, ['index.html', '<html>2</html>']]), source)).not.toBe(version)
    expect(buildVersion(files, `${source}\n// changed`)).not.toBe(version)
    // The block the build fills in is not part of the worker's own identity.
    expect(
      buildVersion(
        files,
        fillServiceWorker(source, { version: 'x', entry: ['/assets/a.js'], precache: [], appName: 'Z' }),
      ),
    ).toBe(version)
  })

  it('keeps for offline use only files that exist in public/ (or that the build writes)', () => {
    for (const path of SHELL_FILES) {
      if (path === `/${MANIFEST_PATH}`) continue
      expect(existsSync(join(ROOT, 'public', path)), path).toBe(true)
    }
  })
})

describe('Digital Asset Links in the repo', () => {
  it('is served from /.well-known/assetlinks.json with a .json name, so the bucket serves it as JSON', () => {
    expect(ASSET_LINKS_PATH).toBe('.well-known/assetlinks.json')
  })

  it('holds only well-formed fingerprints (none until the owner has a signing key)', () => {
    const fingerprints = readFingerprints(ROOT)
    for (const f of fingerprints) expect(isSha256Fingerprint(f), f).toBe(true)
    expect(() => buildAssetLinks(fingerprints)).not.toThrow()
    expect(Object.keys(JSON.parse(read(FINGERPRINTS_FILE)) as object)).toEqual(['sha256'])
  })
})

describe('the Android project definition', () => {
  it('is up to date with the identity, the school list and the release (npm run twa:manifest)', () => {
    expect(read('apps/android-twa/twa-manifest.json')).toBe(twaManifestText())
  })

  it('is another app for staging, up to date too, and neither names the other', () => {
    const production = read('apps/android-twa/twa-manifest.json')
    const staging = read('apps/android-twa/staging/twa-manifest.json')
    expect(staging).toBe(stagingTwaManifestText())
    expect(JSON.parse(staging)).toMatchObject({
      packageId: 'in.zocampus.app.staging',
      name: 'ZoCampus Test',
      host: 'app.staging.zocampus.in',
      additionalTrustedOrigins: ['aarambh.staging.zocampus.in'],
    })
    expect(STAGING_APP_IDENTITY.shortName.length).toBeLessThanOrEqual(12)
    expect(production).not.toContain('staging')
    expect(JSON.parse(production)).toMatchObject({ packageId: 'in.zocampus.app', host: 'app.zocampus.in' })
  })

  it('trusts the test app on staging only: its links are a file of their own, never in the build', () => {
    const links = read('apps/android-twa/staging/assetlinks.json')
    expect(links).toBe(stagingAssetLinksText())
    const parsed = JSON.parse(links) as ReturnType<typeof buildAssetLinks>
    expect(parsed).toHaveLength(1)
    expect(parsed[0]!.target.package_name).toBe('in.zocampus.app.staging')
    const testKeys = parsed[0]!.target.sha256_cert_fingerprints
    expect(testKeys).toHaveLength(1)
    const built = JSON.stringify(buildAssetLinks(readFingerprints(ROOT)))
    expect(built).not.toContain('staging')
    for (const key of testKeys) expect(built).not.toContain(key)
  })

  it('lists schools as subdomain labels', () => {
    const { schools } = JSON.parse(read('apps/android-twa/schools.json')) as { schools: string[] }
    expect(schools.length).toBeGreaterThan(0)
    for (const school of schools) expect(school).toMatch(/^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/)
  })

  it('keeps signing keys and build output out of git', () => {
    const ignore = read('apps/android-twa/.gitignore')
    for (const pattern of ['*.jks', '*.keystore', '*.aab', '*.apk', 'keystore.properties'])
      expect(ignore).toContain(pattern)
    const tracked = execFileSync('git', ['ls-files'], { cwd: ROOT, encoding: 'utf8' }).split('\n')
    const keys = tracked.filter((f) => /\.(jks|keystore|p12|pfx|aab|apk)$/i.test(f) || /keystore\.properties$/i.test(f))
    expect(keys).toEqual([])
  })
})

describe('the Play listing', () => {
  const listing = JSON.parse(read('apps/android-twa/store/listing.json')) as {
    defaultLanguage: string
    contactEmail: string
    privacyPolicyUrl: string
    listings: Record<string, { title: string; shortDescription: string; fullDescription: string }>
  }

  it('is written in English, Hindi and Kannada', () => {
    expect(Object.keys(listing.listings).sort()).toEqual(['en-IN', 'hi-IN', 'kn-IN'])
    expect(listing.defaultLanguage).toBe('en-IN')
  })

  it('fits Play’s limits in every language', () => {
    for (const [lang, text] of Object.entries(listing.listings)) {
      expect(text.title, lang).toBe(APP_IDENTITY.name)
      expect([...text.title].length, lang).toBeLessThanOrEqual(30)
      expect([...text.shortDescription].length, `${lang} short description`).toBeLessThanOrEqual(80)
      expect([...text.fullDescription].length, `${lang} full description`).toBeLessThanOrEqual(4000)
      expect(text.fullDescription.length).toBeGreaterThan(400)
    }
  })

  it('uses the identity’s contact and privacy addresses', () => {
    expect(listing.contactEmail).toBe(APP_IDENTITY.supportEmail)
    expect(listing.privacyPolicyUrl).toBe(APP_IDENTITY.privacyPolicyUrl)
  })

  it('makes no claim Play forbids in listing text', () => {
    for (const text of Object.values(listing.listings)) {
      const all = `${text.title} ${text.shortDescription} ${text.fullDescription}`
      expect(all).not.toMatch(/\b(best|#1|number one|free|top rated|award)\b/i)
    }
  })
})
