// The Hostel tab (src/data/staff/tabs.ts, app/(staff)/_layout.tsx): a warden has Hostel and Me only and lands on
// Hostel; any other staff member listed as a building's warden (GET /v1/me hostelBuildingIds) gets Hostel before Me;
// the school switching Hostel off hides it.
import AsyncStorage from '@react-native-async-storage/async-storage'
import { renderRouter, screen, waitFor } from 'expo-router/testing-library'
import { AppState } from 'react-native'
import { queryClient } from '../src/api/queryClient'
import { clearTokens, saveTokens } from '../src/api/tokens'
import { resetOutboxForTests } from '../src/data/staff/outbox'
import { staffTabsFor } from '../src/data/staff/tabs'
import { homeFor } from '../src/session'
import { usePrefs } from '../src/store/prefs'
import { appTokens, fakeServer } from './helpers/fakeServer'

jest.setTimeout(30_000)

const AARAMBH = { subdomain: 'aarambh', name: 'Aarambh Public School' }
const ALL_ON = {
  adm: true,
  stu: true,
  att: true,
  aca: true,
  fin: true,
  hr: true,
  com: true,
  ops: true,
  rep: true,
  ai: true,
  hos: true,
}

describe('staffTabsFor with Hostel', () => {
  it('a warden gets Hostel and Me only', () => {
    expect(staffTabsFor('warden', { modules: ALL_ON, hostelBuildingIds: ['b1'] })).toEqual(['hostel', 'me'])
    // Not yet listed on a building: the tab still shows (it says to ask the office).
    expect(staffTabsFor('warden', { modules: ALL_ON })).toEqual(['hostel', 'me'])
  })

  it('a teacher listed as a warden gets their tabs plus Hostel before Me', () => {
    expect(staffTabsFor('teacher', { modules: ALL_ON, hostelBuildingIds: ['b1'] })).toEqual([
      'today',
      'attendance',
      'class',
      'marks',
      'students',
      'hostel',
      'me',
    ])
    expect(staffTabsFor('staff', { modules: ALL_ON, admissionsField: true, hostelBuildingIds: ['b1'] })).toEqual([
      'today',
      'admissions',
      'hostel',
      'me',
    ])
  })

  it('no buildings, no Hostel', () => {
    expect(staffTabsFor('teacher', { modules: ALL_ON, hostelBuildingIds: [] })).not.toContain('hostel')
    expect(staffTabsFor('teacher', { modules: ALL_ON })).not.toContain('hostel')
  })

  it('the school switching Hostel off hides it, warden or not', () => {
    expect(staffTabsFor('teacher', { modules: { ...ALL_ON, hos: false }, hostelBuildingIds: ['b1'] })).not.toContain(
      'hostel',
    )
    expect(staffTabsFor('warden', { modules: { ...ALL_ON, hos: false }, hostelBuildingIds: ['b1'] })).toEqual(['me'])
  })

  it('a warden signs in to Hostel', () => {
    expect(homeFor('warden')).toBe('/(staff)/hostel')
  })
})

let server: ReturnType<typeof fakeServer>

function serve(role: 'teacher' | 'warden', modules: Record<string, boolean>, hostelBuildingIds: string[]) {
  server.on('GET', '/v1/app/config', () => ({ status: 200, body: { minVersionCode: 1 } }))
  server.on('GET', '/v1/me', () => ({
    status: 200,
    body: {
      user: { id: `u-${role}`, name: 'Ramu Gowda', phone: null, email: null },
      school: AARAMBH,
      roles: [{ role, scope: role === 'warden' ? 'own_hostel' : 'own_sections' }],
      activeRole: role,
      staff: { id: 'st-1', employeeId: 'W1', name: 'Ramu Gowda', designation: 'Warden' },
      children: [],
      permissions: { scope: 'own_hostel', modules: {}, fields: {}, actions: [] },
      session: { method: 'password', expiresAt: '2027-12-05T00:00:00Z', idleExpiresAt: '2027-06-05T00:00:00Z' },
      hostelBuildingIds,
    },
  }))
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
      modules,
      available: ALL_ON,
      menus: {},
    },
  }))
  server.on('GET', '/v1/hostel/rollcalls', () => ({ status: 200, body: { night: '2026-12-07', buildings: [] } }))
}

async function signIn(role: 'teacher' | 'warden') {
  usePrefs.setState({ language: 'en', school: AARAMBH, role, roles: [role], selectedChildId: null })
  await saveTokens(appTokens(1, role))
}

const tabButton = (name: string) => screen.queryByRole('button', { name: new RegExp(`^${name}`) })
const settleMe = () => waitFor(() => expect(server.callsTo('GET', '/v1/me').length).toBeGreaterThan(0))

beforeEach(async () => {
  resetOutboxForTests()
  await AsyncStorage.clear()
  await clearTokens()
  queryClient.clear()
  server = fakeServer()
  globalThis.fetch = server.fetch as unknown as typeof fetch
  jest
    .mocked(AppState.addEventListener)
    .mockImplementation((() => ({ remove: () => undefined })) as unknown as typeof AppState.addEventListener)
})

afterEach(() => {
  resetOutboxForTests()
  queryClient.clear()
})

describe('Hostel tab', () => {
  it('a warden lands on Hostel, with Hostel and Me only', async () => {
    serve('warden', ALL_ON, ['b1'])
    await signIn('warden')
    const r = await renderRouter('./app', { initialUrl: '/(staff)' })
    await waitFor(() => expect(r.getPathname()).toBe('/hostel'))
    await waitFor(() => expect(tabButton('Hostel')).toBeTruthy())
    expect(tabButton('Me')).toBeTruthy()
    for (const name of ['Today', 'Attendance', 'Class', 'Marks', 'Students', 'Admissions']) {
      expect(tabButton(name)).toBeNull()
    }
  })

  it('a teacher listed as a warden sees Hostel; with Hostel switched off, not', async () => {
    serve('teacher', ALL_ON, ['b1'])
    await signIn('teacher')
    const first = await renderRouter('./app', { initialUrl: '/(staff)' })
    await waitFor(() => expect(tabButton('Hostel')).toBeTruthy())
    for (const name of ['Today', 'Attendance', 'Class', 'Marks', 'Students', 'Me']) expect(tabButton(name)).toBeTruthy()
    first.unmount()

    queryClient.clear()
    server = fakeServer()
    globalThis.fetch = server.fetch as unknown as typeof fetch
    serve('teacher', { ...ALL_ON, hos: false }, ['b1'])
    await renderRouter('./app', { initialUrl: '/(staff)' })
    await waitFor(() => expect(tabButton('Students')).toBeTruthy())
    await settleMe()
    await waitFor(() => expect(server.callsTo('GET', '/v1/school').length).toBeGreaterThan(0))
    await waitFor(() => expect(tabButton('Hostel')).toBeNull())
  })
})
