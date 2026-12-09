// One fake API per role with data on every tab, for the accessibility walk (a11y.test.tsx). The bodies follow the
// fixtures the tab tests already use (laneAFixtures, inbox, staffFixtures, principal-*.test, staff-*.test).
import type { ApiOpenRegister } from '@shared/attendance'
import { queryClient } from '../../src/api/queryClient'
import { ME_QUERY_KEY } from '../../src/data/me'
import { usePrefs } from '../../src/store/prefs'
import { lead, LEAD_ID, page as leadPage, visit } from './admissionsFixtures'
import { account } from './feeFixtures'
import { CALENDAR, setUpFamily } from './inbox'
import { serveParent, day, leaveRequest, instalment } from './laneAFixtures'
import { homework } from './learning'
import { notice, page, signedInStaff, staffMe, TODAY as STAFF_TODAY } from './staffFixtures'
import type { fakeServer } from './fakeServer'

type Server = ReturnType<typeof fakeServer>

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
const REFS = {
  sections: [A],
  subjects: [{ id: 'sub-math', code: 'MAT', name: 'Mathematics', shortName: 'Maths' }],
  teachers: [{ id: 'st-priya', employeeId: 'T1', name: 'Priya Sharma' }],
}
const school = () => ({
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
})

/** A parent of Rahul (10-A) and Ananya (6-B) with attendance, an overdue term, homework, circulars and threads. */
export async function parentServer(): Promise<Server> {
  const server = await setUpFamily()
  const state = server.state
  serveParent(server, {
    days: { c1: [day('2026-12-04', 'present'), day('2026-12-03', 'absent')], c2: [day('2026-12-04', 'present')] },
    leave: [leaveRequest()],
    account: { c1: account(), c2: account({ id: 'fa2', studentId: 'c2', instalments: [instalment()] as never }) },
    homework: {
      c1: [
        homework('hw1', { postedAt: '2026-12-04T16:10' }),
        homework('hw2', { attachment: { fileName: 'sheet.pdf', contentType: 'application/pdf', sizeBytes: 1000 } }),
      ],
    },
  })
  // laneAFixtures' serveParent answers the inbox and calendar empty: the Inbox's own data goes back on.
  server.on('GET', '/v1/circulars/inbox', () => ({ status: 200, body: state.inbox }))
  server.on('GET', '/v1/calendar', () => ({ status: 200, body: CALENDAR }))
  server.on('GET', '/v1/fees/online/config', () => ({
    status: 200,
    body: { enabled: true, provider: 'razorpay', mode: 'live' },
  }))
  for (const id of ['sec-10a', 'sec-6b']) {
    server.on('GET', `/v1/timetable/sections/${id}`, () => ({
      status: 200,
      body: {
        section: { id, className: '10', sectionName: 'A', room: null, classTeacherId: 't-priya' },
        bells: [
          { period: 1, startTime: '08:30', endTime: '09:15' },
          { period: 2, startTime: '09:15', endTime: '10:00' },
        ],
        subjects: [{ id: 'sub-mat', name: 'Mathematics', code: 'MAT', shortName: 'Maths' }],
        teachers: [{ id: 't-priya', employeeId: 'T1', name: 'Priya Sharma', designation: null, subjectIds: [] }],
        // Every school day, so whichever day the test runs on has a period to show.
        slots: [1, 2, 3, 4, 5, 6].map((day) => ({
          id: `sl${day}`,
          sectionId: id,
          day,
          period: 1,
          subjectId: 'sub-mat',
          teacherId: 't-priya',
          room: null,
          startTime: '08:30',
          endTime: '09:15',
        })),
        substitutions: [],
      },
    }))
  }
  usePrefs.setState({ selectedChildId: 'c1' })
  return server
}

