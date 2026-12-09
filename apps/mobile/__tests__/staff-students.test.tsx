// The teacher's Students tab: the class list, a student's profile (fee section only when the school's field rule
// allows it), deciding a parent's leave request, and the parent message threads.
import AsyncStorage from '@react-native-async-storage/async-storage'
import { act, fireEvent, renderRouter, screen, waitFor } from 'expo-router/testing-library'
import { router } from 'expo-router'
import { AppState, BackHandler } from 'react-native'
import { queryClient } from '../src/api/queryClient'
import { clearTokens, saveTokens } from '../src/api/tokens'
import { resetOutboxForTests } from '../src/data/staff/outbox'
import { usePendingLink } from '../src/notificationTaps'
import { usePrefs } from '../src/store/prefs'
import { StudentProfile } from '../src/components/staff/StudentProfile'
import { appTokens, fail, fakeServer } from './helpers/fakeServer'
import { newClient } from './helpers/laneAScreen'
import { render } from '@testing-library/react-native'
import { QueryClientProvider } from '@tanstack/react-query'
import { RoleProvider, ToastProvider } from '../src/ui'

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
const SECTION = { id: 'sec-10a', className: '10', sectionName: 'A', label: '10-A' }

const student = (id: string, first: string, roll: number) => ({
  id,
  admissionNo: `APS-${roll}`,
  firstName: first,
  lastName: 'Sharma',
  dob: '2012-01-01',
  gender: 'M',
  house: 'Red',
  apaarId: null,
  status: 'active',
  enrolment: { id: `e-${id}`, sectionId: SECTION.id, section: SECTION, rollNo: roll, startsOn: '2026-04-01' },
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

const LEAVE = {
  id: 'lv1',
  student: {
    id: 'st1',
    admissionNo: 'APS-12',
    firstName: 'Rahul',
    lastName: 'Sharma',
    rollNo: 12,
    sectionId: SECTION.id,
  },
  from: '2026-12-02',
  to: '2026-12-03',
  reason: 'Sick',
  note: null,
  status: 'pending',
  appliedAt: '2026-12-01T05:00:00Z',
  appliedOn: '2026-12-01',
  appliedBy: { guardianId: 'g1', name: 'Suresh Sharma' },
  decidedAt: null,
  decidedBy: null,
}

const THREAD = {
  id: 'th1',
  student: { id: 'st1', admissionNo: 'APS-12', firstName: 'Rahul', lastName: 'Sharma', sectionLabel: '10-A' },
  staff: { id: 'st-1', employeeId: 'T1', name: 'Priya Sharma' },
  guardian: { id: 'g1', name: 'Suresh Sharma' },
  messages: [
    {
      id: 'm1',
      from: 'parent',
      authorId: 'g1',
      authorName: 'Suresh Sharma',
      text: 'Is the test on Monday?',
      sentAt: '2026-12-05T04:00:00.000Z',
    },
  ],
  unread: 1,
  lastMessageAt: '2026-12-05T04:00:00.000Z',
  waiting: true,
}

let server: ReturnType<typeof fakeServer>

function serve({ feeRule = false, canMessageNow = true }: { feeRule?: boolean; canMessageNow?: boolean } = {}) {
  server.on('GET', '/v1/app/config', () => ({ status: 200, body: { minVersionCode: 1 } }))
  server.on('GET', '/v1/me', () => ({
    status: 200,
    body: {
      user: { id: 'u-t', name: 'Priya Sharma', phone: null, email: null },
      school: AARAMBH,
      roles: [{ role: 'teacher', scope: 'own_sections' }],
      activeRole: 'teacher',
      today: '2026-12-06',
      staff: { id: 'st-1', employeeId: 'T1', name: 'Priya Sharma', designation: 'TGT' },
      children: [],
      permissions: {
        scope: 'own_sections',
        modules: {},
        fields: feeRule ? { fee_dues: true } : { fee_dues: false },
        actions: [],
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
  server.on('GET', '/v1/sections', () => ({
    status: 200,
    body: [{ ...SECTION, academicYearId: 'y', room: null, classTeacherId: 'st-1', classSortOrder: 10 }],
  }))
  server.on('GET', '/v1/students', () => ({
    status: 200,
    body: { items: [student('st1', 'Rahul', 12), student('st2', 'Kiara', 22)], total: 2, page: 1, limit: 100 },
  }))
  server.on('GET', '/v1/dashboard/students', () => ({
    status: 200,
    body: {
      today: '2026-12-06',
      from: '2026-04-01',
      threshold: 75,
      shows: { attendance: true, feeStatus: feeRule },
      students: [
        {
          studentId: 'st1',
          admissionNo: 'APS-12',
          attendancePct: 94,
          attendanceDays: 100,
          ...(feeRule ? { feeStatus: 'due' } : {}),
        },
        {
          studentId: 'st2',
          admissionNo: 'APS-22',
          attendancePct: 70,
          attendanceDays: 100,
          ...(feeRule ? { feeStatus: 'paid' } : {}),
        },
      ],
    },
  }))
  let status = 'pending'
  server.on('GET', '/v1/attendance/leave', () => ({
    status: 200,
    body: {
      items: [{ ...LEAVE, status, decidedAt: status === 'pending' ? null : '2026-12-06T04:00:00Z' }],
      total: 1,
      page: 1,
      limit: 100,
    },
  }))
  server.on('POST', '/v1/attendance/leave/lv1/decision', (call) => {
    status = (call.body as { decision: string }).decision
    return { status: 200, body: { ...LEAVE, status } }
  })
  server.on('GET', '/v1/attendance/students/st1/days', () => ({
    status: 200,
    body: {
      student: {},
      from: '2026-12-01',
      to: '2026-12-06',
      days: [
        {
          date: '2026-12-01',
          period: null,
          status: 'present',
          markedAt: '08:55',
          markedBy: { id: 'st-1', name: 'Priya' },
        },
      ],
    },
  }))
  server.on('GET', '/v1/students/st1/results', () => ({
    status: 200,
    body: {
      studentId: 'st1',
      sectionId: SECTION.id,
      results: [],
      pending: [],
      gradingScheme: 'cbse',
      refs: { sections: [], subjects: [], teachers: [] },
    },
  }))
  server.on('GET', '/v1/homework', () => ({
    status: 200,
    body: {
      homework: [
        { id: 'hw1', doneStudentIds: ['st1'] },
        { id: 'hw2', doneStudentIds: [] },
      ],
      refs: { sections: [], subjects: [], teachers: [] },
      nextCursor: null,
    },
  }))
  const thread = structuredClone(THREAD)
  server.on('GET', '/v1/threads', () => ({ status: 200, body: { threads: [thread], canMessageNow } }))
  server.on('POST', '/v1/threads/th1/read', () => ({ status: 200, body: { id: 'th1', unread: 0 } }))
  server.on('POST', '/v1/threads/th1/messages', (call) => {
    const message = {
      id: 'm2',
      from: 'staff' as const,
      authorId: 'st-1',
      authorName: 'Priya Sharma',
      text: (call.body as { text: string }).text,
      sentAt: '2026-12-06T05:00:00.000Z',
    }
    thread.messages.push(message as never)
    thread.waiting = false
    return { status: 201, body: { ...thread, messages: [message] } }
  })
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
  usePrefs.setState({ language: 'en', school: AARAMBH, role: 'teacher', roles: ['teacher'], selectedChildId: null })
  await saveTokens(appTokens(1, 'teacher'))
})

afterEach(() => {
  resetOutboxForTests()
  queryClient.clear()
  usePendingLink.setState({ link: null })
})

async function openRahul() {
  await renderRouter('./app', { initialUrl: '/(staff)/students' })
  await fireEvent.press(await screen.findByRole('button', { name: 'Open Rahul Sharma' }))
  await screen.findByText('Admission no. APS-12')
}

describe('students list and profile', () => {
  it('lists the class with attendance pills and the guardian can be called', async () => {
    serve()
    await renderRouter('./app', { initialUrl: '/(staff)/students' })
    expect(await screen.findByRole('button', { name: 'Open Rahul Sharma' })).toBeTruthy()
    expect(screen.getByText('94%')).toBeTruthy()
    expect(screen.getByText('70%')).toBeTruthy()
    expect(screen.getByLabelText('Leave request to review')).toBeTruthy()
    expect(screen.getByLabelText('Parent message waiting')).toBeTruthy()
    await fireEvent.press(screen.getByRole('button', { name: 'Open Rahul Sharma' }))
    expect(await screen.findByRole('button', { name: 'Call: Suresh Sharma' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'WhatsApp: Suresh Sharma' })).toBeTruthy()
    // Homework: 1 of 2 ticked.
    expect(await screen.findByText('1 of 2 marked done')).toBeTruthy()
  })

  it('fee section hidden without field rule', async () => {
    serve({ feeRule: false })
    await openRahul()
    expect(await screen.findByText('Fee details are visible to the office')).toBeTruthy()
    expect(screen.queryByText('Due')).toBeNull()
  })

  it('fee status shows when the field rule allows it', async () => {
    serve({ feeRule: true })
    await openRahul()
    expect(await screen.findByText('Due')).toBeTruthy()
    expect(screen.queryByText('Fee details are visible to the office')).toBeNull()
  })

  it('approve leave updates request', async () => {
    serve()
    await openRahul()
    await fireEvent.press(await screen.findByRole('tab', { name: /^Leave requests/ }))
    await fireEvent.press(await screen.findByRole('button', { name: /^Approve:/ }))
    await waitFor(() => expect(server.callsTo('POST', '/v1/attendance/leave/lv1/decision')).toHaveLength(1))
    const [call] = server.callsTo('POST', '/v1/attendance/leave/lv1/decision')
    expect(call?.body).toEqual({ decision: 'approved' })
    expect(call?.headers['idempotency-key']).toBeTruthy()
    // The list refetches: the request now shows as decided and its buttons are gone.
    expect(await screen.findByText('Approved')).toBeTruthy()
    expect(screen.queryByRole('button', { name: /^Approve:/ })).toBeNull()
  })

  it('declining sends declined', async () => {
    serve()
    await openRahul()
    await fireEvent.press(await screen.findByRole('tab', { name: /^Leave requests/ }))
    await fireEvent.press(await screen.findByRole('button', { name: /^Decline:/ }))
    await waitFor(() =>
      expect(server.callsTo('POST', '/v1/attendance/leave/lv1/decision')[0]?.body).toEqual({ decision: 'declined' }),
    )
  })

  it('a decision someone else already made is shown plainly and the list refreshes', async () => {
    serve()
    server.on('POST', '/v1/attendance/leave/lv1/decision', () => fail(409, 'conflict'))
    await openRahul()
    await fireEvent.press(await screen.findByRole('tab', { name: /^Leave requests/ }))
    await fireEvent.press(await screen.findByRole('button', { name: /^Approve:/ }))
    expect(await screen.findByText(/Someone already decided this request/)).toBeTruthy()
    await waitFor(() => expect(server.callsTo('GET', '/v1/attendance/leave').length).toBeGreaterThan(2))
  })
})

describe('safety rules', () => {
  it('an unknown fee status shows no fee pill', async () => {
    serve({ feeRule: true })
    server.on('GET', '/v1/dashboard/students', () => ({
      status: 200,
      body: {
        today: '2026-12-06',
        from: '2026-04-01',
        threshold: 75,
        shows: { attendance: true, feeStatus: true },
        students: [
          { studentId: 'st1', admissionNo: 'APS-12', attendancePct: 94, attendanceDays: 100, feeStatus: 'mystery' },
        ],
      },
    }))
    await openRahul()
    await screen.findByText('1 of 2 marked done')
    for (const label of ['Overdue', 'Due', 'All paid']) expect(screen.queryByText(label)).toBeNull()
  })

  it('malformed and short numbers hide Call and WhatsApp', async () => {
    serve()
    server.on('GET', '/v1/students', () => ({
      status: 200,
      body: {
        items: [
          {
            ...student('st1', 'Rahul', 12),
            guardians: [
              {
                id: 'g1',
                name: 'Short One',
                relation: 'father',
                isPrimary: true,
                phone: '12345',
                language: 'en',
                hasWhatsapp: true,
              },
              {
                id: 'g2',
                name: 'Junk Two',
                relation: 'mother',
                isPrimary: false,
                phone: '+0-abc',
                language: 'en',
                hasWhatsapp: true,
              },
              {
                id: 'g3',
                name: 'Ten Digit',
                relation: 'guardian',
                isPrimary: false,
                phone: '98450 22187',
                language: 'en',
                hasWhatsapp: true,
              },
            ],
          },
        ],
        total: 1,
        page: 1,
        limit: 100,
      },
    }))
    await openRahul()
    expect(await screen.findByRole('button', { name: 'Call: Ten Digit' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Call: Short One' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'WhatsApp: Short One' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Call: Junk Two' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'WhatsApp: Junk Two' })).toBeNull()
  })

  function backPresses() {
    type Handler = Parameters<typeof BackHandler.addEventListener>[1]
    const listeners = new Set<Handler>()
    const spy = jest.spyOn(BackHandler, 'addEventListener').mockImplementation((_event, handler) => {
      listeners.add(handler)
      return { remove: () => void listeners.delete(handler) }
    })
    // As Android does: the newest listener first, until one takes the press.
    const press = () => [...listeners].reverse().some((handler) => handler({} as Parameters<Handler>[0]) === true)
    return { press, count: () => listeners.size, restore: () => spy.mockRestore() }
  }

  it('hardware Back closes an open profile, and is not consumed when nothing is open', async () => {
    serve()
    const back = backPresses()
    await renderRouter('./app', { initialUrl: '/(staff)/students' })
    await screen.findByRole('button', { name: 'Open Rahul Sharma' })
    // The tab itself takes no Back while nothing is open: the Back row's listener is only there with a profile open.
    const idle = back.count()
    await fireEvent.press(screen.getByRole('button', { name: 'Open Rahul Sharma' }))
    await screen.findByText('Admission no. APS-12')
    expect(back.count()).toBe(idle + 1)
    let taken = false
    await act(async () => void (taken = back.press()))
    expect(taken).toBe(true)
    await waitFor(() => expect(back.count()).toBe(idle))
    expect(await screen.findByRole('button', { name: 'Open Rahul Sharma' })).toBeTruthy()
    back.restore()
  })

  it('Back is not consumed while the tab is not in front', async () => {
    serve()
    const back = backPresses()
    await renderRouter('./app', { initialUrl: '/(staff)/students' })
    await fireEvent.press(await screen.findByRole('button', { name: 'Open Rahul Sharma' }))
    await screen.findByText('Admission no. APS-12')
    await act(async () => router.navigate('/(staff)'))
    let taken = true
    await act(async () => void (taken = back.press()))
    expect(taken).toBe(false)
    back.restore()
  })
})

describe('profile is reusable read-only', () => {
  it('readOnly shows requests as waiting, with no Approve or Decline', async () => {
    serve()
    await render(
      <QueryClientProvider client={newClient()}>
        <ToastProvider>
          <RoleProvider role="principal">
            <StudentProfile student={student('st1', 'Rahul', 12) as never} today="2026-12-06" readOnly />
          </RoleProvider>
        </ToastProvider>
      </QueryClientProvider>,
    )
    await fireEvent.press(await screen.findByRole('tab', { name: /^Leave requests/ }))
    expect(await screen.findByText('Waiting for class teacher')).toBeTruthy()
    expect(screen.queryByRole('button', { name: /^Approve:/ })).toBeNull()
    expect(screen.queryByRole('button', { name: /^Decline:/ })).toBeNull()
  })
})

describe('parent messages', () => {
  it('reply to parent thread', async () => {
    serve()
    await renderRouter('./app', { initialUrl: '/(staff)/students?tab=messages' })
    await fireEvent.press(await screen.findByRole('button', { name: /^Suresh Sharma, Rahul, 10-A/ }))
    await screen.findByText('Is the test on Monday?')
    // Opening the thread reads it.
    await waitFor(() => expect(server.callsTo('POST', '/v1/threads/th1/read')).toHaveLength(1))
    await fireEvent.changeText(screen.getByLabelText('Reply to Suresh Sharma'), 'Yes, chapters 3 and 4.')
    await fireEvent.press(screen.getByRole('button', { name: 'Send reply' }))
    expect(await screen.findByText('Yes, chapters 3 and 4.')).toBeTruthy()
    const [call] = server.callsTo('POST', '/v1/threads/th1/messages')
    expect(call?.body).toEqual({ text: 'Yes, chapters 3 and 4.' })
    expect(call?.headers['idempotency-key']).toBeTruthy()
    expect(screen.getByText('Is the test on Monday?')).toBeTruthy()
  })

  it('outside messaging hours the reply box gives way to the note', async () => {
    serve({ canMessageNow: false })
    await renderRouter('./app', { initialUrl: '/(staff)/students?tab=messages' })
    await fireEvent.press(await screen.findByRole('button', { name: /^Suresh Sharma, Rahul, 10-A/ }))
    expect(await screen.findByText('Messaging opens at 9:00 AM on the next school day.')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Send reply' })).toBeNull()
  })

  it('blocks over 2000 characters', async () => {
    serve()
    await renderRouter('./app', { initialUrl: '/(staff)/students?tab=messages' })
    await fireEvent.press(await screen.findByRole('button', { name: /^Suresh Sharma, Rahul, 10-A/ }))
    await fireEvent.changeText(await screen.findByLabelText('Reply to Suresh Sharma'), 'a'.repeat(2001))
    expect(screen.getByText('2001 / 2000')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Send reply' }).props.accessibilityState).toMatchObject({
      disabled: true,
    })
  })

  it('messages link opens thread list', async () => {
    serve()
    usePendingLink.getState().set('/staff?messages=open')
    const r = await renderRouter('./app', { initialUrl: '/(staff)' })
    await waitFor(() => expect(r.getPathname()).toBe('/students'))
    expect(r.getSearchParams()).toMatchObject({ tab: 'messages' })
    expect(await screen.findByRole('button', { name: /^Suresh Sharma, Rahul, 10-A/ })).toBeTruthy()
  })
})
