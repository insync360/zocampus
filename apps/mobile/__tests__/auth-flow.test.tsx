import AsyncStorage from '@react-native-async-storage/async-storage'
import * as Notifications from 'expo-notifications'
import { act, fireEvent, renderRouter, screen, waitFor } from 'expo-router/testing-library'
import { Linking, Platform } from 'react-native'
import { CACHE_KEY, queryClient } from '../src/api/queryClient'
import { clearTokens, readTokens, saveTokens } from '../src/api/tokens'
import { usePrefs } from '../src/store/prefs'
import { appTokens, fail, fakeServer } from './helpers/fakeServer'

const notifications = jest.mocked(Notifications)

const AARAMBH = { subdomain: 'aarambh', name: 'Aarambh Public School' }

function me(name: string, role: string) {
  return {
    user: { id: 'u1', name, phone: null, email: null },
    school: AARAMBH,
    roles: [{ role, scope: 'school' }],
    activeRole: role,
    staff: null,
    children: [],
    permissions: {},
    session: { method: 'otp', expiresAt: '2027-12-05T00:00:00Z', idleExpiresAt: '2027-06-05T00:00:00Z' },
  }
}

// Each test renders the whole app (router, providers, fonts): slower than a unit test.
jest.setTimeout(30_000)

let server: ReturnType<typeof fakeServer>

beforeEach(async () => {
  await AsyncStorage.clear()
  await clearTokens()
  queryClient.clear()
  usePrefs.setState({ language: 'en', school: null, role: null, roles: [], pushAsked: false })
  jest.clearAllMocks()
  server = fakeServer()
  server.on('GET', '/v1/app/config', () => ({ status: 200, body: { minVersionCode: 1 } }))
  globalThis.fetch = server.fetch as unknown as typeof fetch
})

afterEach(() => {
  queryClient.clear()
})

async function signedInAs(role: 'parent' | 'teacher', name: string) {
  usePrefs.setState({ school: AARAMBH, role, roles: [role] })
  await saveTokens(appTokens(1, role))
  server.on('GET', '/v1/me', () => ({ status: 200, body: me(name, role) }))
}

/** Staff land on Today (app/(staff)); the person and Sign out are on the Me tab. */
async function openStaffMe() {
  await fireEvent.press(await screen.findByRole('button', { name: /^Me/ }))
  expect(await screen.findByText('Priya Sharma')).toBeTruthy()
}

describe('launch', () => {
  it('old version shows update required', async () => {
    server.on('GET', '/v1/app/config', () => ({ status: 200, body: { minVersionCode: 3 } }))
    await renderRouter('./app', { initialUrl: '/' })
    expect(await screen.findByText('Update ZoCampus')).toBeTruthy()
    const open = jest.spyOn(Linking, 'openURL').mockResolvedValue(undefined)
    await fireEvent.press(screen.getByRole('button', { name: 'Update from Play Store' }))
    expect(open).toHaveBeenCalledWith(expect.stringContaining('in.zocampus.app.staging'))
  })

  it('first launch asks for the school', async () => {
    const r = await renderRouter('./app', { initialUrl: '/' })
    expect(await screen.findByText('Find your school')).toBeTruthy()
    expect(r.getPathname()).toBe('/school')
  })

  it('a chosen school without a session goes to sign-in', async () => {
    usePrefs.setState({ school: AARAMBH })
    const r = await renderRouter('./app', { initialUrl: '/' })
    // The redesigned sign-in (Dec 2026): the school's name in its chip over "Welcome back".
    expect(await screen.findByRole('header', { name: 'Welcome back' })).toBeTruthy()
    expect(screen.getByText('Aarambh Public School')).toBeTruthy()
    expect(r.getPathname()).toBe('/sign-in')
  })

  it('a signed-in teacher lands on staff Today; Me has Sign out', async () => {
    await signedInAs('teacher', 'Priya Sharma')
    await renderRouter('./app', { initialUrl: '/' })
    // Teacher Today (lane T1) greets her by the school's clock.
    expect(await screen.findByRole('header', { name: /^Good (morning|afternoon|evening), Priya$/ })).toBeTruthy()
    await openStaffMe()
    expect(screen.getByRole('button', { name: 'Sign out' })).toBeTruthy()
  })
})

