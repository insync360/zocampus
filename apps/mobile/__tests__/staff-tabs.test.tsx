// The staff app's tabs per role (src/data/staff/tabs.ts, app/(staff)/_layout.tsx), after the school's modules and
// menu choices, and a tapped staff notification opening its tab.
import AsyncStorage from '@react-native-async-storage/async-storage'
import { renderRouter, screen, waitFor } from 'expo-router/testing-library'
import { AppState } from 'react-native'
import { queryClient } from '../src/api/queryClient'
import { clearTokens, saveTokens } from '../src/api/tokens'
import { resetOutboxForTests } from '../src/data/staff/outbox'
import { staffTabsFor } from '../src/data/staff/tabs'
import { usePendingLink } from '../src/notificationTaps'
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
}

describe('staffTabsFor', () => {
  it('teacher gets six tabs', () => {
    expect(staffTabsFor('teacher', {})).toEqual(['today', 'attendance', 'class', 'marks', 'students', 'me'])
  })

  it('principal gets Today Academics People Money Me', () => {
    // No Ask AI in the app (Ruling S-R1), and Me for leave and payslips.
    expect(staffTabsFor('principal', { modules: ALL_ON })).toEqual(['today', 'academics', 'people', 'money', 'me'])
  })

  it('staff gets Today and Me', () => {
    expect(staffTabsFor('staff', { modules: ALL_ON })).toEqual(['today', 'me'])
  })

  it('module switched off hides its tab', () => {
    expect(staffTabsFor('teacher', { modules: { ...ALL_ON, aca: false } })).toEqual([
      'today',
      'attendance',
      'students',
      'me',
    ])
    expect(staffTabsFor('teacher', { modules: { ...ALL_ON, att: false, stu: false } })).toEqual([
      'today',
      'class',
      'marks',
      'me',
    ])
    expect(staffTabsFor('principal', { modules: { ...ALL_ON, fin: false } })).toEqual([
      'today',
      'academics',
      'people',
      'me',
    ])
  })

  it('a menu the school took away hides its tab, like the web menu', () => {
    expect(staffTabsFor('teacher', { menus: { stu: { teacher: false } } })).toEqual([
      'today',
      'attendance',
      'class',
      'marks',
      'me',
    ])
    expect(staffTabsFor('principal', { menus: { fin: { principal: false } } })).toEqual([
      'today',
      'academics',
      'people',
      'me',
    ])
  })

  it('a sales executive gets Admissions and Me only', () => {
    expect(staffTabsFor('sales_executive', { modules: ALL_ON })).toEqual(['admissions', 'me'])
  })

  it('anyone with the admissions switch on gets their tabs plus Admissions, before Me; without it, none', () => {
    expect(staffTabsFor('teacher', { modules: ALL_ON, admissionsField: true })).toEqual([
      'today',
      'attendance',
      'class',
      'marks',
      'students',
      'admissions',
      'me',
    ])
    expect(staffTabsFor('staff', { admissionsField: true })).toEqual(['today', 'admissions', 'me'])
    expect(staffTabsFor('teacher', { modules: ALL_ON, admissionsField: false })).not.toContain('admissions')
    expect(staffTabsFor('teacher', { modules: ALL_ON })).not.toContain('admissions')
  })
})

let server: ReturnType<typeof fakeServer>

function serveStaff(
  role: 'teacher' | 'principal' | 'staff' | 'sales_executive',
  modules: Record<string, boolean> = ALL_ON,
  admissionsField?: boolean,
) {
  server.on('GET', '/v1/app/config', () => ({ status: 200, body: { minVersionCode: 1 } }))
  server.on('GET', '/v1/me', () => ({
    status: 200,
    body: {
      user: { id: `u-${role}`, name: 'Priya Sharma', phone: null, email: null },
      school: AARAMBH,
      roles: [{ role, scope: role === 'principal' ? 'school' : 'own_sections' }],
      activeRole: role,
      staff: { id: 'st-1', employeeId: 'T1', name: 'Priya Sharma', designation: 'TGT' },
      children: [],
      permissions: { scope: 'school', modules: {}, fields: {}, actions: [] },
      session: { method: 'password', expiresAt: '2027-12-05T00:00:00Z', idleExpiresAt: '2027-06-05T00:00:00Z' },
      ...(admissionsField === undefined ? {} : { admissionsField }),
    },
  }))
  server.on('GET', '/v1/admissions/leads', () => ({ status: 200, body: { items: [], total: 0, nextCursor: null } }))
  server.on('GET', '/v1/admissions/visits', () => ({ status: 200, body: [] }))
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
}

async function signIn(role: 'teacher' | 'principal' | 'staff' | 'sales_executive') {
  usePrefs.setState({ language: 'en', school: AARAMBH, role, roles: [role], selectedChildId: null })
  await saveTokens(appTokens(1, role))
}

