import type { ConfigContext, ExpoConfig } from 'expo/config'

const BUILD_ENV = ['APP_VARIANT', 'EAS_BUILD_PLATFORM', 'GOOGLE_SERVICES_JSON', 'GOOGLE_SERVICE_INFO_PLIST'] as const
type BuildEnv = Partial<Record<(typeof BUILD_ENV)[number], string>>

// Evaluates app.config.ts the way Expo does: once per build, with APP_VARIANT (and the build's other settings) in the
// environment. Anything not given is unset.
function evaluate(variant: string | undefined, env: Omit<BuildEnv, 'APP_VARIANT'> = {}): ExpoConfig {
  const previous = Object.fromEntries(BUILD_ENV.map((k) => [k, process.env[k]]))
  for (const k of BUILD_ENV) delete process.env[k]
  for (const [k, v] of Object.entries({ ...env, APP_VARIANT: variant })) if (v !== undefined) process.env[k] = v
  try {
    let result: ExpoConfig | undefined
    jest.isolateModules(() => {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const factory = require('../app.config').default as (ctx: ConfigContext) => ExpoConfig
      result = factory({ config: {} as ExpoConfig } as ConfigContext)
    })
    if (!result) throw new Error('app.config did not evaluate')
    return result
  } finally {
    for (const k of BUILD_ENV) {
      if (previous[k] === undefined) delete process.env[k]
      else process.env[k] = previous[k]
    }
  }
}

