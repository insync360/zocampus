import AsyncStorage from '@react-native-async-storage/async-storage'
import { fireEvent, renderRouter, screen, waitFor, within } from 'expo-router/testing-library'
import { StyleSheet, type ViewStyle } from 'react-native'
import { barShownOn, tabBarSpace } from '../src/ui/parent/tabBarSpace'
import { queryClient } from '../src/api/queryClient'
import { clearTokens, saveTokens } from '../src/api/tokens'
import { usePendingLink } from '../src/notificationTaps'
import { usePrefs } from '../src/store/prefs'
import { appTokens, fakeServer } from './helpers/fakeServer'

// Every render of a parent screen records the bottom space it was given, so a test can check the very first one.
const mockSpaces: number[] = []
jest.mock('../src/ui/parent/PScreen', () => {
  const actual = jest.requireActual('../src/ui/parent/PScreen')
  return {
    ...actual,
    PScreen: (props: Parameters<typeof actual.PScreen>[0]) => {
      mockSpaces.push(actual.useBottomSpace())
      return actual.PScreen(props)
    },
  }
})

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
  it('the floating bar has exactly four tabs: Home, Learning, Fees and Inbox', async () => {
    const r = await renderRouter('./app', { initialUrl: '/(parent)' })
    expect(await screen.findByText("Rahul's day")).toBeTruthy()
    const bar = screen.getByTestId('floating-tab-bar')
    const tabs = within(bar).getAllByRole('button')
    expect(tabs.map((t) => String(t.props.accessibilityLabel).split(',')[0])).toEqual([
      'Home',
      'Learning',
      'Fees',
      'Inbox',
    ])
    // Attendance and More are no longer tabs.
    expect(within(bar).queryByRole('button', { name: /^Attendance/ })).toBeNull()
    expect(within(bar).queryByRole('button', { name: /^More/ })).toBeNull()
    expect(within(bar).getByRole('button', { name: 'Home' }).props.accessibilityState).toEqual({ selected: true })
    // Inbox carries the unread circulars plus unread messages (src/data/unread.ts).
    await waitFor(() => expect(within(bar).getByRole('button', { name: /^Inbox, 3 unread/ })).toBeTruthy())

    await fireEvent.press(within(bar).getByRole('button', { name: /^Fees/ }))
    await waitFor(() => expect(r.getPathname()).toBe('/fees'))
    await fireEvent.press(within(screen.getByTestId('floating-tab-bar')).getByRole('button', { name: /^Learning/ }))
    await waitFor(() => expect(r.getPathname()).toBe('/learning'))
  })

  it('Attendance is still a route: it opens by its path, lights Home, and Home is one tap back', async () => {
    const r = await renderRouter('./app', { initialUrl: '/(parent)/attendance' })
    await waitFor(() => expect(r.getPathname()).toBe('/attendance'))
    const bar = await screen.findByTestId('floating-tab-bar')
    expect(within(bar).getByRole('button', { name: 'Home' }).props.accessibilityState).toEqual({ selected: true })
    await fireEvent.press(within(bar).getByRole('button', { name: 'Home' }))
    await waitFor(() => expect(r.getPathname()).toBe('/'))
  })

  it("Home's attendance card opens Attendance, and Back from Profile returns to the tab it came from", async () => {
    server.on('GET', '/v1/attendance/students/c1/days', () => ({ status: 200, body: { days: [] } }))
    server.on('GET', '/v1/attendance/leave', () => ({
      status: 200,
      body: { items: [], total: 0, page: 1, limit: 100 },
    }))
    const r = await renderRouter('./app', { initialUrl: '/(parent)' })
    expect(await screen.findByText("Rahul's day")).toBeTruthy()
    await fireEvent.press(await screen.findByRole('button', { name: 'See all' }))
    await waitFor(() => expect(r.getPathname()).toBe('/attendance'))

    await fireEvent.press(within(screen.getByTestId('floating-tab-bar')).getByRole('button', { name: /^Fees/ }))
    await waitFor(() => expect(r.getPathname()).toBe('/fees'))
    await fireEvent.press(screen.getByRole('button', { name: 'Profile & settings' }))
    await waitFor(() => expect(r.getPathname()).toBe('/more'))
    await fireEvent.press(screen.getByRole('button', { name: 'Back' }))
    await waitFor(() => expect(r.getPathname()).toBe('/fees'))
  })

  it('the header avatar opens Profile & settings, which hides the bar and has sign-out', async () => {
    const r = await renderRouter('./app', { initialUrl: '/(parent)' })
    expect(await screen.findByText("Rahul's day")).toBeTruthy()
    await fireEvent.press(screen.getByRole('button', { name: 'Profile & settings' }))
    await waitFor(() => expect(r.getPathname()).toBe('/more'))
    expect(await screen.findByRole('button', { name: 'Sign out' })).toBeTruthy()
    expect(screen.queryByTestId('floating-tab-bar')).toBeNull()
  })
})

/** The bottom padding of the focused parent screen's scroll (PScreen keeps the content clear of the bar with it). */
function bottomPadding() {
  const scrolls = screen.getAllByTestId('parent-screen-scroll')
  const last = scrolls[scrolls.length - 1]!
  return Number((StyleSheet.flatten(last.props.contentContainerStyle) as ViewStyle).paddingBottom)
}

describe('bottom space for the floating bar', () => {
  it('is kept on the tabs and Attendance, and is 0 where the bar is hidden (Profile, Privacy)', () => {
    for (const route of ['index', 'learning/index', 'fees/index', 'inbox/index', 'attendance/index']) {
      expect(barShownOn(route)).toBe(true)
      expect(tabBarSpace(route, 64, 20)).toBe(64 + 16 + 20)
    }
    for (const route of ['more/index', 'more/privacy/index']) {
      expect(barShownOn(route)).toBe(false)
      expect(tabBarSpace(route, 64, 20)).toBe(0)
    }
  })

  it('a cold start straight into Profile has no bar gap on its first render', async () => {
    mockSpaces.length = 0
    const r = await renderRouter('./app', { initialUrl: '/(parent)/more' })
    await waitFor(() => expect(r.getPathname()).toBe('/more'))
    expect(await screen.findByRole('button', { name: 'Sign out' })).toBeTruthy()
    // Only the 24 dp section gap, from the very first render: never the bar's ~104 dp first and 24 later.
    expect(mockSpaces.length).toBeGreaterThan(0)
    expect(mockSpaces[0]).toBe(24)
    expect(new Set(mockSpaces)).toEqual(new Set([24]))
    expect(bottomPadding()).toBe(24)
  })

  it('Profile has no empty bar-sized gap at the bottom, Home does keep it', async () => {
    const r = await renderRouter('./app', { initialUrl: '/(parent)' })
    expect(await screen.findByText("Rahul's day")).toBeTruthy()
    // Home: the bar's 64 dp estimate + its 16 dp margin + the 24 dp section gap (no safe-area inset in tests).
    await waitFor(() => expect(bottomPadding()).toBe(64 + 16 + 24))

    await fireEvent.press(screen.getByRole('button', { name: 'Profile & settings' }))
    await waitFor(() => expect(r.getPathname()).toBe('/more'))
    expect(screen.queryByTestId('floating-tab-bar')).toBeNull()
    // Profile: only the section gap (and the safe-area inset, 0 here), not the ~96 dp of a bar that isn't there.
    await waitFor(() => expect(bottomPadding()).toBe(24))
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
    expect(await screen.findByText("Rahul's day")).toBeTruthy()
    expect(r.getPathname()).toBe('/')
    expect(usePrefs.getState().selectedChildId).toBe('c1')
  })
})
