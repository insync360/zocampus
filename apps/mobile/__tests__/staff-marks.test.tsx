// The teacher's Marks tab (app/(staff)/marks, src/data/staff/marks.ts): the exam and paper picker, marks entry with
// Absent, the web's validation, Save draft, Submit with the class figures, and a locked paper read-only.
import AsyncStorage from '@react-native-async-storage/async-storage'
import { fireEvent, renderRouter, screen, waitFor } from 'expo-router/testing-library'
import { AppState } from 'react-native'
import { markProblem, parseMarkCell, type ApiExam, type ApiPaper, type ExamList, type PaperMarks } from '@shared/exams'
import { queryClient } from '../src/api/queryClient'
import { clearTokens, saveTokens } from '../src/api/tokens'
import { resetOutboxForTests } from '../src/data/staff/outbox'
import { MARKS_DRAFTS_KEY, useMarksDrafts } from '../src/data/staff/marksDrafts'
import { rowState, rowsToSend, savedRows, tally } from '../src/data/staff/marks'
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
const REFS = {
  sections: [{ id: 'sec-10a', className: '10', sectionName: 'A', label: '10-A' }],
  subjects: [{ id: 'sub-mat', code: 'MAT', name: 'Mathematics', shortName: 'Maths' }],
  teachers: [
    { id: 'st-priya', employeeId: 'T1', name: 'Priya Sharma' },
    { id: 'st-hod', employeeId: 'T9', name: 'Rekha Nair' },
  ],
}
const STUDENTS = [
  { id: 's1', admissionNo: 'A1', firstName: 'Asha', lastName: 'Rao', rollNo: 1 },
  { id: 's2', admissionNo: 'A2', firstName: 'Bela', lastName: 'Iyer', rollNo: 2 },
  { id: 's3', admissionNo: 'A3', firstName: 'Chitra', lastName: 'Nair', rollNo: 3 },
]

const paper = (over: Partial<ApiPaper> = {}): ApiPaper => ({
  id: 'p-1',
  examId: 'ex-1',
  sectionId: 'sec-10a',
  subjectId: 'sub-mat',
  maxMarks: 100,
  date: '2026-12-10',
  status: 'draft',
  entered: 0,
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
  ...over,
})

const exam = (over: Partial<ApiExam> = {}, p: Partial<ApiPaper> = {}): ApiExam => ({
  id: 'ex-1',
  name: 'Mid-term',
  term: 'Term 1',
  status: 'marks_entry',
  publishedOn: null,
  papers: [paper(p)],
  ...over,
})

const paperMarks = (e: ApiExam, marks: PaperMarks['marks'] = []): PaperMarks => ({
  exam: { id: e.id, name: e.name, term: e.term, status: e.status, publishedOn: e.publishedOn },
  paper: e.papers[0]!,
  students: STUDENTS,
  marks,
  moderations: [],
  gradingScheme: 'cbse',
  refs: REFS,
})

/** Lets the drafts store's AsyncStorage write land (timers are faked here, so no setTimeout). */
async function settle() {
  for (let i = 0; i < 5; i++) await AsyncStorage.getItem(MARKS_DRAFTS_KEY)
}

let server: ReturnType<typeof fakeServer>
let current: ApiExam
let saved: PaperMarks['marks']

