import type { ConfigContext, ExpoConfig } from 'expo/config'

// One source tree, two apps. APP_VARIANT is read once at build time (eas.json sets it per profile).
// There is no runtime switch: the API host is fixed per variant.
type Variant = 'staging' | 'production'

interface VariantSettings {
  name: string
  slug: string
  scheme: string
  packageId: string
  apiBase: string
  icon: string
  adaptiveForeground: string
  /** Schools live at <school>.<schoolDomain>; their web links open this variant only. */
  schoolDomain: string
}

const VARIANTS: Record<Variant, VariantSettings> = {
  production: {
    name: 'ZoCampus',
    slug: 'zocampus',
    scheme: 'zocampus',
    packageId: 'in.zocampus.app',
    apiBase: 'https://api.zocampus.in',
    icon: './assets/icon.png',
    adaptiveForeground: './assets/adaptive-icon.png',
    schoolDomain: 'zocampus.in',
  },
  staging: {
    name: 'ZoCampus Staging',
    slug: 'zocampus',
    scheme: 'zocampus-staging',
    packageId: 'in.zocampus.app.staging',
    apiBase: 'https://api.staging.zocampus.in',
    icon: './assets/icon-staging.png',
    adaptiveForeground: './assets/adaptive-icon-staging.png',
    schoolDomain: 'staging.zocampus.in',
  },
}

/**
 * The web paths the app has screens for (src/links.ts): the parent and staff portals. Only these open the app; the
 * landing page, sign-in, the console (/admin) and everything else stay in the browser.
 */
const APP_LINK_PATHS = ['/parent', '/staff']

/**
 * Android App Links: https://<school>.<schoolDomain>/parent/... and /staff/... open this variant. Android's wildcard
 * matches any depth, so production's *.zocampus.in also claims staging's <school>.staging.zocampus.in (an intent filter
 * can't exclude a sub-zone). On a phone with both apps that link offers a chooser or reaches the production app, which
 * refuses it (src/webLinks.ts parseSchoolUrl) and opens it in the browser: no data crosses variants. autoVerify makes
 * Android check /.well-known/assetlinks.json; for a wildcard host it checks the bare domain, which serves the same file
 * as every school host (the app bucket through CloudFront; scripts/deploy/publish-app.sh).
 */
function appLinkFilters(v: VariantSettings) {
  return [
    {
      action: 'VIEW',
      autoVerify: true,
      category: ['BROWSABLE', 'DEFAULT'],
      data: APP_LINK_PATHS.map((pathPrefix) => ({ scheme: 'https', host: `*.${v.schoolDomain}`, pathPrefix })),
    },
  ]
}

/**
 * iOS universal links: the same hosts and paths as the Android intent filters. iOS fetches
 * /.well-known/apple-app-site-association for a wildcard domain from the bare domain (zocampus.in,
 * staging.zocampus.in), which the app bucket serves as JSON with no redirect; scripts/deploy/publish-app.sh publishes
 * it with the Apple Team ID (APPLE_TEAM_ID), and the file lists the paths (shared/installApp.ts UNIVERSAL_LINK_PATHS).
 */
function associatedDomains(v: VariantSettings): string[] {
  return [`applinks:*.${v.schoolDomain}`]
}

// The store build already shipped versionCode 1 (the Trusted Web Activity); the native app must be higher.
const ANDROID_VERSION_CODE = 2
// iOS's CFBundleVersion. Nothing has shipped on iOS; raise it for every App Store Connect upload.
const IOS_BUILD_NUMBER = '1'

/**
 * The iOS permission prompts, one per permission the app can ask for. Each says what it is used for, in the same words
 * as the Android plugins' strings (Apple rejects vague ones, and a missing one crashes the app at the prompt). The hi,
 * kn and te versions are in locales/ios (machine-written).
 */
export const IOS_PERMISSIONS = {
  camera:
    'ZoCampus uses the camera to attach a photo to homework or a reimbursement claim, and to photograph an admissions visit.',
  locationWhenInUse: 'ZoCampus uses your location only when you photograph an admissions visit, as proof of the visit.',
  faceId: 'ZoCampus uses Face ID only to unlock the app, when you have turned on fingerprint or face unlock.',
  // Claims (src/components/staffMe/ClaimsTab.tsx) let a receipt photo be picked from the library. Homework uses the
  // camera and the Files picker, which needs no permission.
  photoLibrary: 'ZoCampus opens your photos only when you choose a receipt photo to attach to a reimbursement claim.',
} as const

function resolveVariant(raw: string | undefined): Variant {
  // Unset means staging: a plain `expo start` must never point a dev build at the live API.
  // Production has to be asked for explicitly (eas.json's production profile does).
  if (raw === undefined || raw === '') return 'staging'
  if (raw === 'staging' || raw === 'production') return raw
  throw new Error(`APP_VARIANT must be "staging" or "production", got "${raw}"`)
}

