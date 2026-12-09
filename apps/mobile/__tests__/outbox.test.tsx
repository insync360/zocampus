// The staff app's offline outbox (src/data/staff/outbox.ts) on AsyncStorage, over the fake API.
import AsyncStorage from '@react-native-async-storage/async-storage'
import { QueryClientProvider } from '@tanstack/react-query'
import { act, render, renderHook, screen, waitFor } from '@testing-library/react-native'
import type { ReactNode } from 'react'
import { AppState } from 'react-native'
import { api } from '../src/api/client'
import { queryClient } from '../src/api/queryClient'
import { clearTokens, saveTokens } from '../src/api/tokens'
import { OutboxBanner } from '../src/components/OutboxBanner'
import {
  enqueueOutbox,
  flushOutbox,
  onOutboxFlushed,
  OUTBOX_STORAGE_KEY,
  resetOutboxForTests,
  setOutboxIdentity,
  useOutbox,
  useOutboxState,
} from '../src/data/staff/outbox'
import { usePrefs } from '../src/store/prefs'
import { appTokens, fakeServer } from './helpers/fakeServer'

jest.setTimeout(30_000)

const AARAMBH = { subdomain: 'aarambh', name: 'Aarambh Public School' }
const PRIYA = { userId: 'u-priya', schoolId: 'aarambh', role: 'teacher' }

let server: ReturnType<typeof fakeServer>
let online: boolean
let appStateHandlers: ((state: string) => void)[]

const me = (userId: string) => ({
  user: { id: userId, name: 'Priya Sharma', phone: null, email: null },
  school: AARAMBH,
  roles: [{ role: 'teacher', scope: 'own_sections' }],
  activeRole: 'teacher',
  staff: { id: 'st-priya', employeeId: 'T1', name: 'Priya Sharma', designation: 'TGT' },
  children: [],
  permissions: { scope: 'own_sections', modules: {}, fields: {}, actions: [] },
  session: { method: 'password', expiresAt: '2027-12-05T00:00:00Z', idleExpiresAt: '2027-06-05T00:00:00Z' },
})

const REGISTER = { sectionId: 'sec-10a', date: '2026-12-07', period: null, marks: [] }

beforeEach(async () => {
  resetOutboxForTests()
  await AsyncStorage.clear()
  await clearTokens()
  queryClient.clear()
  usePrefs.setState({ language: 'en', school: AARAMBH, role: 'teacher', roles: ['teacher'], selectedChildId: null })
  await saveTokens(appTokens(1, 'teacher'))
  online = true
  server = fakeServer()
  server.on('GET', '/v1/me', () => ({ status: 200, body: me('u-priya') }))
  server.on('POST', '/v1/attendance/registers', () => {
    if (!online) throw new TypeError('Network request failed')
    return { status: 201, body: { id: 'reg-1' } }
  })
  globalThis.fetch = server.fetch as unknown as typeof fetch
  appStateHandlers = []
  jest.spyOn(AppState, 'addEventListener').mockImplementation(((_type: string, h: (state: string) => void) => {
    appStateHandlers.push(h)
    return { remove: () => undefined }
  }) as unknown as typeof AppState.addEventListener)
})

afterEach(() => {
  resetOutboxForTests()
  queryClient.clear()
  // RN's Jest mock of AppState is a bare jest.fn: put a no-op back rather than restoring it.
  jest
    .mocked(AppState.addEventListener)
    .mockImplementation((() => ({ remove: () => undefined })) as unknown as typeof AppState.addEventListener)
})

/** Sets who is signed in and waits for the flush that starts (so it doesn't pick up items enqueued next). */
async function signedIn(identity: { userId: string; schoolId: string; role?: string }) {
  setOutboxIdentity(identity)
  await act(async () => void (await flushOutbox()))
}

const wrapper = ({ children }: { children: ReactNode }) => (
  <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
)

const keysSent = () => server.callsTo('POST', '/v1/attendance/registers').map((c) => c.headers['idempotency-key'])
const saved = async () =>
  JSON.parse((await AsyncStorage.getItem(OUTBOX_STORAGE_KEY)) ?? '[]') as { id: string; userId: string }[]

