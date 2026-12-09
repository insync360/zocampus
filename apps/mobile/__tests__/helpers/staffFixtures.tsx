// A signed-in staff member against the fake API, for the staff Today and attendance screens (lane T1). Monday
// 7 December 2026, 10:11 AM IST by the server's clock. Priya teaches 10-A Maths in period 2 and is 10-A's class teacher.
import AsyncStorage from '@react-native-async-storage/async-storage'
import { QueryClientProvider, type QueryClient } from '@tanstack/react-query'
import { render } from '@testing-library/react-native'
import type { ReactElement } from 'react'
import type { ApiOpenRegister, ApiRegister, ApiRegisterSummary } from '@shared/attendance'
import type { ApiInboxCircular } from '@shared/circulars'
import { clearTokens, saveTokens } from '../../src/api/tokens'
import { resetOutboxForTests } from '../../src/data/staff/outbox'
import { usePrefs } from '../../src/store/prefs'
import { RoleProvider, ToastProvider } from '../../src/ui'
import { appTokens, fakeServer } from './fakeServer'
import { newClient } from './laneAScreen'

export const AARAMBH = { subdomain: 'aarambh', name: 'Aarambh Public School' }
export const TODAY = '2026-12-07'
/** 10:11 AM IST. */
export const NOW = '2026-12-07T04:41:00.000Z'

export type StaffRole = 'teacher' | 'staff' | 'principal' | 'sales_executive'

export function staffMe(role: StaffRole = 'teacher') {
  return {
    user: { id: 'u-priya', name: role === 'staff' ? 'Mary Thomas' : 'Priya Sharma', phone: null, email: null },
    school: AARAMBH,
    roles: [{ role, scope: role === 'teacher' ? 'own_sections' : 'own_record' }],
    activeRole: role,
    staff: { id: 'st-priya', employeeId: 'T1', name: 'Priya Sharma', designation: 'TGT' },
    children: [],
    permissions: {
      scope: 'own_sections',
      modules: role === 'teacher' ? { att: ['view', 'edit'] } : {},
      fields: {},
      actions: [],
    },
    session: { method: 'password', expiresAt: '2027-12-05T00:00:00Z', idleExpiresAt: '2027-06-05T00:00:00Z' },
    today: TODAY,
    now: NOW,
  }
}

export const TIMETABLE = {
  teacherId: 'st-priya',
  bells: [
    { period: 1, startTime: '08:30', endTime: '09:15' },
    { period: 2, startTime: '09:15', endTime: '10:00' },
    { period: 3, startTime: '10:00', endTime: '10:45' },
  ],
  sections: [{ id: 'sec-10a', className: '10', sectionName: 'A', room: null, classTeacherId: 'st-priya' }],
  subjects: [{ id: 'sub-math', name: 'Mathematics', code: 'M', shortName: 'Maths' }],
  teachers: [],
  slots: [
    {
      id: 'sl-1',
      sectionId: 'sec-10a',
      day: 1,
      period: 2,
      subjectId: 'sub-math',
      teacherId: 'st-priya',
      room: 'R-12',
      startTime: '09:15',
      endTime: '10:00',
    },
  ],
  coverSlots: [],
  substitutions: [],
}

const SECTION = { id: 'sec-10a', className: '10', sectionName: 'A', label: '10-A' }
const student = (n: number, firstName: string) => ({
  id: `stu-${n}`,
  admissionNo: `A${n}`,
  firstName,
  lastName: 'K',
  rollNo: n,
})
export const ROSTER = [student(1, 'Aarav'), student(2, 'Bhavya'), student(3, 'Kiara')]

export function openRegister(over: Partial<ApiOpenRegister> = {}): ApiOpenRegister {
  return {
    section: SECTION,
    date: TODAY,
    period: 2,
    roster: ROSTER,
    register: null,
    morning: null,
    leave: [{ studentId: 'stu-3', reason: 'Family function', note: null }],
    prefill: [
      { studentId: 'stu-1', status: 'present', source: 'default' },
      { studentId: 'stu-2', status: 'present', source: 'default' },
      { studentId: 'stu-3', status: 'leave', source: 'leave' },
    ],
    ...over,
  }
}

export function submittedRegister(over: Partial<ApiRegister> = {}): ApiRegister {
  return {
    id: 'reg-1',
    section: SECTION,
    date: TODAY,
    period: 2,
    submittedAt: '2026-12-07T03:50:00.000Z',
    markedAt: '09:20',
    markedBy: { staffId: 'st-ravi', employeeId: 'T2', name: 'Ravi Kumar' },
    counts: { total: 3, present: 2, late: 0, halfday: 0, absent: 0, leave: 1 },
    corrections: 0,
    marks: [
      { studentId: 'stu-1', status: 'present' },
      { studentId: 'stu-2', status: 'present' },
      { studentId: 'stu-3', status: 'leave' },
    ],
    correctionList: [],
    ...over,
  }
}

