import { render } from '@testing-library/react-native'
import { fireEvent, renderRouter, screen, waitFor } from 'expo-router/testing-library'
import type { ApiReportCard, ResultExam, StudentResults } from '@shared/report-cards'
import type { SectionTimetable } from '@shared/timetable'
import { TimetableWeek } from '../src/components/learning/TimetableTab'
import { gradeOfPct, pickExam, subjectGrade } from '../src/components/learning/MarksTab'
import { queryClient } from '../src/api/queryClient'
import { REFS, setupLearning, teardownLearning, type Setup } from './helpers/learning'

jest.setTimeout(30_000)

let s: Setup

const exam = (id: string, name: string, over: Partial<ResultExam> = {}): ResultExam => ({
  id,
  name,
  term: 'Term 1',
  from: '2026-06-22',
  to: '2026-06-27',
  publishedOn: '2026-07-03',
  papers: [],
  ...over,
})

function card(
  examId: string,
  pct: number,
  subjects: Partial<ApiReportCard['subjects'][number]>[],
  over: Partial<ApiReportCard> = {},
): ApiReportCard {
  return {
    subjects: subjects.map((x, i) => ({
      subjectId: `sub-${i}`,
      name: `Subject ${i}`,
      code: `S${i}`,
      maxMarks: 100,
      marks: 50,
      absent: false,
      grade: 'C1',
      ...x,
    })),
    total: 170,
    totalMax: 200,
    fullMax: 200,
    pct,
    grade: null,
    rank: 4,
    rankOf: 29,
    classSize: 31,
    exam: { id: examId, name: 'x', term: 'Term 1', publishedOn: '2026-07-03' },
    version: 1,
    issuedAt: '2026-07-03T10:00',
    ...over,
  } as unknown as ApiReportCard
}

const RESULTS: StudentResults = {
  studentId: 'c1',
  sectionId: 'sec-10a',
  results: [
    {
      exam: exam('ex-ct', 'June Class Test'),
      card: card('ex-ct', 72, [{ name: 'Mathematics', marks: 18, maxMarks: 25, grade: 'B1' }]),
    },
    {
      exam: exam('ex-ut', 'Unit Test 1', { from: '2026-08-20', to: '2026-08-27' }),
      card: card('ex-ut', 85, [
        { name: 'Mathematics', marks: 85, grade: 'A2' },
        { name: 'English', marks: 85, grade: null },
        { name: 'Science', marks: null, absent: true, grade: null },
      ]),
    },
  ],
  pending: [exam('ex-mid', 'Mid-term', { publishedOn: null })],
  gradingScheme: 'cbse',
  refs: REFS,
}

beforeEach(async () => {
  s = await setupLearning()
  s.server.on('GET', '/v1/students/c1/results', () => ({ status: 200, body: RESULTS }))
})
afterEach(teardownLearning)

const open = (url: string) => renderRouter('./app', { initialUrl: url })

