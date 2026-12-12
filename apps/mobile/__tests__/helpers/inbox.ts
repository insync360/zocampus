// The Inbox tests' family and school: the Sharmas (Rahul in 10-A, Ananya in 6-B) at Aarambh, on Thursday 10 Sep 2026.
import AsyncStorage from '@react-native-async-storage/async-storage'
import type { ApiCalendarEntry, ApiInboxCircular, InboxPage } from '@shared/circulars'
import type { ApiFamilyPtm, ApiParentQuery, ApiThread, ThreadsPage } from '@shared/threads'
import { queryClient } from '../../src/api/queryClient'
import { clearTokens, saveTokens } from '../../src/api/tokens'
import { usePendingLink } from '../../src/notificationTaps'
import { useCalendarView } from '../../src/components/inbox/calendarView'
import { usePrefs } from '../../src/store/prefs'
import { appTokens, fakeServer } from './fakeServer'

export const AARAMBH = { subdomain: 'aarambh', name: 'Aarambh Public School' }
export const TODAY = '2026-09-10'

const RAHUL = { id: 'c1', admissionNo: 'APS-1', firstName: 'Rahul', lastName: 'Sharma', sectionLabel: '10-A' }
const ANANYA = { id: 'c2', admissionNo: 'APS-2', firstName: 'Ananya', lastName: 'Sharma', sectionLabel: '6-B' }
export const PRIYA = { id: 's1', employeeId: 'T1', name: 'Priya Sharma' }
export const FARAH = { id: 's2', employeeId: 'T2', name: 'Farah Siddiqui' }

function student(kid: typeof RAHUL, section: { id: string; className: string; sectionName: string }) {
  return {
    id: kid.id,
    admissionNo: kid.admissionNo,
    firstName: kid.firstName,
    lastName: kid.lastName,
    dob: '2012-01-01',
    gender: 'male',
    house: null,
    apaarId: null,
    status: 'active',
    enrolment: {
      id: `enr-${kid.id}`,
      sectionId: section.id,
      section: { ...section, label: kid.sectionLabel },
      rollNo: 12,
      startsOn: '2026-04-01',
    },
    guardians: [],
    lastNoteOn: null,
    createdAt: '2026-04-01T00:00:00Z',
  }
}

/** The longest title a circular can have (120), in Kannada. */
export const LONG_KN_TITLE =
  'ಪೋಷಕ-ಶಿಕ್ಷಕರ ಸಭೆ: ಶನಿವಾರ 12 ಸೆಪ್ಟೆಂಬರ್ ಬೆಳಿಗ್ಗೆ 9 ರಿಂದ ಮಧ್ಯಾಹ್ನ 12:30 ರವರೆಗೆ ಶಾಲೆಯ ಸಭಾಂಗಣದಲ್ಲಿ ತರಗತಿ ಶಿಕ್ಷಕರೊಂದಿಗೆ ಭೇಟಿ'

export function circular(over: Partial<ApiInboxCircular> & { id: string }): ApiInboxCircular {
  return {
    title: 'Notice',
    body: 'Dear parent, please note. More follows.',
    audienceLabel: 'All parents',
    channels: ['push', 'whatsapp'],
    sentAt: '2026-09-09T05:30:00.000Z',
    sentBy: 'Office',
    attachment: null,
    unread: false,
    studentIds: ['c1'],
    templateId: null,
    templateVars: {},
    translations: null,
    ...over,
  }
}

export const CIRCULARS: ApiInboxCircular[] = [
  circular({
    id: 'cir-1',
    title: 'PTM on Saturday',
    body: 'Dear parent, the PTM is on Saturday. Book a slot in the app.',
    unread: true,
    studentIds: ['c1', 'c2'],
    attachment: { fileName: 'PTM-schedule.pdf', contentType: 'application/pdf', sizeBytes: 1000, hasFile: true },
    templateId: 'tpl-ptm-invite',
    templateVars: { date: '2026-09-12' },
    translations: {
      hi: '{student_name} ({class}) की PTM {date} को है।',
      kn: '{student_name} ({class}) ಅವರ PTM {date} ರಂದು.',
    },
  }),
  circular({ id: 'cir-2', title: 'Class 6 picnic', studentIds: ['c2'], sentAt: '2026-09-08T05:30:00.000Z' }),
  circular({ id: 'cir-3', title: 'Sports day', sentAt: '2026-09-01T05:30:00.000Z' }),
]