describe('school finder', () => {
  it('school search waits for 3 characters', async () => {
    // renderRouter runs the test on Jest's fake timers, so the debounce is stepped through by hand.
    server.on('GET', '/v1/schools/lookup', () => ({
      status: 200,
      body: { schools: [{ name: 'Aarambh Public School', town: 'Bengaluru', subdomain: 'aarambh' }] },
    }))
    const r = await renderRouter('./app', { initialUrl: '/school' })
    const input = screen.getByLabelText('School name')
    await fireEvent.changeText(input, 'aa')
    await act(async () => jest.advanceTimersByTime(1000))
    expect(server.callsTo('GET', '/v1/schools/lookup')).toHaveLength(0)

    // Typing quickly: one search, 300 ms after the last key.
    await fireEvent.changeText(input, 'aar')
    await act(async () => jest.advanceTimersByTime(100))
    await fireEvent.changeText(input, 'aara')
    await act(async () => jest.advanceTimersByTime(299))
    expect(server.callsTo('GET', '/v1/schools/lookup')).toHaveLength(0)
    await act(async () => jest.advanceTimersByTime(1))
    await waitFor(() => expect(server.callsTo('GET', '/v1/schools/lookup')).toHaveLength(1))
    expect(server.callsTo('GET', '/v1/schools/lookup')[0]!.query).toBe('q=aara')

    await fireEvent.press(await screen.findByRole('button', { name: 'Aarambh Public School, Bengaluru' }))
    await waitFor(() => expect(r.getPathname()).toBe('/sign-in'))
    expect(usePrefs.getState().school).toEqual(AARAMBH)
  })
})

describe('changing school', () => {
  it("choosing another school ends school A's session and never sends its token with X-School b", async () => {
    usePrefs.setState({ school: AARAMBH, role: 'parent', roles: ['parent'] })
    await saveTokens(appTokens(1, 'parent'))
    server.on('GET', '/v1/schools/lookup', () => ({
      status: 200,
      body: { schools: [{ name: 'Bodhi Vidyalaya', town: 'Mysuru', subdomain: 'bodhi' }] },
    }))
    server.on('POST', '/v1/auth/app/sign-out', () => ({ status: 204 }))
    const r = await renderRouter('./app', { initialUrl: '/school' })
    await fireEvent.changeText(screen.getByLabelText('School name'), 'bodhi')
    await act(async () => jest.advanceTimersByTime(300))
    await fireEvent.press(await screen.findByRole('button', { name: 'Bodhi Vidyalaya, Mysuru' }))
    await waitFor(() => expect(r.getPathname()).toBe('/sign-in'))

    // The lookup went without a token; the only call with Bearer A is its own sign-out, at school A.
    expect(server.callsTo('GET', '/v1/schools/lookup')[0]!.headers.authorization).toBeUndefined()
    const withToken = server.calls.filter((c) => c.headers.authorization)
    expect(withToken.map((c) => `${c.method} ${c.path} ${c.headers['x-school']}`)).toEqual([
      'POST /v1/auth/app/sign-out aarambh',
    ])
    expect(await readTokens()).toBeNull()
    expect(usePrefs.getState().role).toBeNull()
    expect(usePrefs.getState().school).toEqual({ subdomain: 'bodhi', name: 'Bodhi Vidyalaya' })
  })

  it('tokens with no role on launch are signed out, not kept', async () => {
    usePrefs.setState({ school: AARAMBH })
    await saveTokens(appTokens(1, 'parent'))
    server.on('POST', '/v1/auth/app/sign-out', () => ({ status: 204 }))
    const r = await renderRouter('./app', { initialUrl: '/' })
    await waitFor(() => expect(r.getPathname()).toBe('/sign-in'))
    expect(server.callsTo('POST', '/v1/auth/app/sign-out')).toHaveLength(1)
    expect(await readTokens()).toBeNull()
    expect(server.callsTo('GET', '/v1/app/config')[0]!.headers.authorization).toBeUndefined()
  })
})