const hrStaff = { id: 'st-ravi', employeeId: 'T2', name: 'Ravi Kumar', designation: 'TGT', department: 'Science' }
const leaveFor = (staff: typeof hrStaff) => ({
  id: 'lr1',
  staff,
  typeCode: 'CL',
  from: '2026-12-10',
  to: '2026-12-11',
  halfDay: false,
  halfDays: 4,
  paid: true,
  reason: 'Family function',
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
const claimFor = (staff: typeof hrStaff) => ({
  id: 'cl1',
  number: 'CLM-0037',
  staff,
  type: 'travel',
  amountPaise: 125_000,
  expenseDate: '2026-12-01',
  description: 'Bus to the science fair',
  receipt: { fileName: 'ticket.pdf', contentType: 'application/pdf', sizeBytes: 1000 },
  status: 'submitted',
  submittedAt: '2026-12-02T05:00:00Z',
  submittedOn: '2026-12-02',
  decidedOn: null,
  decidedBy: null,
  note: null,
  payout: null,
  payrollMonth: null,
  paidOn: null,
  paidReference: null,
})
const chapter = (id: string, title: string, progressPct: number) => ({
  id,
  position: 1,
  title,
  targetStart: '2026-11-01',
  targetEnd: '2026-11-30',
  actualEnd: null,
  progressPct,
  status: progressPct ? 'in_progress' : 'not_started',
  note: null,
})
const plans = () => ({
  today: STAFF_TODAY,
  weekStart: '2026-12-07',
  refs: REFS,
  plans: [
    {
      id: 'plan-1',
      sectionId: A.id,
      subjectId: 'sub-math',
      teacherId: 'st-priya',
      lastUpdated: '2026-12-04',
      tracked: false,
      expectedPct: 75,
      actualPct: 61,
      gap: 14,
      behind: true,
      stale: true,
      chapters: [chapter('ch1', 'Real Numbers', 100), chapter('ch2', 'Quadratic Equations', 60)],
    },
  ],
})
const paper = (status: string) => ({
  id: 'pp1',
  examId: 'ex1',
  sectionId: A.id,
  subjectId: 'sub-math',
  maxMarks: 80,
  date: '2026-12-10',
  status,
  entered: 3,
  total: 3,
  submittedBy: null,
  submittedAt: null,
  decidedBy: null,
  decidedByRole: null,
  decidedAt: null,
  sentBackBy: null,
  sentBackAt: null,
  sentBackReason: null,
  moderations: 0,
})
const exams = (status: string) => ({
  status: 200,
  body: {
    today: STAFF_TODAY,
    gradingScheme: 'cbse',
    refs: REFS,
    exams: [
      { id: 'ex0', name: 'Unit Test 1', term: 'Term 1', status: 'published', publishedOn: '2026-08-28', papers: [] },
      {
        id: 'ex1',
        name: 'Mid-term',
        term: 'Term 1',
        status: 'marks_entry',
        publishedOn: null,
        papers: [paper(status)],
      },
    ],
  },
})
const rosterStudent = (id: string, first: string, roll: number) => ({
  id,
  admissionNo: `APS-${roll}`,
  firstName: first,
  lastName: 'Sharma',
  dob: '2012-01-01',
  gender: 'M',
  house: null,
  apaarId: null,
  status: 'active',
  enrolment: { id: `e-${id}`, sectionId: A.id, section: A, rollNo: roll, startsOn: '2026-04-01' },
  guardians: [
    {
      id: 'g1',
      name: 'Suresh Sharma',
      relation: 'father',
      isPrimary: true,
      phone: '+919845022187',
      language: 'en',
      hasWhatsapp: true,
    },
  ],
  lastNoteOn: null,
  createdAt: '2026-04-01T00:00:00Z',
})
const students = () => ({
  status: 200,
  body: {
    items: [rosterStudent('st1', 'Rahul', 12), rosterStudent('st2', 'Kiara', 22)],
    total: 2,
    page: 1,
    limit: 100,
  },
})
const studentDash = () => ({
  status: 200,
  body: {
    today: STAFF_TODAY,
    from: '2026-04-01',
    threshold: 75,
    shows: { attendance: true, feeStatus: true },
    students: [
      { studentId: 'st1', admissionNo: 'APS-12', attendancePct: 94, attendanceDays: 100, feeStatus: 'due' },
      { studentId: 'st2', admissionNo: 'APS-22', attendancePct: 70, attendanceDays: 100, feeStatus: 'paid' },
    ],
  },
})
const staffMeReads = (server: Server, staff: typeof hrStaff) => {
  server.on('GET', '/v1/hr/claims/me', () => ({
    status: 200,
    body: { staff, today: STAFF_TODAY, items: [claimFor(staff)] },
  }))
  server.on('GET', '/v1/payroll/payslips/me', () => ({ status: 200, body: { staff, items: [] } }))
}

/** Priya, a teacher: Today, Attendance, Class, Marks, Students and Me, each with something on it. */
export async function teacherServer(opts: { open?: () => ApiOpenRegister } = {}): Promise<Server> {
  const priya = { ...hrStaff, id: 'st-priya', employeeId: 'T1', name: 'Priya Sharma' }
  const server = await signedInStaff({
    role: 'teacher',
    notices: [notice()],
    ...(opts.open ? { open: opts.open } : {}),
    registers: [
      {
        id: 'reg-1',
        section: A,
        date: '2026-12-04',
        period: null,
        submittedAt: '2026-12-04T03:30:00Z',
        markedAt: '08:55',
        markedBy: { staffId: 'st-priya', employeeId: 'T1', name: 'Priya Sharma' },
        counts: { total: 3, present: 2, late: 0, halfday: 0, absent: 1, leave: 0 },
        corrections: 0,
      },
    ] as never,
  })
  server.on('GET', '/v1/app/config', () => ({ status: 200, body: { minVersionCode: 1 } }))
  server.on('GET', '/v1/school', school)
  server.on('GET', '/v1/syllabus/plans', () => ({ status: 200, body: plans() }))
  server.on('GET', '/v1/homework', () => ({
    status: 200,
    body: {
      homework: [
        {
          ...homework('hw1', { sectionId: A.id, subjectId: 'sub-math', teacherId: 'st-priya' }),
          seen: 31,
          total: 40,
          doneStudentIds: ['st1'],
        },
      ],
      refs: REFS,
      nextCursor: null,
    },
  }))
  server.on('GET', '/v1/exams', () => exams('draft'))
  server.on('GET', '/v1/students', students)
  server.on('GET', '/v1/dashboard/students', studentDash)
  server.on('GET', '/v1/attendance/leave', () => ({
    status: 200,
    body: page([
      leaveRequest({
        status: 'pending',
        student: {
          id: 'st1',
          admissionNo: 'APS-12',
          firstName: 'Rahul',
          lastName: 'Sharma',
          rollNo: 12,
          sectionId: A.id,
        },
      }),
    ]),
  }))
  server.on('GET', '/v1/notifications/unread-count', () => ({ status: 200, body: { unread: 0 } }))
  staffMeReads(server, priya)
  return server
}

/** Meera, the principal: Today, Academics, People, Money and Me. */
export async function principalServer(): Promise<Server> {
  const meera = { ...hrStaff, id: 'st-meera', employeeId: 'P1', name: 'Meera Nair', designation: 'Principal' }
  const server = await signedInStaff({ role: 'principal', notices: [notice()] })
  const actions = [
    'hr.leave.decide',
    'hr.claims.decide',
    'academics.marks.approve',
    'communication.circulars.manage',
    'finance.remind',
    'academics.syllabus.nudge',
  ]
  server.on('GET', '/v1/app/config', () => ({ status: 200, body: { minVersionCode: 1 } }))
  server.on('GET', '/v1/me', () => ({
    status: 200,
    body: {
      user: { id: 'u-p', name: 'Meera Nair', phone: null, email: null },
      school: AARAMBH,
      roles: [{ role: 'principal', scope: 'school' }],
      activeRole: 'principal',
      today: STAFF_TODAY,
      now: '2026-12-07T04:41:00.000Z',
      staff: { id: 'st-meera', employeeId: 'P1', name: 'Meera Nair', designation: 'Principal' },
      children: [],
      permissions: {
        scope: 'school',
        modules: { fin: ['view'], hr: ['view'], aca: ['view'], com: ['view', 'edit'] },
        fields: { fee_dues: true },
        actions,
      },
      session: { method: 'password', expiresAt: '2027-12-05T00:00:00Z', idleExpiresAt: '2027-06-05T00:00:00Z' },
    },
  }))
  server.on('GET', '/v1/school', school)
  server.on('GET', '/v1/dashboard/school', () => ({
    status: 200,
    body: {
      today: STAFF_TODAY,
      time: '10:00',
      computedAt: '2026-12-07T04:30:00Z',
      hidden: [],
      students: { count: 1250, sections: 32 },
      attendance: {
        present: 1110,
        total: 1175,
        rate: 0.945,
        sections: 32,
        sectionsMarked: 30,
        absentToday: 65,
        threshold: 75,
        belowThreshold: 18,
        studentsCounted: 1250,
      },
      staff: { present: 72, total: 75, teaching: 60, onLeave: 2, recorded: 72, rate: 0.96 },
      syllabus: { plans: 10, actualPct: 72, expectedPct: 76, behind: 3, staleTeachers: 4 },
      fees: {
        today: STAFF_TODAY,
        collectedTodayPaise: 24_500_000,
        collectedThisMonthPaise: 184_000_000,
        outstandingPaise: 62_000_000,
        outstandingStudents: 127,
      },
      alerts: [{ kind: 'low-attendance', status: 'warn', count: 18, threshold: 75 }],
    },
  }))
  server.on('GET', '/v1/hr/leave/requests', () => ({ status: 200, body: page([leaveFor(hrStaff)]) }))
  server.on('GET', '/v1/hr/claims', () => ({ status: 200, body: page([claimFor(hrStaff)]) }))
  server.on('GET', '/v1/exams', () => exams('submitted'))
  server.on('GET', '/v1/circulars/channels', () => ({
    status: 200,
    body: { whatsapp: true, sms: false, writer: null, writerLanguages: [] },
  }))
  server.on('GET', '/v1/students', students)
  server.on('GET', '/v1/dashboard/students', studentDash)
  server.on('GET', '/v1/attendance/overview', () => ({
    status: 200,
    body: {
      date: STAFF_TODAY,
      sections: [],
      absentees: [
        {
          student: { id: 'st1', admissionNo: 'x', firstName: 'Rahul', lastName: 'Sharma', rollNo: 12 },
          sectionId: A.id,
          period: null,
        },
      ],
    },
  }))
  server.on('GET', '/v1/staff', () => ({
    status: 200,
    body: page([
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
    ]),
  }))
  server.on('GET', '/v1/dashboard/staff', () => ({
    status: 200,
    body: {
      today: STAFF_TODAY,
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
          date: STAFF_TODAY,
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
      today: STAFF_TODAY,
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
  server.on('GET', '/v1/fees/summary', () => ({
    status: 200,
    body: {
      today: STAFF_TODAY,
      yearLabel: '2026-27',
      collectedTodayPaise: 24_500_000,
      receiptsToday: 12,
      collectedThisMonthPaise: 184_000_000,
      collectedThisYearPaise: 900_000_000,
      outstandingPaise: 62_000_000,
      outstandingStudents: 127,
      duePaise: 70_000_000,
      dueStudents: 140,
      collectionRate: 0.89,
      daily: [],
      monthly: [],
    },
  }))
  server.on('GET', '/v1/fees/defaulters', () => ({
    status: 200,
    body: {
      today: STAFF_TODAY,
      items: [
        {
          student: { id: 'st1', name: 'Rahul Sharma', admissionNo: 'APS-12', sectionLabel: '10-A', rollNo: 12 },
          sectionId: A.id,
          guardianName: 'Suresh Sharma',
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
      today: STAFF_TODAY,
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
      to: STAFF_TODAY,
      count: 300,
      totalPaise: 900_000_000,
      days: [],
      byMode: [{ key: 'cash', count: 100, amountPaise: 300_000_000 }],
      byClass: [{ key: '10', count: 100, amountPaise: 200_000_000 }],
      bySection: [],
      byHead: [],
      cancelledCount: 0,
      cancelledPaise: 0,
      refundedPaise: 0,
    },
  }))
  server.on('GET', '/v1/fees/reminders/channels', () => ({
    status: 200,
    body: { app: 'available', whatsapp: 'available' },
  }))
  server.on('GET', '/v1/syllabus/plans', () => ({ status: 200, body: plans() }))
  server.on('GET', '/v1/exams/ex0/analysis', () => ({
    status: 200,
    body: {
      examId: 'ex0',
      scores: [],
      previous: null,
      gradingScheme: 'cbse',
      byClass: [
        { sectionId: A.id, students: 40, avgPct: 78.4, top: [{ studentId: 'st2', name: 'Kiara Sharma', pct: 96.2 }] },
      ],
      bySubject: [{ subjectId: 'sub-math', avgPct: 71.5 }],
      refs: REFS,
    },
  }))
  staffMeReads(server, meera)
  return server
}

/** Mary, non-teaching staff: Today and Me. */
export async function staffServer(): Promise<Server> {
  const mary = { ...hrStaff, id: 'st-mary', employeeId: 'S1', name: 'Mary Thomas', designation: 'Nurse' }
  const server = await signedInStaff({ role: 'staff', notices: [notice()] })
  server.on('GET', '/v1/app/config', () => ({ status: 200, body: { minVersionCode: 1 } }))
  server.on('GET', '/v1/school', school)
  staffMeReads(server, mary)
  return server
}

/** The admissions reads a field person's screens make: my leads (one due today), a lead with a visit and a note. */
function admissionsReads(server: Server, role: 'teacher' | 'sales_executive') {
  const me = { ...staffMe(role), admissionsField: true }
  server.on('GET', '/v1/me', () => ({ status: 200, body: me }))
  // Known before the first render (as after any earlier screen): the Admissions tab follows /v1/me.
  queryClient.setQueryData(ME_QUERY_KEY, me)
  const mine = [
    lead({ notes: [{ at: '2026-12-03T05:00:00.000Z', by: 'Divya Shetty', text: 'Call after 6' }] }),
    lead({ id: 'l-due', childName: 'Ishaan Patel', stage: 'contacted', nextFollowUp: '2026-12-05' }),
  ]
  server.on('GET', '/v1/admissions/leads', () => ({ status: 200, body: leadPage(mine) }))
  server.on('GET', `/v1/admissions/leads/${LEAD_ID}`, () => ({ status: 200, body: mine[0] }))
  server.on('GET', `/v1/admissions/leads/${LEAD_ID}/visits`, () => ({ status: 200, body: [visit()] }))
  server.on('GET', '/v1/admissions/visits', () => ({ status: 200, body: [visit({ leadId: 'l-due' })] }))
}

/** A sales executive: Admissions and Me only. */
export async function salesExecutiveServer(): Promise<Server> {
  const priya = { ...hrStaff, id: 'st-priya', employeeId: 'SE1', name: 'Priya Sharma', designation: 'Sales executive' }
  const server = await signedInStaff({ role: 'sales_executive', notices: [notice()] })
  server.on('GET', '/v1/app/config', () => ({ status: 200, body: { minVersionCode: 1 } }))
  server.on('GET', '/v1/school', school)
  staffMeReads(server, priya)
  admissionsReads(server, 'sales_executive')
  return server
}

/** Priya, a teacher with the admissions switch on: her tabs plus Admissions. */
export async function fieldTeacherServer(): Promise<Server> {
  const server = await teacherServer()
  admissionsReads(server, 'teacher')
  return server
}