describe('grades', () => {
  it('grade pill uses cbseGrade', async () => {
    expect(gradeOfPct('cbse', 91)).toBe('A1')
    expect(gradeOfPct('cbse', 85)).toBe('A2')
    expect(gradeOfPct('cbse', 33)).toBe('D')
    expect(gradeOfPct('cbse', 20)).toBe('E')
    // A subject with no frozen grade is graded from its marks, a frozen one is kept.
    const base = { subjectId: 's', name: 'S', code: 'S', maxMarks: 100, absent: false }
    expect(subjectGrade('cbse', { ...base, marks: 85, grade: null })).toBe('A2')
    expect(subjectGrade('cbse', { ...base, marks: 85, grade: 'B1' })).toBe('B1')
    expect(subjectGrade('cbse', { ...base, marks: null, grade: null })).toBeNull()

    await open('/(parent)/learning?tab=marks')
    // The latest published exam shows: Unit Test 1, English 85 with no frozen grade is A2; the total 85% is A2 too.
    expect(await screen.findByLabelText('English, 85 out of 100, grade A2')).toBeTruthy()
    expect(screen.getByLabelText(/^Total, 170\/200, 85%, Grade A2/)).toBeTruthy()
    expect(screen.getByLabelText('Science, absent')).toBeTruthy()
  })

  it("the total's grade comes from its percentage, as on the web, not from a grade stored on the card", async () => {
    const odd: StudentResults = {
      ...RESULTS,
      results: [
        {
          exam: exam('ex-ut', 'Unit Test 1'),
          card: card('ex-ut', 85, [{ name: 'Mathematics', marks: 85, grade: 'A2' }], { grade: 'C1' }),
        },
      ],
      pending: [],
    }
    s.server.on('GET', '/v1/students/c1/results', () => ({ status: 200, body: odd }))
    await open('/(parent)/learning?tab=marks')
    expect(await screen.findByLabelText(/^Total, 170\/200, 85%, Grade A2/)).toBeTruthy()
  })

  it('deep link exam selects that exam', async () => {
    expect(pickExam(RESULTS, 'ex-ct')).toBe('ex-ct')
    expect(pickExam(RESULTS, 'ex-mid')).toBe('ex-ut')
    expect(pickExam(RESULTS, null)).toBe('ex-ut')
    expect(pickExam({ ...RESULTS, results: [] }, 'ex-ct')).toBeNull()
    await open('/(parent)/learning?tab=marks&exam=ex-ct')
    expect(await screen.findByLabelText('Mathematics, 18 out of 25, grade B1')).toBeTruthy()
    expect(screen.getByRole('radio', { name: 'June Class Test' }).props.accessibilityState.checked).toBe(true)
  })

  it('unpublished exam not listed', async () => {
    await open('/(parent)/learning?tab=marks&exam=ex-mid')
    // The linked exam is not published, so the latest published one opens; the pending one is nowhere on screen.
    expect(await screen.findByRole('radio', { name: 'Unit Test 1' })).toBeTruthy()
    expect(screen.getByRole('radio', { name: 'Unit Test 1' }).props.accessibilityState.checked).toBe(true)
    expect(screen.queryAllByRole('radio')).toHaveLength(2)
    expect(screen.queryByText('Mid-term')).toBeNull()
    expect(screen.getByText('Results not out yet')).toBeTruthy()
  })

  it('picking another exam shows its marks, and the rank says who was ranked', async () => {
    await open('/(parent)/learning?tab=marks')
    expect(await screen.findByText('Rank 4 of 29 ranked · class of 31')).toBeTruthy()
    await fireEvent.press(screen.getByRole('radio', { name: 'June Class Test' }))
    expect(await screen.findByLabelText('Mathematics, 18 out of 25, grade B1')).toBeTruthy()
  })

  it("shows the percentage across exams, and another child's results never appear under this one", async () => {
    s.server.on('GET', '/v1/students/c2/results', () => ({
      status: 200,
      body: {
        ...RESULTS,
        studentId: 'c2',
        results: [{ exam: exam('ex-x', 'Ananya Quiz'), card: card('ex-x', 60, [{ name: 'Hindi', marks: 60 }]) }],
        pending: [],
      },
    }))
    await open('/(parent)/learning?tab=marks')
    expect(await screen.findByLabelText('June Class Test: 72%')).toBeTruthy()
    expect(screen.getByLabelText('Unit Test 1: 85%')).toBeTruthy()
    expect(
      queryClient
        .getQueryCache()
        .getAll()
        .map((q) => q.queryKey),
    ).toContainEqual(['child', 'c1', 'results'])
    await fireEvent.press(await screen.findByRole('button', { name: /^Viewing Rahul Sharma/ }))
    await fireEvent.press(await screen.findByRole('button', { name: /^Ananya Sharma/ }))
    expect(await screen.findByRole('radio', { name: 'Ananya Quiz' })).toBeTruthy()
    expect(screen.queryByRole('radio', { name: 'Unit Test 1' })).toBeNull()
  })

  it('has no monthly Reports tab (Ruling R1)', async () => {
    await open('/(parent)/learning')
    expect(await screen.findByRole('tab', { name: 'Homework' })).toBeTruthy()
    expect(screen.getByRole('tab', { name: 'Marks' })).toBeTruthy()
    expect(screen.getByRole('tab', { name: 'Timetable' })).toBeTruthy()
    expect(screen.queryByRole('tab', { name: /Reports/ })).toBeNull()
  })
})