export function thread(over: Partial<ApiThread> & Pick<ApiThread, 'student' | 'staff'>): ApiThread {
  return { id: null, guardian: null, messages: [], unread: 0, lastMessageAt: null, waiting: false, ...over }
}

export const THREADS: ApiThread[] = [
  thread({
    id: 'th1',
    student: RAHUL,
    staff: PRIYA,
    unread: 1,
    lastMessageAt: '2026-09-09T04:00:00.000Z',
    messages: [
      {
        id: 'm1',
        from: 'parent',
        authorId: 'g1',
        authorName: 'Suresh Sharma',
        text: 'Is the test on Monday?',
        sentAt: '2026-09-09T03:30:00.000Z',
      },
      {
        id: 'm2',
        from: 'staff',
        authorId: 's1',
        authorName: 'Priya Sharma',
        text: 'Yes, chapters 3 and 4.',
        sentAt: '2026-09-09T04:00:00.000Z',
      },
    ],
  }),
  thread({ student: ANANYA, staff: FARAH }),
]

export function query(over: Partial<ApiParentQuery> & { id: string; number: number }): ApiParentQuery {
  return {
    ref: `Q-${over.number}`,
    student: RAHUL,
    guardian: { id: 'g1', name: 'Suresh Sharma' },
    category: 'Fees',
    status: 'in_progress',
    assignee: null,
    raisedAt: '2026-09-07T05:00:00.000Z',
    updatedAt: '2026-09-08T05:00:00.000Z',
    resolvedAt: null,
    ageHours: 20,
    pill: 'good',
    messages: [
      {
        id: `${over.id}-m1`,
        from: 'parent',
        author: 'Suresh Sharma',
        text: 'Term 3 receipt is missing.',
        sentAt: '2026-09-07T05:00:00.000Z',
      },
    ],
    ...over,
  }
}

export const QUERIES: ApiParentQuery[] = [
  query({ id: 'q24', number: 1024 }),
  query({ id: 'q21', number: 1021, category: 'Transport', status: 'resolved', updatedAt: '2026-08-30T05:00:00.000Z' }),
  query({ id: 'q30', number: 1030, student: ANANYA, category: 'Academics', updatedAt: '2026-09-09T05:00:00.000Z' }),
]

export const CALENDAR: ApiCalendarEntry[] = [
  {
    id: 'ev-ptm',
    title: 'Parent-teacher meeting',
    date: '2026-09-12',
    endDate: null,
    type: 'ptm',
    audience: 'All parents',
    source: 'event',
    addedHere: false,
    holidayKind: null,
  },
  {
    id: 'hol-1',
    title: 'Ganesh Chaturthi',
    date: '2026-09-14',
    endDate: null,
    type: 'holiday',
    audience: 'Whole school',
    source: 'holiday',
    addedHere: false,
    holidayKind: 'festival',
  },
  {
    id: 'ev-ut2',
    title: 'Unit Test 2',
    date: '2026-09-15',
    endDate: null,
    type: 'exam',
    audience: 'Whole school',
    source: 'event',
    addedHere: false,
    holidayKind: null,
  },
  {
    id: 'ev-fee',
    title: 'Term 3 fee due',
    date: '2026-09-15',
    endDate: null,
    type: 'fee_due',
    audience: 'All parents',
    source: 'event',
    addedHere: false,
    holidayKind: null,
  },
  {
    id: 'hol-2',
    title: 'Dussehra holidays',
    date: '2026-10-19',
    endDate: '2026-10-24',
    type: 'holiday',
    audience: 'Whole school',
    source: 'holiday',
    addedHere: false,
    holidayKind: 'festival',
  },
]