describe('sign-in', () => {
  it('parent OTP flow lands on parent home', async () => {
    usePrefs.setState({ school: AARAMBH })
    server.on('POST', '/v1/auth/app/otp/request', () => ({ status: 202, body: { status: 'sent' } }))
    server.on('POST', '/v1/auth/app/otp/verify', (call) =>
      (call.body as { code: string }).code === '123456'
        ? { status: 200, body: appTokens(1, 'parent') }
        : fail(401, 'invalid_code'),
    )
    server.on('GET', '/v1/me', () => ({ status: 200, body: me('Suresh Sharma', 'parent') }))
    const r = await renderRouter('./app', { initialUrl: '/sign-in' })

    await fireEvent.press(await screen.findByRole('button', { name: "I'm a parent" }))
    await fireEvent.changeText(await screen.findByLabelText('Mobile number'), '98450 12345')
    await fireEvent.press(screen.getByRole('button', { name: 'Send code' }))
    await waitFor(() => expect(r.getPathname()).toBe('/otp'))
    expect(server.callsTo('POST', '/v1/auth/app/otp/request')[0]!.body).toEqual({ phone: '98450 12345' })
    expect(server.callsTo('POST', '/v1/auth/app/otp/request')[0]!.headers['x-school']).toBe('aarambh')
    expect(screen.getByText('Resend code in 30 s')).toBeTruthy()

    await fireEvent.changeText(screen.getByLabelText('6-digit code'), '111111')
    await fireEvent.press(screen.getByRole('button', { name: 'Sign in' }))
    expect(await screen.findByText('That code is wrong or has expired.')).toBeTruthy()

    await fireEvent.changeText(screen.getByLabelText('6-digit code'), '123456')
    await fireEvent.press(screen.getByRole('button', { name: 'Sign in' }))
    // Home is the parent's real home now: this parent has no child linked yet.
    expect(await screen.findByText('No children linked yet')).toBeTruthy()
    expect(await readTokens()).toEqual({ access: 'ACCESS-SECRET-1', refresh: 'REFRESH-SECRET-1' })
    expect(usePrefs.getState().role).toBe('parent')
    expect(server.callsTo('GET', '/v1/me')[0]!.headers.authorization).toBe('Bearer ACCESS-SECRET-1')
  })

  it('admin-only lands on desk-only screen with school web address', async () => {
    usePrefs.setState({ school: AARAMBH })
    server.on('POST', '/v1/auth/app/password/sign-in', () => fail(403, 'desk_role_only'))
    const r = await renderRouter('./app', { initialUrl: '/sign-in' })
    await fireEvent.press(await screen.findByRole('button', { name: "I'm school staff" }))
    await fireEvent.changeText(await screen.findByLabelText('Email or mobile number'), 'ramesh@aarambh.in')
    await fireEvent.changeText(screen.getByLabelText('Password'), 'correct horse battery')
    await fireEvent.press(screen.getByRole('button', { name: 'Sign in' }))
    expect(await screen.findByText('Use ZoCampus on a computer')).toBeTruthy()
    expect(r.getPathname()).toBe('/desk-only')
    expect(screen.getByText('https://aarambh.staging.zocampus.in')).toBeTruthy()
    expect(await readTokens()).toBeNull()
    expect(server.callsTo('POST', '/v1/auth/app/password/sign-in')[0]!.body).toEqual({
      identifier: 'ramesh@aarambh.in',
      password: 'correct horse battery',
    })
  })
})

