import Constants from 'expo-constants'

export type Variant = 'staging' | 'production'

export interface AppConfig {
  variant: Variant
  /** Fixed per build variant; there is no runtime switch. */
  apiBase: string
  versionCode: number
  /** The Android package (in.zocampus.app or in.zocampus.app.staging): the Play Store listing to update from. */
  packageId: string
}

interface Extra {
  variant?: string
  apiBase?: string
}

function read(): AppConfig {
  const extra = (Constants.expoConfig?.extra ?? {}) as Extra
  if (extra.variant !== 'staging' && extra.variant !== 'production') {
    throw new Error('app config is missing extra.variant; build with APP_VARIANT set')
  }
  if (!extra.apiBase) throw new Error('app config is missing extra.apiBase')
  return {
    variant: extra.variant,
    apiBase: extra.apiBase,
    versionCode: Constants.expoConfig?.android?.versionCode ?? 0,
    packageId: Constants.expoConfig?.android?.package ?? 'in.zocampus.app',
  }
}

export const config: AppConfig = read()
