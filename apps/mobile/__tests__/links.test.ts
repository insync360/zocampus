import AsyncStorage from '@react-native-async-storage/async-storage'
import { renderHook, waitFor } from '@testing-library/react-native'
import * as Notifications from 'expo-notifications'
import * as SecureStore from 'expo-secure-store'
import { Platform } from 'react-native'
import { createAppApi } from '../src/api/client'
import { clearTokens, saveTokens } from '../src/api/tokens'
import { linkOfResponse, useNotificationTaps, usePendingLink } from '../src/notificationTaps'
import { hostelAbsentLink } from '@shared/notifications'
import { routeForLink } from '../src/links'
import { devicePlatform, watchPushToken } from '../src/push'
import { createPrefsStore } from '../src/store/prefs'
import { appTokens, fakeServer } from './helpers/fakeServer'

const notifications = jest.mocked(Notifications)
const KIDS = [{ id: 'S' }, { id: 'T' }]
const HOME = { pathname: '/(parent)', params: {} }

describe('routeForLink', () => {
  it('maps a circular to the inbox on it', () => {
    expect(routeForLink('/parent/inbox?tab=circulars&id=X', KIDS)).toEqual({
      pathname: '/(parent)/inbox',
      params: { tab: 'circulars', id: 'X' },
    })
  })

  it('maps messages to the inbox messages tab', () => {
    expect(routeForLink('/parent/inbox?tab=messages', KIDS)).toEqual({
      pathname: '/(parent)/inbox',
      params: { tab: 'messages' },
    })
  })

  it('maps an absent alert to attendance on the child', () => {
    expect(routeForLink('/parent/attendance?child=S', KIDS)).toEqual({
      pathname: '/(parent)/attendance',
      params: {},
      childId: 'S',
    })
  })

  it('maps a fee link to fees on the child', () => {
    expect(routeForLink('/parent/fees?child=T', KIDS)).toEqual({ pathname: '/(parent)/fees', params: {}, childId: 'T' })
  })

  it('maps homework and results to learning on the child', () => {
    expect(routeForLink('/parent/learning?tab=homework&child=S&hw=H', KIDS)).toEqual({
      pathname: '/(parent)/learning',
      params: { tab: 'homework', hw: 'H' },
      childId: 'S',
    })
    expect(routeForLink('/parent/learning?tab=marks&child=S&exam=E', KIDS)).toEqual({
      pathname: '/(parent)/learning',
      params: { tab: 'marks', exam: 'E' },
      childId: 'S',
    })
  })

  it('reads percent-encoded ids', () => {
    expect(routeForLink('/parent/inbox?tab=circulars&id=a%2Db', KIDS).params).toEqual({ tab: 'circulars', id: 'a-b' })
  })

  it('hostel absence notice opens Home on that child', () => {
    expect(routeForLink(hostelAbsentLink('S'), KIDS)).toEqual({ ...HOME, childId: 'S' })
    expect(routeForLink('/parent?child=someone-else', KIDS)).toEqual(HOME)
  })

  it('ignores child not in children', () => {
    expect(routeForLink('/parent/fees?child=someone-else', KIDS)).toEqual(HOME)
    expect(routeForLink('/parent/learning?tab=homework&child=X&hw=H', KIDS)).toEqual(HOME)
    expect(routeForLink('/parent/attendance?child=S', [])).toEqual(HOME)
  })

  it('unknown link opens home', () => {
    for (const link of [
      '/parent',
      '/parent/bus',
      '/staff?messages=open',
      '/admin/settings?section=integrations',
      '/parent/inbox?tab=gallery',
      '/parent/learning?tab=reports&child=S',
      '/parent/inbox?tab=circulars&id=%E0%A4%A',
      '/parent/inbox?tab=circulars&id=..%2F..%2Fx',
      '',
    ]) {
      expect(routeForLink(link, KIDS)).toEqual(HOME)
    }
  })

  it('rejects absolute and protocol links', () => {
    for (const link of [
      'https://evil',
      '//x',
      'javascript:alert(1)',
      '/javascript:alert(1)',
      '\\\\evil',
      'parent/fees',
    ]) {
      expect(routeForLink(link, KIDS)).toEqual(HOME)
    }
  })
})

describe('routeForLink in a staff session', () => {
  const TODAY_ROUTE = { pathname: '/(staff)', params: {} }
  const staff = (link: string) => routeForLink(link, [], 'staff')

  it('staff links map to staff routes', () => {
    expect(staff('/staff?circular=C1')).toEqual({ pathname: '/(staff)', params: { circular: 'C1' } })
    expect(staff('/staff?messages=open')).toEqual({ pathname: '/(staff)/students', params: { tab: 'messages' } })
    for (const tab of ['leave', 'claims', 'payslips']) {
      expect(staff(`/staff/me?tab=${tab}`)).toEqual({ pathname: '/(staff)/me', params: { tab } })
    }
    expect(staff('/staff/class?section=sec%2D1&subject=mat&tab=syllabus')).toEqual({
      pathname: '/(staff)/class',
      params: { section: 'sec-1', subject: 'mat', tab: 'syllabus' },
    })
    expect(staff('/staff')).toEqual(TODAY_ROUTE)
  })

  it('anything else in a staff session opens Today', () => {
    for (const link of [
      '/staff/me?tab=salary',
      '/staff/me',
      '/staff?circular=bad id',
      '/staff/class?section=s&subject=m&tab=homework',
      '/staff/class?subject=m&tab=syllabus',
      '/staff/help',
      '/staff/attendance/mark/sec-1?period=3',
      '/admin/hr?tab=leave',
      'https://evil.example/staff',
      '/parent/fees?child=S',
      '/parent/inbox?tab=messages',
    ]) {
      expect(staff(link)).toEqual(TODAY_ROUTE)
    }
  })

  it('a staff link in a parent session opens parent home', () => {
    for (const link of ['/staff?circular=C1', '/staff/me?tab=leave', '/staff?messages=open', '/staff']) {
      expect(routeForLink(link, KIDS)).toEqual(HOME)
      expect(routeForLink(link, KIDS, 'parent')).toEqual(HOME)
    }
  })
})

