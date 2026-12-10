// Fixtures for the Learning tab's tests: a parent with two children, their homework pages, results and timetable.
import AsyncStorage from '@react-native-async-storage/async-storage'
import { queryClient } from '../../src/api/queryClient'
import { clearTokens, saveTokens } from '../../src/api/tokens'
import { usePendingLink } from '../../src/notificationTaps'
import { usePrefs } from '../../src/store/prefs'
import { appTokens, fakeServer } from './fakeServer'

export const AARAMBH = { subdomain: 'aarambh', name: 'Aarambh Public School' }

const KIDS = [
  { id: 'c1', admissionNo: 'APS-1', name: 'Rahul Sharma', sectionId: 'sec-10a', label: '10-A' },
  { id: 'c2', admissionNo: 'APS-2', name: 'Ananya Sharma', sectionId: 'sec-6b', label: '6-B' },
]

function student(k: (typeof KIDS)[number]) {
  const [first, ...rest] = k.name.split(' ')
  return {
    id: k.id,
    admissionNo: k.admissionNo,
    firstName: first,
    lastName: rest.join(' '),
    dob: '2012-01-01',
    gender: 'male',
    house: null,
    apaarId: null,
    status: 'active',
    enrolment: {
      id: `enr-${k.id}`,
      sectionId: k.sectionId,
      section: { id: k.sectionId, className: '10', sectionName: 'A', label: k.label },
      rollNo: 12,
      startsOn: '2026-04-01',
    },
    guardians: [],
    lastNoteOn: null,
    createdAt: '2026-04-01T00:00:00Z',
  }
}

export const REFS = {
  sections: [{ id: 'sec-10a', className: '10', sectionName: 'A', label: '10-A' }],
  subjects: [
    { id: 'sub-mat', code: 'MAT', name: 'Mathematics', shortName: 'Maths' },
    { id: 'sub-eng', code: 'ENG', name: 'English', shortName: null },
  ],
  teachers: [{ id: 't-priya', employeeId: 'T1', name: 'Priya Sharma' }],
}

export function homework(id: string, over: Record<string, unknown> = {}) {
  return {
    id,
    sectionId: 'sec-10a',
    subjectId: 'sub-mat',
    teacherId: 't-priya',
    title: `Exercise ${id}`,
    description: `Solve ${id}.`,
    dueDate: '2026-12-08',
    postedAt: '2026-12-04T16:10',
    attachment: null,
    done: false,
    ...over,
  }
}

export interface Setup {
  server: ReturnType<typeof fakeServer>
}

/** Signs a parent in on a fake server; each test adds its own routes with server.on. */
export async function setupLearning(language: 'en' | 'hi' | 'kn' | 'te' = 'en'): Promise<Setup> {
  await AsyncStorage.clear()
  await clearTokens()
  queryClient.clear()
  usePendingLink.setState({ link: null })
  usePrefs.setState({ language, school: AARAMBH, role: 'parent', roles: ['parent'], selectedChildId: null })
  await saveTokens(appTokens(1, 'parent'))
  const server = fakeServer()
  server.on('GET', '/v1/app/config', () => ({ status: 200, body: { minVersionCode: 1 } }))
  server.on('GET', '/v1/me', () => ({
    status: 200,
    body: {
      user: { id: 'u1', name: 'Suresh Sharma', phone: null, email: null },
      school: AARAMBH,
      roles: [{ role: 'parent', scope: 'own_children' }],
      activeRole: 'parent',
      staff: null,
      children: KIDS.map(({ id, admissionNo, name }) => ({ id, admissionNo, name })),
      permissions: {},
      session: { method: 'otp', expiresAt: '2027-12-05T00:00:00Z', idleExpiresAt: '2027-06-05T00:00:00Z' },
      today: '2026-12-05',
    },
  }))
  server.on('GET', '/v1/students', () => ({
    status: 200,
    body: { items: KIDS.map(student), total: 2, page: 1, limit: 100 },
  }))
  server.on('GET', '/v1/notifications/unread-count', () => ({ status: 200, body: { unread: 0 } }))
  globalThis.fetch = server.fetch as unknown as typeof fetch
  return { server }
}

export function teardownLearning() {
  queryClient.clear()
  usePendingLink.setState({ link: null })
}