/**
 * Crashlytics and Performance (Phase 3): their config plugins wire google-services.json into the Gradle build, so
 * they are added only when the build has one. Without it the app still builds and runs, and reporting stays off
 * (src/reporting.ts). Collection is off in the manifest until the JS turns it on (firebase.json).
 */
/**
 * The Firebase file must belong to this variant: staging reports go to the staging project and production to
 * production. A file without an Android client for this build's package fails the config here, with a message that
 * says which file to use, rather than deep inside Gradle.
 */
// This file runs in Node at build time, but the app's types have no Node: declare the two pieces used here.
declare const __dirname: string
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { readFileSync } = require('fs') as { readFileSync(path: string, encoding: 'utf8'): string }

function checkGoogleServices(file: string, variant: Variant, packageId: string): void {
  // Relative paths are from this folder (apps/mobile), as Expo resolves googleServicesFile.
  const path = /^([A-Za-z]:)?[\\/]/.test(file) ? file : `${__dirname}/${file}`
  let json: { client?: { client_info?: { android_client_info?: { package_name?: string } } }[] }
  try {
    json = JSON.parse(readFileSync(path, 'utf8'))
  } catch (e) {
    throw new Error(`GOOGLE_SERVICES_JSON (${path}) could not be read as JSON: ${(e as Error).message}`)
  }
  const packages = (json.client ?? []).map((c) => c.client_info?.android_client_info?.package_name).filter(Boolean)
  if (!packages.includes(packageId)) {
    throw new Error(
      `GOOGLE_SERVICES_JSON (${path}) has no Android app ${packageId} (it lists: ${packages.join(', ') || 'none'}). ` +
        `A ${variant} build needs the ${variant} Firebase project's google-services.json.`,
    )
  }
}

/**
 * The iOS Firebase file must belong to this variant too: its BUNDLE_ID must be this build's bundle id. Read as text
 * (an XML plist); no plist library for one key.
 */
function checkGoogleServiceInfoPlist(file: string, variant: Variant, bundleId: string): void {
  const path = /^([A-Za-z]:)?[\\/]/.test(file) ? file : `${__dirname}/${file}`
  let text: string
  try {
    text = readFileSync(path, 'utf8')
  } catch (e) {
    throw new Error(`GOOGLE_SERVICE_INFO_PLIST (${path}) could not be read: ${(e as Error).message}`)
  }
  const found = /<key>BUNDLE_ID<\/key>\s*<string>([^<]*)<\/string>/.exec(text)?.[1]
  if (found !== bundleId) {
    throw new Error(
      `GOOGLE_SERVICE_INFO_PLIST (${path}) is for ${found ? `iOS app ${found}` : 'no iOS app'}, not ${bundleId}. ` +
        `A ${variant} build needs the ${variant} Firebase project's GoogleService-Info.plist.`,
    )
  }
}

/**
 * Which platform this build is for. EAS sets EAS_BUILD_PLATFORM on its builders; a local `expo config` or Android
 * build (scripts/build-android-local.sh) leaves it unset.
 */
function buildPlatform(): 'ios' | 'android' | undefined {
  const p = process.env.EAS_BUILD_PLATFORM
  return p === 'ios' || p === 'android' ? p : undefined
}

/**
 * Whether the Firebase plugins go in. React Native Firebase's plugins fail an iOS build without
 * GoogleService-Info.plist and an Android build without google-services.json, so an EAS build goes by its own
 * platform's file. Elsewhere (a local prebuild or `expo config`) either file turns them on.
 */
function firebaseOn(): boolean {
  const json = Boolean(process.env.GOOGLE_SERVICES_JSON)
  const plist = Boolean(process.env.GOOGLE_SERVICE_INFO_PLIST)
  const platform = buildPlatform()
  if (platform === 'ios') return plist
  if (platform === 'android') return json
  return json || plist
}

function firebasePlugins(): NonNullable<ExpoConfig['plugins']> {
  if (!firebaseOn()) return []
  return [
    '@react-native-firebase/app',
    '@react-native-firebase/crashlytics',
    '@react-native-firebase/perf',
    // Perf's automatic network traces would carry full paths with ids; the app traces by route pattern instead.
    './plugins/withFirebasePerfNoAutoNetwork',
  ]
}

