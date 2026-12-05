import AsyncStorage from '@react-native-async-storage/async-storage'
import { fireEvent, renderRouter, screen, waitFor } from 'expo-router/testing-library'
import { queryClient } from '../src/api/queryClient'
import { clearTokens, saveTokens } from '../src/api/tokens'
import { usePendingLink } from '../src/notificationTaps'
import { usePrefs } from '../src/store/prefs'
import { appTokens, fakeServer } from './helpers/fakeServer'

const AARAMBH = { subdomain: 'aarambh', name: 'Aarambh Public School' }

jest.setTimeout(30_000)

let server: ReturnType<typeof fakeServer>

beforeEach(async () => {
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
  // The badge: 2 unread circulars and 1 unread message from a teacher.
  server.on('GET', '/v1/circulars/inbox', () => ({ status: 200, body: { entries: [], unread: 2 } }))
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
          unread: 1,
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
  usePendingLink.setState({ link: null })
})

describe('parent tabs', () => {
  it('tabs render six routes for a parent', async () => {
    const r = await renderRouter('./app', { initialUrl: '/(parent)' })
    expect(await screen.findByText('Hello, Suresh Sharma')).toBeTruthy()
    for (const name of ['Home', 'Attendance', 'Fees', 'Learning', 'More']) {
      expect(screen.getByRole('button', { name: new RegExp(`^${name}`) })).toBeTruthy()
    }
    // Inbox carries the unread circulars plus unread messages (src/data/unread.ts).
    await waitFor(() => expect(screen.getByRole('button', { name: /^Inbox, 3 unread/ })).toBeTruthy())

    await fireEvent.press(screen.getByRole('button', { name: /^Fees/ }))
    await waitFor(() => expect(r.getPathname()).toBe('/fees'))
    await fireEvent.press(screen.getByRole('button', { name: /^More/ }))
    await waitFor(() => expect(r.getPathname()).toBe('/more'))
    expect(await screen.findByRole('button', { name: 'Sign out' })).toBeTruthy()
  })
})

describe('notification taps', () => {
  it('a tapped fee link opens Fees on that child once the children are known', async () => {
    usePendingLink.setState({ link: '/parent/fees?child=c1' })
    const r = await renderRouter('./app', { initialUrl: '/(parent)' })
    await waitFor(() => expect(r.getPathname()).toBe('/fees'))
    expect(usePrefs.getState().selectedChildId).toBe('c1')
    expect(usePendingLink.getState().link).toBeNull()
  })

  it("a link naming someone else's child opens Home and keeps the selection", async () => {
    usePrefs.setState({ selectedChildId: 'c1' })
    usePendingLink.setState({ link: '/parent/fees?child=not-mine' })
    const r = await renderRouter('./app', { initialUrl: '/(parent)' })
    await waitFor(() => expect(usePendingLink.getState().link).toBeNull())
    expect(await screen.findByText('Hello, Suresh Sharma')).toBeTruthy()
    expect(r.getPathname()).toBe('/')
    expect(usePrefs.getState().selectedChildId).toBe('c1')
  })
})
