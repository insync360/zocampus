// School web links (https://<school>.zocampus.in/..., Android App Links) open the app on the right screen: the school
// from the host, the app path from the path and query (src/webLinks.ts), waiting in usePendingLink like a notification
// tap until the session is ready. Another school's link never shows that school's data, and a path the app has no
// screen for opens in an in-app browser tab, which can't bounce back into the app.
import AsyncStorage from '@react-native-async-storage/async-storage'
import * as WebBrowser from 'expo-web-browser'
import { fireEvent, renderRouter, screen, waitFor } from 'expo-router/testing-library'
import { Linking } from 'react-native'
import { redirectSystemPath } from '../app/+native-intent'
import { queryClient } from '../src/api/queryClient'
import { clearTokens, saveTokens } from '../src/api/tokens'
import { routeForLink } from '../src/links'
import { usePendingLink } from '../src/notificationTaps'
import { usePrefs } from '../src/store/prefs'
import { parseSchoolUrl } from '../src/webLinks'
import { appTokens, fail, fakeServer } from './helpers/fakeServer'

jest.mock('expo-web-browser', () => ({ openBrowserAsync: jest.fn(async () => ({ type: 'opened' })) }))

jest.setTimeout(30_000)

const AARAMBH = { subdomain: 'aarambh', name: 'Aarambh Public School' }
const openBrowser = jest.mocked(WebBrowser.openBrowserAsync)

describe('parseSchoolUrl', () => {
  it('takes the school from the host and the app path from the path and query', () => {
    expect(parseSchoolUrl('https://aarambh.zocampus.in/parent/fees?child=x', 'production')).toEqual({
      school: 'aarambh',
      appPath: '/parent/fees?child=x',
    })
    expect(parseSchoolUrl('https://aarambh.staging.zocampus.in/staff/me?tab=leave', 'staging')).toEqual({
      school: 'aarambh',
      appPath: '/staff/me?tab=leave',
    })
  })

  it("refuses another variant's host", () => {
    expect(parseSchoolUrl('https://aarambh.staging.zocampus.in/parent/fees?child=x', 'production')).toBeNull()
    expect(parseSchoolUrl('https://aarambh.zocampus.in/parent/fees?child=x', 'staging')).toBeNull()
  })

  it('refuses www, api, app, the bare domain and anything that is not a school', () => {
    for (const url of [
      'https://www.zocampus.in/parent/fees',
      'https://api.zocampus.in/parent/fees',
      'https://app.zocampus.in/parent/fees',
      'https://zocampus.in/parent/fees',
      'https://staging.zocampus.in/parent/fees',
      'https://a.b.zocampus.in/parent/fees',
      'https://aarambh.zocampus.in.evil.example/parent/fees',
      'https://evil.example/parent/fees',
      'https://user@aarambh.zocampus.in/parent/fees',
      'https://aarambh.zocampus.in:8443/parent/fees',
      'https://-aarambh.zocampus.in/parent/fees',
    ]) {
      expect(parseSchoolUrl(url, 'production')).toBeNull()
    }
    expect(parseSchoolUrl('https://www.staging.zocampus.in/parent', 'staging')).toBeNull()
    expect(parseSchoolUrl('https://staging.zocampus.in/parent', 'staging')).toBeNull()
  })

  it('refuses anything that is not https', () => {
    expect(parseSchoolUrl('http://aarambh.zocampus.in/parent/fees?child=x', 'production')).toBeNull()
    expect(parseSchoolUrl('zocampus://parent/fees', 'production')).toBeNull()
    expect(parseSchoolUrl('/parent/fees', 'production')).toBeNull()
    expect(parseSchoolUrl('', 'production')).toBeNull()
  })

  it('lowercases a mixed-case host', () => {
    expect(parseSchoolUrl('HTTPS://Aarambh.ZoCampus.IN/parent/fees?child=x', 'production')).toEqual({
      school: 'aarambh',
      appPath: '/parent/fees?child=x',
    })
  })

  it('keeps an encoded path and query as they are, so they round-trip', () => {
    const parsed = parseSchoolUrl('https://aarambh.zocampus.in/parent/inbox?tab=circulars&id=a%2Db#top', 'production')
    expect(parsed).toEqual({ school: 'aarambh', appPath: '/parent/inbox?tab=circulars&id=a%2Db' })
    expect(routeForLink(parsed!.appPath, []).params).toEqual({ tab: 'circulars', id: 'a-b' })
    expect(parseSchoolUrl('https://aarambh.zocampus.in/parent/%E0%A4%85', 'production')!.appPath).toBe(
      '/parent/%E0%A4%85',
    )
    expect(parseSchoolUrl('https://aarambh.zocampus.in', 'production')).toEqual({ school: 'aarambh', appPath: '/' })
  })
})