describe('push and sign-out', () => {
  it('push registers after sign-in when permission granted', async () => {
    jest.replaceProperty(Platform, 'OS', 'android')
    usePrefs.setState({ school: AARAMBH })
    notifications.getPermissionsAsync.mockResolvedValue({
      granted: false,
      canAskAgain: true,
      status: 'undetermined',
    } as never)
    notifications.requestPermissionsAsync.mockResolvedValue({
      granted: true,
      canAskAgain: true,
      status: 'granted',
    } as never)
    server.on('POST', '/v1/auth/app/password/sign-in', () => ({ status: 200, body: appTokens(1, 'teacher') }))
    server.on('GET', '/v1/me', () => ({ status: 200, body: me('Priya Sharma', 'teacher') }))
    server.on('PUT', '/v1/push/devices', () => ({ status: 204 }))
    await renderRouter('./app', { initialUrl: '/sign-in' })
    await fireEvent.press(await screen.findByRole('button', { name: "I'm school staff" }))
    await fireEvent.changeText(await screen.findByLabelText('Email or mobile number'), 'priya@aarambh.in')
    await fireEvent.changeText(screen.getByLabelText('Password'), 'a long password')
    await fireEvent.press(screen.getByRole('button', { name: 'Sign in' }))
    await openStaffMe()
    await waitFor(() => expect(server.callsTo('PUT', '/v1/push/devices')).toHaveLength(1))
    const put = server.callsTo('PUT', '/v1/push/devices')[0]!
    expect(put.body).toEqual({ fcmToken: 'fcm-token-1', platform: 'android', variant: 'staging' })
    expect(put.headers.authorization).toBe('Bearer ACCESS-SECRET-1')
    expect(notifications.requestPermissionsAsync).toHaveBeenCalledTimes(1)
    expect(usePrefs.getState().pushAsked).toBe(true)
  })

  it('asks for notification permission once only', async () => {
    usePrefs.setState({ school: AARAMBH, pushAsked: true })
    notifications.getPermissionsAsync.mockResolvedValue({
      granted: false,
      canAskAgain: true,
      status: 'denied',
    } as never)
    server.on('POST', '/v1/auth/app/password/sign-in', () => ({ status: 200, body: appTokens(1, 'teacher') }))
    server.on('GET', '/v1/me', () => ({ status: 200, body: me('Priya Sharma', 'teacher') }))
    await renderRouter('./app', { initialUrl: '/sign-in' })
    await fireEvent.press(await screen.findByRole('button', { name: "I'm school staff" }))
    await fireEvent.changeText(await screen.findByLabelText('Email or mobile number'), 'priya@aarambh.in')
    await fireEvent.changeText(screen.getByLabelText('Password'), 'a long password')
    await fireEvent.press(screen.getByRole('button', { name: 'Sign in' }))
    await openStaffMe()
    await waitFor(() => expect(notifications.getPermissionsAsync).toHaveBeenCalled())
    expect(notifications.requestPermissionsAsync).not.toHaveBeenCalled()
    expect(server.callsTo('PUT', '/v1/push/devices')).toHaveLength(0)
  })

  it('sign out unregisters device and keeps school', async () => {
    notifications.getPermissionsAsync.mockResolvedValue({
      granted: true,
      canAskAgain: true,
      status: 'granted',
    } as never)
    usePrefs.setState({ school: AARAMBH })
    server.on('POST', '/v1/auth/app/password/sign-in', () => ({ status: 200, body: appTokens(1, 'teacher') }))
    server.on('GET', '/v1/me', () => ({ status: 200, body: me('Priya Sharma', 'teacher') }))
    server.on('PUT', '/v1/push/devices', () => ({ status: 204 }))
    server.on('DELETE', '/v1/push/devices', () => ({ status: 204 }))
    server.on('POST', '/v1/auth/app/sign-out', () => ({ status: 204 }))
    const r = await renderRouter('./app', { initialUrl: '/sign-in' })
    await fireEvent.press(await screen.findByRole('button', { name: "I'm school staff" }))
    await fireEvent.changeText(await screen.findByLabelText('Email or mobile number'), 'priya@aarambh.in')
    await fireEvent.changeText(screen.getByLabelText('Password'), 'a long password')
    await fireEvent.press(screen.getByRole('button', { name: 'Sign in' }))
    await openStaffMe()
    await waitFor(() => expect(server.callsTo('PUT', '/v1/push/devices')).toHaveLength(1))
    // What the persister keeps on the phone (written here directly: its 1 s throttle doesn't survive Jest
    // resetting fake timers between tests).
    const meData = queryClient.getQueryData(['me'])
    expect(meData).toBeDefined()
    await AsyncStorage.setItem(
      CACHE_KEY,
      JSON.stringify({ buster: '2', timestamp: Date.now(), clientState: { mutations: [], queries: [{ meData }] } }),
    )
    expect(await AsyncStorage.getItem(CACHE_KEY)).toContain('Priya Sharma')

    await fireEvent.press(screen.getByRole('button', { name: 'Sign out' }))
    await waitFor(() => expect(r.getPathname()).toBe('/sign-in'))
    const order = server.calls.map((c) => `${c.method} ${c.path}`)
    const del = order.indexOf('DELETE /v1/push/devices')
    const out = order.indexOf('POST /v1/auth/app/sign-out')
    expect(del).toBeGreaterThan(-1)
    expect(out).toBeGreaterThan(del)
    expect(server.callsTo('DELETE', '/v1/push/devices')[0]!.body).toEqual({ fcmToken: 'fcm-token-1' })
    expect(server.callsTo('POST', '/v1/auth/app/sign-out')[0]!.headers.authorization).toBe('Bearer ACCESS-SECRET-1')
    expect(await readTokens()).toBeNull()
    expect(usePrefs.getState().school).toEqual(AARAMBH)
    expect(usePrefs.getState().role).toBeNull()
    expect(screen.getByRole('header', { name: 'Welcome back' })).toBeTruthy()
    expect(screen.getByText('Aarambh Public School')).toBeTruthy()
    // Nothing of the last person stays: the in-memory and the persisted query cache are both gone.
    expect(queryClient.getQueryData(['me'])).toBeUndefined()
    // (The persister may write the emptied cache again afterwards: it must hold no queries.)
    await act(async () => jest.advanceTimersByTime(1500))
    const saved = await AsyncStorage.getItem(CACHE_KEY)
    expect(saved ?? '').not.toContain('Priya Sharma')
    if (saved) expect((JSON.parse(saved) as { clientState: { queries: unknown[] } }).clientState.queries).toEqual([])
  })
})