export default ({ config }: ConfigContext): ExpoConfig => {
  const variant = resolveVariant(process.env.APP_VARIANT)
  const v = VARIANTS[variant]
  if (process.env.GOOGLE_SERVICES_JSON) checkGoogleServices(process.env.GOOGLE_SERVICES_JSON, variant, v.packageId)
  const plist = process.env.GOOGLE_SERVICE_INFO_PLIST
  if (plist) checkGoogleServiceInfoPlist(plist, variant, v.packageId)
  // Fails closed: a production iOS build without its Firebase file would ship with no push and no crash reports.
  if (!plist && variant === 'production' && buildPlatform() === 'ios') {
    throw new Error(
      "GOOGLE_SERVICE_INFO_PLIST is not set: a production iOS build needs the production Firebase project's " +
        'GoogleService-Info.plist (an EAS file environment variable; apps/mobile/scripts/ios-checklist.md).',
    )
  }
  return {
    ...config,
    name: v.name,
    slug: v.slug,
    scheme: v.scheme,
    version: '0.1.0',
    orientation: 'portrait',
    icon: v.icon,
    android: {
      package: v.packageId,
      versionCode: ANDROID_VERSION_CODE,
      adaptiveIcon: { foregroundImage: v.adaptiveForeground, backgroundColor: '#261CC1' },
      intentFilters: appLinkFilters(v),
      // Location is read only in the foreground, at an admissions visit's shutter: never in the background, whatever a
      // library's manifest asks for (Play's data-safety form says foreground only).
      blockedPermissions: ['android.permission.ACCESS_BACKGROUND_LOCATION'],
      // FCM: the variant's own Firebase project (staging builds the staging one). The owner provides the file as an
      // EAS file secret; without it the app runs, and push registration just reports that it failed.
      ...(process.env.GOOGLE_SERVICES_JSON ? { googleServicesFile: process.env.GOOGLE_SERVICES_JSON } : {}),
    },
    ios: {
      bundleIdentifier: v.packageId,
      buildNumber: IOS_BUILD_NUMBER,
      supportsTablet: false,
      associatedDomains: associatedDomains(v),
      // HTTPS only (the system's TLS), which is exempt: no export-compliance question on every TestFlight upload.
      config: { usesNonExemptEncryption: false },
      // App Transport Security pinned here, not left to the template: HTTPS only (the API, Razorpay, the web links).
      // Local networking stays allowed, so a development build still reaches Metro on the LAN.
      infoPlist: { NSAppTransportSecurity: { NSAllowsArbitraryLoads: false, NSAllowsLocalNetworking: true } },
      // The permission strings (IOS_PERMISSIONS) are written by the plugins below.
      ...(plist ? { googleServicesFile: plist } : {}),
    },
    // Hindi, Kannada and Telugu permission prompts on iOS. iOS builds only: Expo would also write empty values-hi,
    // values-kn and values-te resource files into the Android project, which must not change.
    ...(buildPlatform() === 'ios'
      ? { locales: { hi: './locales/ios/hi.json', kn: './locales/ios/kn.json', te: './locales/ios/te.json' } }
      : {}),
    plugins: [
      'expo-router',
      'expo-font',
      // React Native 0.88's Gradle plugin needs this exact NDK; Gradle's default (27.x) crashes clang on reanimated.
      // iOS: React Native Firebase's pods need static frameworks (iOS builds come later; Android ignores this).
      ['expo-build-properties', { android: { ndkVersion: '28.2.13676358' }, ios: { useFrameworks: 'static' } }],
      // aps-environment: the production APNs gateway for the production app, development otherwise (iOS only; the
      // Android side of the plugin doesn't read `mode`).
      ['expo-notifications', { mode: variant === 'production' ? 'production' : 'development' }],
      // Optional fingerprint unlock (src/lock): adds USE_BIOMETRIC and USE_FINGERPRINT on Android.
      ['expo-local-authentication', { faceIDPermission: IOS_PERMISSIONS.faceId }],
      // The native date picker for the apply-leave sheet.
      '@react-native-community/datetimepicker',
      // The camera, for a homework photo, a claim's receipt or an admissions visit (expo-document-picker needs no plugin
      // on Android).
      [
        'expo-image-picker',
        {
          cameraPermission: IOS_PERMISSIONS.camera,
          microphonePermission: false,
          photosPermission: IOS_PERMISSIONS.photoLibrary,
        },
      ],
      // Location for an admissions visit's proof, read once at the shutter (src/data/staff/visitDevice.ts): foreground
      // only (ACCESS_FINE_LOCATION), no background location and no foreground service.
      [
        'expo-location',
        {
          locationWhenInUsePermission: IOS_PERMISSIONS.locationWhenInUse,
          // iOS: when in use only. false removes the plugin's default "Always" strings, and with no background mode
          // the app can never ask for Always. No motion data, and no temporary full-accuracy request.
          locationAlwaysAndWhenInUsePermission: false,
          locationAlwaysPermission: false,
          motionUsagePermission: false,
          locationFullAccuracyPermission: false,
          isAndroidBackgroundLocationEnabled: false,
          isAndroidForegroundServiceEnabled: false,
          isIosBackgroundLocationEnabled: false,
        },
      ],
      ['expo-splash-screen', { image: './assets/splash.png', imageWidth: 160, backgroundColor: '#FFFFFF' }],
      ...firebasePlugins(),
    ],
    experiments: { typedRoutes: true },
    extra: { variant, apiBase: v.apiBase },
  }
}
