// The principal's Today: school tiles and alerts from /v1/dashboard/school, "Waiting for you" (leave, claims, marks to
// approve or send back with a reason), Send circular (estimate before send, one Idempotency-Key per compose, "Write
// with AI" when the school has a writer), the permission gates, and a circular notification opening its notice.
import AsyncStorage from '@react-native-async-storage/async-storage'
import { fireEvent, renderRouter, screen, waitFor } from 'expo-router/testing-library'
import { AppState } from 'react-native'
import { queryClient } from '../src/api/queryClient'
import { clearTokens, saveTokens } from '../src/api/tokens'
import { ApiError } from '@shared/api/client'
import { composeKey, isStaleDecision } from '../src/data/staff/principal'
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
const ALL_ACTIONS = ['hr.leave.decide', 'hr.claims.decide', 'academics.marks.approve', 'communication.circulars.manage']

interface Opts {
  actions?: string[]
  writer?: 'ai' | 'sample' | null
  whatsapp?: boolean
}

let server: ReturnType<typeof fakeServer>
let leaveStatus: string

const ravi = { id: 'st-ravi', employeeId: 'T2', name: 'Ravi Kumar', designation: 'TGT', department: 'Science' }
const anita = { id: 'st-anita', employeeId: 'T3', name: 'Anita Rao', designation: 'TGT', department: 'English' }
const leaveRequest = () => ({
  id: 'lr1',
  staff: ravi,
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
const claim = (status = 'submitted') => ({
  id: 'cl1',
  number: 'CLM-0037',
  staff: anita,
  type: 'travel',
  amountPaise: 1_250_00,
  expenseDate: '2026-12-01',
  description: 'Bus to the science fair',
  receipt: { fileName: 'ticket.pdf', contentType: 'application/pdf', sizeBytes: 1000 },
  status,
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
const paper = (status = 'submitted') => ({
  id: 'pp1',
  examId: 'ex1',
  sectionId: 'sec-10a',
  subjectId: 'sub-m',
  maxMarks: 80,
  date: '2026-11-20',
  status,
  entered: 40,
  total: 40,
  submittedBy: 'st-priya',
  submittedAt: '2026-12-04T13:10',
  decidedBy: null,
  decidedByRole: null,
  decidedAt: null,
  sentBackBy: null,
  sentBackAt: null,
  sentBackReason: null,
  moderatedMarks: 0,
})
const notice = {
  id: 'c-1',
  title: 'Staff meeting on Friday',
  body: 'All staff meet at 3 PM.',
  audienceLabel: 'All staff',
  channels: ['push'],
  sentAt: '2026-12-05T04:00:00Z',
  sentBy: 'Office',
  attachment: null,
  unread: true,
  studentIds: [],
  templateId: null,
  templateVars: {},
  translations: null,
}
const estimateBody = {
  label: 'All parents',
  unit: 'parents',
  recipients: 1180,
  inApp: 900,
  whatsapp: 270,
  sms: 0,
  notReached: 10,
  estimatedPaise: 10_800,
  estimatedByChannel: { whatsapp: 10_800, sms: 0 },
  perMessagePaise: { whatsapp: 40, sms: null },
}

function serve({ actions = ALL_ACTIONS, writer = null, whatsapp = true }: Opts = {}) {
  leaveStatus = 'pending'
  let paperStatus = 'submitted'
  let claimStatus = 'submitted'
  server.on('GET', '/v1/app/config', () => ({ status: 200, body: { minVersionCode: 1 } }))
  server.on('GET', '/v1/me', () => ({
    status: 200,
    body: {
      user: { id: 'u-p', name: 'Meera Nair', phone: null, email: null },
      school: AARAMBH,
      roles: [{ role: 'principal', scope: 'school' }],
      activeRole: 'principal',
      today: '2026-12-06',
      now: '2026-12-06T04:30:00.000Z',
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
  server.on('GET', '/v1/dashboard/school', () => ({
    status: 200,
    body: {
      today: '2026-12-06',
      time: '10:00',
      computedAt: '2026-12-06T04:30:00Z',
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
        today: '2026-12-06',
        collectedTodayPaise: 245_000_00,
        collectedThisMonthPaise: 1_840_000_00,
        outstandingPaise: 620_000_00,
        outstandingStudents: 127,
      },
      alerts: [{ kind: 'low-attendance', status: 'warn', count: 18, threshold: 75 }],
    },
  }))
  server.on('GET', '/v1/circulars/inbox', () => ({ status: 200, body: { entries: [notice], unread: 1 } }))
  server.on('POST', '/v1/circulars/c-1/read', () => ({
    status: 200,
    body: { id: 'c-1', readAt: '2026-12-06T05:00:00Z' },
  }))
  // Waiting for you
  server.on('GET', '/v1/hr/leave/requests', () => ({
    status: 200,
    body: { items: [leaveRequest()], total: 1, page: 1, limit: 100 },
  }))
  server.on('POST', '/v1/hr/leave/requests/lr1/decision', (call) => {
    leaveStatus = (call.body as { decision: string }).decision
    return { status: 200, body: leaveRequest() }
  })
  server.on('GET', '/v1/hr/claims', () => ({
    status: 200,
    body: { items: claimStatus === 'submitted' ? [claim()] : [], total: 1, page: 1, limit: 100 },
  }))
  server.on('POST', '/v1/hr/claims/cl1/decision', (call) => {
    claimStatus = (call.body as { decision: string }).decision
    return { status: 200, body: claim(claimStatus) }
  })
  server.on('GET', '/v1/exams', () => ({
    status: 200,
    body: {
      exams: [
        {
          id: 'ex1',
          name: 'Mid-term',
          term: 'Term 1',
          status: 'moderation',
          publishedOn: null,
          papers: [paper(paperStatus)],
        },
      ],
      refs: {
        sections: [{ id: 'sec-10a', className: '10', sectionName: 'A', label: '10-A' }],
        subjects: [{ id: 'sub-m', code: 'MAT', name: 'Mathematics', shortName: 'Maths' }],
        teachers: [{ id: 'st-priya', employeeId: 'T1', name: 'Priya Sharma' }],
      },
      gradingScheme: 'cbse',
      today: '2026-12-06',
    },
  }))
  server.on('POST', '/v1/exam-papers/pp1/approve', () => {
    paperStatus = 'approved'
    return { status: 200, body: { paper: paper('approved') } }
  })
  server.on('POST', '/v1/exam-papers/pp1/send-back', () => {
    paperStatus = 'draft'
    return { status: 200, body: { paper: paper('draft') } }
  })
  // Send circular
  server.on('GET', '/v1/sections', () => ({
    status: 200,
    body: [
      {
        id: 'sec-10a',
        className: '10',
        sectionName: 'A',
        label: '10-A',
        academicYearId: 'y',
        room: null,
        classTeacherId: null,
        classSortOrder: 1,
      },
    ],
  }))
  server.on('GET', '/v1/circulars/channels', () => ({
    status: 200,
    body: { whatsapp, sms: false, writer, writerLanguages: ['en', 'hi'] },
  }))
  server.on('POST', '/v1/circulars/estimate', () => ({ status: 200, body: estimateBody }))
  server.on('POST', '/v1/circulars', (call) => ({
    status: 201,
    body: { id: 'circ-1', ...(call.body as object), status: 'sent', stats: { recipients: 1180 } },
  }))
  server.on('POST', '/v1/circulars/draft', () => ({
    status: 200,
    body: { title: 'School closed today', body: 'School is closed today because of heavy rain.', source: 'ai' },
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

const open = (url = '/(staff)') => renderRouter('./app', { initialUrl: url })

async function compose(title = 'Holiday tomorrow', body = 'School is closed tomorrow.') {
  await fireEvent.press(await screen.findByRole('button', { name: 'Send circular' }))
  await fireEvent.changeText(await screen.findByLabelText('Title'), title)
  await fireEvent.changeText(screen.getByLabelText('Message'), body)
}

describe('Tiles and alerts', () => {
  it('shows the server figures and its alerts, which open their tab', async () => {
    serve()
    await open()
    expect(await screen.findByText('94.5%')).toBeTruthy()
    expect(screen.getByText('72 of 75 present')).toBeTruthy()
    expect(screen.getByText('72%')).toBeTruthy()
    expect(screen.getByText('18 students below 75% attendance')).toBeTruthy()
  })
})

describe('Waiting for you', () => {
  it('approve leave removes it from waiting', async () => {
    serve()
    await open()
    await fireEvent.press(await screen.findByRole('button', { name: 'Approve: Ravi Kumar' }))
    await waitFor(() => expect(server.callsTo('POST', '/v1/hr/leave/requests/lr1/decision')).toHaveLength(1))
    const [call] = server.callsTo('POST', '/v1/hr/leave/requests/lr1/decision')
    expect(call?.body).toEqual({ decision: 'approved' })
    expect(call?.headers['idempotency-key']).toBeTruthy()
    expect(await screen.findByText('Leave approved')).toBeTruthy()
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Approve: Ravi Kumar' })).toBeNull())
    expect(screen.queryByText('Family function')).toBeNull()
  })

  it('stale decision refreshes queue', async () => {
    serve()
    server.on('POST', '/v1/hr/leave/requests/lr1/decision', () => {
      leaveStatus = 'approved'
      return fail(409, 'conflict')
    })
    await open()
    await fireEvent.press(await screen.findByRole('button', { name: 'Reject: Ravi Kumar' }))
    expect(await screen.findByText(/Someone already decided this request/)).toBeTruthy()
    await waitFor(() => expect(server.callsTo('GET', '/v1/hr/leave/requests').length).toBeGreaterThan(1))
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Reject: Ravi Kumar' })).toBeNull())
  })

  it('approves a claim', async () => {
    serve()
    await open()
    expect(await screen.findByText('₹1,250 · Travel · CLM-0037')).toBeTruthy()
    await fireEvent.press(screen.getByRole('button', { name: 'Approve claim: Anita Rao' }))
    await waitFor(() => expect(server.callsTo('POST', '/v1/hr/claims/cl1/decision')).toHaveLength(1))
    expect(server.callsTo('POST', '/v1/hr/claims/cl1/decision')[0]?.body).toEqual({ decision: 'approved' })
    expect(await screen.findByText('Claim approved')).toBeTruthy()
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Approve claim: Anita Rao' })).toBeNull())
  })

  it('approves submitted marks', async () => {
    serve()
    await open()
    await fireEvent.press(await screen.findByRole('button', { name: 'Approve marks: 10-A Maths' }))
    await waitFor(() => expect(server.callsTo('POST', '/v1/exam-papers/pp1/approve')).toHaveLength(1))
    expect(await screen.findByText('Marks approved')).toBeTruthy()
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Approve marks: 10-A Maths' })).toBeNull())
  })

  it('send back marks requires reason', async () => {
    serve()
    await open()
    expect(await screen.findByText('Mid-term · 10-A Maths')).toBeTruthy()
    expect(screen.getByText('Priya Sharma')).toBeTruthy()
    await fireEvent.press(screen.getByRole('button', { name: 'Send back: 10-A Maths' }))
    await fireEvent.press(await screen.findByRole('button', { name: 'Send back' }))
    expect(await screen.findByText('Say why the marks go back.')).toBeTruthy()
    expect(server.callsTo('POST', '/v1/exam-papers/pp1/send-back')).toHaveLength(0)
    await fireEvent.changeText(screen.getByLabelText('Reason'), '  Recheck question 4  ')
    await fireEvent.press(screen.getByRole('button', { name: 'Send back' }))
    await waitFor(() => expect(server.callsTo('POST', '/v1/exam-papers/pp1/send-back')).toHaveLength(1))
    const [call] = server.callsTo('POST', '/v1/exam-papers/pp1/send-back')
    expect(call?.body).toEqual({ reason: 'Recheck question 4' })
    expect(call?.headers['idempotency-key']).toBeTruthy()
    expect(await screen.findByText('Marks sent back')).toBeTruthy()
  })

  it('a paper someone else decided first says so and refreshes', async () => {
    serve()
    server.on('POST', '/v1/exam-papers/pp1/approve', () => fail(409, 'transition_not_allowed'))
    await open()
    await fireEvent.press(await screen.findByRole('button', { name: 'Approve marks: 10-A Maths' }))
    expect(await screen.findByText(/These marks were already approved or sent back/)).toBeTruthy()
    await waitFor(() => expect(server.callsTo('GET', '/v1/exams').length).toBeGreaterThan(1))
  })

  it('an overlapping retry (idempotency_in_progress) is not reported as decided by someone else', async () => {
    serve()
    server.on('POST', '/v1/hr/claims/cl1/decision', () => fail(409, 'idempotency_in_progress'))
    server.on('POST', '/v1/hr/leave/requests/lr1/decision', () => fail(409, 'idempotency_in_progress'))
    await open()
    await fireEvent.press(await screen.findByRole('button', { name: 'Approve claim: Anita Rao' }))
    expect(await screen.findByText('idempotency_in_progress')).toBeTruthy()
    expect(screen.queryByText(/Someone already decided this claim/)).toBeNull()
    await fireEvent.press(screen.getByRole('button', { name: 'Approve: Ravi Kumar' }))
    await waitFor(() => expect(screen.getAllByText('idempotency_in_progress').length).toBeGreaterThan(0))
    await waitFor(() => expect(server.callsTo('POST', '/v1/hr/leave/requests/lr1/decision').length).toBeGreaterThan(0))
    expect(screen.queryByText(/Someone already decided this request/)).toBeNull()
  })

  it('without the actions, nothing is read or offered', async () => {
    serve({ actions: [] })
    await open()
    expect(await screen.findByText('94.5%')).toBeTruthy()
    expect(screen.queryByText('Waiting for you')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Send circular' })).toBeNull()
    expect(server.callsTo('GET', '/v1/hr/leave/requests')).toHaveLength(0)
    expect(server.callsTo('GET', '/v1/hr/claims')).toHaveLength(0)
  })

  it('a part that fails says so rather than "Nothing waiting"', async () => {
    serve({ actions: ['hr.claims.decide'] })
    server.on('GET', '/v1/hr/claims', () => fail(500, 'internal'))
    await open()
    expect(await screen.findByText("Couldn't load what's waiting", undefined, { timeout: 15_000 })).toBeTruthy()
    expect(screen.queryByText('Nothing waiting')).toBeNull()
  })
})

describe('Send circular', () => {
  it('circular shows estimate before send', async () => {
    serve()
    await open()
    await compose()
    expect(server.callsTo('POST', '/v1/circulars/estimate')).toHaveLength(0)
    await fireEvent.press(screen.getByRole('button', { name: 'Check and send' }))
    expect(await screen.findByText('Reaches 1180 parents, 900 of them in the app.')).toBeTruthy()
    expect(screen.getByText('They cost about ₹108.00. The app is free.')).toBeTruthy()
    const [estimate] = server.callsTo('POST', '/v1/circulars/estimate')
    expect(estimate?.body).toEqual({
      audience: { kind: 'all_parents' },
      channels: ['push', 'whatsapp'],
      title: 'Holiday tomorrow',
    })
    expect(server.callsTo('POST', '/v1/circulars')).toHaveLength(0)
    await fireEvent.press(screen.getByRole('button', { name: 'Send now' }))
    await waitFor(() => expect(server.callsTo('POST', '/v1/circulars')).toHaveLength(1))
    expect(server.callsTo('POST', '/v1/circulars')[0]?.body).toEqual({
      title: 'Holiday tomorrow',
      body: 'School is closed tomorrow.',
      audience: { kind: 'all_parents' },
      channels: ['push', 'whatsapp'],
    })
    expect(await screen.findByText(/Circular sent/)).toBeTruthy()
  })

  it('title and message are required, and a section audience goes as a section', async () => {
    serve({ whatsapp: false })
    await open()
    await fireEvent.press(await screen.findByRole('button', { name: 'Send circular' }))
    await screen.findByRole('button', { name: 'App only', selected: true })
    await fireEvent.press(screen.getByRole('button', { name: 'Check and send' }))
    expect(screen.getByText('Add a title.')).toBeTruthy()
    expect(screen.getByText('Write the message.')).toBeTruthy()
    await fireEvent.press(await screen.findByRole('button', { name: 'Class 10-A parents' }))
    await fireEvent.changeText(screen.getByLabelText('Title'), 'PTM')
    await fireEvent.changeText(screen.getByLabelText('Message'), 'PTM on Saturday.')
    expect(screen.queryByRole('button', { name: 'App + WhatsApp' })).toBeNull()
    await fireEvent.press(screen.getByRole('button', { name: 'Check and send' }))
    await waitFor(() => expect(server.callsTo('POST', '/v1/circulars/estimate')).toHaveLength(1))
    expect(server.callsTo('POST', '/v1/circulars/estimate')[0]?.body).toEqual({
      audience: { kind: 'section', className: '10', sectionName: 'A' },
      channels: ['push'],
      title: 'PTM',
    })
  })

  it('double tap sends one circular', async () => {
    serve()
    let release: () => void = () => undefined
    const gate = new Promise<void>((r) => (release = r))
    server.on('POST', '/v1/circulars', async (call) => {
      await gate
      return {
        status: 201,
        body: { id: 'circ-1', ...(call.body as object), status: 'sent', stats: { recipients: 1180 } },
      }
    })
    await open()
    await compose()
    await fireEvent.press(screen.getByRole('button', { name: 'Check and send' }))
    const send = await screen.findByRole('button', { name: 'Send now' })
    await waitFor(() => expect(screen.getByText(/Reaches 1180 parents/)).toBeTruthy())
    await fireEvent.press(send)
    await fireEvent.press(send)
    release()
    expect(await screen.findByText(/Circular sent/)).toBeTruthy()
    expect(server.callsTo('POST', '/v1/circulars')).toHaveLength(1)
  })

  it('after no answer or a 5xx the key is kept, even through an edit, so an edited resend makes no second circular', async () => {
    serve()
    let attempt = 0
    let allowed = false
    server.on('POST', '/v1/circulars', () => {
      attempt += 1
      if (!allowed && attempt % 2 === 1) throw new Error('offline')
      if (!allowed) return fail(503, 'unavailable')
      return { status: 201, body: { id: 'circ-1', status: 'sent', stats: { recipients: 1180 } } }
    })
    await open()
    await compose()
    await fireEvent.press(screen.getByRole('button', { name: 'Check and send' }))
    await screen.findByText(/Reaches 1180 parents/)
    await fireEvent.press(screen.getByRole('button', { name: 'Send now' }))
    expect(await screen.findByText(/The circular wasn't sent/)).toBeTruthy()
    const before = attempt
    await fireEvent.press(screen.getByRole('button', { name: 'Send now' }))
    await waitFor(() => expect(attempt).toBeGreaterThan(before))
    await waitFor(() => expect(screen.getByRole('button', { name: 'Send now', disabled: false })).toBeTruthy())
    allowed = true
    await fireEvent.press(screen.getByRole('button', { name: 'Back to edit' }))
    await fireEvent.changeText(screen.getByLabelText('Title'), 'Holiday on Monday')
    await fireEvent.press(screen.getByRole('button', { name: 'Check and send' }))
    await screen.findByText(/Reaches 1180 parents/)
    await fireEvent.press(screen.getByRole('button', { name: 'Send now' }))
    expect(await screen.findByText(/Circular sent/)).toBeTruthy()
    const keys = new Set(server.callsTo('POST', '/v1/circulars').map((c) => c.headers['idempotency-key']))
    expect(server.callsTo('POST', '/v1/circulars').length).toBeGreaterThanOrEqual(3)
    expect(keys.size).toBe(1)
  })

  it('after a definite refusal (4xx) an edit takes a new key', async () => {
    serve()
    let answer = fail(422, 'validation_failed')
    server.on('POST', '/v1/circulars', () => answer)
    await open()
    await compose()
    await fireEvent.press(screen.getByRole('button', { name: 'Check and send' }))
    await screen.findByText(/Reaches 1180 parents/)
    await fireEvent.press(screen.getByRole('button', { name: 'Send now' }))
    expect(await screen.findByText(/The circular wasn't sent/)).toBeTruthy()
    const first = server.callsTo('POST', '/v1/circulars')[0]?.headers['idempotency-key']
    await fireEvent.press(screen.getByRole('button', { name: 'Back to edit' }))
    await fireEvent.changeText(screen.getByLabelText('Title'), 'Holiday on Monday')
    answer = { status: 201, body: { id: 'circ-2', status: 'sent', stats: { recipients: 1180 } } }
    await fireEvent.press(screen.getByRole('button', { name: 'Check and send' }))
    await screen.findByText(/Reaches 1180 parents/)
    await fireEvent.press(screen.getByRole('button', { name: 'Send now' }))
    await waitFor(() => expect(server.callsTo('POST', '/v1/circulars')).toHaveLength(2))
    expect(server.callsTo('POST', '/v1/circulars')[1]?.headers['idempotency-key']).not.toBe(first)
  })

  it('Check and send waits for the school channels, and the channel is set once, never switched by itself', async () => {
    serve()
    let release: () => void = () => undefined
    const gate = new Promise<void>((r) => (release = r))
    server.on('GET', '/v1/circulars/channels', async () => {
      await gate
      return { status: 200, body: { whatsapp: true, sms: false, writer: null, writerLanguages: [] } }
    })
    await open()
    await compose()
    expect(screen.getByRole('button', { name: 'Check and send', disabled: true })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'App only' })).toBeNull()
    await fireEvent.press(screen.getByRole('button', { name: 'Check and send' }))
    expect(screen.queryByRole('button', { name: 'Send now' })).toBeNull()
    release()
    expect(await screen.findByRole('button', { name: 'App + WhatsApp', selected: true })).toBeTruthy()
    await fireEvent.press(screen.getByRole('button', { name: 'App only' }))
    // A later read of the channels doesn't move the choice.
    await queryClient.invalidateQueries({ queryKey: ['staff', 'principal', 'circular-channels'] })
    await waitFor(() => expect(server.callsTo('GET', '/v1/circulars/channels').length).toBeGreaterThan(1))
    expect(screen.getByRole('button', { name: 'App only', selected: true })).toBeTruthy()
    await fireEvent.press(screen.getByRole('button', { name: 'Check and send' }))
    await waitFor(() => expect(server.callsTo('POST', '/v1/circulars/estimate')).toHaveLength(1))
    expect(server.callsTo('POST', '/v1/circulars/estimate')[0]?.body).toMatchObject({ channels: ['push'] })
  })

  it('Write with AI fills the form when the school has a writer, and is not offered otherwise', async () => {
    serve({ writer: 'ai' })
    await open()
    await fireEvent.press(await screen.findByRole('button', { name: 'Send circular' }))
    await fireEvent.changeText(
      await screen.findByLabelText('What should the message say?'),
      'holiday today because of rain',
    )
    await fireEvent.press(screen.getByRole('button', { name: 'Write message' }))
    await waitFor(() => expect(server.callsTo('POST', '/v1/circulars/draft')).toHaveLength(1))
    expect(server.callsTo('POST', '/v1/circulars/draft')[0]?.body).toEqual({
      prompt: 'holiday today because of rain',
      language: 'en',
      audience: 'All parents',
    })
    expect(await screen.findByDisplayValue('School closed today')).toBeTruthy()
    expect(screen.getByDisplayValue('School is closed today because of heavy rain.')).toBeTruthy()
    expect(server.callsTo('POST', '/v1/circulars')).toHaveLength(0)
  })

  it('no writer, no Write with AI', async () => {
    serve({ writer: null })
    await open()
    await fireEvent.press(await screen.findByRole('button', { name: 'Send circular' }))
    await screen.findByLabelText('Title')
    await waitFor(() => expect(server.callsTo('GET', '/v1/circulars/channels')).toHaveLength(1))
    expect(screen.queryByLabelText('What should the message say?')).toBeNull()
  })
})

describe('Notices', () => {
  it("a circular notification opens the principal's notice", async () => {
    serve()
    await open('/(staff)?circular=c-1')
    expect(await screen.findByText('All staff meet at 3 PM.')).toBeTruthy()
    await waitFor(() => expect(server.callsTo('POST', '/v1/circulars/c-1/read')).toHaveLength(1))
  })
})

describe('composeKey', () => {
  const err = (status: number, code: string) => new ApiError({ status, code: code as never, message: code })
  it('keeps the key until an edit after a definite refusal', () => {
    let n = 0
    const key = composeKey(() => `k${++n}`)
    expect(key.current()).toBe('k1')
    key.edited()
    expect(key.current()).toBe('k1')
    for (const e of [
      err(0, 'network_error'),
      err(408, 'timeout'),
      err(409, 'idempotency_in_progress'),
      err(429, 'rate_limited'),
      err(503, 'unavailable'),
      new Error('x'),
    ]) {
      key.failed(e)
      key.edited()
      expect(key.current()).toBe('k1')
    }
    key.failed(err(422, 'validation_failed'))
    expect(key.current()).toBe('k1')
    key.edited()
    expect(key.current()).toBe('k2')
    key.edited()
    expect(key.current()).toBe('k2')
  })

  it('isStaleDecision leaves out an overlapping retry', () => {
    expect(isStaleDecision(err(409, 'conflict'))).toBe(true)
    expect(isStaleDecision(err(409, 'transition_not_allowed'))).toBe(true)
    expect(isStaleDecision(err(409, 'idempotency_in_progress'))).toBe(false)
    expect(isStaleDecision(err(422, 'idempotency_key_reused'))).toBe(false)
  })
})
