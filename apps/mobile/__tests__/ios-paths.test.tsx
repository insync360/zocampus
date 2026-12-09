// Android-only code paths on iOS (native app Phase 5a, Review Focus 4): each is guarded or harmless with
// Platform.OS = 'ios'. The mock-location flag (Android's alone) is false when the phone gives none; notification
// channels are made on Android only; an iPhone's APNs token is never registered as an FCM token; the lock's Back
// handling and Settings link don't throw.
import { configure, render, screen, waitFor } from '@testing-library/react-native'
import * as Location from 'expo-location'
import * as LocalAuthentication from 'expo-local-authentication'
import * as Notifications from 'expo-notifications'
import { BackHandler, Linking, Platform, Text } from 'react-native'
import { createAppApi } from '../src/api/client'
import { saveTokens } from '../src/api/tokens'
import { visitOutboxDraft } from '../src/data/staff/admissions'
import { openAppSettings, readFix } from '../src/data/staff/visitDevice'
import { AppLockGate } from '../src/lock/AppLockGate'
import { useLock } from '../src/lock/lockStore'
import { registerPush } from '../src/push'
import { createPrefsStore, prefsReady, usePrefs } from '../src/store/prefs'
import { ToastProvider } from '../src/ui'
import { appTokens, fakeServer } from './helpers/fakeServer'

jest.mock('expo-location', () => ({
  Accuracy: { Highest: 6 },
  getCurrentPositionAsync: jest.fn(),
  requestForegroundPermissionsAsync: jest.fn(),
}))
jest.mock('expo-local-authentication', () => ({
  hasHardwareAsync: jest.fn(async () => true),
  isEnrolledAsync: jest.fn(async () => true),
  authenticateAsync: jest.fn(async () => ({ success: false, error: 'user_cancel' })),
}))
jest.mock('expo-router', () => ({ router: { push: jest.fn(), replace: jest.fn() }, usePathname: () => '/' }))

// The full suite runs on two workers: give the render and its cleanup room, as the other screen tests do.
jest.setTimeout(30_000)
configure({ asyncUtilTimeout: 5_000 })

const notifications = jest.mocked(Notifications)
const location = jest.mocked(Location)

beforeEach(() => {
  jest.clearAllMocks()
  jest.replaceProperty(Platform, 'OS', 'ios')
})

afterEach(() => jest.restoreAllMocks())

describe('the mock-location flag on iOS', () => {
  it('a fix with no `mocked` (iOS never sets it) is not mocked, and the visit says mockLocation: false', async () => {
    location.getCurrentPositionAsync.mockResolvedValue({
      coords: {
        latitude: 12.97,
        longitude: 77.59,
        accuracy: 8,
        altitude: null,
        altitudeAccuracy: null,
        heading: null,
        speed: null,
      },
      timestamp: 1_765_000_000_000,
    } as Location.LocationObject)
    const fix = await readFix()
    expect(fix).toMatchObject({ lat: 12.97, lng: 77.59, accuracyM: 8, mocked: false })
    const draft = visitOutboxDraft({
      clientId: '00000000-0000-4000-8000-000000000001',
      lead: { childName: 'Aarohi Rao', classApplying: '1', parentPhone: '9800000001' } as never,
      consent: { given: false, parentName: null, lang: 'en' },
      photo: null,
      fix: fix!,
      capturedAt: 1_765_000_000_000,
      outcome: 'interested' as never,
    })
    const body = draft.body as { input: { visit: { mockLocation: boolean } } }
    expect(body.input.visit.mockLocation).toBe(false)
  })

  it('an accuracy the phone does not give is Infinity, not a crash', async () => {
    location.getCurrentPositionAsync.mockResolvedValue({
      coords: {
        latitude: 1,
        longitude: 2,
        accuracy: null,
        altitude: null,
        altitudeAccuracy: null,
        heading: null,
        speed: null,
      },
      timestamp: 1,
    } as Location.LocationObject)
    expect((await readFix())?.accuracyM).toBe(Number.POSITIVE_INFINITY)
  })

  it("opening the app's Settings works on iOS and never throws", async () => {
    const open = jest.spyOn(Linking, 'openSettings').mockRejectedValue(new Error('no settings'))
    expect(() => openAppSettings()).not.toThrow()
    expect(open).toHaveBeenCalled()
    await Promise.resolve()
  })
})

describe('push on iOS', () => {
  async function register() {
    const server = fakeServer()
    server.on('PUT', '/v1/push/devices', () => ({ status: 204 }))
    const prefs = createPrefsStore()
    prefs.setState({ school: { subdomain: 'aarambh', name: 'Aarambh' }, role: 'parent', roles: ['parent'] })
    const app = createAppApi({ baseUrl: 'https://api.staging.zocampus.in', fetch: server.fetch, versionCode: 2, prefs })
    await saveTokens(appTokens(1, 'parent'))
    notifications.getPermissionsAsync.mockResolvedValue({
      granted: true,
      canAskAgain: true,
      status: 'granted',
    } as never)
    const result = await registerPush({ api: app.api, prefs, variant: 'staging' })
    return { result, puts: server.callsTo('PUT', '/v1/push/devices') }
  }

  it('makes no Android notification channel, asks nothing, and registers no APNs token as an FCM token', async () => {
    notifications.getDevicePushTokenAsync.mockResolvedValue({ type: 'ios', data: 'apns-token' })
    const { result, puts } = await register()
    expect(notifications.getDevicePushTokenAsync).not.toHaveBeenCalled()
    expect(notifications.setNotificationChannelAsync).not.toHaveBeenCalled()
    expect(notifications.requestPermissionsAsync).not.toHaveBeenCalled()
    expect(result).toBe('unsupported')
    expect(puts).toEqual([])
  })

  it('Android still makes its channel first and registers its FCM token', async () => {
    jest.replaceProperty(Platform, 'OS', 'android')
    notifications.getDevicePushTokenAsync.mockResolvedValue({ type: 'android', data: 'fcm-token-1' })
    const { result, puts } = await register()
    expect(notifications.setNotificationChannelAsync).toHaveBeenCalledWith(
      'default',
      expect.objectContaining({ name: 'ZoCampus' }),
    )
    expect(result).toBe('registered')
    expect(puts[0]!.body).toEqual({ fcmToken: 'fcm-token-1', platform: 'android', variant: 'staging' })
  })
})

describe('the lock on iOS', () => {
  it("shows over the app and its Back handling doesn't throw (iOS has no Back button)", async () => {
    await prefsReady()
    usePrefs.setState({ lockEnabled: true })
    useLock.setState({ locked: true, notice: false, backgroundedAt: null })
    const add = jest.spyOn(BackHandler, 'addEventListener')
    await render(
      <ToastProvider>
        <AppLockGate>
          <Text>tabs are open</Text>
        </AppLockGate>
      </ToastProvider>,
    )
    expect(await screen.findByText('ZoCampus is locked')).toBeTruthy()
    await waitFor(() => expect(LocalAuthentication.authenticateAsync).toHaveBeenCalled())
    expect(add).toHaveBeenCalledWith('hardwareBackPress', expect.any(Function))
    expect(screen.queryByText('tabs are open')).toBeNull()
  })
})
