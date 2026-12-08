// The files that make the app installable (Prompt 38), written from shared/appIdentity.ts so nothing is typed twice:
// the web app manifest, Digital Asset Links (which lets the Play app show our pages without a browser bar), and the
// Bubblewrap project definition for the Android wrapper. Pure builders: the Vite plugin (scripts/pwa/vite-plugin.ts)
// writes the first two into every build, `npm run twa:manifest` writes the third, and tests check all three.
import { APP_IDENTITY, appHost, type AppIdentity } from './appIdentity.ts'

export interface InstallIcon {
  src: string
  /** Pixels (square). */
  size: number
  purpose: 'any' | 'maskable' | 'monochrome'
}

/** Raster icons in public/icons, drawn by scripts/pwa/render-icons.mjs. */
export const INSTALL_ICONS: readonly InstallIcon[] = [
  { src: '/icons/icon-192.png', size: 192, purpose: 'any' },
  { src: '/icons/icon-512.png', size: 512, purpose: 'any' },
  { src: '/icons/maskable-192.png', size: 192, purpose: 'maskable' },
  { src: '/icons/maskable-512.png', size: 512, purpose: 'maskable' },
  { src: '/icons/monochrome-192.png', size: 192, purpose: 'monochrome' },
  { src: '/icons/monochrome-512.png', size: 512, purpose: 'monochrome' },
]

/** iOS takes its home-screen icon from <link rel="apple-touch-icon"> (PNG only), not from the manifest. */
export const APPLE_TOUCH_ICON: InstallIcon = { src: '/icons/apple-touch-icon.png', size: 180, purpose: 'any' }
/** The small white mark Android shows in the status bar for a notification. */
export const NOTIFICATION_BADGE: InstallIcon = { src: '/icons/badge-96.png', size: 96, purpose: 'monochrome' }

/**
 * The unhashed files the service worker keeps so the installed app opens without a connection (index.html and the
 * build's entry files are added at build time: scripts/pwa/sw-build.ts).
 */
export const SHELL_FILES: readonly string[] = [
  '/offline.html',
  '/manifest.webmanifest',
  '/logo.svg',
  '/icon-maskable.svg',
  '/icons/icon-192.png',
  NOTIFICATION_BADGE.src,
]

export interface InstallScreenshot {
  src: string
  width: number
  height: number
  formFactor: 'narrow' | 'wide'
  label: string
}

/**
 * Shown in Chrome's richer install dialog. Taken from the demo school (invented people) by
 * scripts/pwa/capture-screenshots.mjs; the same phone pictures go to the Play listing.
 */
export const INSTALL_SCREENSHOTS: readonly InstallScreenshot[] = [
  { src: '/screenshots/phone-1-home.png', width: 1080, height: 1920, formFactor: 'narrow', label: 'Today at a glance' },
  { src: '/screenshots/phone-2-attendance.png', width: 1080, height: 1920, formFactor: 'narrow', label: 'Attendance' },
  { src: '/screenshots/phone-3-fees.png', width: 1080, height: 1920, formFactor: 'narrow', label: 'Fees and receipts' },
  { src: '/screenshots/wide-1-home.png', width: 1280, height: 800, formFactor: 'wide', label: 'On a laptop' },
]

export interface WebManifest {
  name: string
  short_name: string
  description: string
  id: string
  start_url: string
  scope: string
  display: 'standalone'
  orientation: 'any'
  lang: string
  dir: 'ltr'
  background_color: string
  theme_color: string
  categories: string[]
  icons: { src: string; sizes: string; type: string; purpose: string }[]
  screenshots: { src: string; sizes: string; type: string; form_factor: string; label: string }[]
  prefer_related_applications: boolean
  related_applications: { platform: 'play'; id: string; url: string }[]
}

/**
 * The web app manifest. Every address in it is relative, so one file is right on every school's subdomain: installed
 * from aarambh.<domain> it opens aarambh.<domain>, and each school's install is its own app with its own sign-in.
 * It names no school, for the same reason. `id` stays "/": changing it would turn existing installs into strangers.
 */
