// The principal's People, Money and Academics tabs: the student filters and deep links, staff leave decisions, fee
// reminders (estimate first, WhatsApp only when configured), the syllabus filters with "Nudge teacher", and exams.
import AsyncStorage from '@react-native-async-storage/async-storage'
import { fireEvent, renderRouter, screen, waitFor } from 'expo-router/testing-library'
import { AppState } from 'react-native'
import { queryClient } from '../src/api/queryClient'
import { clearTokens, saveTokens } from '../src/api/tokens'
import { resetOutboxForTests } from '../src/data/staff/outbox'
import { usePendingLink } from '../src/notificationTaps'
import { usePrefs } from '../src/store/prefs'
import { appTokens, fail, fakeServer } from './helpers/fakeServer'

jest.setTimeout(60_000)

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
const A = { id: 'sec-10a', className: '10', sectionName: 'A', label: '10-A' }
const B = { id: 'sec-6b', className: '6', sectionName: 'B', label: '6-B' }

const student = (id: string, first: string, section: typeof A, roll: number) => ({
  id,
  admissionNo: `APS-${roll}${section.label}`,
  firstName: first,
  lastName: 'Rao',
  dob: '2012-01-01',
  gender: 'M',
  house: null,
  apaarId: null,
  status: 'active',
  enrolment: { id: `e-${id}`, sectionId: section.id, section, rollNo: roll, startsOn: '2026-04-01' },
  guardians: [],
  lastNoteOn: null,
  createdAt: '2026-04-01T00:00:00Z',
})

const ACTIONS_ALL = ['finance.remind', 'hr.leave.decide', 'academics.syllabus.nudge']

interface Opts {
  actions?: string[]
  whatsapp?: 'available' | 'not_connected' | 'off_for_school'
  estimate?: Record<string, unknown>
  modules?: Record<string, string[]>
}

let server: ReturnType<typeof fakeServer>

