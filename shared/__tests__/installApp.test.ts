// The install files (Prompt 38): the web app manifest, Digital Asset Links and the Android wrapper's definition are
// built from one identity, are right on every school's subdomain, and never carry a signing secret.
import { describe, expect, it } from 'vitest'
import { APP_IDENTITY, appHost, playStoreUrl, type AppIdentity } from '@shared/appIdentity'
import {
  APPLE_TOUCH_ICON,
  buildAssetLinks,
  buildTwaManifest,
  buildWebManifest,
  INSTALL_ICONS,
  INSTALL_SCREENSHOTS,
  isSha256Fingerprint,
  NOTIFICATION_BADGE,
} from '@shared/installApp'
import { RESERVED_SUBDOMAINS, subdomainProblem } from '@shared/onboarding'

const FINGERPRINT = Array.from({ length: 32 }, (_, i) => (i + 16).toString(16).toUpperCase().padStart(2, '0')).join(':')
const live: AppIdentity = { ...APP_IDENTITY, playStoreLive: true as false }

describe('the app identity', () => {
  it('fits the limits of the places it is shown', () => {
    expect(APP_IDENTITY.name.length).toBeLessThanOrEqual(30) // the Play listing title
    expect(APP_IDENTITY.shortName.length).toBeLessThanOrEqual(12) // under a home-screen icon
    expect(APP_IDENTITY.description.length).toBeLessThanOrEqual(300)
  })

  it('has an Android application id that is the reverse of the product domain', () => {
    expect(APP_IDENTITY.packageId).toMatch(/^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/)
    expect(APP_IDENTITY.packageId.split('.').slice(0, 2).reverse().join('.')).toBe(APP_IDENTITY.baseDomain)
    expect(playStoreUrl()).toBe('https://play.google.com/store/apps/details?id=in.zocampus.app')
  })

  it('opens an address no school can take, so the server treats it as the root address', () => {
    expect(appHost()).toBe('app.zocampus.in')
    expect(RESERVED_SUBDOMAINS).toContain(APP_IDENTITY.appLabel)
    expect(subdomainProblem(APP_IDENTITY.appLabel)).not.toBeNull()
  })

  it('is not marked as live on Play before the listing exists', () => {
    // Flip this (and this test) only once the listing is public: docs/backend/play-store.md, "After the app is live".
    expect(APP_IDENTITY.playStoreLive).toBe(false)
  })
})

