// The teacher's Class tab: the class and subject picker, syllabus progress in steps of 5, the homework list with
// "seen by N of M parents", and Post homework with an attachment (ticket, then the upload, then the post).
import AsyncStorage from '@react-native-async-storage/async-storage'
import { fireEvent, renderRouter, screen, waitFor } from 'expo-router/testing-library'
import { AppState } from 'react-native'
import { MAX_HOMEWORK_ATTACHMENT_BYTES } from '@shared/learning'
import type { TeacherTimetable } from '@shared/timetable'
import { queryClient } from '../src/api/queryClient'
import { clearTokens, saveTokens } from '../src/api/tokens'
import { attachmentProblem, classSubjectsOf, stepProgress, uploads } from '../src/data/staff/class'
import { resetOutboxForTests } from '../src/data/staff/outbox'
import { chooseFile, readFileBody, takePhoto } from '../src/data/staff/pickers'
import { usePendingLink } from '../src/notificationTaps'
import { usePrefs } from '../src/store/prefs'
import { appTokens, fakeServer } from './helpers/fakeServer'

jest.setTimeout(60_000)

jest.mock('../src/data/staff/pickers', () => ({
  chooseFile: jest.fn(),
  takePhoto: jest.fn(),
  readFileBody: jest.fn(),
}))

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
const TODAY = '2026-12-09' // a Wednesday

const REFS = {
  sections: [
    { id: 'sec-10a', className: '10', sectionName: 'A', label: '10-A' },
    { id: 'sec-9b', className: '9', sectionName: 'B', label: '9-B' },
  ],
  subjects: [
    { id: 'sub-mat', code: 'MAT', name: 'Mathematics', shortName: 'Maths' },
    { id: 'sub-sci', code: 'SCI', name: 'Science', shortName: null },
  ],
  teachers: [{ id: 't-priya', employeeId: 'T1', name: 'Priya Sharma' }],
}

const chapter = (
  id: string,
  position: number,
  title: string,
  progressPct: number,
  over: Record<string, unknown> = {},
) => ({
  id,
  position,
  title,
  targetStart: '2026-11-01',
  targetEnd: '2026-11-30',
  actualEnd: progressPct >= 100 ? '2026-11-28' : null,
  progressPct,
  status: progressPct >= 100 ? 'completed' : progressPct > 0 ? 'in_progress' : 'not_started',
  note: null,
  ...over,
})

const plan = (
  id: string,
  sectionId: string,
  subjectId: string,
  chapters: unknown[],
  over: Record<string, unknown> = {},
) => ({
  id,
  sectionId,
  subjectId,
  teacherId: 't-priya',
  lastUpdated: '2026-12-08',
  tracked: false,
  expectedPct: 75,
  actualPct: 61,
  gap: 14,
  behind: true,
  stale: false,
  chapters,
  ...over,
})

const PLANS = {
  today: TODAY,
  weekStart: '2026-12-07',
  refs: REFS,
  plans: [
    plan('plan-mat', 'sec-10a', 'sub-mat', [
      chapter('ch-1', 1, 'Real Numbers', 100),
      chapter('ch-2', 2, 'Quadratic Equations', 60),
    ]),
    plan('plan-sci', 'sec-9b', 'sub-sci', [chapter('ch-9', 1, 'Motion', 20)], {
      expectedPct: 30,
      actualPct: 20,
      gap: 10,
      behind: false,
    }),
  ],
}

const slot = (id: string, sectionId: string, subjectId: string, day: number, period: number) => ({
  id,
  sectionId,
  day,
  period,
  subjectId,
  teacherId: 't-priya',
  room: null,
  startTime: '09:00',
  endTime: '09:40',
})

const TIMETABLE = {
  teacherId: 't-priya',
  bells: [],
  sections: [
    { id: 'sec-10a', className: '10', sectionName: 'A', room: 'R1', classTeacherId: 't-priya' },
    { id: 'sec-9b', className: '9', sectionName: 'B', room: 'R2', classTeacherId: null },
  ],
  subjects: [
    { id: 'sub-mat', name: 'Mathematics', code: 'MAT', shortName: 'Maths' },
    { id: 'sub-sci', name: 'Science', code: 'SCI', shortName: null },
  ],
  teachers: [],
  slots: [
    slot('s1', 'sec-9b', 'sub-sci', 1, 2),
    slot('s2', 'sec-10a', 'sub-mat', 1, 3),
    slot('s3', 'sec-10a', 'sub-mat', 2, 3),
  ],
  coverSlots: [],
  substitutions: [],
}