function serve({ actions = ACTIONS_ALL, whatsapp = 'available', estimate, modules }: Opts = {}) {
  server.on('GET', '/v1/app/config', () => ({ status: 200, body: { minVersionCode: 1 } }))
  server.on('GET', '/v1/me', () => ({
    status: 200,
    body: {
      user: { id: 'u-p', name: 'Meera Nair', phone: null, email: null },
      school: AARAMBH,
      roles: [{ role: 'principal', scope: 'school' }],
      activeRole: 'principal',
      today: '2026-12-06',
      staff: { id: 'st-meera', employeeId: 'P1', name: 'Meera Nair', designation: 'Principal' },
      children: [],
      permissions: {
        scope: 'school',
        modules: modules ?? { fin: ['view'], hr: ['view'], aca: ['view'] },
        fields: { fee_dues: true },
        actions,
      },
      session: { method: 'password', expiresAt: '2027-12-05T00:00:00Z', idleExpiresAt: '2027-06-05T00:00:00Z' },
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
      modules: ALL_ON,
      available: ALL_ON,
      menus: {},
    },
  }))
  // People: students
  server.on('GET', '/v1/sections', () => ({
    status: 200,
    body: [A, B].map((s) => ({ ...s, academicYearId: 'y', room: null, classTeacherId: null, classSortOrder: 1 })),
  }))
  server.on('GET', '/v1/students', () => ({
    status: 200,
    body: {
      items: [student('s1', 'Rahul', A, 12), student('s2', 'Kiara', A, 22), student('s3', 'Tara', B, 5)],
      total: 3,
      page: 1,
      limit: 100,
    },
  }))
  server.on('GET', '/v1/dashboard/students', () => ({
    status: 200,
    body: {
      today: '2026-12-06',
      from: '2026-04-01',
      threshold: 75,
      shows: { attendance: true, feeStatus: true },
      students: [
        { studentId: 's1', admissionNo: 'x', attendancePct: 94, attendanceDays: 100, feeStatus: 'due' },
        { studentId: 's2', admissionNo: 'x', attendancePct: 70, attendanceDays: 100, feeStatus: 'paid' },
        { studentId: 's3', admissionNo: 'x', attendancePct: 60, attendanceDays: 100, feeStatus: 'overdue' },
      ],
    },
  }))
  server.on('GET', '/v1/attendance/overview', () => ({
    status: 200,
    body: {
      date: '2026-12-06',
      sections: [],
      absentees: [
        {
          student: { id: 's1', admissionNo: 'x', firstName: 'Rahul', lastName: 'Rao', rollNo: 12 },
          sectionId: A.id,
          period: null,
        },
      ],
    },
  }))
  // People: staff and leave
  const hrStaff = { id: 'st-ravi', employeeId: 'T2', name: 'Ravi Kumar', designation: 'TGT', department: 'Science' }
  let leaveStatus = 'pending'
  const request = () => ({
    id: 'lr1',
    staff: hrStaff,
    typeCode: 'CL',
    from: '2026-12-10',
    to: '2026-12-11',
    halfDay: false,
    halfDays: 4,
    paid: true,
    reason: 'Family function',
    status: leaveStatus,
    appliedAt: '2026-12-05T04:00:00Z',
    appliedOn: '2026-12-05',
    decidedAt: null,
    decidedOn: null,
    decidedBy: null,
    decisionNote: null,
    cancelledAt: null,
    cancelledBy: null,
    cancelReason: null,
  })
  server.on('GET', '/v1/staff', () => ({
    status: 200,
    body: {
      items: [
        {
          id: 'st-ravi',
          employeeId: 'T2',
          name: 'Ravi Kumar',
          staffType: 'teaching',
          department: 'Science',
          designation: 'TGT',
          phone: null,
          email: null,
          qualification: null,
          joiningDate: '2020-06-01',
          employmentType: 'permanent',
          status: 'active',
          lastWorkingDay: null,
          reportingToId: null,
          classTeacherOf: [],
          createdAt: '2020-06-01T00:00:00Z',
        },
      ],
      total: 1,
      page: 1,
      limit: 100,
    },
  }))
  server.on('GET', '/v1/dashboard/staff', () => ({
    status: 200,
    body: {
      today: '2026-12-06',
      from: '2026-04-01',
      staff: [{ staffId: 'st-ravi', employeeId: 'T2', attendancePct: 92, days: 100 }],
    },
  }))
  server.on('GET', '/v1/attendance/staff-days', () => ({
    status: 200,
    body: {
      items: [
        {
          staffId: 'st-ravi',
          employeeId: 'T2',
          date: '2026-12-06',
          status: 'present',
          checkIn: '08:21',
          checkOut: null,
          source: 'app',
          reason: null,
          recordedByName: null,
          recordedAtTime: '08:21',
        },
      ],
    },
  }))
  server.on('GET', '/v1/hr/leave/balances', () => ({
    status: 200,
    body: {
      year: null,
      today: '2026-12-06',
      calendar: { workingDays: [1, 2, 3, 4, 5, 6], holidays: [] },
      types: [
        { code: 'CL', name: 'Casual leave', paid: true, quotaHalfDays: 24, carryForwardMaxHalfDays: 0, sortOrder: 1 },
      ],
      staff: [hrStaff],
      balances: [
        {
          staffId: 'st-ravi',
          typeCode: 'CL',
          entitledHalfDays: 24,
          adjustedHalfDays: 0,
          usedHalfDays: 8,
          availableHalfDays: 16,
          pendingHalfDays: 4,
        },
      ],
    },
  }))
  server.on('GET', '/v1/hr/leave/requests', () => ({
    status: 200,
    body: { items: [request()], total: 1, page: 1, limit: 100 },
  }))
  server.on('POST', '/v1/hr/leave/requests/lr1/decision', (call) => {
    leaveStatus = (call.body as { decision: string }).decision
    return { status: 200, body: request() }
  })
  // Money
  server.on('GET', '/v1/fees/summary', () => ({
    status: 200,
    body: {
      today: '2026-12-06',
      yearLabel: '2026-27',
      collectedTodayPaise: 245_000_00,
      receiptsToday: 12,
      collectedThisMonthPaise: 1_840_000_00,
      collectedThisYearPaise: 9_000_000_00,
      outstandingPaise: 620_000_00,
      outstandingStudents: 127,
      duePaise: 700_000_00,
      dueStudents: 140,
      collectionRate: 0.89,
      daily: [],
      monthly: [],
    },
  }))
  server.on('GET', '/v1/fees/defaulters', () => ({
    status: 200,
    body: {
      today: '2026-12-06',
      items: [
        {
          student: { id: 's1', name: 'Rahul Rao', admissionNo: 'APS-12', sectionLabel: '10-A', rollNo: 12 },
          sectionId: A.id,
          guardianName: 'Suresh Rao',
          guardianPhone: '+919845022187',
          duePaise: 2_000_000,
          overduePaise: 2_000_000,
          since: '2026-09-15',
          daysOverdue: 82,
          bucket: '61-90',
          ageing: {},
          lastReminder: null,
          reachable: true,
        },
      ],
      nextCursor: null,
      totals: { students: 1, overduePaise: 2_000_000, duePaise: 2_000_000, ageing: {} },
    },
  }))
  server.on('GET', '/v1/fees/reports/outstanding', () => ({
    status: 200,
    body: {
      today: '2026-12-06',
      rows: [
        {
          sectionId: A.id,
          sectionLabel: '10-A',
          className: '10',
          students: 40,
          dueStudents: 5,
          overdueStudents: 3,
          duePaise: 5_000_000,
          overduePaise: 3_000_000,
          creditPaise: 0,
          ageing: {},
        },
      ],
      totals: {},
      unreadable: 0,
    },
  }))
  server.on('GET', '/v1/fees/reports/collections', () => ({
    status: 200,
    body: {
      from: '2026-04-01',
      to: '2026-12-06',
      count: 300,
      totalPaise: 9_000_000_00,
      days: [],
      byMode: [{ key: 'cash', count: 100, amountPaise: 3_000_000_00 }],
      byClass: [{ key: '10', count: 100, amountPaise: 2_000_000_00 }],
      bySection: [],
      byHead: [],
      cancelledCount: 0,
      cancelledPaise: 0,
      refundedPaise: 0,
    },
  }))
  server.on('GET', '/v1/fees/reminders/channels', () => ({ status: 200, body: { app: 'available', whatsapp } }))
  server.on('POST', '/v1/fees/reminders/estimate', () => ({
    status: 200,
    body: estimate ?? {
      selected: 1,
      accounts: 1,
      skipped: { nothing_due: 0, not_overdue: 0, already_today: 0, no_account: 0, not_reachable: 0 },
      inApp: 1,
      whatsapp: 1,
      sms: 0,
      notReached: 0,
      estimatedPaise: 40,
      estimatedByChannel: { whatsapp: 40, sms: 0 },
      perMessagePaise: { whatsapp: 40, sms: null },
      overduePaise: 2_000_000,
    },
  }))
  server.on('POST', '/v1/fees/reminders', () => ({
    status: 200,
    body: {
      id: 'run1',
      sentOn: '2026-12-06',
      accounts: 1,
      skipped: { nothing_due: 0, not_overdue: 0, already_today: 0, no_account: 0, not_reachable: 0 },
      inApp: 1,
      paidFamilies: 1,
      estimatedPaise: 40,
    },
  }))
  // Academics
  const plan = (id: string, subject: string, gap: number, lastUpdated: string) => ({
    id,
    sectionId: A.id,
    subjectId: subject,
    teacherId: 't1',
    lastUpdated,
    tracked: false,
    expectedPct: 75,
    actualPct: 75 - gap,
    gap,
    behind: gap > 10,
    stale: false,
    chapters: [
      {
        id: `${id}c1`,
        position: 1,
        title: 'Quadratic Equations',
        targetStart: '2026-10-01',
        targetEnd: '2026-10-30',
        actualEnd: null,
        progressPct: 40,
        status: 'in_progress',
        note: null,
      },
    ],
  })
  server.on('GET', '/v1/syllabus/plans', () => ({
    status: 200,
    body: {
      today: '2026-12-06',
      weekStart: '2026-11-30',
      plans: [plan('p1', 'sub-m', 14, '2026-11-20'), plan('p2', 'sub-s', 2, '2026-12-04')],
      refs: {
        sections: [A],
        subjects: [
          { id: 'sub-m', code: 'MAT', name: 'Mathematics', shortName: 'Maths' },
          { id: 'sub-s', code: 'SCI', name: 'Science', shortName: 'Science' },
        ],
        teachers: [{ id: 't1', employeeId: 'T1', name: 'Priya Sharma' }],
      },
    },
  }))
  server.on('POST', '/v1/syllabus/plans/p1/nudge', () => ({ status: 200, body: { planId: 'p1', notified: true } }))
  server.on('GET', '/v1/exams', () => ({
    status: 200,
    body: {
      today: '2026-12-06',
      gradingScheme: 'cbse',
      refs: { sections: [A], subjects: [], teachers: [] },
      exams: [
        { id: 'e1', name: 'Unit Test 1', term: 'Term 1', status: 'published', publishedOn: '2026-08-28', papers: [] },
        {
          id: 'e2',
          name: 'Mid-term',
          term: 'Term 2',
          status: 'marks_entry',
          publishedOn: null,
          papers: [
            {
              id: 'pp1',
              examId: 'e2',
              sectionId: A.id,
              subjectId: 'sub-m',
              maxMarks: 80,
              date: '2026-12-10',
              status: 'submitted',
              entered: 40,
              total: 40,
            },
            {
              id: 'pp2',
              examId: 'e2',
              sectionId: A.id,
              subjectId: 'sub-s',
              maxMarks: 80,
              date: '2026-12-11',
              status: 'draft',
              entered: 0,
              total: 40,
            },
          ],
        },
      ],
    },
  }))
  server.on('GET', '/v1/exams/e1/analysis', () => ({
    status: 200,
    body: {
      examId: 'e1',
      scores: [],
      previous: null,
      gradingScheme: 'cbse',
      byClass: [
        { sectionId: A.id, students: 40, avgPct: 78.4, top: [{ studentId: 's2', name: 'Kiara Rao', pct: 96.2 }] },
      ],
      bySubject: [{ subjectId: 'sub-m', avgPct: 71.5 }],
      refs: {
        sections: [A],
        subjects: [{ id: 'sub-m', code: 'MAT', name: 'Mathematics', shortName: 'Maths' }],
        teachers: [],
      },
    },
  }))
}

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
  usePrefs.setState({ language: 'en', school: AARAMBH, role: 'principal', roles: ['principal'], selectedChildId: null })
  await saveTokens(appTokens(1, 'principal'))
})