/** Waits until /v1/me has answered (the Admissions tab follows its admissionsField). */
const settleMe = () => waitFor(() => expect(server.callsTo('GET', '/v1/me').length).toBeGreaterThan(0))

const tabButton = (name: string) => screen.queryByRole('button', { name: new RegExp(`^${name}`) })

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
  usePendingLink.setState({ link: null })
})

describe('staff tabs', () => {
  it('a teacher sees their six tabs, opening on Today', async () => {
    serveStaff('teacher')
    await signIn('teacher')
    const r = await renderRouter('./app', { initialUrl: '/(staff)' })
    await waitFor(() => expect(tabButton('Students')).toBeTruthy())
    for (const name of ['Today', 'Attendance', 'Class', 'Marks', 'Students', 'Me']) expect(tabButton(name)).toBeTruthy()
    for (const name of ['Academics', 'People', 'Money']) expect(tabButton(name)).toBeNull()
    expect(r.getPathname()).toBe('/')
  })

  it('a sales executive lands on Admissions, with Admissions and Me only', async () => {
    serveStaff('sales_executive')
    await signIn('sales_executive')
    const r = await renderRouter('./app', { initialUrl: '/' })
    await waitFor(() => expect(r.getPathname()).toBe('/admissions'))
    await waitFor(() => expect(tabButton('Admissions')).toBeTruthy())
    expect(tabButton('Me')).toBeTruthy()
    for (const name of ['Today', 'Attendance', 'Class', 'Marks', 'Students']) expect(tabButton(name)).toBeNull()
  })

  it('a teacher with the admissions switch on sees their tabs plus Admissions; without it, none', async () => {
    serveStaff('teacher', ALL_ON, true)
    await signIn('teacher')
    await renderRouter('./app', { initialUrl: '/(staff)' })
    await waitFor(() => expect(tabButton('Admissions')).toBeTruthy())
    for (const name of ['Today', 'Attendance', 'Class', 'Marks', 'Students', 'Me']) expect(tabButton(name)).toBeTruthy()
  })

  it('a teacher without the switch has no Admissions tab', async () => {
    serveStaff('teacher', ALL_ON, false)
    await signIn('teacher')
    await renderRouter('./app', { initialUrl: '/(staff)' })
    await waitFor(() => expect(tabButton('Students')).toBeTruthy())
    await settleMe()
    expect(tabButton('Admissions')).toBeNull()
  })

  it('the principal sees Today, Academics, People, Money and Me', async () => {
    serveStaff('principal')
    await signIn('principal')
    await renderRouter('./app', { initialUrl: '/(staff)' })
    await waitFor(() => expect(tabButton('Money')).toBeTruthy())
    for (const name of ['Today', 'Academics', 'People', 'Money', 'Me']) expect(tabButton(name)).toBeTruthy()
    for (const name of ['Attendance', 'Class', 'Marks', 'Students', 'Ask AI']) expect(tabButton(name)).toBeNull()
  })

  it("a school's switched-off module hides its tab", async () => {
    serveStaff('teacher', { ...ALL_ON, aca: false })
    await signIn('teacher')
    await renderRouter('./app', { initialUrl: '/(staff)' })
    await waitFor(() => expect(tabButton('Students')).toBeTruthy())
    await waitFor(() => expect(tabButton('Class')).toBeNull())
    expect(tabButton('Marks')).toBeNull()
  })

  it('non-teaching staff see Today and Me, and sign out from Me', async () => {
    serveStaff('staff')
    await signIn('staff')
    await renderRouter('./app', { initialUrl: '/(staff)/me' })
    await waitFor(() => expect(tabButton('Me')).toBeTruthy())
    expect(tabButton('Today')).toBeTruthy()
    expect(tabButton('Attendance')).toBeNull()
    expect(await screen.findByRole('button', { name: 'Sign out' })).toBeTruthy()
  })

  it('a tapped staff link opens its tab', async () => {
    serveStaff('teacher')
    await signIn('teacher')
    usePendingLink.getState().set('/staff/me?tab=leave')
    const r = await renderRouter('./app', { initialUrl: '/(staff)' })
    await waitFor(() => expect(r.getPathname()).toBe('/me'))
    expect(r.getSearchParams()).toMatchObject({ tab: 'leave' })
    expect(usePendingLink.getState().link).toBeNull()
  })

  it("a staff link for a tab this role doesn't have opens Today", async () => {
    serveStaff('principal')
    await signIn('principal')
    usePendingLink.getState().set('/staff?messages=open')
    const r = await renderRouter('./app', { initialUrl: '/(staff)' })
    await waitFor(() => expect(usePendingLink.getState().link).toBeNull())
    expect(r.getPathname()).toBe('/')
  })
})
