// Native modules the app's own code calls, replaced by in-memory fakes for Jest (no device behind them).

jest.mock('@react-native-async-storage/async-storage', () =>
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  require('@react-native-async-storage/async-storage/jest/async-storage-mock'),
)

// The Keystore-backed store: a Map per test run. `__store` lets a test look inside.
jest.mock('expo-secure-store', () => {
  const store = new Map<string, string>()
  return {
    __store: store,
    setItemAsync: jest.fn(async (key: string, value: string) => {
      store.set(key, value)
    }),
    getItemAsync: jest.fn(async (key: string) => store.get(key) ?? null),
    deleteItemAsync: jest.fn(async (key: string) => {
      store.delete(key)
    }),
  }
})

// Node's Web Crypto (Jest runs on Node 22), typed by hand because the app has no Node or DOM types.
interface MockCrypto {
  randomUUID(): string
  getRandomValues(bytes: Uint8Array): Uint8Array
}

jest.mock('expo-crypto', () => {
  const nodeCrypto = (globalThis as unknown as { crypto: MockCrypto }).crypto
  return {
    randomUUID: jest.fn(() => nodeCrypto.randomUUID()),
    getRandomValues: jest.fn(<T extends Uint8Array>(bytes: T): T => {
      nodeCrypto.getRandomValues(bytes)
      return bytes
    }),
  }
})

jest.mock('expo-notifications', () => ({
  AndroidImportance: { DEFAULT: 3 },
  setNotificationChannelAsync: jest.fn(async () => null),
  getPermissionsAsync: jest.fn(async () => ({ granted: false, canAskAgain: true, status: 'undetermined' })),
  requestPermissionsAsync: jest.fn(async () => ({ granted: false, canAskAgain: false, status: 'denied' })),
  getDevicePushTokenAsync: jest.fn(async () => ({ type: 'android', data: 'fcm-token-1' })),
  addPushTokenListener: jest.fn(() => ({ remove: jest.fn() })),
  addNotificationResponseReceivedListener: jest.fn(() => ({ remove: jest.fn() })),
  getLastNotificationResponseAsync: jest.fn(async () => null),
  clearLastNotificationResponse: jest.fn(),
}))

// What app.config.ts gives a staging build (src/config.ts reads it).
jest.mock('expo-constants', () => ({
  __esModule: true,
  default: {
    expoConfig: {
      extra: { variant: 'staging', apiBase: 'https://api.staging.zocampus.in' },
      android: { versionCode: 2, package: 'in.zocampus.app.staging' },
    },
  },
}))

// The native date picker: a plain view that keeps the props the sheet gives it (limits, value) and lets a test call
// onChange as the system dialog would. The Android dialog is a jest.fn a test can read.
jest.mock('@react-native-community/datetimepicker', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { View } = require('react-native')
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const React = require('react')
  const DateTimePicker = (props: Record<string, unknown>) => React.createElement(View, props)
  return { __esModule: true, default: DateTimePicker, DateTimePickerAndroid: { open: jest.fn(), dismiss: jest.fn() } }
})

// Firebase (Crashlytics and Performance, src/reporting.ts): no Firebase app in Jest, so reporting stays off and nothing
// is called. __tests__/reporting.test.ts replaces these with recorders of its own.
jest.mock('@react-native-firebase/app', () => ({ getApps: jest.fn(() => []), getApp: jest.fn() }))
jest.mock('@react-native-firebase/crashlytics', () => ({
  getCrashlytics: jest.fn(),
  setCrashlyticsCollectionEnabled: jest.fn(async () => null),
  recordError: jest.fn(),
  log: jest.fn(),
  setAttributes: jest.fn(async () => null),
  crash: jest.fn(),
}))
jest.mock('@react-native-firebase/perf', () => ({ getPerformance: jest.fn(), httpMetric: jest.fn(), trace: jest.fn() }))