describe('staff outbox', () => {
  it('queued register sends once on reconnect with the same key', async () => {
    online = false
    const { result } = await renderHook(() => useOutbox(), { wrapper })
    await waitFor(() => expect(useOutboxState.getState().identity).toEqual(PRIYA))
    await act(() =>
      result.current.enqueue({
        kind: 'register',
        idempotencyKey: 'k-reg',
        body: REGISTER,
        target: 'sec-10a:2026-12-07:morning',
      }),
    )
    expect(result.current.pending.map((i) => i.id)).toEqual(['k-reg'])
    expect((await saved()).map((i) => i.id)).toEqual(['k-reg'])

    // Still offline: kept for later.
    await act(async () => {
      expect(await result.current.flushNow()).toMatchObject({ sent: [], kept: ['k-reg'] })
    })

    // Back in the foreground with a connection: sent once, with the first key.
    online = true
    await act(async () => appStateHandlers.forEach((h) => h('active')))
    await waitFor(() => expect(result.current.pending).toEqual([]))
    await act(async () => appStateHandlers.forEach((h) => h('active')))
    await act(async () => void (await flushOutbox()))
    expect(keysSent()).toEqual(['k-reg', 'k-reg'])
    expect(server.callsTo('POST', '/v1/attendance/registers').filter((c) => c.headers.authorization)).toHaveLength(2)
    expect(await AsyncStorage.getItem(OUTBOX_STORAGE_KEY)).toBeNull()
    // Exactly one send reached the server while it was up.
    expect(useOutboxState.getState().lastResult).toMatchObject({ sent: ['k-reg'] })
  })

  it('queue filters by user and school', async () => {
    await AsyncStorage.setItem(
      OUTBOX_STORAGE_KEY,
      JSON.stringify([
        {
          id: 'ravi-1',
          kind: 'register',
          userId: 'u-ravi',
          schoolId: 'aarambh',
          idempotencyKey: 'ravi-1',
          body: REGISTER,
          target: 't',
          createdAt: Date.now(),
          attempts: 0,
        },
        {
          id: 'vidya-1',
          kind: 'register',
          userId: 'u-priya',
          schoolId: 'vidya',
          idempotencyKey: 'vidya-1',
          body: REGISTER,
          target: 't',
          createdAt: Date.now(),
          attempts: 0,
        },
      ]),
    )
    await signedIn(PRIYA)
    await act(async () => void (await flushOutbox()))
    expect(keysSent()).toEqual([])
    expect(useOutboxState.getState().pending).toEqual([])
    expect((await saved()).map((i) => i.id)).toEqual(['ravi-1', 'vidya-1'])

    // Ravi signs in on the same phone: only his own item goes, under his session.
    setOutboxIdentity({ userId: 'u-ravi', schoolId: 'aarambh' })
    await waitFor(() => expect(keysSent()).toEqual(['ravi-1']))
    await waitFor(async () => expect((await saved()).map((i) => i.id)).toEqual(['vidya-1']))
  })

  it('signing out stops sending and keeps the items for their owner', async () => {
    online = false
    await signedIn(PRIYA)
    await enqueueOutbox({ kind: 'checkIn', idempotencyKey: 'k-in', body: { date: '2026-12-07' }, target: '2026-12-07' })
    await act(async () => usePrefs.getState().clearSession())
    expect(useOutboxState.getState().identity).toBeNull()
    expect(await flushOutbox()).toBeNull()
    await expect(
      enqueueOutbox({ kind: 'checkOut', idempotencyKey: 'k-out', body: {}, target: '2026-12-07' }),
    ).rejects.toThrow()
    expect((await saved()).map((i) => i.id)).toEqual(['k-in'])
  })

  it('check-in and corrections go to their own paths with their own keys', async () => {
    server.on('POST', '/v1/attendance/staff-days/me/check-in', () => ({ status: 200, body: {} }))
    server.on('POST', '/v1/attendance/registers/reg-9/corrections', () => ({ status: 200, body: {} }))
    await signedIn(PRIYA)
    await enqueueOutbox({
      kind: 'checkIn',
      idempotencyKey: 'k-in',
      body: { date: '2026-12-07' },
      target: '2026-12-07',
      createdAt: Date.now() - 2,
    })
    await enqueueOutbox({
      kind: 'correction',
      idempotencyKey: 'k-cor',
      body: { reason: 'wrong', changes: [] },
      target: 'reg-9',
      createdAt: Date.now() - 1,
    })
    await act(async () => void (await flushOutbox()))
    const checkIn = server.callsTo('POST', '/v1/attendance/staff-days/me/check-in')
    expect(checkIn.map((c) => [c.headers['idempotency-key'], c.body])).toEqual([['k-in', { date: '2026-12-07' }]])
    expect(
      server.callsTo('POST', '/v1/attendance/registers/reg-9/corrections').map((c) => c.headers['idempotency-key']),
    ).toEqual(['k-cor'])
  })

  it('a successful API response flushes waiting items', async () => {
    online = false
    await renderHook(() => useOutbox(), { wrapper })
    await waitFor(() => expect(useOutboxState.getState().identity).toEqual(PRIYA))
    await act(() => enqueueOutbox({ kind: 'register', idempotencyKey: 'k-ok', body: REGISTER, target: 't' }))
    await act(async () => void (await flushOutbox()))
    expect(useOutboxState.getState().pending).toHaveLength(1)
    online = true
    const now = jest.spyOn(Date, 'now').mockReturnValue(Date.now() + 60_000)
    await act(async () => void (await api.get('/v1/me')))
    now.mockRestore()
    await waitFor(() => expect(useOutboxState.getState().pending).toEqual([]))
    // One send while offline, and exactly one more on the answered call.
    expect(keysSent()).toEqual(['k-ok', 'k-ok'])
  })

  it('the banner says how many wait to send', async () => {
    online = false
    await render(<OutboxBanner />, { wrapper })
    await waitFor(() => expect(useOutboxState.getState().identity).toEqual(PRIYA))
    expect(screen.queryByText(/waiting to send/)).toBeNull()
    await act(() => enqueueOutbox({ kind: 'register', idempotencyKey: 'k-b1', body: REGISTER, target: 't1' }))
    await act(() => enqueueOutbox({ kind: 'register', idempotencyKey: 'k-b2', body: REGISTER, target: 't2' }))
    expect(await screen.findByText('2 waiting to send')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Send now' })).toBeTruthy()
  })

  it('two flush triggers at once report the result exactly once', async () => {
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    server.on('POST', '/v1/attendance/registers', async () => {
      await gate
      return { status: 201, body: { id: 'reg-1' } }
    })
    await signedIn(PRIYA)
    await enqueueOutbox({ kind: 'register', idempotencyKey: 'k-once', body: REGISTER, target: 't' })
    const heard: string[][] = []
    onOutboxFlushed((r) => heard.push(r.sent))
    const invalidate = jest.spyOn(queryClient, 'invalidateQueries')
    const both = Promise.all([flushOutbox(), flushOutbox()])
    release()
    const [a, b] = await act(async () => both)
    expect(a).toBe(b)
    expect(heard).toEqual([['k-once']])
    expect(invalidate).toHaveBeenCalledTimes(1)
    expect(keysSent()).toEqual(['k-once'])
    invalidate.mockRestore()
  })

  it('an item made as a teacher is held, not sent, under the same person as principal', async () => {
    await signedIn(PRIYA)
    online = false
    await enqueueOutbox({ kind: 'register', idempotencyKey: 'k-role', body: REGISTER, target: 't' })
    expect((await saved()).map((i) => (i as { role?: string }).role)).toEqual(['teacher'])
    online = true
    await signedIn({ ...PRIYA, role: 'principal' })
    await act(async () => void (await flushOutbox()))
    expect(keysSent()).toEqual([])
    expect(useOutboxState.getState().pending.map((i) => i.id)).toEqual(['k-role'])
    // Back as a teacher: sent.
    await signedIn(PRIYA)
    await waitFor(() => expect(keysSent()).toEqual(['k-role']))
  })

  it('reusing a waiting id for a changed body throws (a changed write needs a new key)', async () => {
    await signedIn(PRIYA)
    online = false
    await enqueueOutbox({ kind: 'register', idempotencyKey: 'k-same', body: REGISTER, target: 't' })
    await expect(
      enqueueOutbox({ kind: 'register', idempotencyKey: 'k-same', body: { ...REGISTER, period: 2 }, target: 't' }),
    ).rejects.toThrow(/new Idempotency-Key/)
  })
})