describe('notification taps', () => {
  const response = (data: Record<string, unknown>) =>
    ({ notification: { request: { identifier: 'n1', content: { data }, trigger: null } } }) as never

  it('reads the link the server sends in the FCM data', () => {
    expect(linkOfResponse(response({ link: '/parent/fees?child=S', tag: 'x' }))).toBe('/parent/fees?child=S')
    expect(linkOfResponse(response({}))).toBeNull()
    expect(linkOfResponse(response({ link: 42 }))).toBeNull()
  })

  it('a cold-start tap is taken once, even when the root layout mounts again', async () => {
    jest.clearAllMocks()
    usePendingLink.setState({ link: null })
    const cold = {
      notification: {
        request: { identifier: 'cold-1', content: { data: { link: '/parent/fees?child=S' } }, trigger: null },
      },
    }
    // Android: Back destroys the activity, the launcher reopens it, and the old response is still "last".
    notifications.getLastNotificationResponseAsync.mockResolvedValue(cold as never)

    const first = await renderHook(() => useNotificationTaps())
    await waitFor(() => expect(usePendingLink.getState().link).toBe('/parent/fees?child=S'))
    expect(notifications.clearLastNotificationResponse).toHaveBeenCalledTimes(1)
    usePendingLink.setState({ link: null }) // the parent shell opened it
    await first.unmount()

    await renderHook(() => useNotificationTaps())
    await waitFor(() => expect(notifications.getLastNotificationResponseAsync).toHaveBeenCalledTimes(2))
    expect(usePendingLink.getState().link).toBeNull()
    expect(notifications.clearLastNotificationResponse).toHaveBeenCalledTimes(1)
    notifications.getLastNotificationResponseAsync.mockResolvedValue(null)
  })
})

describe('push token refresh', () => {
  beforeEach(async () => {
    await AsyncStorage.clear()
    await clearTokens()
    jest.clearAllMocks()
  })

  it('token refresh re-registers device', async () => {
    jest.replaceProperty(Platform, 'OS', 'android')
    const server = fakeServer()
    server.on('PUT', '/v1/push/devices', () => ({ status: 204 }))
    server.on('DELETE', '/v1/push/devices', () => ({ status: 204 }))
    const prefs = createPrefsStore()
    prefs.setState({ school: { subdomain: 'aarambh', name: 'Aarambh' }, role: 'parent', roles: ['parent'] })
    const app = createAppApi({ baseUrl: 'https://api.staging.zocampus.in', fetch: server.fetch, versionCode: 2, prefs })
    await saveTokens(appTokens(1, 'parent'))
    await SecureStore.setItemAsync('zocampus.fcm', 'fcm-token-1')

    const stop = watchPushToken({ api: app.api, prefs, variant: 'staging' })
    expect(notifications.addPushTokenListener).toHaveBeenCalledTimes(1)
    const listener = notifications.addPushTokenListener.mock.calls[0]![0]
    await listener({ type: 'android', data: 'fcm-token-2' })

    const puts = server.callsTo('PUT', '/v1/push/devices')
    expect(puts).toHaveLength(1)
    expect(puts[0]!.body).toEqual({ fcmToken: 'fcm-token-2', platform: 'android', variant: 'staging' })
    expect(puts[0]!.headers.authorization).toBe('Bearer ACCESS-SECRET-1')
    // The replaced token is removed, and sign-out will name the new one.
    expect(server.callsTo('DELETE', '/v1/push/devices')[0]!.body).toEqual({ fcmToken: 'fcm-token-1' })
    expect(await SecureStore.getItemAsync('zocampus.fcm')).toBe('fcm-token-2')
    stop()
  })

  it("names an iPhone's platform ios, but never registers its APNs token as an FCM token (Phase 5a)", async () => {
    jest.replaceProperty(Platform, 'OS', 'ios')
    expect(devicePlatform()).toBe('ios')
    const server = fakeServer()
    server.on('PUT', '/v1/push/devices', () => ({ status: 204 }))
    const prefs = createPrefsStore()
    prefs.setState({ school: { subdomain: 'aarambh', name: 'Aarambh' }, role: 'parent', roles: ['parent'] })
    const app = createAppApi({ baseUrl: 'https://api.staging.zocampus.in', fetch: server.fetch, versionCode: 2, prefs })
    await saveTokens(appTokens(1, 'parent'))
    watchPushToken({ api: app.api, prefs, variant: 'staging' })
    // expo-notifications gives iOS's APNs token (type 'ios'); the server sends through FCM, which can't use it.
    await notifications.addPushTokenListener.mock.calls[0]![0]({ type: 'ios', data: 'apns-token' })
    expect(server.callsTo('PUT', '/v1/push/devices')).toEqual([])
  })

  it('does nothing when no one is signed in', async () => {
    const server = fakeServer()
    const prefs = createPrefsStore()
    const app = createAppApi({ baseUrl: 'https://api.staging.zocampus.in', fetch: server.fetch, versionCode: 2, prefs })
    watchPushToken({ api: app.api, prefs, variant: 'staging' })
    const listener = notifications.addPushTokenListener.mock.calls[0]![0]
    await listener({ type: 'android', data: 'fcm-token-3' })
    expect(server.calls).toHaveLength(0)
  })
})