export const PTM: ApiFamilyPtm = {
  eventId: 'ev-ptm',
  title: 'Parent-teacher meeting',
  date: '2026-09-12',
  start: '09:00',
  end: '10:00',
  slotMinutes: 15,
  teachers: [{ ...PRIYA, designation: 'TGT', classLabel: '10-A' }],
  sections: [{ id: 'sec-10a', className: '10', sectionName: 'A' }],
  invitedAt: '2026-09-05T05:00:00.000Z',
  taken: { s1: ['09:15'] },
  bookings: [],
}

/** What the fake server holds: its GETs answer from here, so a test's write handler changes what a refetch sees. */
export interface FamilyState {
  inbox: InboxPage
  threads: ThreadsPage
  queries: ApiParentQuery[]
  ptms: ApiFamilyPtm[]
}

export type Server = ReturnType<typeof fakeServer> & { state: FamilyState }

/** A signed-in parent with both children and the Inbox's data; Rahul is selected. */
export async function setUpFamily(
  opts: { language?: 'en' | 'hi' | 'kn' | 'te'; canMessageNow?: boolean } = {},
): Promise<Server> {
  await AsyncStorage.clear()
  await clearTokens()
  queryClient.clear()
  usePendingLink.setState({ link: null })
  useCalendarView.getState().reset()
  usePrefs.setState({
    language: opts.language ?? 'en',
    school: AARAMBH,
    role: 'parent',
    roles: ['parent'],
    selectedChildId: 'c1',
  })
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
      children: [
        { id: 'c1', admissionNo: 'APS-1', name: 'Rahul Sharma' },
        { id: 'c2', admissionNo: 'APS-2', name: 'Ananya Sharma' },
      ],
      permissions: {},
      session: { method: 'otp', expiresAt: '2027-12-05T00:00:00Z', idleExpiresAt: '2027-06-05T00:00:00Z' },
      today: TODAY,
    },
  }))
  server.on('GET', '/v1/students', () => ({
    status: 200,
    body: {
      items: [
        student(RAHUL, { id: 'sec-10a', className: '10', sectionName: 'A' }),
        student(ANANYA, { id: 'sec-6b', className: '6', sectionName: 'B' }),
      ],
      total: 2,
      page: 1,
      limit: 100,
    },
  }))
  const state: FamilyState = JSON.parse(
    JSON.stringify({
      inbox: { entries: CIRCULARS, unread: CIRCULARS.filter((c) => c.unread).length },
      threads: { threads: THREADS, canMessageNow: opts.canMessageNow ?? true },
      queries: QUERIES,
      ptms: [PTM],
    }),
  ) as FamilyState
  server.on('GET', '/v1/circulars/inbox', () => ({ status: 200, body: state.inbox }))
  server.on('GET', '/v1/threads', () => ({ status: 200, body: state.threads }))
  server.on('POST', '/v1/threads/th1/read', () => ({ status: 200, body: { id: 'th1', unread: 0 } }))
  server.on('GET', '/v1/queries', () => ({ status: 200, body: state.queries }))
  server.on('GET', '/v1/calendar', () => ({ status: 200, body: CALENDAR }))
  server.on('GET', '/v1/ptm/family', () => ({ status: 200, body: state.ptms }))
  globalThis.fetch = server.fetch as unknown as typeof fetch
  return Object.assign(server, { state })
}

export function tearDown(): void {
  queryClient.clear()
  usePendingLink.setState({ link: null })
  useCalendarView.getState().reset()
}

/** A promise the test resolves itself: a server answer that waits. */
export function gate(): { wait: Promise<void>; open: () => void } {
  let open = () => undefined as void
  const wait = new Promise<void>((resolve) => {
    open = resolve
  })
  return { wait, open }
}
