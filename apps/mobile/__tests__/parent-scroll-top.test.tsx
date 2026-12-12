import AsyncStorage from '@react-native-async-storage/async-storage'
import { fireEvent, renderRouter, screen, waitFor, within } from 'expo-router/testing-library'
import type { RefObject } from 'react'
import { queryClient } from '../src/api/queryClient'
import { clearTokens, saveTokens } from '../src/api/tokens'
import { usePrefs } from '../src/store/prefs'
import { appTokens, fakeServer } from './helpers/fakeServer'

// Every scroller wired to the hook is recorded, so a test can spy on the one a screen mounted.
const mockRefs = new Set<RefObject<unknown>>()
jest.mock('../src/ui/parent/useScrollTopOnBlur', () => {
  const actual = jest.requireActual('../src/ui/parent/useScrollTopOnBlur')
  return {
    ...actual,
    useScrollTopOnBlur: () => {
      const ref = actual.useScrollTopOnBlur()
      mockRefs.add(ref)
      return ref
    },
  }
})

type Spied = { scrollTo?: jest.Mock; scrollToOffset?: jest.Mock }

/**
 * Spies on the scroll calls of every hook scroller mounted right now (the screens shown so far): a ScrollView's
 * scrollTo, a FlatList's scrollToOffset (only the methods the instance really has, so the hook picks as in the app).
 */
function spyOnMounted(): Spied[] {
  const spied: Spied[] = []
  for (const ref of mockRefs) {
    const target = ref.current as Record<string, unknown> | null
    if (!target) continue
    const s: Spied = {}
    if (typeof target.scrollToOffset === 'function') s.scrollToOffset = target.scrollToOffset = jest.fn()
    else if (typeof target.scrollTo === 'function') s.scrollTo = target.scrollTo = jest.fn()
    spied.push(s)
  }
  return spied
}

const mounted = () => [...mockRefs].filter((r) => r.current != null).length

const AARAMBH = { subdomain: 'aarambh', name: 'Aarambh Public School' }

jest.setTimeout(30_000)

let server: ReturnType<typeof fakeServer>

beforeEach(async () => {
  mockRefs.clear()
  await AsyncStorage.clear()
  await clearTokens()
  queryClient.clear()
  usePrefs.setState({ language: 'en', school: AARAMBH, role: 'parent', roles: ['parent'], selectedChildId: null })
  await saveTokens(appTokens(1, 'parent'))
  server = fakeServer()
  server.on('GET', '/v1/app/config', () => ({ status: 200, body: { minVersionCode: 1 } }))
  server.on('GET', '/v1/me', () => ({
    status: 200,
    body: {
      user: { id: 'u1', name: 'Suresh Sharma', phone: null, email: null },
      school: AARAMBH,
      roles: [{ role: 'parent', scope: 'own_children' }],
      activeRole: 'parent',
      staff: null,
      children: [{ id: 'c1', admissionNo: 'APS-1', name: 'Rahul Sharma' }],
      permissions: {},
      session: { method: 'otp', expiresAt: '2027-12-05T00:00:00Z', idleExpiresAt: '2027-06-05T00:00:00Z' },
    },
  }))
  server.on('GET', '/v1/students', () => ({ status: 200, body: { items: [], total: 0, page: 1, limit: 100 } }))
  server.on('GET', '/v1/circulars/inbox', () => ({ status: 200, body: { entries: [], unread: 0 } }))
  server.on('GET', '/v1/threads', () => ({
    status: 200,
    body: {
      canMessageNow: true,
      threads: [
        {
          id: 'th1',
          student: { id: 'c1', admissionNo: 'APS-1', firstName: 'Rahul', lastName: 'Sharma', sectionLabel: '10-A' },
          staff: { id: 's1', employeeId: 'T1', name: 'Priya Sharma' },
          guardian: null,
          messages: [],
          unread: 0,
          lastMessageAt: null,
          waiting: false,
        },
      ],
    },
  }))
  globalThis.fetch = server.fetch as unknown as typeof fetch
})

afterEach(() => {
  queryClient.clear()
})

const tab = (name: RegExp) => within(screen.getByTestId('floating-tab-bar')).getByRole('button', { name })

describe('parent screens start from the top', () => {
  it('Home → Fees → Home: Home is put back at the top (no animation) when it is left', async () => {
    const r = await renderRouter('./app', { initialUrl: '/(parent)' })
    expect(await screen.findByText("Rahul's day")).toBeTruthy()
    const [home, ...others] = spyOnMounted()
    expect(home).toBeDefined()
    expect(others).toHaveLength(0)

    await fireEvent.press(tab(/^Fees/))
    await waitFor(() => expect(r.getPathname()).toBe('/fees'))
    expect(home!.scrollTo).toHaveBeenCalledWith({ x: 0, y: 0, animated: false })

    // Fees (a list) is left too when going back to Home, and is reset the same way.
    home!.scrollTo!.mockClear()
    const fees = spyOnMounted().slice(1)
    expect(fees).toHaveLength(1)
    await fireEvent.press(tab(/^Home/))
    await waitFor(() => expect(r.getPathname()).toBe('/'))
    for (const s of fees) expect(s.scrollToOffset).toHaveBeenCalledWith({ offset: 0, animated: false })
    // Home itself is not scrolled by coming back: it was already at the top.
    expect(home!.scrollTo).not.toHaveBeenCalled()
  })

  it('tapping the tab of the screen already shown scrolls it to the top, animated', async () => {
    const r = await renderRouter('./app', { initialUrl: '/(parent)' })
    expect(await screen.findByText("Rahul's day")).toBeTruthy()
    const [home] = spyOnMounted()
    await fireEvent.press(tab(/^Home/))
    expect(r.getPathname()).toBe('/')
    expect(home!.scrollTo).toHaveBeenCalledWith({ x: 0, y: 0, animated: true })
  })

  it('an open teacher conversation is not reset: it stays open and its scroller is not the hook’s', async () => {
    const r = await renderRouter('./app', { initialUrl: '/(parent)/inbox' })
    await waitFor(() => expect(r.getPathname()).toBe('/inbox'))
    await fireEvent.press(await screen.findByRole('tab', { name: 'Messages' }))
    await fireEvent.press(await screen.findByRole('button', { name: /^Priya Sharma, / }))
    expect(await screen.findByTestId('inbox-chat-scroll')).toBeTruthy()
    // The chat keeps its own bottom-anchored scroller: no hook scroller is mounted while it shows.
    expect(mounted()).toBe(0)

    await fireEvent.press(tab(/^Home/))
    await waitFor(() => expect(r.getPathname()).toBe('/'))
    await fireEvent.press(tab(/^Inbox/))
    await waitFor(() => expect(r.getPathname()).toBe('/inbox'))
    // Coming back finds the conversation still open, as before.
    expect(screen.getByTestId('inbox-chat-scroll')).toBeTruthy()
  })
})