describe('app.config', () => {
  it('staging variant points at api.staging', () => {
    const cfg = evaluate('staging')
    expect(cfg.extra?.apiBase).toBe('https://api.staging.zocampus.in')
    expect(cfg.extra?.variant).toBe('staging')
    expect(cfg.android?.package).toBe('in.zocampus.app.staging')
    expect(cfg.ios?.bundleIdentifier).toBe('in.zocampus.app.staging')
    expect(cfg.name).toBe('ZoCampus Staging')
  })

  it('production variant keeps the store package and versionCode >= 2', () => {
    const cfg = evaluate('production')
    expect(cfg.android?.package).toBe('in.zocampus.app')
    expect(cfg.android?.versionCode).toBeGreaterThanOrEqual(2)
    expect(cfg.extra?.apiBase).toBe('https://api.zocampus.in')
    expect(cfg.name).toBe('ZoCampus')
  })

  it('defaults to staging when APP_VARIANT is unset, never to production', () => {
    const cfg = evaluate(undefined)
    expect(cfg.android?.package).toBe('in.zocampus.app.staging')
    expect(cfg.extra?.apiBase).toBe('https://api.staging.zocampus.in')
  })

  it('refuses an unknown variant instead of guessing', () => {
    expect(() => evaluate('qa')).toThrow(/APP_VARIANT/)
  })

  it('gives staging its own icon so the two apps are told apart', () => {
    expect(evaluate('staging').icon).not.toBe(evaluate('production').icon)
  })

  it('location is foreground only: the plugin has no background location and the manifest blocks it', () => {
    for (const variant of ['staging', 'production']) {
      const cfg = evaluate(variant)
      const plugin = (cfg.plugins ?? []).find((p) => Array.isArray(p) && p[0] === 'expo-location') as
        [string, Record<string, unknown>] | undefined
      expect(plugin?.[1]).toMatchObject({
        locationWhenInUsePermission:
          'ZoCampus uses your location only when you photograph an admissions visit, as proof of the visit.',
        isAndroidBackgroundLocationEnabled: false,
        isAndroidForegroundServiceEnabled: false,
      })
      expect(cfg.android?.blockedPermissions).toContain('android.permission.ACCESS_BACKGROUND_LOCATION')
    }
  })

  describe('iOS (Phase 5a, no Apple account yet)', () => {
    const PLIST = '__tests__/fixtures/firebase-ios.staging.plist'
    const names = (cfg: ExpoConfig) => (cfg.plugins ?? []).map((p) => (Array.isArray(p) ? p[0] : p))
    const options = (cfg: ExpoConfig, name: string) =>
      (
        (cfg.plugins ?? []).find((p) => Array.isArray(p) && p[0] === name) as
          [string, Record<string, unknown>] | undefined
      )?.[1]

    it('every permission the app can ask for has a specific description, in the plugins that write it', () => {
      for (const variant of ['staging', 'production']) {
        const cfg = evaluate(variant)
        const picker = options(cfg, 'expo-image-picker')
        const location = options(cfg, 'expo-location')
        const faceId = options(cfg, 'expo-local-authentication')
        const strings = {
          camera: picker?.cameraPermission,
          photos: picker?.photosPermission,
          location: location?.locationWhenInUsePermission,
          faceId: faceId?.faceIDPermission,
        }
        for (const text of Object.values(strings)) {
          expect(typeof text).toBe('string')
          // Specific: says what the app does with it, never the plugins' "Allow $(PRODUCT_NAME) to …".
          expect(text).toMatch(/^ZoCampus /)
          expect(text).not.toContain('$(PRODUCT_NAME)')
          expect((text as string).length).toBeGreaterThan(50)
        }
        expect(strings.camera).toMatch(/admissions visit/)
        expect(strings.camera).toMatch(/claim/)
        expect(strings.location).toMatch(/only when you photograph an admissions visit/)
        expect(strings.faceId).toMatch(/Face ID only to unlock/)
        expect(strings.photos).toMatch(/receipt photo .* claim/)
        // No microphone: photos only.
        expect(picker?.microphonePermission).toBe(false)
      }
    })

    it('asks for location when in use only: no "Always" strings, no background mode', () => {
      for (const variant of ['staging', 'production']) {
        const cfg = evaluate(variant)
        expect(options(cfg, 'expo-location')).toMatchObject({
          locationAlwaysAndWhenInUsePermission: false,
          locationAlwaysPermission: false,
          isIosBackgroundLocationEnabled: false,
        })
        const plist = cfg.ios?.infoPlist ?? {}
        expect(plist).not.toHaveProperty('NSLocationAlwaysAndWhenInUseUsageDescription')
        expect(plist).not.toHaveProperty('NSLocationAlwaysUsageDescription')
        expect((plist.UIBackgroundModes as string[] | undefined) ?? []).not.toContain('location')
      }
    })

    it('universal links claim the same hosts as the Android app links', () => {
      for (const variant of ['staging', 'production']) {
        const cfg = evaluate(variant)
        const hosts = new Set(
          cfg.android?.intentFilters?.flatMap((f) => (f.data as { host: string }[]).map((d) => d.host)),
        )
        expect(cfg.ios?.associatedDomains).toEqual([...hosts].map((h) => `applinks:${h}`))
      }
      expect(evaluate('production').ios?.associatedDomains).toEqual(['applinks:*.zocampus.in'])
      expect(evaluate('staging').ios?.associatedDomains).toEqual(['applinks:*.staging.zocampus.in'])
    })

    it('has a build number and says the app uses only exempt encryption', () => {
      const cfg = evaluate('production')
      expect(cfg.ios?.buildNumber).toMatch(/^[1-9][0-9]*$/)
      expect(cfg.ios?.config?.usesNonExemptEncryption).toBe(false)
    })

    it("takes the variant's GoogleService-Info.plist and turns Firebase on for an iOS build", () => {
      const cfg = evaluate('staging', { EAS_BUILD_PLATFORM: 'ios', GOOGLE_SERVICE_INFO_PLIST: PLIST })
      expect(cfg.ios?.googleServicesFile).toBe(PLIST)
      expect(names(cfg)).toEqual(
        expect.arrayContaining(['@react-native-firebase/app', '@react-native-firebase/crashlytics']),
      )
    })

    it("refuses a GoogleService-Info.plist from the other variant's Firebase project", () => {
      expect(() => evaluate('production', { GOOGLE_SERVICE_INFO_PLIST: PLIST })).toThrow(
        /is for iOS app in\.zocampus\.app\.staging, not in\.zocampus\.app\. A production build needs the production Firebase project/,
      )
      expect(() =>
        evaluate('staging', { GOOGLE_SERVICE_INFO_PLIST: '__tests__/fixtures/firebase-android.staging.json' }),
      ).toThrow(/is for no iOS app/)
      expect(() => evaluate('staging', { GOOGLE_SERVICE_INFO_PLIST: '__tests__/fixtures/missing.plist' })).toThrow(
        /could not be read/,
      )
    })

    it('fails a production iOS build without the plist, and nothing else', () => {
      expect(() => evaluate('production', { EAS_BUILD_PLATFORM: 'ios' })).toThrow(
        /GOOGLE_SERVICE_INFO_PLIST is not set/,
      )
      // Android production builds and iOS staging builds go on without it (Firebase off).
      expect(() => evaluate('production', { EAS_BUILD_PLATFORM: 'android' })).not.toThrow()
      expect(() => evaluate('production')).not.toThrow()
      expect(names(evaluate('staging', { EAS_BUILD_PLATFORM: 'ios' }))).not.toContain('@react-native-firebase/app')
    })

    it("an iOS build without its plist leaves Firebase out even with Android's file set (its plugin would fail)", () => {
      const json = '__tests__/fixtures/firebase-android.staging.json'
      expect(names(evaluate('staging', { EAS_BUILD_PLATFORM: 'ios', GOOGLE_SERVICES_JSON: json }))).not.toContain(
        '@react-native-firebase/app',
      )
      expect(names(evaluate('staging', { EAS_BUILD_PLATFORM: 'android', GOOGLE_SERVICES_JSON: json }))).toContain(
        '@react-native-firebase/app',
      )
      // An Android build ignores the plist, and gets no translated iOS prompts (they would add Android resources).
      const android = evaluate('staging', { EAS_BUILD_PLATFORM: 'android', GOOGLE_SERVICE_INFO_PLIST: PLIST })
      expect(names(android)).not.toContain('@react-native-firebase/app')
      expect(android.locales).toBeUndefined()
      expect(evaluate('staging').locales).toBeUndefined()
    })

    it('allows HTTPS only (App Transport Security), with local networking for a development build', () => {
      for (const variant of ['staging', 'production']) {
        expect(evaluate(variant).ios?.infoPlist?.NSAppTransportSecurity).toEqual({
          NSAllowsArbitraryLoads: false,
          NSAllowsLocalNetworking: true,
        })
      }
    })

    it('signs push for the production APNs gateway in the production app only', () => {
      expect(options(evaluate('production'), 'expo-notifications')).toEqual({ mode: 'production' })
      expect(options(evaluate('staging'), 'expo-notifications')).toEqual({ mode: 'development' })
    })

    it('gives an iOS build the Hindi, Kannada and Telugu permission prompts, for every permission', () => {
      const cfg = evaluate('staging', { EAS_BUILD_PLATFORM: 'ios' })
      expect(cfg.locales).toEqual({
        hi: './locales/ios/hi.json',
        kn: './locales/ios/kn.json',
        te: './locales/ios/te.json',
      })
      const keys = [
        'NSCameraUsageDescription',
        'NSLocationWhenInUseUsageDescription',
        'NSFaceIDUsageDescription',
        'NSPhotoLibraryUsageDescription',
      ]
      for (const lang of ['hi', 'kn', 'te'] as const) {
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        const strings = (require(`../locales/ios/${lang}.json`) as { ios: Record<string, string> }).ios
        expect(Object.keys(strings).sort()).toEqual([...keys].sort())
        for (const k of keys) {
          expect(strings[k]).toContain('ZoCampus')
          expect(strings[k]).not.toMatch(/[A-Za-z]{4,} [A-Za-z]{4,} [A-Za-z]{4,}/)
        }
      }
    })
  })
})