export function buildWebManifest(identity: AppIdentity = APP_IDENTITY): WebManifest {
  const play = identity.playStoreLive
  return {
    name: identity.name,
    short_name: identity.shortName,
    description: identity.description,
    id: '/',
    // The query only tells an installed launch from a browser visit; the app ignores it.
    start_url: '/?source=pwa',
    scope: '/',
    display: 'standalone',
    // Phones are used upright, but the console is installed on laptops and tablets too.
    orientation: 'any',
    lang: 'en-IN',
    dir: 'ltr',
    background_color: identity.backgroundColor,
    theme_color: identity.themeColor,
    categories: ['education'],
    icons: [
      ...INSTALL_ICONS.map((i) => ({
        src: i.src,
        sizes: `${i.size}x${i.size}`,
        type: 'image/png',
        purpose: i.purpose,
      })),
      { src: '/logo.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'any' },
      { src: '/icon-maskable.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'maskable' },
    ],
    screenshots: INSTALL_SCREENSHOTS.map((s) => ({
      src: s.src,
      sizes: `${s.width}x${s.height}`,
      type: 'image/png',
      form_factor: s.formFactor,
      label: s.label,
    })),
    // Once the Play app is public, Android Chrome offers it instead of "Add to Home screen". Before that, naming an
    // app nobody can install would only switch the browser's own install off.
    prefer_related_applications: play,
    related_applications: play
      ? [
          {
            platform: 'play',
            id: identity.packageId,
            url: `https://play.google.com/store/apps/details?id=${identity.packageId}`,
          },
        ]
      : [],
  }
}

// ── Digital Asset Links ──────────────────────────────────────────────────────────────────────────────────────────────

/** A certificate's SHA-256 as Play Console and keytool print it: 32 upper-case hex pairs joined by colons. */
export function isSha256Fingerprint(value: unknown): value is string {
  return typeof value === 'string' && /^([0-9A-F]{2}:){31}[0-9A-F]{2}$/.test(value)
}

export interface AssetLinkStatement {
  relation: string[]
  target: { namespace: 'android_app'; package_name: string; sha256_cert_fingerprints: string[] }
}

/**
 * /.well-known/assetlinks.json: this site says the Android app signed with these certificates may show its pages
 * full screen (and open its links). Fingerprints are public, not secrets. With none yet (before the owner has a
 * signing key) the file is an empty list: a valid answer that links nothing, so Chrome keeps its address bar.
 * A malformed fingerprint throws, so a typo fails the build rather than quietly unlinking the app.
 */
export function buildAssetLinks(
  fingerprints: readonly string[],
  identity: Pick<AppIdentity, 'packageId'> = APP_IDENTITY,
): AssetLinkStatement[] {
  const bad = fingerprints.filter((f) => !isSha256Fingerprint(f))
  if (bad.length > 0) {
    throw new Error(`Not SHA-256 certificate fingerprints (AA:BB:… 32 pairs, upper case): ${bad.join(', ')}`)
  }
  if (new Set(fingerprints).size !== fingerprints.length) throw new Error('A signing fingerprint is listed twice.')
  if (fingerprints.length === 0) return []
  return [
    {
      // handle_all_urls: the Trusted Web Activity check and verified app links. get_login_creds is not claimed: the
      // app holds no passwords of its own.
      relation: ['delegate_permission/common.handle_all_urls'],
      target: {
        namespace: 'android_app',
        package_name: identity.packageId,
        sha256_cert_fingerprints: [...fingerprints],
      },
    },
  ]
}

// ── Apple universal links ────────────────────────────────────────────────────────────────────────────────────────────

/**
 * The web paths the native app opens (apps/mobile/app.config.ts APP_LINK_PATHS, the Android intent filters'
 * pathPrefixes): the parent and staff portals. Everything else stays in the browser.
 */
export const UNIVERSAL_LINK_PATHS: readonly string[] = ['/parent', '/staff']

/**
 * Stands in for the Apple Team ID in the built file. It can never be a real Team ID (those are ten upper-case
 * letters and digits), and scripts/deploy/publish-app.sh replaces it with APPLE_TEAM_ID at publish time or publishes
 * no file at all: the placeholder is never served.
 */
export const APPLE_TEAM_ID_PLACEHOLDER = 'APPLE_TEAM_ID'

/** An Apple Developer Team ID: ten upper-case letters and digits. */
export function isAppleTeamId(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Z0-9]{10}$/.test(value)
}

export interface AppleAppSiteAssociation {
  applinks: { details: { appIDs: string[]; components: { '/': string; comment?: string }[] }[] }
}

/**
 * /.well-known/apple-app-site-association: this site says the iOS app <teamId>.<bundle id> may open its /parent and
 * /staff pages (universal links). The iOS bundle id is the Android package (app.config.ts). Served as JSON with no
 * extension and no redirect; iOS fetches it for a wildcard associated domain (*.zocampus.in) from the bare domain,
 * which serves the same file as every school host, as assetlinks.json is.
 */
export function buildAppleAppSiteAssociation(
  teamId: string,
  identity: Pick<AppIdentity, 'packageId'> = APP_IDENTITY,
): AppleAppSiteAssociation {
  if (teamId !== APPLE_TEAM_ID_PLACEHOLDER && !isAppleTeamId(teamId)) {
    throw new Error(`Not an Apple Team ID (ten upper-case letters and digits): ${teamId}`)
  }
  return {
    applinks: {
      details: [
        {
          appIDs: [`${teamId}.${identity.packageId}`],
          // "/parent" and "/parent/*": the portal and anything under it, and not "/parentx".
          components: UNIVERSAL_LINK_PATHS.flatMap((path) => [{ '/': path }, { '/': `${path}/*` }]),
        },
      ],
    },
  }
}

// ── The Android wrapper (Bubblewrap) ─────────────────────────────────────────────────────────────────────────────────

/** A school's address label, as shared/onboarding.ts allows it. */
const SUBDOMAIN = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/

export interface TwaRelease {
  /** Play's integer version: one higher for every upload. */
  versionCode: number
  /** What people see: 1.0.0. */
  versionName: string
}

/**
 * twa-manifest.json, the file Bubblewrap turns into the Android project. The app opens app.<domain> (the root
 * address), which sends a returning person on to their school; every school's address is a trusted origin so its
 * pages show without a browser bar. `schools` are subdomain labels (apps/android-twa/schools.json).
 */
export function buildTwaManifest(
  schools: readonly string[],
  release: TwaRelease,
  identity: AppIdentity = APP_IDENTITY,
): Record<string, unknown> {
  const bad = schools.filter((s) => !SUBDOMAIN.test(s))
  if (bad.length > 0) throw new Error(`Not school subdomains: ${bad.join(', ')}`)
  if (new Set(schools).size !== schools.length) throw new Error('A school is listed twice.')
  if (!Number.isInteger(release.versionCode) || release.versionCode < 1)
    throw new Error('versionCode must be 1 or more.')
  const host = appHost(identity)
  const at = (path: string) => `https://${host}${path}`
  return {
    packageId: identity.packageId,
    host,
    name: identity.name,
    launcherName: identity.shortName,
    display: 'standalone',
    orientation: 'default',
    themeColor: identity.themeColor,
    themeColorDark: identity.themeColor,
    navigationColor: '#FFFFFF',
    navigationColorDark: '#FFFFFF',
    navigationDividerColor: '#E3E7F0',
    navigationDividerColorDark: '#E3E7F0',
    backgroundColor: identity.backgroundColor,
    // Web push inside the app is shown by the app itself (notification delegation), under the app's name and icon.
    enableNotifications: true,
    startUrl: '/?source=twa',
    iconUrl: at('/icons/icon-512.png'),
    maskableIconUrl: at('/icons/maskable-512.png'),
    monochromeIconUrl: at('/icons/monochrome-512.png'),
    splashScreenFadeOutDuration: 300,
    // The upload key never enters the repo: this path is git-ignored and the owner creates the file (README.md).
    signingKey: { path: './upload-keystore.jks', alias: 'upload' },
    appVersionName: release.versionName,
    appVersionCode: release.versionCode,
    shortcuts: [],
    generatorApp: 'bubblewrap-cli',
    webManifestUrl: at('/manifest.webmanifest'),
    // Without a browser that supports Trusted Web Activities the app opens a Custom Tab (with an address bar).
    fallbackType: 'customtabs',
    features: {},
    alphaDependencies: { enabled: false },
    enableSiteSettingsShortcut: true,
    isChromeOSOnly: false,
    isMetaQuest: false,
    fullScopeUrl: at('/'),
    // Android 7: its Chrome reaches version 119. The app's CSS (Tailwind v4: oklch, color-mix) needs Chrome 111 or
    // later, and Android 6 stops at Chrome 106, where the screens would render unstyled.
    minSdkVersion: 24,
    // Filled by the owner from Play Console (README.md); the website's copy is apps/android-twa/signing-fingerprints.json.
    fingerprints: [],
    additionalTrustedOrigins: schools.map((s) => `${s}.${identity.baseDomain}`),
    retainedBundles: [],
    appVersion: release.versionName,
  }
}