describe('redirectSystemPath (app/+native-intent.ts)', () => {
  beforeEach(() => usePendingLink.getState().set(null))

  it('a school link waits in usePendingLink with its school; a cold start goes through the launch gate', () => {
    const url = 'https://aarambh.staging.zocampus.in/parent/fees?child=c1'
    expect(redirectSystemPath({ path: url, initial: true })).toBe('/')
    expect(usePendingLink.getState()).toMatchObject({ link: '/parent/fees?child=c1', school: 'aarambh', url })
  })

  it('a warm link stays on the current screen; the shell opens it', () => {
    const url = 'https://aarambh.staging.zocampus.in/staff/me?tab=leave'
    expect(redirectSystemPath({ path: url, initial: false })).toBeNull()
    expect(usePendingLink.getState()).toMatchObject({ link: '/staff/me?tab=leave', school: 'aarambh', url })
  })

  it("leaves the app's own scheme to the router", () => {
    expect(redirectSystemPath({ path: 'zocampus-staging://fees', initial: false })).toBe('zocampus-staging://fees')
    expect(usePendingLink.getState().link).toBeNull()
  })

  it('an https link that is not a school goes to the browser, never into the app', () => {
    const url = 'https://www.staging.zocampus.in/parent/x'
    expect(redirectSystemPath({ path: url, initial: true })).toBe('/')
    expect(usePendingLink.getState()).toMatchObject({ link: null, browse: url })
  })

  it('an https address off zocampus.in is ignored: no navigation and no browser tab', () => {
    usePendingLink.setState({ browse: null })
    for (const url of [
      'https://evil.example/parent/fees',
      'https://zocampus.in.evil.example/parent',
      'https://evil.example@aarambh.staging.zocampus.in.evil.example/parent',
      'https://notzocampus.in/parent',
    ]) {
      expect(redirectSystemPath({ path: url, initial: true })).toBe('/')
      expect(redirectSystemPath({ path: url, initial: false })).toBeNull()
      expect(usePendingLink.getState()).toMatchObject({ link: null, browse: null })
    }
  })
})

