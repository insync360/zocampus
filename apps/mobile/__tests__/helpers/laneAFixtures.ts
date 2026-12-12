// A parent with two children and the API answers the Home and Attendance tabs read, for the lane A tests.
import { appTokens, type fakeServer } from './fakeServer'

export const AARAMBH = { subdomain: 'aarambh', name: 'Aarambh Public School' }
export const TODAY = '2026-12-05' // a Saturday

export const KIDS = [
  { id: 'c1', admissionNo: 'APS-1', name: 'Rahul Sharma', section: { id: 'sec-10a', label: '10-A' } },
  { id: 'c2', admissionNo: 'APS-2', name: 'Ananya Sharma', section: { id: 'sec-6b', label: '6-B' } },
]

export function me(kids = KIDS) {
  return {
    user: { id: 'u1', name: 'Suresh Sharma', phone: null, email: null },
    school: AARAMBH,
    roles: [{ role: 'parent', scope: 'own_children' }],
    activeRole: 'parent',
    staff: null,
    children: kids.map(({ id, admissionNo, name }) => ({ id, admissionNo, name })),
    permissions: {},
    session: { method: 'otp', expiresAt: '2027-12-05T00:00:00Z', idleExpiresAt: '2027-06-05T00:00:00Z' },
    today: TODAY,
  }
}

export function student(kid: (typeof KIDS)[number]) {
  const [first, ...rest] = kid.name.split(' ')
  return {
    id: kid.id,
    admissionNo: kid.admissionNo,
    firstName: first,
    lastName: rest.join(' ') || null,
    dob: '2012-01-01',
    gender: 'male',
    house: null,
    apaarId: null,
    status: 'active',
    enrolment: {
      id: `enr-${kid.id}`,
      sectionId: kid.section.id,
      section: { id: kid.section.id, className: '10', sectionName: 'A', label: kid.section.label },
      rollNo: 12,
      startsOn: '2026-04-01',
    },
    guardians: [],
    lastNoteOn: null,
    createdAt: '2026-04-01T00:00:00Z',
  }
}

export const actor = { staffId: 's1', employeeId: 'E1', name: 'Mrs Rao' }
export const day = (date: string, status: string, period: number | null = null) => ({
  date,
  period,
  status,
  markedAt: '08:55',
  markedBy: actor,
})

export const leaveRequest = (over: Record<string, unknown> = {}) => ({
  id: 'lv1',
  student: { id: 'c1', admissionNo: 'APS-1', firstName: 'Rahul', lastName: 'Sharma', rollNo: 12, sectionId: 'sec-10a' },
  from: '2026-12-03',
  to: '2026-12-03',
  reason: 'Sick',
  note: null,
  status: 'approved',
  appliedAt: '2026-12-02T10:00:00Z',
  appliedOn: '2026-12-02',
  appliedBy: { guardianId: 'g1', name: 'Suresh Sharma' },
  decidedAt: null,
  decidedBy: null,
  ...over,
})

export const NO_REFS = {
  sections: [],
  subjects: [{ id: 'sub-m', code: 'MAT', name: 'Mathematics', shortName: 'Maths' }],
  teachers: [],
}

export function instalment(over: Record<string, unknown> = {}) {
  return {
    kind: 'instalment',
    seq: 2,
    name: 'Term 2',
    dueDate: '2026-12-01',
    amountPaise: 500000,
    paidPaise: 0,
    remainingPaise: 500000,
    status: 'overdue',
    paidOn: null,
    receiptNo: null,
    paidBy: [],
    ...over,
  }
}

export interface Serve {
  days?: Record<string, unknown[]>
  leave?: unknown[]
  account?: Record<string, unknown | null>
  homework?: Record<string, unknown[]>
  inbox?: unknown[]
  calendar?: unknown[]
  results?: Record<string, unknown[]>
}

/** Registers every route the two tabs read; what a test doesn't pass is empty. */
export function serveParent(server: ReturnType<typeof fakeServer>, s: Serve = {}, kids = KIDS) {
  server.on('GET', '/v1/app/config', () => ({ status: 200, body: { minVersionCode: 1 } }))
  server.on('GET', '/v1/me', () => ({ status: 200, body: me(kids) }))
  server.on('GET', '/v1/students', () => ({
    status: 200,
    body: { items: kids.map(student), total: kids.length, page: 1, limit: 100 },
  }))
  server.on('GET', '/v1/notifications/unread-count', () => ({ status: 200, body: { unread: 0 } }))
  for (const kid of kids) {
    server.on('GET', `/v1/attendance/students/${kid.id}/days`, () => ({
      status: 200,
      body: { student: {}, from: '2026-04-01', to: TODAY, days: s.days?.[kid.id] ?? [] },
    }))
    server.on('GET', `/v1/fees/accounts/${kid.id}`, () => {
      const account = s.account?.[kid.id]
      return account
        ? { status: 200, body: account }
        : { status: 404, body: { error: { code: 'not_found', message: 'x' } } }
    })
    server.on('GET', `/v1/homework/child/${kid.id}`, () => ({
      status: 200,
      body: { homework: s.homework?.[kid.id] ?? [], refs: NO_REFS, nextCursor: null },
    }))
    server.on('GET', `/v1/students/${kid.id}/results`, () => ({
      status: 200,
      body: {
        studentId: kid.id,
        sectionId: kid.section.id,
        results: s.results?.[kid.id] ?? [],
        pending: [],
        gradingScheme: 'cbse',
        refs: NO_REFS,
      },
    }))
  }
  server.on('GET', '/v1/attendance/leave', () => {
    const items = s.leave ?? []
    return { status: 200, body: { items, total: items.length, page: 1, limit: 100 } }
  })
  server.on('GET', '/v1/circulars/inbox', () => ({
    status: 200,
    body: { entries: s.inbox ?? [], unread: (s.inbox ?? []).length },
  }))
  server.on('GET', '/v1/calendar', () => ({ status: 200, body: s.calendar ?? [] }))
}

export { appTokens }