afterEach(() => {
  resetOutboxForTests()
  queryClient.clear()
  usePendingLink.setState({ link: null })
})

const open = (url: string) => renderRouter('./app', { initialUrl: url })

describe('People: students', () => {
  it('below 75 filter', async () => {
    serve()
    await open('/(staff)/people')
    expect(await screen.findByRole('button', { name: 'Open Rahul Rao' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Open Tara Rao' })).toBeTruthy()
    await fireEvent.press(screen.getByRole('button', { name: 'Below 75%' }))
    expect(screen.queryByRole('button', { name: 'Open Rahul Rao' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Open Kiara Rao' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Open Tara Rao' })).toBeTruthy()
  })

  it('class filter from deep link', async () => {
    serve()
    await open('/(staff)/people?class=6-B')
    expect(await screen.findByRole('button', { name: 'Open Tara Rao' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Open Rahul Rao' })).toBeNull()
    expect(screen.getByRole('button', { name: '6-B', selected: true })).toBeTruthy()
  })

  it('absent today and fee pending filters use today absentees and the fee status', async () => {
    serve()
    await open('/(staff)/people?filter=absent')
    expect(await screen.findByRole('button', { name: 'Open Rahul Rao' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Open Kiara Rao' })).toBeNull()
    await fireEvent.press(screen.getByRole('button', { name: 'Fee pending' }))
    expect(screen.getByRole('button', { name: 'Open Tara Rao' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Open Kiara Rao' })).toBeNull()
  })

  it('opens a read-only profile', async () => {
    serve()
    await open('/(staff)/people')
    await fireEvent.press(await screen.findByRole('button', { name: 'Open Kiara Rao' }))
    expect(await screen.findByText(/You can look at this profile/)).toBeTruthy()
  })
})

describe('People: staff', () => {
  it('shows check-in, attendance and leave balance, and decides a leave request', async () => {
    serve()
    await open('/(staff)/people?tab=staff')
    expect(await screen.findByText('In at 08:21')).toBeTruthy()
    expect(screen.getByText('92% this year')).toBeTruthy()
    expect(screen.getByText('Leave left: CL 8')).toBeTruthy()
    await fireEvent.press(await screen.findByRole('button', { name: 'Approve: Ravi Kumar' }))
    await waitFor(() => expect(server.callsTo('POST', '/v1/hr/leave/requests/lr1/decision')).toHaveLength(1))
    const [call] = server.callsTo('POST', '/v1/hr/leave/requests/lr1/decision')
    expect(call?.body).toEqual({ decision: 'approved' })
    expect(call?.headers['idempotency-key']).toBeTruthy()
    expect(await screen.findByText('Approved')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Approve: Ravi Kumar' })).toBeNull()
  })

  it('stale decision refreshes the list and says so', async () => {
    serve()
    server.on('POST', '/v1/hr/leave/requests/lr1/decision', () => fail(409, 'conflict'))
    await open('/(staff)/people?tab=staff')
    await fireEvent.press(await screen.findByRole('button', { name: 'Reject: Ravi Kumar' }))
    expect(await screen.findByText(/Someone already decided this request/)).toBeTruthy()
    await waitFor(() => expect(server.callsTo('GET', '/v1/hr/leave/requests').length).toBeGreaterThan(1))
  })

  it('no decide buttons without hr.leave.decide', async () => {
    serve({ actions: [] })
    await open('/(staff)/people?tab=staff')
    expect(await screen.findByText('Family function')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Approve: Ravi Kumar' })).toBeNull()
  })
})

describe('People: staff, leave decisions in flight and gaps', () => {
  it('a second decision while one is in flight does nothing and gets no success toast', async () => {
    serve()
    const ravi = { id: 'st-ravi', employeeId: 'T2', name: 'Ravi Kumar', designation: 'TGT', department: 'Science' }
    const req = (id: string, who: string) => ({
      id,
      staff: { ...ravi, id: `st-${who}`, name: who },
      typeCode: 'CL',
      from: '2026-12-10',
      to: '2026-12-10',
      halfDay: false,
      halfDays: 2,
      paid: true,
      reason: `r-${who}`,
      status: 'pending',
      appliedAt: '2026-12-05T04:00:00Z',
      appliedOn: '2026-12-05',
      decidedAt: null,
      decidedOn: null,
      decidedBy: null,
      decisionNote: null,
      cancelledAt: null,
      cancelledBy: null,
      cancelReason: null,
    })
    server.on('GET', '/v1/hr/leave/requests', () => ({
      status: 200,
      body: { items: [req('lrA', 'Anita Das'), req('lrB', 'Bala Rao')], total: 2, page: 1, limit: 100 },
    }))
    let release: () => void = () => undefined
    const gate = new Promise<void>((r) => (release = r))
    server.on('POST', '/v1/hr/leave/requests/lrA/decision', async () => {
      await gate
      return { status: 200, body: req('lrA', 'Anita Das') }
    })
    server.on('POST', '/v1/hr/leave/requests/lrB/decision', () => ({ status: 200, body: req('lrB', 'Bala Rao') }))
    await open('/(staff)/people?tab=staff')
    await fireEvent.press(await screen.findByRole('button', { name: 'Approve: Anita Das' }))
    await fireEvent.press(screen.getByRole('button', { name: 'Approve: Bala Rao' }))
    release()
    expect(await screen.findByText('Leave approved')).toBeTruthy()
    expect(server.callsTo('POST', '/v1/hr/leave/requests/lrB/decision')).toHaveLength(0)
    expect(server.callsTo('POST', '/v1/hr/leave/requests/lrA/decision')).toHaveLength(1)
    expect(screen.getAllByText('Leave approved')).toHaveLength(1)
  })

  it('leave requests that fail do not block the staff list', async () => {
    serve()
    server.on('GET', '/v1/hr/leave/requests', () => fail(403, 'forbidden'))
    await open('/(staff)/people?tab=staff')
    expect(await screen.findByText('In at 08:21')).toBeTruthy()
    expect(await screen.findByText(/Leave requests are not shown for your role/)).toBeTruthy()
  })

  it('no hr, fees or learning calls without the matching module', async () => {
    serve({ modules: { stu: ['view'] }, actions: [] })
    await open('/(staff)/people?tab=staff')
    expect(await screen.findByText('In at 08:21')).toBeTruthy()
    await open('/(staff)/money')
    await open('/(staff)/academics')
    expect(server.callsTo('GET', '/v1/hr/leave/requests')).toHaveLength(0)
    expect(server.callsTo('GET', '/v1/hr/leave/balances')).toHaveLength(0)
    expect(server.callsTo('GET', '/v1/fees/summary')).toHaveLength(0)
    expect(server.callsTo('GET', '/v1/syllabus/plans')).toHaveLength(0)
  })
})

describe('Money', () => {
  it('shows the tiles, defaulters and reports, and no expenses', async () => {
    serve()
    await open('/(staff)/money')
    expect(await screen.findByText('Rahul Rao')).toBeTruthy()
    expect(screen.getByLabelText('Outstanding: ₹6,20,000')).toBeTruthy()
    expect(screen.getByLabelText('Collection: 89%')).toBeTruthy()
    expect(await screen.findByText('Outstanding by class')).toBeTruthy()
    expect(screen.queryByText(/Expenses/)).toBeNull()
    expect(screen.getByText('Cash')).toBeTruthy()
    expect(screen.getByText('1 family with overdue fees')).toBeTruthy()
  })

  it('whatsapp reminder hidden when channel not configured', async () => {
    serve({ whatsapp: 'not_connected' })
    await open('/(staff)/money')
    expect(await screen.findByRole('button', { name: 'Send in app' })).toBeTruthy()
    await waitFor(() => expect(server.callsTo('GET', '/v1/fees/reminders/channels')).toHaveLength(1))
    expect(screen.queryByRole('button', { name: 'Send on WhatsApp' })).toBeNull()
  })

  it('whatsapp reminder shown when the channel is available', async () => {
    serve({ whatsapp: 'available' })
    await open('/(staff)/money')
    expect(await screen.findByRole('button', { name: 'Send on WhatsApp' })).toBeTruthy()
  })

  it('reminder estimate before send', async () => {
    serve()
    await open('/(staff)/money')
    await fireEvent.press(await screen.findByRole('button', { name: 'Send on WhatsApp' }))
    await waitFor(() => expect(server.callsTo('POST', '/v1/fees/reminders/estimate')).toHaveLength(1))
    // Nothing has been sent yet; the estimate is on screen with its cost.
    expect(server.callsTo('POST', '/v1/fees/reminders')).toHaveLength(0)
    expect(await screen.findByText(/1 parent on WhatsApp · 1 in the app · ≈ ₹0.40/)).toBeTruthy()
    expect(server.callsTo('POST', '/v1/fees/reminders/estimate')[0]?.body).toEqual({
      studentIds: ['s1'],
      channel: 'whatsapp',
    })
    const sends = screen.getAllByRole('button', { name: 'Send on WhatsApp' })
    await fireEvent.press(sends[sends.length - 1]!)
    await waitFor(() => expect(server.callsTo('POST', '/v1/fees/reminders')).toHaveLength(1))
    const [send] = server.callsTo('POST', '/v1/fees/reminders')
    expect(send?.body).toEqual({ studentIds: ['s1'], channel: 'whatsapp' })
    expect(send?.headers['idempotency-key']).toBeTruthy()
    expect(await screen.findByText(/Sent on WhatsApp/)).toBeTruthy()
  })

  it('send stays off when no whatsapp message would go', async () => {
    serve({
      estimate: {
        selected: 1,
        accounts: 1,
        skipped: { nothing_due: 0, not_overdue: 0, already_today: 0, no_account: 0, not_reachable: 0 },
        inApp: 1,
        whatsapp: 0,
        sms: 0,
        notReached: 1,
        estimatedPaise: 0,
        estimatedByChannel: { whatsapp: 0, sms: 0 },
        perMessagePaise: { whatsapp: null, sms: null },
        overduePaise: 1,
      },
    })
    await open('/(staff)/money')
    await fireEvent.press(await screen.findByRole('button', { name: 'Send on WhatsApp' }))
    expect(await screen.findByText(/No WhatsApp message can go now/)).toBeTruthy()
    const sends = screen.getAllByRole('button', { name: 'Send on WhatsApp' })
    await fireEvent.press(sends[sends.length - 1]!)
    expect(server.callsTo('POST', '/v1/fees/reminders')).toHaveLength(0)
  })

  it('no reminder actions without finance.remind', async () => {
    serve({ actions: [] })
    await open('/(staff)/money')
    expect(await screen.findByText('Rahul Rao')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Send in app' })).toBeNull()
    expect(server.callsTo('GET', '/v1/fees/reminders/channels')).toHaveLength(0)
  })
})

describe('Academics', () => {
  it('syllabus by gap with behind and stale filters', async () => {
    serve()
    await open('/(staff)/academics')
    expect(await screen.findByRole('button', { name: 'Open 10-A Maths' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Open 10-A Science' })).toBeTruthy()
    await fireEvent.press(screen.getByRole('button', { name: 'Behind schedule' }))
    expect(screen.queryByRole('button', { name: 'Open 10-A Science' })).toBeNull()
    await fireEvent.press(screen.getByRole('button', { name: 'Not updated this week' }))
    expect(screen.getByRole('button', { name: 'Open 10-A Maths' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Open 10-A Science' })).toBeNull()
  })

  it('stale filter from deep link', async () => {
    serve()
    await open('/(staff)/academics?filter=stale')
    expect(await screen.findByRole('button', { name: 'Open 10-A Maths' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Open 10-A Science' })).toBeNull()
  })

  it('nudge teacher', async () => {
    serve()
    await open('/(staff)/academics')
    await fireEvent.press(await screen.findByRole('button', { name: 'Open 10-A Maths' }))
    expect(await screen.findByText(/Quadratic Equations/)).toBeTruthy()
    await fireEvent.press(screen.getByRole('button', { name: 'Nudge teacher' }))
    await waitFor(() => expect(server.callsTo('POST', '/v1/syllabus/plans/p1/nudge')).toHaveLength(1))
    expect(await screen.findByText(/Teacher nudged/)).toBeTruthy()
  })

  it('no nudge button without academics.syllabus.nudge', async () => {
    serve({ actions: [] })
    await open('/(staff)/academics')
    await fireEvent.press(await screen.findByRole('button', { name: 'Open 10-A Maths' }))
    expect(await screen.findByText(/Quadratic Equations/)).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Nudge teacher' })).toBeNull()
  })

  it('exams show status and a published exam opens its class averages', async () => {
    serve()
    await open('/(staff)/academics?tab=exams')
    expect(await screen.findByText('Marks entry · 1 of 2 papers')).toBeTruthy()
    await fireEvent.press(screen.getByRole('button', { name: 'Open Unit Test 1' }))
    expect(await screen.findByText('78.4%')).toBeTruthy()
    expect(screen.getByText('1. Kiara Rao 96.2%')).toBeTruthy()
    expect(screen.getByText('71.5%')).toBeTruthy()
  })
})