describe('the web app manifest', () => {
  const manifest = buildWebManifest()

  it('has what a browser needs to offer an install', () => {
    expect(manifest.name).toBe(APP_IDENTITY.name)
    expect(manifest.short_name).toBe(APP_IDENTITY.shortName)
    expect(manifest.display).toBe('standalone')
    expect(manifest.theme_color).toBe(APP_IDENTITY.themeColor)
    expect(manifest.background_color).toBe(APP_IDENTITY.backgroundColor)
    for (const colour of [manifest.theme_color, manifest.background_color]) expect(colour).toMatch(/^#[0-9A-F]{6}$/)
    const sizes = (purpose: string) =>
      manifest.icons.filter((i) => i.purpose === purpose && i.type === 'image/png').map((i) => i.sizes)
    expect(sizes('any')).toEqual(expect.arrayContaining(['192x192', '512x512']))
    expect(sizes('maskable')).toEqual(expect.arrayContaining(['192x192', '512x512']))
    expect(sizes('monochrome').length).toBeGreaterThan(0)
  })

  it('is right on every school subdomain: every address is relative to the origin, and it names no school', () => {
    expect(manifest.id).toBe('/')
    expect(manifest.scope).toBe('/')
    expect(manifest.start_url.startsWith('/')).toBe(true)
    const addresses = [
      manifest.id,
      manifest.start_url,
      manifest.scope,
      ...manifest.icons.map((i) => i.src),
      ...manifest.screenshots.map((s) => s.src),
    ]
    for (const address of addresses) {
      expect(address, address).toMatch(/^\/(?!\/)/)
      expect(address).not.toContain('zocampus.in')
    }
    // Resolved on two schools, the start address stays inside each school's own scope.
    for (const origin of ['https://aarambh.zocampus.in', 'https://pilot-one.zocampus.in']) {
      const start = new URL(manifest.start_url, `${origin}/manifest.webmanifest`)
      const scope = new URL(manifest.scope, `${origin}/manifest.webmanifest`)
      expect(start.origin).toBe(origin)
      expect(start.href.startsWith(scope.href)).toBe(true)
    }
    expect(JSON.stringify(manifest)).not.toMatch(/Aarambh/i)
  })

  it('describes each icon and screenshot with one purpose and its real size', () => {
    for (const icon of manifest.icons) {
      expect(icon.purpose).toMatch(/^(any|maskable|monochrome)$/)
      expect(icon.sizes).toMatch(/^(\d+x\d+|any)$/)
    }
    expect(new Set(manifest.icons.map((i) => i.src)).size).toBe(manifest.icons.length)
    const narrow = manifest.screenshots.filter((s) => s.form_factor === 'narrow')
    const wide = manifest.screenshots.filter((s) => s.form_factor === 'wide')
    expect(narrow.length).toBeGreaterThanOrEqual(2)
    expect(wide.length).toBeGreaterThanOrEqual(1)
    // Chrome wants one shape per form factor.
    expect(new Set(narrow.map((s) => s.sizes)).size).toBe(1)
    for (const shot of manifest.screenshots) expect(shot.label.length).toBeGreaterThan(0)
  })

  it('points Android at the Play app only once it is live', () => {
    expect(manifest.prefer_related_applications).toBe(false)
    expect(manifest.related_applications).toEqual([])
    const after = buildWebManifest(live)
    expect(after.prefer_related_applications).toBe(true)
    expect(after.related_applications).toEqual([
      { platform: 'play', id: 'in.zocampus.app', url: 'https://play.google.com/store/apps/details?id=in.zocampus.app' },
    ])
  })

  it('lists icons and screenshots with sensible sizes', () => {
    for (const icon of [...INSTALL_ICONS, APPLE_TOUCH_ICON, NOTIFICATION_BADGE]) {
      expect(icon.src).toMatch(/^\/icons\/[\w-]+\.png$/)
      expect(icon.size).toBeGreaterThanOrEqual(96)
    }
    for (const shot of INSTALL_SCREENSHOTS) {
      expect(shot.src).toMatch(/^\/screenshots\/[\w-]+\.png$/)
      // Play and Chrome both refuse a long side more than 2.3 times the short one, and anything under 320 px.
      const [short, long] = [Math.min(shot.width, shot.height), Math.max(shot.width, shot.height)]
      expect(short).toBeGreaterThanOrEqual(320)
      expect(long / short).toBeLessThanOrEqual(2.3)
    }
  })
})

describe('Digital Asset Links', () => {
  it('recognises a certificate fingerprint as Play Console prints it', () => {
    expect(isSha256Fingerprint(FINGERPRINT)).toBe(true)
    for (const bad of [
      '',
      FINGERPRINT.toLowerCase(),
      FINGERPRINT.replace(/:/g, ''),
      FINGERPRINT.slice(3), // 31 pairs
      `${FINGERPRINT}:AA`, // 33 pairs
      FINGERPRINT.replace('1', 'G'),
      'REPLACE_ME',
      undefined,
      42,
    ]) {
      expect(isSha256Fingerprint(bad), String(bad)).toBe(false)
    }
  })

  it('is one statement for our package with the handle-all-urls relation', () => {
    expect(buildAssetLinks([FINGERPRINT])).toEqual([
      {
        relation: ['delegate_permission/common.handle_all_urls'],
        target: { namespace: 'android_app', package_name: 'in.zocampus.app', sha256_cert_fingerprints: [FINGERPRINT] },
      },
    ])
  })

  it('carries every signing certificate (Play app signing and the upload key)', () => {
    const second = FINGERPRINT.replace(/^10/, 'FF')
    expect(buildAssetLinks([FINGERPRINT, second])[0]!.target.sha256_cert_fingerprints).toEqual([FINGERPRINT, second])
  })

  it('links nothing while there is no key: an empty list, never a made-up fingerprint', () => {
    expect(buildAssetLinks([])).toEqual([])
  })

  it('refuses a malformed or repeated fingerprint rather than publishing it', () => {
    expect(() => buildAssetLinks(['REPLACE_WITH_SHA256'])).toThrow(/fingerprints/)
    expect(() => buildAssetLinks([FINGERPRINT.toLowerCase()])).toThrow()
    expect(() => buildAssetLinks([FINGERPRINT, FINGERPRINT])).toThrow(/twice/)
  })
})

describe('the Android wrapper definition', () => {
  const twa = buildTwaManifest(['aarambh', 'pilot-one'], { versionCode: 3, versionName: '1.0.2' })

  it('opens the root address and trusts each school address', () => {
    expect(twa.packageId).toBe('in.zocampus.app')
    expect(twa.host).toBe('app.zocampus.in')
    expect(twa.startUrl).toBe('/?source=twa')
    expect(twa.fullScopeUrl).toBe('https://app.zocampus.in/')
    expect(twa.webManifestUrl).toBe('https://app.zocampus.in/manifest.webmanifest')
    expect(twa.additionalTrustedOrigins).toEqual(['aarambh.zocampus.in', 'pilot-one.zocampus.in'])
  })

  it('uses the same name, colours and icons as the web install', () => {
    const manifest = buildWebManifest()
    expect(twa.name).toBe(manifest.name)
    expect(twa.launcherName).toBe(manifest.short_name)
    expect(twa.themeColor).toBe(manifest.theme_color)
    expect(twa.backgroundColor).toBe(manifest.background_color)
    const icons = manifest.icons.map((i) => `https://app.zocampus.in${i.src}`)
    for (const key of ['iconUrl', 'maskableIconUrl', 'monochromeIconUrl'] as const) expect(icons).toContain(twa[key])
  })

  it('shows web push through the app and carries the release numbers', () => {
    expect(twa.enableNotifications).toBe(true)
    expect(twa.appVersionCode).toBe(3)
    expect(twa.appVersionName).toBe('1.0.2')
    expect(twa.minSdkVersion).toBeGreaterThanOrEqual(21)
  })

  it('holds no signing secret: a path to a git-ignored key file and an alias, nothing else', () => {
    expect(twa.signingKey).toEqual({ path: './upload-keystore.jks', alias: 'upload' })
    expect(twa.fingerprints).toEqual([])
    expect(JSON.stringify(twa)).not.toMatch(/password|storepass|keypass|secret/i)
  })

  it('refuses a school list that is not subdomain labels', () => {
    expect(() => buildTwaManifest(['aarambh.zocampus.in'], { versionCode: 1, versionName: '1.0.0' })).toThrow(
      /subdomains/,
    )
    expect(() => buildTwaManifest(['https://x'], { versionCode: 1, versionName: '1.0.0' })).toThrow()
    expect(() => buildTwaManifest(['a', 'a'], { versionCode: 1, versionName: '1.0.0' })).toThrow(/twice/)
    expect(() => buildTwaManifest(['a'], { versionCode: 0, versionName: '1.0.0' })).toThrow(/versionCode/)
  })
})