describe('opening a web link', () => {
  let server: ReturnType<typeof fakeServer>

  function me(role: 'parent' | 'teacher') {
    return {
      user: { id: 'u1', name: 'Suresh Sharma', phone: null, email: null },
      school: AARAMBH,
      roles: [{ role, scope: role === 'parent' ? 'own_children' : 'own_sections' }],
      activeRole: role,
      staff: role === 'parent' ? null : { id: 'st-1', employeeId: 'T1', name: 'Priya Sharma', designation: 'TGT' },
      children: role === 'parent' ? [{ id: 'c1', admissionNo: 'APS-1', name: 'Rahul Sharma' }] : [],
      permissions: { scope: 'school', modules: {}, fields: {}, actions: [] },
      session: { method: 'otp', expiresAt: '2027-12-05T00:00:00Z', idleExpiresAt: '2027-06-05T00:00:00Z' },
    }
  }

  async function signedInAs(role: 'parent' | 'teacher') {
    usePrefs.setState({ school: AARAMBH, role, roles: [role] })
    await saveTokens(appTokens(1, role))
    server.on('GET', '/v1/me', () => ({ status: 200, body: me(role) }))
  }

  beforeEach(async () => {
    await AsyncStorage.clear()
    await clearTokens()
    queryClient.clear()
    usePrefs.setState({ language: 'en', school: null, role: null, roles: [], selectedChildId: null, pushAsked: true })
    usePendingLink.getState().set(null)
    usePendingLink.setState({ browse: null })
    openBrowser.mockClear()
    jest.spyOn(Linking, 'openURL').mockImplementation(async () => undefined)
    server = fakeServer()
    server.on('GET', '/v1/app/config', () => ({ status: 200, body: { minVersionCode: 1 } }))
    server.on('GET', '/v1/students', () => ({ status: 200, body: { items: [], total: 0, page: 1, limit: 100 } }))
    server.on('GET', '/v1/circulars/inbox', () => ({ status: 200, body: { entries: [], unread: 0 } }))
    server.on('GET', '/v1/threads', () => ({ status: 200, body: { canMessageNow: true, threads: [] } }))
    server.on('GET', '/v1/school', () => ({
      status: 200,
      body: {
        name: AARAMBH.name,
        subdomain: 'aarambh',
        lifecycleState: 'live',
        readOnly: false,
        isDemo: false,
        testMode: null,
        paymentMode: 'live',
        modules: {},
        available: {},
        menus: {},
      },
    }))
    globalThis.fetch = server.fetch as unknown as typeof fetch
  })

  afterEach(() => {
    queryClient.clear()
    usePendingLink.getState().set(null)
    usePendingLink.setState({ browse: null })
    jest.mocked(Linking.openURL).mockRestore()
  })

  it('a cold start from a link opens its screen once the session is ready', async () => {
    await signedInAs('parent')
    const initial = redirectSystemPath({
      path: 'https://aarambh.staging.zocampus.in/parent/fees?child=c1',
      initial: true,
    })
    const r = await renderRouter('./app', { initialUrl: initial! })
    await waitFor(() => expect(r.getPathname()).toBe('/fees'))
    expect(usePrefs.getState().selectedChildId).toBe('c1')
    expect(usePendingLink.getState().link).toBeNull()
    expect(openBrowser).not.toHaveBeenCalled()
  })

  it("matches the session's school case-insensitively", async () => {
    await signedInAs('parent')
    usePrefs.setState({ school: { subdomain: 'Aarambh', name: AARAMBH.name } })
    redirectSystemPath({ path: 'https://AARAMBH.staging.zocampus.in/parent/fees?child=c1', initial: false })
    const r = await renderRouter('./app', { initialUrl: '/(parent)' })
    await waitFor(() => expect(r.getPathname()).toBe('/fees'))
  })

  it('a link before sign-in survives choosing the school and signing in, then opens', async () => {
    usePrefs.setState({ school: AARAMBH })
    server.on('POST', '/v1/auth/app/otp/request', () => ({ status: 202, body: { status: 'sent' } }))
    server.on('POST', '/v1/auth/app/otp/verify', (call) =>
      (call.body as { code: string }).code === '123456'
        ? { status: 200, body: appTokens(1, 'parent') }
        : fail(401, 'invalid_code'),
    )
    server.on('GET', '/v1/me', () => ({ status: 200, body: me('parent') }))
    const initial = redirectSystemPath({
      path: 'https://aarambh.staging.zocampus.in/parent/fees?child=c1',
      initial: true,
    })
    const r = await renderRouter('./app', { initialUrl: initial! })
    await fireEvent.press(await screen.findByRole('button', { name: "I'm a parent" }))
    await fireEvent.changeText(await screen.findByLabelText('Mobile number'), '98450 12345')
    await fireEvent.press(screen.getByRole('button', { name: 'Send code' }))
    await waitFor(() => expect(r.getPathname()).toBe('/otp'))
    expect(usePendingLink.getState().link).toBe('/parent/fees?child=c1')
    await fireEvent.changeText(screen.getByLabelText('6-digit code'), '123456')
    await fireEvent.press(screen.getByRole('button', { name: 'Sign in' }))
    await waitFor(() => expect(r.getPathname()).toBe('/fees'))
    expect(usePrefs.getState().selectedChildId).toBe('c1')
  })

  it("another school's link shows the mismatch screen, whose button opens the link in the browser", async () => {
    await signedInAs('parent')
    const url = 'https://kalpana.staging.zocampus.in/parent/fees?child=c1'
    redirectSystemPath({ path: url, initial: false })
    const r = await renderRouter('./app', { initialUrl: '/(parent)' })
    await waitFor(() => expect(r.getPathname()).toBe('/link-other-school'))
    expect(
      await screen.findByText(
        'This link is for kalpana.staging.zocampus.in. You’re signed in to Aarambh Public School.',
      ),
    ).toBeTruthy()
    // Nothing of the other school was opened, and the child wasn't selected.
    expect(usePrefs.getState().selectedChildId).toBeNull()
    await fireEvent.press(screen.getByRole('button', { name: 'Open in browser' }))
    expect(openBrowser).toHaveBeenCalledWith(url)
    expect(Linking.openURL).not.toHaveBeenCalled()
  })

  it("a staff session also gets the mismatch screen for another school's link", async () => {
    await signedInAs('teacher')
    redirectSystemPath({ path: 'https://kalpana.staging.zocampus.in/staff/me?tab=leave', initial: false })
    const r = await renderRouter('./app', { initialUrl: '/(staff)' })
    await waitFor(() => expect(r.getPathname()).toBe('/link-other-school'))
    expect(await screen.findByText(/This link is for kalpana\.staging\.zocampus\.in/)).toBeTruthy()
  })

  it('the mismatch screen ignores an address that is not a school link', async () => {
    await signedInAs('parent')
    await renderRouter('./app', { initialUrl: '/link-other-school?url=https%3A%2F%2Fevil.example%2Fx' })
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Open in browser' })).toBeNull())
    expect(openBrowser).not.toHaveBeenCalled()
  })

  it('a web link survives the sign-out of a stale session refused at launch, and opens after sign-in', async () => {
    await signedInAs('parent')
    // The stored session is stale: its access token is refused and so is its refresh token.
    server.on('GET', '/v1/me', (call) =>
      call.headers.authorization === 'Bearer ACCESS-SECRET-2'
        ? { status: 200, body: me('parent') }
        : fail(401, 'unauthenticated'),
    )
    server.on('POST', '/v1/auth/app/refresh', () => fail(401, 'refresh_invalid'))
    server.on('POST', '/v1/auth/app/otp/request', () => ({ status: 202, body: { status: 'sent' } }))
    server.on('POST', '/v1/auth/app/otp/verify', () => ({ status: 200, body: appTokens(2, 'parent') }))
    const initial = redirectSystemPath({
      path: 'https://aarambh.staging.zocampus.in/parent/fees?child=c1',
      initial: true,
    })
    const r = await renderRouter('./app', { initialUrl: initial! })
    await waitFor(() => expect(r.getPathname()).toBe('/sign-in'))
    expect(server.callsTo('POST', '/v1/auth/app/refresh').length).toBeGreaterThan(0)
    expect(usePendingLink.getState().link).toBe('/parent/fees?child=c1')
    await fireEvent.press(await screen.findByRole('button', { name: "I'm a parent" }))
    await fireEvent.changeText(await screen.findByLabelText('Mobile number'), '98450 12345')
    await fireEvent.press(screen.getByRole('button', { name: 'Send code' }))
    await waitFor(() => expect(r.getPathname()).toBe('/otp'))
    await fireEvent.changeText(screen.getByLabelText('6-digit code'), '123456')
    await fireEvent.press(screen.getByRole('button', { name: 'Sign in' }))
    await waitFor(() => expect(r.getPathname()).toBe('/fees'))
    expect(usePrefs.getState().selectedChildId).toBe('c1')
  })

  it('a notification tap is still forgotten when the session ends', async () => {
    await signedInAs('parent')
    server.on('GET', '/v1/me', () => fail(401, 'unauthenticated'))
    server.on('POST', '/v1/auth/app/refresh', () => fail(401, 'refresh_invalid'))
    usePendingLink.getState().set('/parent/fees?child=c1')
    const r = await renderRouter('./app', { initialUrl: '/' })
    await waitFor(() => expect(r.getPathname()).toBe('/sign-in'))
    expect(usePendingLink.getState().link).toBeNull()
  })

  it('a link for school A, then signing in at school B: the mismatch screen, and nothing of A is fetched', async () => {
    const KALPANA = { subdomain: 'kalpana', name: 'Kalpana Vidya Mandir' }
    usePrefs.setState({ school: KALPANA })
    server.on('POST', '/v1/auth/app/otp/request', () => ({ status: 202, body: { status: 'sent' } }))
    server.on('POST', '/v1/auth/app/otp/verify', () => ({ status: 200, body: appTokens(1, 'parent') }))
    server.on('GET', '/v1/me', () => ({ status: 200, body: { ...me('parent'), school: KALPANA } }))
    const url = 'https://aarambh.staging.zocampus.in/parent/fees?child=c1'
    const initial = redirectSystemPath({ path: url, initial: true })
    const r = await renderRouter('./app', { initialUrl: initial! })
    await fireEvent.press(await screen.findByRole('button', { name: "I'm a parent" }))
    await fireEvent.changeText(await screen.findByLabelText('Mobile number'), '98450 12345')
    await fireEvent.press(screen.getByRole('button', { name: 'Send code' }))
    await waitFor(() => expect(r.getPathname()).toBe('/otp'))
    await fireEvent.changeText(screen.getByLabelText('6-digit code'), '123456')
    await fireEvent.press(screen.getByRole('button', { name: 'Sign in' }))
    await waitFor(() => expect(r.getPathname()).toBe('/link-other-school'))
    expect(
      await screen.findByText(
        'This link is for aarambh.staging.zocampus.in. You’re signed in to Kalpana Vidya Mandir.',
      ),
    ).toBeTruthy()
    expect(usePrefs.getState().selectedChildId).toBeNull()
    // Every request went to school B; none named school A.
    expect(server.calls.length).toBeGreaterThan(0)
    for (const call of server.calls) {
      expect(call.headers['x-school'] ?? 'kalpana').toBe('kalpana')
      expect(`${call.path}?${JSON.stringify(call.body ?? '')}`).not.toContain('aarambh')
    }
    expect(openBrowser).not.toHaveBeenCalled()
  })

  it('a path the app has no screen for opens in an in-app browser tab, not through Linking (no loop)', async () => {
    await signedInAs('parent')
    const url = 'https://aarambh.staging.zocampus.in/parent/bus-tracking'
    redirectSystemPath({ path: url, initial: false })
    const r = await renderRouter('./app', { initialUrl: '/(parent)' })
    await waitFor(() => expect(openBrowser).toHaveBeenCalledWith(url))
    expect(Linking.openURL).not.toHaveBeenCalled()
    expect(usePendingLink.getState().link).toBeNull()
    expect(r.getPathname()).toBe('/')
  })

  it('a parent link in a staff session has no staff screen, so it opens in the browser', async () => {
    await signedInAs('teacher')
    const url = 'https://aarambh.staging.zocampus.in/parent/fees?child=c1'
    redirectSystemPath({ path: url, initial: false })
    await renderRouter('./app', { initialUrl: '/(staff)' })
    await waitFor(() => expect(openBrowser).toHaveBeenCalledWith(url))
    expect(Linking.openURL).not.toHaveBeenCalled()
  })

  it('a notification tap still opens Home for an unknown path, never the browser', async () => {
    await signedInAs('parent')
    usePendingLink.getState().set('/parent/bus-tracking')
    const r = await renderRouter('./app', { initialUrl: '/(parent)' })
    await waitFor(() => expect(usePendingLink.getState().link).toBeNull())
    expect(r.getPathname()).toBe('/')
    expect(openBrowser).not.toHaveBeenCalled()
  })

  it('an https link that is not a school opens in the browser from any screen', async () => {
    usePrefs.setState({ school: AARAMBH })
    const url = 'https://www.staging.zocampus.in/parent/x'
    const initial = redirectSystemPath({ path: url, initial: true })
    await renderRouter('./app', { initialUrl: initial! })
    await waitFor(() => expect(openBrowser).toHaveBeenCalledWith(url))
    expect(usePendingLink.getState().browse).toBeNull()
    expect(Linking.openURL).not.toHaveBeenCalled()
  })
})