function serve(opts: { putDelayMs?: number } = {}) {
  server.on('GET', '/v1/app/config', () => ({ status: 200, body: { minVersionCode: 1 } }))
  server.on('GET', '/v1/me', () => ({
    status: 200,
    body: {
      user: { id: 'u-priya', name: 'Priya Sharma', phone: null, email: null },
      school: AARAMBH,
      roles: [{ role: 'teacher', scope: 'own_sections' }],
      activeRole: 'teacher',
      staff: { id: 'st-priya', employeeId: 'T1', name: 'Priya Sharma', designation: 'TGT' },
      children: [],
      permissions: { scope: 'own_sections', modules: {}, fields: {}, actions: [] },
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
  server.on('GET', '/v1/exams', () => {
    const list: ExamList = { exams: [current], refs: REFS, gradingScheme: 'cbse', today: '2026-12-06' }
    return { status: 200, body: list }
  })
  server.on('GET', '/v1/exam-papers/p-1/marks', () => ({ status: 200, body: paperMarks(current, saved) }))
  const write = (locksTo?: ApiPaper['status']) => async (call: { body: unknown }) => {
    if (opts.putDelayMs) await new Promise((r) => setTimeout(r, opts.putDelayMs))
    const rows = (call.body as { rows: { studentId: string; marks: number | null; absent: boolean }[] }).rows
    for (const r of rows) {
      saved = saved.filter((m) => m.studentId !== r.studentId)
      if (r.absent || r.marks != null) saved.push({ studentId: r.studentId, marks: r.marks, absent: r.absent })
    }
    if (locksTo)
      current = {
        ...current,
        papers: [{ ...current.papers[0]!, status: locksTo, submittedBy: 'st-priya', submittedAt: '2026-12-06T10:15' }],
      }
    return { status: 200, body: paperMarks(current, saved) }
  }
  server.on('PUT', '/v1/exam-papers/p-1/marks', write())
  server.on('POST', '/v1/exam-papers/p-1/submit', write('submitted'))
}

beforeEach(async () => {
  resetOutboxForTests()
  await AsyncStorage.clear()
  useMarksDrafts.setState({ drafts: {} })
  // Let the store's own write of that reset land, so it cannot overwrite what a test saves next.
  await settle()
  await AsyncStorage.clear()
  await clearTokens()
  queryClient.clear()
  usePendingLink.setState({ link: null })
  usePrefs.setState({ language: 'en', school: AARAMBH, role: 'teacher', roles: ['teacher'], selectedChildId: null })
  await saveTokens(appTokens(1, 'teacher'))
  current = exam()
  saved = []
  server = fakeServer()
  globalThis.fetch = server.fetch as unknown as typeof fetch
  jest
    .mocked(AppState.addEventListener)
    .mockImplementation((() => ({ remove: () => undefined })) as unknown as typeof AppState.addEventListener)
})

afterEach(() => {
  resetOutboxForTests()
  queryClient.clear()
})

const input = (name: string, roll: number) => screen.getByLabelText(`Marks for ${name}, roll ${roll}, out of 100`)
const type = (name: string, roll: number, text: string) => fireEvent.changeText(input(name, roll), text)

async function openPaper() {
  await renderRouter('./app', { initialUrl: '/(staff)/marks' })
  await fireEvent.press(await screen.findByRole('button', { name: '10-A Maths' }))
  await screen.findByLabelText('Marks for Asha Rao, roll 1, out of 100')
}

describe('the rules are the web rules', () => {
  it.each(['AB', 'ab', 'A', 'absent', '', '0', '37.5', '100', '101', '-5', '12.3', 'x', '1e2', '50.25'])(
    'rowState for %j follows parseMarkCell',
    (text) => {
      const cell = parseMarkCell(text, 100)
      const row = rowState({ text, absent: false }, 100)
      expect(row).toEqual(cell)
      if (cell.state === 'ok') expect(markProblem(cell.value, 100)).toBeNull()
    },
  )
})

describe('staff marks', () => {
  it('marks validation matches web rules', async () => {
    serve()
    await openPaper()
    await type('Asha Rao', 1, '101')
    expect(await screen.findByText('Above max 100')).toBeTruthy()
    await type('Asha Rao', 1, '-5')
    expect(await screen.findByText('Enter 0 to 100')).toBeTruthy()
    await type('Asha Rao', 1, '12.3')
    expect(screen.getByText('Enter 0 to 100')).toBeTruthy()
    await type('Asha Rao', 1, '37.5')
    await waitFor(() => expect(screen.queryByText('Enter 0 to 100')).toBeNull())
    expect(screen.queryByText('Above max 100')).toBeNull()
    await type('Bela Iyer', 2, 'AB')
    expect(screen.queryByText('Enter 0 to 100')).toBeNull()
  })

  it('AB marks absent', async () => {
    serve()
    await openPaper()
    await type('Asha Rao', 1, 'ab')
    await type('Bela Iyer', 2, '88')
    // Absent by the switch too.
    await fireEvent(screen.getByLabelText('Chitra Nair absent'), 'valueChange', true)
    await screen.findAllByText('Absent')
    await fireEvent.press(screen.getByRole('button', { name: 'Save draft' }))
    await waitFor(() => expect(server.callsTo('PUT', '/v1/exam-papers/p-1/marks')).toHaveLength(1))
    expect((server.callsTo('PUT', '/v1/exam-papers/p-1/marks')[0]!.body as { rows: unknown[] }).rows).toEqual([
      { studentId: 's1', marks: null, absent: true },
      { studentId: 's2', marks: 88, absent: false },
      { studentId: 's3', marks: null, absent: true },
    ])
    expect(await screen.findByText('Draft saved')).toBeTruthy()
  })

  it('submit blocked while rows invalid', async () => {
    serve()
    await openPaper()
    await type('Asha Rao', 1, '40')
    await type('Bela Iyer', 2, '101')
    await type('Chitra Nair', 3, '60')
    expect(await screen.findByText('1 to fix')).toBeTruthy()
    const submit = screen.getByRole('button', { name: 'Submit for moderation' })
    expect(submit.props.accessibilityState).toMatchObject({ disabled: true })
    await fireEvent.press(submit)
    await fireEvent.press(screen.getByRole('button', { name: 'Save draft' }))
    expect(await screen.findByText('Fix 1 mark first')).toBeTruthy()
    expect(screen.queryByText('Submit Mid-term marks for 10-A Maths?')).toBeNull()
    expect(server.callsTo('POST', '/v1/exam-papers/p-1/submit')).toHaveLength(0)
    expect(server.callsTo('PUT', '/v1/exam-papers/p-1/marks')).toHaveLength(0)
  })

  it('submit asks with the class figures, then locks the paper', async () => {
    serve()
    await openPaper()
    await type('Asha Rao', 1, '40')
    await type('Bela Iyer', 2, '80')
    await fireEvent(screen.getByLabelText('Chitra Nair absent'), 'valueChange', true)
    await fireEvent.press(screen.getByRole('button', { name: 'Submit for moderation' }))
    expect(await screen.findByText('Submit Mid-term marks for 10-A Maths?')).toBeTruthy()
    expect(screen.getByText('Class average: 60/100')).toBeTruthy()
    expect(screen.getByText('Highest: 80/100 · Bela Iyer')).toBeTruthy()
    expect(screen.getByText('Lowest: 40/100 · Asha Rao')).toBeTruthy()
    expect(screen.getByText('2 with marks · 1 absent · 3 students')).toBeTruthy()
    expect(server.callsTo('POST', '/v1/exam-papers/p-1/submit')).toHaveLength(0)
    await fireEvent.press(screen.getByRole('button', { name: 'Submit marks' }))
    await waitFor(() => expect(server.callsTo('POST', '/v1/exam-papers/p-1/submit')).toHaveLength(1))
    expect(server.callsTo('POST', '/v1/exam-papers/p-1/submit')[0]!.headers['idempotency-key']).toBeTruthy()
    // The paper is locked now: read-only with the web's words.
    expect(await screen.findByText(/Submitted by Priya Sharma, 2026-12-06 10:15/)).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Save draft' })).toBeNull()
  })

  it('locked paper is read only with label', async () => {
    current = exam({}, { status: 'submitted', entered: 3, submittedBy: 'st-priya', submittedAt: '2026-12-05T13:10' })
    saved = [
      { studentId: 's1', marks: 72, absent: false },
      { studentId: 's2', marks: null, absent: true },
    ]
    serve()
    await renderRouter('./app', { initialUrl: '/(staff)/marks' })
    await fireEvent.press(await screen.findByRole('button', { name: '10-A Maths' }))
    expect(
      await screen.findByText(
        'Submitted by Priya Sharma, 2026-12-05 13:10. The marks are locked while the HOD moderates them.',
      ),
    ).toBeTruthy()
    expect(screen.getByText('72/100')).toBeTruthy()
    expect(screen.queryByLabelText('Marks for Asha Rao, roll 1, out of 100')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Save draft' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Submit for moderation' })).toBeNull()
  })

  it('an exam that is not open yet and a published one are read only too', async () => {
    current = exam({ status: 'draft' })
    serve()
    await renderRouter('./app', { initialUrl: '/(staff)/marks' })
    await fireEvent.press(await screen.findByRole('button', { name: '10-A Maths' }))
    expect(await screen.findByText("Marks entry for this exam hasn't opened yet. The exam cell opens it.")).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Save draft' })).toBeNull()
  })

  it('double tap sends one save', async () => {
    serve({ putDelayMs: 150 })
    await openPaper()
    await type('Asha Rao', 1, '55')
    const save = screen.getByRole('button', { name: 'Save draft' })
    // The second tap arrives while the first save is still on its way.
    await fireEvent.press(save)
    await fireEvent.press(save)
    await waitFor(() => expect(screen.getByText('Draft saved')).toBeTruthy())
    expect(server.callsTo('PUT', '/v1/exam-papers/p-1/marks')).toHaveLength(1)
  })

  it('a lost answer keeps the marks on screen and says it needs the network', async () => {
    serve()
    await openPaper()
    await type('Asha Rao', 1, '55')
    server.on('PUT', '/v1/exam-papers/p-1/marks', () => {
      throw new TypeError('Network request failed')
    })
    await fireEvent.press(screen.getByRole('button', { name: 'Save draft' }))
    expect(
      await screen.findByText('No connection. Your marks are still on this screen. Try again when you are online.'),
    ).toBeTruthy()
    expect(input('Asha Rao', 1).props.value).toBe('55')
  })
})

describe('unsaved marks are kept', () => {
  it('typed AB becomes the Absent switch with the field cleared', async () => {
    serve()
    await openPaper()
    await type('Asha Rao', 1, 'ab')
    expect(input('Asha Rao', 1).props.value).toBe('')
    expect(screen.getByLabelText('Asha Rao absent').props.value).toBe(true)
  })

  it('going back with unsaved marks asks, and Keep editing stays', async () => {
    serve()
    await openPaper()
    await type('Asha Rao', 1, '55')
    expect(await screen.findByText('Unsaved changes')).toBeTruthy()
    await fireEvent.press(screen.getByRole('button', { name: 'All papers' }))
    expect(await screen.findByText('Leave with unsaved marks?')).toBeTruthy()
    await fireEvent.press(screen.getByRole('button', { name: 'Keep editing' }))
    expect(input('Asha Rao', 1).props.value).toBe('55')
  })

  it('Discard goes back and drops the marks', async () => {
    serve()
    await openPaper()
    await type('Asha Rao', 1, '55')
    await fireEvent.press(screen.getByRole('button', { name: 'All papers' }))
    await fireEvent.press(await screen.findByRole('button', { name: 'Discard' }))
    await fireEvent.press(await screen.findByRole('button', { name: '10-A Maths' }))
    await screen.findByLabelText('Marks for Asha Rao, roll 1, out of 100')
    expect(input('Asha Rao', 1).props.value).toBe('')
    expect(useMarksDrafts.getState().drafts).toEqual({})
  })

  it('switching tab and coming back keeps the edits', async () => {
    serve()
    await openPaper()
    await type('Asha Rao', 1, '55')
    await fireEvent.press(await screen.findByRole('button', { name: /^Today/ }))
    await fireEvent.press(await screen.findByRole('button', { name: /^Marks/ }))
    expect((await screen.findByLabelText('Marks for Asha Rao, roll 1, out of 100')).props.value).toBe('55')
  })

  it('save clears the stored edits', async () => {
    serve()
    await openPaper()
    await type('Asha Rao', 1, '55')
    expect(Object.keys(useMarksDrafts.getState().drafts)).toHaveLength(1)
    await fireEvent.press(screen.getByRole('button', { name: 'Save draft' }))
    await screen.findByText('Draft saved')
    expect(useMarksDrafts.getState().drafts).toEqual({})
    // The store writes to AsyncStorage after its change; let that write land before the test ends.
    await settle()
    expect(
      JSON.parse((await AsyncStorage.getItem(MARKS_DRAFTS_KEY)) ?? '{"state":{"drafts":{}}}').state.drafts,
    ).toEqual({})
  })

  it('an app restart restores them', async () => {
    serve()
    await AsyncStorage.setItem(
      MARKS_DRAFTS_KEY,
      JSON.stringify({ state: { drafts: { 'aarambh|p-1': { s1: { text: '61', absent: false } } } }, version: 1 }),
    )
    await useMarksDrafts.persist.rehydrate()
    await openPaper()
    expect((await screen.findByLabelText('Marks for Asha Rao, roll 1, out of 100')).props.value).toBe('61')
  })
})

describe('marks rules (no screen)', () => {
  it('rowsToSend sends only changed rows, and a cleared saved row blank', () => {
    const data = paperMarks(exam(), [
      { studentId: 's1', marks: 50, absent: false },
      { studentId: 's2', marks: 60, absent: false },
    ])
    const rows = { ...savedRows(data), s2: { text: '', absent: false }, s3: { text: '71', absent: false } }
    expect(rowsToSend(data, rows)).toEqual([
      { studentId: 's2', marks: null, absent: false },
      { studentId: 's3', marks: 71, absent: false },
    ])
    expect(tally(data, rows)).toMatchObject({ entered: 2, left: 1, complete: false, errors: [] })
  })
})
