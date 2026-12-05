import AsyncStorage from '@react-native-async-storage/async-storage'
import { QueryClient } from '@tanstack/react-query'
import { persistQueryClientSave } from '@tanstack/react-query-persist-client'
import * as SecureStore from 'expo-secure-store'
import { ApiError } from '@shared/api/client'
import { createAppApi } from '../src/api/client'
import { createQueryPersister } from '../src/api/queryClient'
import { clearTokens, readTokens, saveTokens } from '../src/api/tokens'
import { createPrefsStore } from '../src/store/prefs'
import { appTokens, fail, fakeServer } from './helpers/fakeServer'

const BASE = 'https://api.staging.zocampus.in'

async function setup() {
  await AsyncStorage.clear()
  await clearTokens()
  const prefs = createPrefsStore()
  await prefs.persist.rehydrate()
  prefs.getState().setSchool({ subdomain: 'aarambh', name: 'Aarambh Public School' })
  const server = fakeServer()
  const app = createAppApi({ baseUrl: BASE, fetch: server.fetch, versionCode: 2, prefs })
  const signedOut = jest.fn()
  app.onSignedOut(signedOut)
  const first = appTokens(1)
  await saveTokens(first)
  prefs.getState().setSession(first.role, first.roles)
  return { prefs, server, app, signedOut }
}

/** GET /v1/x: 200 for the given access token, 401 for any other. */
function guardedRoute(server: ReturnType<typeof fakeServer>, valid: () => string) {
  server.on('GET', '/v1/x', (call) =>
    call.headers.authorization === `Bearer ${valid()}`
      ? { status: 200, body: { ok: true } }
      : fail(401, 'unauthorized'),
  )
}

afterEach(() => {
  jest.useRealTimers()
})