// The section's week as GET /v1/timetable/sections/:id answers it (Thursday 10 Sep 2026 is day 4).
const TT: SectionTimetable = {
  section: { id: 'sec-10a', className: '10', sectionName: 'A', room: 'Room 204', classTeacherId: 't-priya' },
  bells: [
    { period: 1, startTime: '08:30', endTime: '09:15' },
    { period: 2, startTime: '09:15', endTime: '10:00' },
    { period: 3, startTime: '10:00', endTime: '10:45' },
  ],
  subjects: [
    { id: 'sub-mat', name: 'Mathematics', code: 'MAT', shortName: 'Maths' },
    { id: 'sub-sci', name: 'Science', code: 'SCI', shortName: null },
  ],
  teachers: [
    { id: 't-priya', employeeId: 'T1', name: 'Priya Sharma', designation: null, subjectIds: [] },
    { id: 't-ravi', employeeId: 'T2', name: 'Ravi Kumar', designation: null, subjectIds: [] },
    { id: 't-anita', employeeId: 'T3', name: 'Anitha Rao', designation: null, subjectIds: [] },
  ],
  slots: [
    {
      id: 'a',
      sectionId: 'sec-10a',
      day: 4,
      period: 1,
      subjectId: 'sub-mat',
      teacherId: 't-priya',
      room: 'Room 204',
      startTime: '08:30',
      endTime: '09:15',
    },
    {
      id: 'b',
      sectionId: 'sec-10a',
      day: 4,
      period: 2,
      subjectId: 'sub-sci',
      teacherId: 't-ravi',
      room: null,
      startTime: '09:15',
      endTime: '10:00',
    },
    {
      id: 'c',
      sectionId: 'sec-10a',
      day: 4,
      period: 3,
      subjectId: 'sub-mat',
      teacherId: 't-priya',
      room: 'Room 204',
      startTime: '10:00',
      endTime: '10:45',
    },
    {
      id: 'd',
      sectionId: 'sec-10a',
      day: 5,
      period: 1,
      subjectId: 'sub-sci',
      teacherId: 't-ravi',
      room: null,
      startTime: '08:30',
      endTime: '09:15',
    },
  ],
  substitutions: [
    {
      id: 'x',
      date: '2026-09-10',
      sectionId: 'sec-10a',
      period: 2,
      subjectId: 'sub-sci',
      absentTeacherId: 't-ravi',
      substituteId: 't-anita',
      assignedAt: '07:00',
      notified: true,
    },
  ],
}

describe('timetable', () => {
  const thursday = (time: string) => ({ date: '2026-09-10', time, weekday: 4 })

  it('timetable marks current period now', async () => {
    await render(<TimetableWeek data={TT} now={thursday('09:20')} />)
    // Period 2 is in progress: it is the only one with Now, and a screen reader hears it.
    expect(screen.getAllByText('Now')).toHaveLength(1)
    expect(screen.getByLabelText('Science, period 2, in progress now')).toBeTruthy()
    expect(screen.getByLabelText(/^Period 1, Mathematics, Priya Sharma/)).toBeTruthy()
  })

  it('has no Now before the day, between periods or on another day', async () => {
    await render(<TimetableWeek data={TT} now={thursday('08:00')} />)
    expect(screen.queryByText('Now')).toBeNull()
    await render(<TimetableWeek data={TT} now={thursday('15:00')} />)
    expect(screen.queryByText('Now')).toBeNull()
    // Looking at Friday while it is Thursday 09:20: no Now.
    await render(<TimetableWeek data={TT} now={thursday('09:20')} />)
    await fireEvent.press(screen.getByRole('tab', { name: /Friday/ }))
    expect(screen.queryByText('Now')).toBeNull()
    expect(screen.getByLabelText(/^Period 1, Science, Ravi Kumar/)).toBeTruthy()
  })

  it("shows a substitute's cover on that date only, and a day with no periods says so", async () => {
    await render(<TimetableWeek data={TT} now={thursday('08:00')} />)
    expect(screen.getByText(/Cover: Anitha Rao/)).toBeTruthy()
    await fireEvent.press(screen.getByRole('tab', { name: /Saturday/ }))
    expect(screen.getByText('No periods on Saturday')).toBeTruthy()
    // The same Thursday next week has the lesson's own teacher: cover was for the 10th only.
    await fireEvent.press(screen.getByRole('radio', { name: 'Next week' }))
    await fireEvent.press(screen.getByRole('tab', { name: /Thursday/ }))
    expect(screen.queryByText(/Cover:/)).toBeNull()
    expect(screen.getByLabelText(/^Period 2, Science, Ravi Kumar/)).toBeTruthy()
  })

  it('opens on next Monday on a Sunday', async () => {
    await render(<TimetableWeek data={TT} now={{ date: '2026-09-13', time: '10:00', weekday: 0 }} />)
    expect(screen.getByRole('tab', { name: /Monday/ }).props.accessibilityState.selected).toBe(true)
    expect(screen.getByRole('radio', { name: 'Next week' }).props.accessibilityState.checked).toBe(true)
  })

  it("reads this Monday plus 13 days for the child's section", async () => {
    s.server.on('GET', '/v1/timetable/sections/sec-10a', () => ({ status: 200, body: TT }))
    await open('/(parent)/learning?tab=timetable')
    await waitFor(() => expect(s.server.callsTo('GET', '/v1/timetable/sections/sec-10a')).toHaveLength(1))
    // /v1/me answers today = 2026-12-05 (a Saturday): the Monday is 30 Nov.
    expect(s.server.callsTo('GET', '/v1/timetable/sections/sec-10a')[0]?.query).toBe('from=2026-11-30&to=2026-12-13')
    expect(
      queryClient
        .getQueryCache()
        .getAll()
        .map((q) => q.queryKey),
    ).toContainEqual(['child', 'c1', 'timetable', 'sec-10a', '2026-11-30'])
  })
})
