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
  },
  staging: {
    name: 'ZoCampus Staging',
    slug: 'zocampus',
    scheme: 'zocampus-staging',
    packageId: 'in.zocampus.app.staging',
    apiBase: 'https://api.staging.zocampus.in',
    icon: './assets/icon-staging.png',
    adaptiveForeground: './assets/adaptive-icon-staging.png',
  },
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
