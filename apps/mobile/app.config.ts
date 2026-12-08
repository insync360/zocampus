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

// The store build already shipped versionCode 1 (the Trusted Web Activity); the native app must be higher.
const ANDROID_VERSION_CODE = 2

function resolveVariant(raw: string | undefined): Variant {
  // Unset means staging: a plain `expo start` must never point a dev build at the live API.
  // Production has to be asked for explicitly (eas.json's production profile does).
  if (raw === undefined || raw === '') return 'staging'
  if (raw === 'staging' || raw === 'production') return raw
  throw new Error(`APP_VARIANT must be "staging" or "production", got "${raw}"`)
}

export default ({ config }: ConfigContext): ExpoConfig => {
  const variant = resolveVariant(process.env.APP_VARIANT)
  const v = VARIANTS[variant]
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
      // FCM: the variant's own Firebase project (staging builds the staging one). The owner provides the file as an
      // EAS file secret; without it the app runs, and push registration just reports that it failed.
      ...(process.env.GOOGLE_SERVICES_JSON ? { googleServicesFile: process.env.GOOGLE_SERVICES_JSON } : {}),
    },
    ios: { bundleIdentifier: v.packageId, supportsTablet: false },
    plugins: [
      'expo-router',
      'expo-font',
      // React Native 0.88's Gradle plugin needs this exact NDK; Gradle's default (27.x) crashes clang on reanimated.
      ['expo-build-properties', { android: { ndkVersion: '28.2.13676358' } }],
      'expo-notifications',
      // Optional fingerprint unlock (src/lock): adds USE_BIOMETRIC and USE_FINGERPRINT on Android.
      'expo-local-authentication',
      // The native date picker for the apply-leave sheet.
      '@react-native-community/datetimepicker',
      // The camera, for a homework photo or a claim's receipt (expo-document-picker needs no plugin on Android).
      ['expo-image-picker', { cameraPermission: 'ZoCampus uses the camera to attach a photo to homework or a reimbursement claim.', microphonePermission: false, photosPermission: false }],
      ['expo-splash-screen', { image: './assets/splash.png', imageWidth: 160, backgroundColor: '#FFFFFF' }],
    ],
    experiments: { typedRoutes: true },
    extra: { variant, apiBase: v.apiBase },
  }
}