const homework = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  sectionId: 'sec-10a',
  subjectId: 'sub-mat',
  teacherId: 't-priya',
  title: `Exercise ${id}`,
  description: '',
  dueDate: '2026-12-11',
  postedAt: '2026-12-08T16:10',
  attachment: null,
  seen: 31,
  total: 40,
  ...over,
})

let server: ReturnType<typeof fakeServer>
let order: string[]

function serveClass() {
  server.on('GET', '/v1/app/config', () => ({ status: 200, body: { minVersionCode: 1 } }))
  server.on('GET', '/v1/me', () => ({
    status: 200,
    body: {
      user: { id: 'u-t', name: 'Priya Sharma', phone: null, email: null },
      school: AARAMBH,
      roles: [{ role: 'teacher', scope: 'own_sections' }],
      activeRole: 'teacher',
      staff: { id: 'st-1', employeeId: 'T1', name: 'Priya Sharma', designation: 'TGT' },
      children: [],
      permissions: { scope: 'own_sections', modules: {}, fields: {}, actions: [] },
      session: { method: 'password', expiresAt: '2027-12-05T00:00:00Z', idleExpiresAt: '2027-06-05T00:00:00Z' },
      today: TODAY,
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
  server.on('GET', '/v1/timetable/me', () => ({ status: 200, body: TIMETABLE }))
  server.on('GET', '/v1/syllabus/plans', () => ({ status: 200, body: PLANS }))
  server.on('GET', '/v1/homework', (call) => {
    const sectionId = new URLSearchParams(call.query).get('sectionId')
    const list =
      sectionId === 'sec-10a'
        ? [homework('hw1'), homework('hw-eng', { subjectId: 'sub-sci', title: 'Other subject' })]
        : []
    return { status: 200, body: { homework: list, refs: REFS, nextCursor: null } }
  })
}

async function open(url = '/(staff)/class') {
  usePrefs.setState({ language: 'en', school: AARAMBH, role: 'teacher', roles: ['teacher'], selectedChildId: null })
  await saveTokens(appTokens(1, 'teacher'))
  return renderRouter('./app', { initialUrl: url })
}

const mocked = <T extends (...args: never[]) => unknown>(fn: T) => fn as unknown as jest.Mock

beforeEach(async () => {
  resetOutboxForTests()
  await AsyncStorage.clear()
  await clearTokens()
  queryClient.clear()
  order = []
  server = fakeServer()
  globalThis.fetch = server.fetch as unknown as typeof fetch
  jest
    .mocked(AppState.addEventListener)
    .mockImplementation((() => ({ remove: () => undefined })) as unknown as typeof AppState.addEventListener)
  mocked(chooseFile).mockReset()
  mocked(takePhoto).mockReset()
  mocked(readFileBody)
    .mockReset()
    .mockImplementation(async () => ({ body: 'file-bytes', size: 1234 }))
  uploads.fetch = jest.fn(async () => {
    order.push('upload')
    return { status: 200 }
  }) as unknown as typeof uploads.fetch
  serveClass()
})

afterEach(() => {
  resetOutboxForTests()
  queryClient.clear()
  usePendingLink.setState({ link: null })
})

describe('class rules', () => {
  it('moves progress in steps of 5 and stays within 0 to 100', () => {
    expect(stepProgress(60, 1)).toBe(65)
    expect(stepProgress(62, 1)).toBe(65)
    expect(stepProgress(62, -1)).toBe(60)
    expect(stepProgress(100, 1)).toBe(100)
    expect(stepProgress(3, -1)).toBe(0)
  })

  it('checks an attachment against the shared type and size limits', () => {
    expect(attachmentProblem({ name: 'a.pdf', mimeType: 'application/pdf', size: 10 })).toBeNull()
    expect(attachmentProblem({ name: 'a.JPG', mimeType: null, size: 10 })).toBeNull()
    expect(attachmentProblem({ name: 'a.docx', mimeType: 'application/msword', size: 10 })).toBe('type')
    expect(
      attachmentProblem({ name: 'a.pdf', mimeType: 'application/pdf', size: MAX_HOMEWORK_ATTACHMENT_BYTES + 1 }),
    ).toBe('size')
    expect(attachmentProblem({ name: 'a.pdf', mimeType: 'application/pdf', size: 0 })).toBe('size')
    // A size the phone doesn't report is refused rather than read into memory.
    expect(attachmentProblem({ name: 'a.pdf', mimeType: 'application/pdf', size: null })).toBe('size')
  })

  it("lists the teacher's classes from her timetable, higher classes first", () => {
    const list = classSubjectsOf(TIMETABLE as unknown as TeacherTimetable)
    expect(list.map((c) => `${c.sectionLabel} ${c.subjectShort}`)).toEqual(['10-A Maths', '9-B Science'])
    expect(list[0]?.isClassTeacher).toBe(true)
  })
})

describe('staff class', () => {
  it('shows seen by N of M parents and the behind state', async () => {
    await open()
    expect(await screen.findByText('Quadratic Equations')).toBeTruthy()
    expect(screen.getByText('14% behind')).toBeTruthy()
    await fireEvent.press(screen.getByRole('tab', { name: /^Homework/ }))
    expect(await screen.findByText('Exercise hw1')).toBeTruthy()
    expect(screen.getByText('Seen by 31 of 40 parents')).toBeTruthy()
    // Only this subject's homework.
    expect(screen.queryByText('Other subject')).toBeNull()
  })

  it('progress saves in steps of 5', async () => {
    server.on('POST', '/v1/syllabus/plans/plan-mat/chapters/ch-2/progress', (call) => {
      const { progressPct } = call.body as { progressPct: number }
      const next = PLANS.plans[0]!
      return {
        status: 200,
        body: {
          today: TODAY,
          weekStart: PLANS.weekStart,
          refs: REFS,
          plan: {
            ...next,
            chapters: [next.chapters[0], chapter('ch-2', 2, 'Quadratic Equations', progressPct)],
            actualPct: 70,
          },
        },
      }
    })
    await open()
    await fireEvent.press(await screen.findByRole('button', { name: /Quadratic Equations/ }))
    expect(await screen.findByText('60%')).toBeTruthy()
    for (let i = 0; i < 3; i += 1) await fireEvent.press(screen.getByRole('button', { name: 'More by 5' }))
    expect(screen.getByText('75%')).toBeTruthy()
    await fireEvent.press(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() =>
      expect(server.callsTo('POST', '/v1/syllabus/plans/plan-mat/chapters/ch-2/progress')).toHaveLength(1),
    )
    const call = server.callsTo('POST', '/v1/syllabus/plans/plan-mat/chapters/ch-2/progress')[0]!
    expect(call.body).toEqual({ progressPct: 75, note: '' })
    expect(call.headers['idempotency-key']).toBeTruthy()
    // The chapter now reads 75%.
    expect(await screen.findByText('Progress saved')).toBeTruthy()
    expect(screen.queryByText('Save')).toBeNull()
  })

  it('a failed progress save retries with the same key, a changed value gets a new one', async () => {
    let n = 0
    server.on('POST', '/v1/syllabus/plans/plan-mat/chapters/ch-2/progress', () => {
      n += 1
      return n <= 2
        ? { status: 500, body: { error: { code: 'internal', message: 'x' } } }
        : { status: 200, body: { today: TODAY, weekStart: PLANS.weekStart, refs: REFS, plan: PLANS.plans[0] } }
    })
    const keys = () =>
      server
        .callsTo('POST', '/v1/syllabus/plans/plan-mat/chapters/ch-2/progress')
        .map((c) => c.headers['idempotency-key'])
    await open()
    await fireEvent.press(await screen.findByRole('button', { name: /Quadratic Equations/ }))
    await fireEvent.press(await screen.findByRole('button', { name: 'More by 5' }))
    await fireEvent.press(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(keys()).toHaveLength(1))
    await screen.findByText("Progress wasn't saved")
    await fireEvent.press(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(keys()).toHaveLength(2))
    expect(keys()[1]).toBe(keys()[0])
    await screen.findByText("Progress wasn't saved")
    await fireEvent.press(screen.getByRole('button', { name: 'More by 5' }))
    await fireEvent.press(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(keys()).toHaveLength(3))
    expect(keys()[2]).not.toBe(keys()[1])
  })

  it('an unknown subject on a known section opens the section first subject', async () => {
    await open('/(staff)/class?section=sec-9b&subject=sub-nope')
    expect(await screen.findByText('Motion')).toBeTruthy()
  })

  it('post homework uploads then creates', async () => {
    mocked(chooseFile).mockResolvedValue({
      uri: 'file:///work.pdf',
      name: 'work.pdf',
      mimeType: 'application/pdf',
      size: 1234,
    })
    server.on('POST', '/v1/homework/attachments', () => {
      order.push('ticket')
      return {
        status: 200,
        body: {
          uploadId: 'up-1',
          method: 'PUT',
          url: 'https://files.example/up-1',
          headers: { 'Content-Type': 'application/pdf' },
          expiresAt: '2026-12-09T10:00:00Z',
        },
      }
    })
    server.on('POST', '/v1/homework', () => {
      order.push('post')
      return { status: 201, body: homework('hw-new', { title: 'Chapter 5 sums' }) }
    })
    await open('/(staff)/class?tab=homework')
    await fireEvent.press(await screen.findByRole('button', { name: 'Post homework' }))
    await fireEvent.changeText(await screen.findByLabelText('Title'), 'Chapter 5 sums')
    await fireEvent.press(screen.getByRole('button', { name: 'Choose a file' }))
    expect(await screen.findByText('work.pdf')).toBeTruthy()
    await fireEvent.press(screen.getByRole('button', { name: 'Post' }))
    await waitFor(() => expect(order).toEqual(['ticket', 'upload', 'post']))
    expect(server.callsTo('POST', '/v1/homework/attachments')[0]?.body).toEqual({
      fileName: 'work.pdf',
      contentType: 'application/pdf',
      sizeBytes: 1234,
    })
    expect(uploads.fetch).toHaveBeenCalledWith('https://files.example/up-1', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/pdf' },
      body: 'file-bytes',
    })
    expect(server.callsTo('POST', '/v1/homework')[0]?.body).toEqual({
      sectionId: 'sec-10a',
      subjectId: 'sub-mat',
      title: 'Chapter 5 sums',
      dueDate: '2026-12-10',
      attachment: { uploadId: 'up-1', fileName: 'work.pdf', contentType: 'application/pdf', sizeBytes: 1234 },
    })
    expect(await screen.findByText('Homework posted')).toBeTruthy()
  })

  it('a camera photo is attached the same way', async () => {
    mocked(takePhoto).mockResolvedValue({
      uri: 'file:///photo.jpg',
      name: 'photo.jpg',
      mimeType: 'image/jpeg',
      size: 5000,
    })
    await open('/(staff)/class?tab=homework&compose=1')
    await fireEvent.press(await screen.findByRole('button', { name: 'Take a photo' }))
    expect(await screen.findByText('photo.jpg')).toBeTruthy()
  })

  it('oversize attachment refused before upload', async () => {
    mocked(chooseFile).mockResolvedValue({
      uri: 'file:///big.pdf',
      name: 'big.pdf',
      mimeType: 'application/pdf',
      size: MAX_HOMEWORK_ATTACHMENT_BYTES + 1,
    })
    server.on('POST', '/v1/homework', () => ({ status: 201, body: homework('hw-new') }))
    await open('/(staff)/class?tab=homework&compose=1')
    await fireEvent.press(await screen.findByRole('button', { name: 'Choose a file' }))
    expect(await screen.findByText('The file must be 10 MB or smaller.')).toBeTruthy()
    expect(screen.queryByText('big.pdf')).toBeNull()
    // Posting now sends no attachment and asks for no ticket.
    await fireEvent.changeText(screen.getByLabelText('Title'), 'No file')
    await fireEvent.press(screen.getByRole('button', { name: 'Post' }))
    await waitFor(() => expect(server.callsTo('POST', '/v1/homework')).toHaveLength(1))
    expect(server.callsTo('POST', '/v1/homework/attachments')).toHaveLength(0)
    expect(uploads.fetch).not.toHaveBeenCalled()
    expect(readFileBody).not.toHaveBeenCalled()
  })

  it('deep link section subject tab opens syllabus', async () => {
    await open('/(staff)/class?section=sec-9b&subject=sub-sci&tab=syllabus')
    expect(await screen.findByText('Motion')).toBeTruthy()
    expect(screen.queryByText('Quadratic Equations')).toBeNull()
    const picker = screen.getByRole('button', { name: '9-B Science' })
    expect(picker.props.accessibilityState).toMatchObject({ selected: true })
    expect(screen.getByRole('tab', { name: 'Syllabus', selected: true })).toBeTruthy()
  })
})
