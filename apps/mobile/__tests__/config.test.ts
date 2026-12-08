import type { ConfigContext, ExpoConfig } from 'expo/config'

// Evaluates app.config.ts the way Expo does: once per build, with APP_VARIANT in the environment.
function evaluate(variant: string | undefined): ExpoConfig {
  const previous = process.env.APP_VARIANT
  if (variant === undefined) delete process.env.APP_VARIANT
  else process.env.APP_VARIANT = variant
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
    if (previous === undefined) delete process.env.APP_VARIANT
    else process.env.APP_VARIANT = previous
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
      const plugin = (cfg.plugins ?? []).find((p) => Array.isArray(p) && p[0] === 'expo-location') as [string, Record<string, unknown>] | undefined
      expect(plugin?.[1]).toMatchObject({
        locationWhenInUsePermission: 'ZoCampus uses your location only when you photograph an admissions visit, as proof of the visit.',
        isAndroidBackgroundLocationEnabled: false,
        isAndroidForegroundServiceEnabled: false,
      })
      expect(cfg.android?.blockedPermissions).toContain('android.permission.ACCESS_BACKGROUND_LOCATION')
    }
  })
})