export const page = <T,>(items: T[]) => ({ items, total: items.length, page: 1, limit: 200 })

export interface StaffServerOptions {
  role?: StaffRole
  registers?: ApiRegisterSummary[]
  staffDays?: unknown[]
  open?: () => ApiOpenRegister
  notices?: ApiInboxCircular[]
}

export function notice(over: Partial<ApiInboxCircular> = {}): ApiInboxCircular {
  return {
    id: 'c-1',
    title: 'Staff meeting on Friday',
    body: 'All staff meet in the hall at 3:45 PM.',
    audienceLabel: 'All staff',
    channels: ['push'],
    sentAt: '2026-12-06T05:00:00.000Z',
    sentBy: 'Meera Nair',
    attachment: null,
    unread: true,
    studentIds: [],
    templateId: null,
    templateVars: {},
    translations: null,
    ...over,
  }
}

/** Signs a staff member in on a fresh fake server and serves every read the staff screens make. */
export async function signedInStaff(options: StaffServerOptions = {}) {
  const role = options.role ?? 'teacher'
  resetOutboxForTests()
  await AsyncStorage.clear()
  await clearTokens()
  usePrefs.setState({ language: 'en', school: AARAMBH, role, roles: [role], selectedChildId: null })
  await saveTokens(appTokens(1, role))
  const server = fakeServer()
  globalThis.fetch = server.fetch as unknown as typeof fetch
  server.on('GET', '/v1/me', () => ({ status: 200, body: staffMe(role) }))
  server.on('GET', '/v1/timetable/me', () => ({ status: 200, body: TIMETABLE }))
  server.on('GET', '/v1/sections', () => ({
    status: 200,
    body: [{ ...SECTION, academicYearId: 'y1', room: null, classTeacherId: 'st-priya', classSortOrder: 10 }],
  }))
  server.on('GET', '/v1/attendance/registers', () => ({ status: 200, body: page(options.registers ?? []) }))
  server.on('GET', '/v1/attendance/registers/open', () => ({ status: 200, body: (options.open ?? openRegister)() }))
  server.on('GET', '/v1/attendance/staff-days/me', () => ({ status: 200, body: { items: options.staffDays ?? [] } }))
  server.on('GET', '/v1/calendar', () => ({
    status: 200,
    body: [
      {
        id: 'ev-1',
        title: 'Unit Test 2',
        date: '2026-12-09',
        endDate: null,
        type: 'exam',
        audience: 'Whole school',
        source: 'event',
        addedHere: false,
        holidayKind: null,
      },
    ],
  }))
  server.on('GET', '/v1/hr/leave/me', () => ({
    status: 200,
    body: {
      year: null,
      today: TODAY,
      types: [
        { code: 'CL', name: 'Casual leave', paid: true, quotaHalfDays: 24, carryForwardMaxHalfDays: 0, sortOrder: 1 },
      ],
      calendar: { workingDays: [1, 2, 3, 4, 5, 6], holidays: [] },
      staff: { id: 'st-priya', employeeId: 'T1', name: 'Priya Sharma' },
      balances: [
        {
          staffId: 'st-priya',
          typeCode: 'CL',
          entitledHalfDays: 24,
          adjustedHalfDays: 0,
          usedHalfDays: 8,
          availableHalfDays: 16,
          pendingHalfDays: 2,
        },
      ],
      requests: [],
    },
  }))
  server.on('GET', '/v1/threads', () => ({ status: 200, body: { threads: [], canMessageNow: true } }))
  server.on('GET', '/v1/circulars/inbox', () => ({
    status: 200,
    body: { entries: options.notices ?? [], unread: (options.notices ?? []).filter((n) => n.unread).length },
  }))
  return server
}

let client: QueryClient = newClient()

export async function renderStaff(screen: ReactElement, role: StaffRole = 'teacher') {
  client = newClient()
  const own = client
  const wrap = (el: ReactElement) => (
    <QueryClientProvider client={own}>
      <ToastProvider>
        <RoleProvider role={role}>{el}</RoleProvider>
      </ToastProvider>
    </QueryClientProvider>
  )
  const view = await render(wrap(screen))
  /** Renders the screen again in the same providers (a new element, so it re-reads its params). */
  const again = (el: ReactElement) => view.rerender(wrap(el))
  return { client, again, ...view }
}