describe('app API client', () => {
  it('signs requests with the bearer token, school, device id and app version', async () => {
    const { server, app, prefs } = await setup()
    guardedRoute(server, () => 'ACCESS-SECRET-1')
    await app.api.get('/v1/x')
    const [call] = server.calls
    expect(call!.headers).toMatchObject({
      authorization: 'Bearer ACCESS-SECRET-1',
      'x-school': 'aarambh',
      'x-device-id': prefs.getState().deviceId,
      'x-app-version': '2',
    })
  })

  it('refreshes once for concurrent 401s', async () => {
    const { server, app, prefs } = await setup()
    let current = 'ACCESS-SECRET-1'
    guardedRoute(server, () => current)
    let used = false
    server.on('POST', '/v1/auth/app/refresh', async (call) => {
      // Slow enough for every 401 to arrive while this refresh is still running.
      await new Promise((r) => setTimeout(r, 20))
      if ((call.body as { refreshToken: string }).refreshToken !== 'REFRESH-SECRET-1' || used) {
        return fail(401, 'refresh_reused')
      }
      used = true
      current = 'ACCESS-SECRET-2'
      return { status: 200, body: appTokens(2) }
    })
    // The access token has expired on the server.
    current = 'ACCESS-SECRET-EXPIRED'
    const results = await Promise.all([app.api.get('/v1/x'), app.api.get('/v1/x'), app.api.get('/v1/x')])
    expect(results).toEqual([{ ok: true }, { ok: true }, { ok: true }])
    expect(server.callsTo('POST', '/v1/auth/app/refresh')).toHaveLength(1)
    expect(server.callsTo('GET', '/v1/x')).toHaveLength(6)
    expect(server.callsTo('POST', '/v1/auth/app/refresh')[0]!.headers['x-device-id']).toBe(prefs.getState().deviceId)
    expect(await readTokens()).toEqual({ access: 'ACCESS-SECRET-2', refresh: 'REFRESH-SECRET-2' })
  })

  it('reused refresh signs out', async () => {
    const { server, app, prefs, signedOut } = await setup()
    guardedRoute(server, () => 'never')
    server.on('POST', '/v1/auth/app/refresh', async () => {
      await new Promise((r) => setTimeout(r, 10))
      return fail(401, 'refresh_reused')
    })
    const results = await Promise.allSettled([app.api.get('/v1/x'), app.api.get('/v1/x'), app.api.get('/v1/x')])
    for (const r of results) {
      expect(r.status).toBe('rejected')
      expect((r as PromiseRejectedResult).reason).toBeInstanceOf(ApiError)
    }
    expect(server.callsTo('POST', '/v1/auth/app/refresh')).toHaveLength(1)
    expect(await readTokens()).toBeNull()
    expect(signedOut).toHaveBeenCalledTimes(1)
    expect(prefs.getState().role).toBeNull()
    // The school is kept: the next sign-in is at the same school.
    expect(prefs.getState().school?.subdomain).toBe('aarambh')
  })

  it('an invalid refresh token signs out too, but a failed network does not', async () => {
    const { server, app, signedOut } = await setup()
    guardedRoute(server, () => 'never')
    server.on('POST', '/v1/auth/app/refresh', () => fail(503, 'service_unavailable'))
    await expect(app.api.get('/v1/x')).rejects.toBeInstanceOf(ApiError)
    expect(await readTokens()).not.toBeNull()
    expect(signedOut).not.toHaveBeenCalled()

    server.on('POST', '/v1/auth/app/refresh', () => fail(401, 'refresh_invalid'))
    await expect(app.api.get('/v1/x')).rejects.toBeInstanceOf(ApiError)
    expect(await readTokens()).toBeNull()
    expect(signedOut).toHaveBeenCalledTimes(1)
  })

  it('a 401 on a call made without a token (a wrong code) does not refresh or sign out', async () => {
    const { server, app, signedOut } = await setup()
    await clearTokens()
    server.on('POST', '/v1/auth/app/otp/verify', () => fail(401, 'invalid_code'))
    await expect(app.api.post('/v1/auth/app/otp/verify', { phone: '9', code: '1' })).rejects.toMatchObject({
      code: 'invalid_code',
    })
    expect(server.callsTo('POST', '/v1/auth/app/refresh')).toHaveLength(0)
    expect(signedOut).not.toHaveBeenCalled()
  })

  it('publicApi never sends a token, even with one saved', async () => {
    const { server, app } = await setup()
    server.on('GET', '/v1/schools/lookup', () => ({ status: 200, body: { schools: [] } }))
    server.on('POST', '/v1/auth/app/otp/verify', () => fail(401, 'invalid_code'))
    await app.publicApi.get('/v1/schools/lookup', { query: { q: 'aar' } })
    await expect(app.publicApi.post('/v1/auth/app/otp/verify', { phone: '9', code: '1' })).rejects.toBeInstanceOf(
      ApiError,
    )
    for (const call of server.calls) expect(call.headers.authorization).toBeUndefined()
    expect(server.calls[0]!.headers['x-device-id']).toBeDefined()
    expect(server.callsTo('POST', '/v1/auth/app/refresh')).toHaveLength(0)
  })

  it('endSession tells the listeners once, and does nothing when already signed out', async () => {
    const { app, signedOut } = await setup()
    await app.endSession()
    await app.endSession()
    expect(signedOut).toHaveBeenCalledTimes(1)
    expect(await readTokens()).toBeNull()
  })

  it('does not read expiry from device clock', async () => {
    const { server, app } = await setup()
    // The phone's clock is a year ahead: the saved token's accessExpiresAt is long past by its reckoning.
    jest.useFakeTimers({
      now: Date.now() + 365 * 24 * 3600 * 1000,
      doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask', 'setTimeout'],
    })
    let current = 'ACCESS-SECRET-1'
    guardedRoute(server, () => current)
    server.on('POST', '/v1/auth/app/refresh', () => {
      current = 'ACCESS-SECRET-2'
      return { status: 200, body: appTokens(2) }
    })
    await app.api.get('/v1/x')
    await app.api.get('/v1/x')
    expect(server.callsTo('POST', '/v1/auth/app/refresh')).toHaveLength(0)
    // Only the server's 401 starts a refresh.
    current = 'ACCESS-SECRET-SERVER-SAYS-EXPIRED'
    server.on('POST', '/v1/auth/app/refresh', () => {
      current = 'ACCESS-SECRET-2'
      return { status: 200, body: appTokens(2) }
    })
    await app.api.get('/v1/x')
    expect(server.callsTo('POST', '/v1/auth/app/refresh')).toHaveLength(1)
  })

  it('tokens never stored in AsyncStorage', async () => {
    const setItem = jest.spyOn(AsyncStorage, 'setItem')
    const multiSet = jest.spyOn(AsyncStorage, 'multiSet')
    const mergeItem = jest.spyOn(AsyncStorage, 'mergeItem')
    const { server, app, prefs } = await setup()
    let current = 'ACCESS-SECRET-EXPIRED'
    guardedRoute(server, () => current)
    server.on('POST', '/v1/auth/app/refresh', () => {
      current = 'ACCESS-SECRET-2'
      return { status: 200, body: appTokens(2) }
    })
    server.on('GET', '/v1/me', () => ({ status: 200, body: { user: { name: 'Suresh Sharma' } } }))
    // A refresh, preferences and a persisted query cache: everything the app writes to AsyncStorage.
    await app.api.get('/v1/x')
    prefs.getState().setLanguage('kn')
    const queryClient = new QueryClient()
    await queryClient.fetchQuery({ queryKey: ['me'], queryFn: () => app.api.get('/v1/me') })
    const persister = createQueryPersister({ throttleTime: 0 })
    await persistQueryClientSave({ queryClient, persister, buster: '2' })
    await new Promise((r) => setTimeout(r, 20))

    const written = [
      ...setItem.mock.calls.map((c) => String(c[1])),
      ...multiSet.mock.calls.flatMap((c) => c[0].map((pair) => String(pair[1]))),
      ...mergeItem.mock.calls.map((c) => String(c[1])),
    ]
    expect(written.some((v) => v.includes('Suresh Sharma'))).toBe(true)
    expect(written.some((v) => v.includes('kn'))).toBe(true)
    for (const value of written) {
      expect(value).not.toMatch(/ACCESS-SECRET|REFRESH-SECRET/)
    }
    // ...and they are in the secure store.
    const secure = (SecureStore as unknown as { __store: Map<string, string> }).__store
    expect([...secure.values()]).toEqual(expect.arrayContaining(['ACCESS-SECRET-2', 'REFRESH-SECRET-2']))
    queryClient.clear() // no garbage-collection timer left running after the test
  })
})
