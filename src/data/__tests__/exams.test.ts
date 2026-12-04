// Prompt 25's data layer: the '@/mock' exam and marks selectors read the exams cache in an API session (the teacher's
// exams with the demo's ids kept by name, a paper's class and marks, "32 of 40 entered", a submitted paper locked as
// "Submitted · awaiting HOD", the exam cell's 17 of 24, the pending-marks tile), a real school never sees the demo's
// exams, actions send the right bodies with idempotency keys and put the answer in the cache, the marks sheet preview
// maps the server's rows, grades follow the school's scheme, and the cache clears on a session change. The API client is
// a stub.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ApiExam, ApiPaper, ExamList, MarksSheetPreview, PaperMarks } from '@shared/exams'
import type { LearningRefs } from '@shared/learning'
import { ApiError, type ApiClient } from '@/lib/api'
import {
  getAllExams,
  getExamMatrix,
  getExamProgress,
  getExamPublishedOn,
  getExamsForSection,
  getMarks,
  getMarkSubmission,
  getPendingMarkExams,
} from '@/mock'
import { staff } from '@/mock/data/staff'
import { students } from '@/mock/data/students'
import { useDataStore } from '@/store/data'
import { useExamsCache } from '@/store/examsCache'
import { usePeopleCache } from '@/store/peopleCache'
import { useSession } from '@/store/session'
import { clearCachesOnSessionChange, queryClient } from '@/data/queryClient'
import { createExamsApi } from '@/data/exams/api'
import { apiActions, isPaperLocked } from '@/data/exams/actions'
import { examsKeys, loadExams, loadPaperMarks } from '@/data/exams/loaders'
import { gradeOfPct, gradeVariantOf } from '@/data/exams/grading'

const gradeOf = (value: number, max: number) => gradeOfPct((value / max) * 100)
const gradeVariant = gradeVariantOf

const U = (n: number) => `0199c000-0000-7000-8000-${String(n).padStart(12, '0')}`
const SEC_10A = U(1)
const SEC_6B = U(2)
const MATHS = U(10)
const ENGLISH = U(11)
const PRIYA = U(20)
const MID = U(40)
const UT1 = U(41)
const employeeIdOf = (id: string) => staff.find((s) => s.id === id)!.employeeId
const tenA = students.filter((s) => s.sectionId === 'sec-10a').sort((a, b) => a.rollNo - b.rollNo)
const apiStudent = (i: number) => U(1000 + i)

const refs: LearningRefs = {
  sections: [
    { id: SEC_10A, className: '10', sectionName: 'A', label: '10-A' },
    { id: SEC_6B, className: '6', sectionName: 'B', label: '6-B' },
  ],
  subjects: [
    { id: MATHS, code: 'MAT', name: 'Mathematics', shortName: 'Maths' },
    { id: ENGLISH, code: 'ENG', name: 'English', shortName: null },
  ],
  teachers: [{ id: PRIYA, employeeId: employeeIdOf('stf-priya'), name: 'Priya Sharma' }],
}

const paper = (over: Partial<ApiPaper> = {}): ApiPaper => ({
  id: U(300),
  examId: MID,
  sectionId: SEC_10A,
  subjectId: MATHS,
  maxMarks: 80,
  date: '2026-08-31',
  status: 'draft',
  entered: 32,
  total: 40,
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

const midTerm = (papers: ApiPaper[]): ApiExam => ({ id: MID, name: 'Mid-term Examination', term: 'Term 1', status: 'marks_entry', publishedOn: null, papers })
const unitTest: ApiExam = {
  id: UT1,
  name: 'Unit Test 1',
  term: 'Term 1',
  status: 'published',
  publishedOn: '2026-08-28',
  papers: [paper({ id: U(310), examId: UT1, maxMarks: 25, date: '2026-07-20', status: 'published', entered: 40 })],
}
const list = (exams: ApiExam[], gradingScheme: ExamList['gradingScheme'] = 'cbse'): ExamList => ({ exams, refs, gradingScheme, today: '2026-09-10' })

/** The 10-A Mid-term Maths paper: 32 of 40 entered, roll 5 absent. */
const paperMarks = (over: Partial<PaperMarks> = {}): PaperMarks => ({
  exam: { id: MID, name: 'Mid-term Examination', term: 'Term 1', status: 'marks_entry', publishedOn: null },
  paper: paper(),
  students: tenA.map((s, i) => ({ id: apiStudent(i), admissionNo: s.admissionNo, firstName: s.firstName, lastName: s.lastName, rollNo: s.rollNo })),
  marks: tenA.slice(0, 32).map((s, i) => (s.rollNo === 5 ? { studentId: apiStudent(i), marks: null, absent: true } : { studentId: apiStudent(i), marks: 60, absent: false })),
  moderations: [],
  gradingScheme: 'cbse',
  refs,
  ...over,
})

function signInServer(subdomain = 'aarambh', role: 'teacher' | 'admin' | 'principal' = 'teacher') {
  useSession.setState({
    source: 'server',
    serverRole: role,
    school: { name: 'School', subdomain },
    currentRole: role,
    currentUser: { id: 'stf-priya', name: 'Priya Sharma', title: '', kind: 'staff' },
    permissions: null,
  })
}

function stub(routes: Record<string, unknown>) {
  const calls: { method: string; path: string; body?: unknown; key?: string }[] = []
  const answer = (path: string) => {
    const hit = Object.entries(routes).find(([p]) => path.endsWith(p))
    if (!hit) throw new Error(`no stub for ${path}`)
    return hit[1]
  }
  const write = (method: string) => async (path: string, body?: unknown, options?: { idempotencyKey?: string }) => {
    calls.push({ method, path, body, key: options?.idempotencyKey })
    return answer(path)
  }
  const client = {
    get: async (path: string) => {
      calls.push({ method: 'GET', path })
      return answer(path)
    },
    post: write('POST'),
    put: write('PUT'),
    patch: write('PATCH'),
  } as unknown as ApiClient
  return { api: createExamsApi(client), calls }
}

beforeEach(() => {
  useExamsCache.getState().reset()
  usePeopleCache.getState().reset()
  useDataStore.getState().reset()
  queryClient.clear()
})
afterEach(() => {
  useSession.setState({ source: null, serverRole: null, school: null, currentRole: null, currentUser: null, permissions: null })
  vi.restoreAllMocks()
})

describe('the teacher’s exams', () => {
  it('a dev-switcher session reads the mock; an API session the cache, with the demo’s exam ids kept by name', async () => {
    expect(getExamsForSection('sec-10a').map((e) => e.id)).toEqual(['ex-ct1', 'ex-ut1', 'ex-mid'])
    signInServer()
    // Prompt 26: signed in, the demo school reads the API too; nothing of the mock's exams shows before the load.
    expect(getExamsForSection('sec-10a')).toEqual([])
    expect(getExamPublishedOn('ex-ut1')).toBeUndefined()
    const { api, calls } = stub({ '/v1/exams': list([midTerm([paper()]), unitTest]) })
    await loadExams(api)
    expect(calls[0]).toMatchObject({ method: 'GET', path: '/v1/exams' })
    // In date order of the first paper; the demo bridge keeps the mock's exam, section and subject ids.
    expect(getExamsForSection('sec-10a').map((e) => e.id)).toEqual(['ex-ut1', 'ex-mid'])
    expect(getAllExams().map((e) => e.id)).toEqual(['ex-mid', 'ex-ut1'])
    expect(getExamsForSection('sec-10a')[1]).toMatchObject({
      name: 'Mid-term Examination',
      status: 'marks_entry',
      sectionIds: ['sec-10a'],
      subjects: [{ subjectId: 'sub-mat', maxMarks: 80, date: '2026-08-31' }],
    })
    expect(getExamPublishedOn('ex-ut1')).toBe('2026-08-28')
    expect(getExamPublishedOn('ex-mid')).toBeUndefined()
  })

  it('a real school never sees the demo’s exams', () => {
    signInServer('pilot-one')
    expect(getExamsForSection('sec-10a')).toEqual([])
    expect(getAllExams()).toEqual([])
  })

  it('a paper’s class and marks: "32 of 40 entered", roll 5 absent, and the pending-marks tile', async () => {
    signInServer()
    const { api } = stub({ '/v1/exams': list([midTerm([paper()])]), [`/v1/exam-papers/${U(300)}/marks`]: paperMarks() })
    await loadExams(api)
    await loadPaperMarks('ex-mid', 'sec-10a', 'sub-mat', api)
    const rows = getMarks('ex-mid', 'sec-10a', 'sub-mat')
    expect(rows).toHaveLength(40)
    expect(rows.filter((m) => m.marks != null || m.absent)).toHaveLength(32)
    // Students carry the mock's ids (by admission number) for the demo.
    expect(rows[0]!.studentId).toBe(tenA[0]!.id)
    expect(rows.find((m) => m.student.rollNo === 5)).toMatchObject({ absent: true, marks: null })
    expect(getMarkSubmission('ex-mid', 'sec-10a', 'sub-mat')).toBeUndefined()
    expect(getPendingMarkExams('stf-priya')).toEqual([expect.objectContaining({ subjectId: 'sub-mat', sectionIds: ['sec-10a'] })])
  })
})

describe('marks actions', () => {
  it('Save draft sends every row with API student ids and a key; Submit locks the paper ("Submitted · awaiting HOD")', async () => {
    signInServer()
    const submitted = paperMarks({
      paper: paper({ status: 'submitted', entered: 40, submittedBy: PRIYA, submittedAt: '2026-09-10T13:10' }),
    })
    const { api, calls } = stub({
      '/v1/exams': list([midTerm([paper()])]),
      [`/v1/exam-papers/${U(300)}/marks`]: paperMarks(),
      '/submit': submitted,
    })
    await loadExams(api)
    await loadPaperMarks('ex-mid', 'sec-10a', 'sub-mat', api)
    const actions = apiActions(api, queryClient)
    const marks = getMarks('ex-mid', 'sec-10a', 'sub-mat').map((m, i) => ({
      examId: 'ex-mid',
      studentId: m.studentId,
      subjectId: 'sub-mat',
      marks: i === 4 ? null : 50,
      absent: i === 4,
    }))
    await actions.saveMarks({ examId: 'ex-mid', sectionId: 'sec-10a', subjectId: 'sub-mat', marks }, { idempotencyKey: 'k-1' })
    const put = calls.find((c) => c.method === 'PUT')!
    expect(put).toMatchObject({ path: `/v1/exam-papers/${U(300)}/marks`, key: 'k-1' })
    const body = put.body as { rows: { studentId: string; marks: number | null; absent: boolean }[] }
    expect(body.rows).toHaveLength(40)
    expect(body.rows[0]).toEqual({ studentId: apiStudent(0), marks: 50, absent: false })
    expect(body.rows[4]).toEqual({ studentId: apiStudent(4), marks: null, absent: true })

    await actions.submitMarks({ examId: 'ex-mid', sectionId: 'sec-10a', subjectId: 'sub-mat', by: 'stf-priya', marks }, { idempotencyKey: 'k-2' })
    expect(calls.find((c) => c.path.endsWith('/submit'))).toMatchObject({ method: 'POST', key: 'k-2' })
    expect(getMarkSubmission('ex-mid', 'sec-10a', 'sub-mat')).toEqual({
      examId: 'ex-mid',
      sectionId: 'sec-10a',
      subjectId: 'sub-mat',
      by: 'stf-priya',
      at: '2026-09-10T13:10',
    })
  })

  it('a save the server refuses as locked loads the paper and the list again, so the screen locks', async () => {
    signInServer()
    const { api } = stub({
      '/v1/exams': list([midTerm([paper()])]),
      [`/v1/exam-papers/${U(300)}/marks`]: paperMarks(),
    })
    await loadExams(api)
    await loadPaperMarks('ex-mid', 'sec-10a', 'sub-mat', api)
    const locked = new ApiError({ code: 'paper_locked', status: 409, message: 'These marks are locked.' })
    const refusing = { ...api, saveMarks: () => Promise.reject(locked), submit: () => Promise.reject(locked) }
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries')
    const ref = { examId: 'ex-mid', sectionId: 'sec-10a', subjectId: 'sub-mat' }
    for (const write of [
      () => apiActions(refusing, queryClient).saveMarks({ ...ref, marks: [] }),
      () => apiActions(refusing, queryClient).submitMarks({ ...ref, by: 'stf-priya', marks: [] }),
    ]) {
      invalidate.mockClear()
      const error = await write().catch((e: unknown) => e)
      expect(isPaperLocked(error)).toBe(true)
      expect(invalidate.mock.calls.map((c) => c[0]?.queryKey)).toEqual([
        examsKeys.paper('ex-mid', 'sec-10a', 'sub-mat'),
        examsKeys.list,
      ])
    }
    invalidate.mockRestore()
  })

  it('a load of the paper that a save crossed never replaces the save’s answer', async () => {
    signInServer()
    const { api } = stub({
      '/v1/exams': list([midTerm([paper()])]),
      [`/v1/exam-papers/${U(300)}/marks`]: paperMarks(),
    })
    await loadExams(api)
    await loadPaperMarks('ex-mid', 'sec-10a', 'sub-mat', api)
    // A background load starts, and answers (with the marks as they were) only after the save's answer.
    let release: (body: PaperMarks) => void = () => undefined
    const slow = { ...api, paper: () => new Promise<PaperMarks>((resolve) => (release = resolve)) }
    const loading = loadPaperMarks('ex-mid', 'sec-10a', 'sub-mat', slow)
    const old = paperMarks()
    const saved: PaperMarks = { ...old, marks: old.marks.map((m, i) => (i === 0 ? { ...m, marks: 7, absent: false } : m)) }
    const saving = { ...api, saveMarks: () => Promise.resolve(saved) }
    await apiActions(saving, queryClient).saveMarks({ examId: 'ex-mid', sectionId: 'sec-10a', subjectId: 'sub-mat', marks: [] })
    release(old)
    await loading
    const first = saved.marks[0]!.studentId
    const shown = getMarks('ex-mid', 'sec-10a', 'sub-mat').find((m) => (useExamsCache.getState().apiId[m.studentId] ?? m.studentId) === first)
    expect(shown?.marks).toBe(7)
  })

  it('the marks sheet preview: the server’s rows with app ids, rows 9 and 17 flagged', async () => {
    signInServer()
    const preview: MarksSheetPreview = {
      fileName: 'Mid-term-marks.xlsx',
      ready: 1,
      problems: 2,
      rows: [
        { rowNo: 2, rollNo: 1, name: 'A', marksText: '70', marks: 70, absent: false, studentId: apiStudent(0), error: null },
        { rowNo: 10, rollNo: 9, name: 'B', marksText: '85', marks: 85, absent: false, studentId: apiStudent(8), error: 'over_max' },
        { rowNo: 18, rollNo: 17, name: 'Rohan Mehta', marksText: '60', marks: 60, absent: false, studentId: null, error: 'not_found' },
      ],
    }
    const { api, calls } = stub({
      '/v1/exams': list([midTerm([paper()])]),
      [`/v1/exam-papers/${U(300)}/marks`]: paperMarks(),
      '/import-preview': preview,
    })
    await loadExams(api)
    await loadPaperMarks('ex-mid', 'sec-10a', 'sub-mat', api)
    const file = new File(['Roll no,Marks\n1,70\n'], 'Mid-term-marks.xlsx')
    const out = await apiActions(api, queryClient).previewMarksImport({ examId: 'ex-mid', sectionId: 'sec-10a', subjectId: 'sub-mat', file })
    const sent = calls.find((c) => c.path.endsWith('/import-preview'))!.body as { fileName: string; contentBase64: string }
    expect(sent.fileName).toBe('Mid-term-marks.xlsx')
    expect(atob(sent.contentBase64)).toBe('Roll no,Marks\n1,70\n')
    expect(out.rows.map((r) => [r.rollNo, r.errorCode ?? null, r.studentId ?? null])).toEqual([
      [1, null, tenA[0]!.id],
      [9, 'over_max', tenA[8]!.id],
      [17, 'not_found', null],
    ])
  })
})

describe('the exam cell', () => {
  it('a paper counts as submitted only once someone submitted it; a complete draft is still a draft', async () => {
    signInServer('aarambh', 'admin')
    const sections = [SEC_10A, SEC_6B]
    const subjects = [MATHS, ENGLISH]
    const papers: ApiPaper[] = []
    let n = 0
    // 2 sections × 2 subjects: 10-A Maths 32 of 40, 10-A English complete and submitted, 6-B Maths complete but not
    // submitted, 6-B English blank.
    for (const sectionId of sections) {
      for (const subjectId of subjects) {
        const entered = sectionId === SEC_10A ? (subjectId === MATHS ? 32 : 40) : subjectId === MATHS ? 40 : 0
        const submitted = sectionId === SEC_10A && subjectId === ENGLISH
        papers.push(paper({ id: U(400 + n++), sectionId, subjectId, entered, ...(submitted ? { status: 'submitted', submittedBy: PRIYA, submittedAt: '2026-09-09T16:30' } : {}) }))
      }
    }
    const { api } = stub({ '/v1/exams': list([midTerm(papers)]) })
    await loadExams(api)
    const matrix = getExamMatrix('ex-mid')!
    expect(matrix.counts).toMatchObject({ submitted: 1, draft: 2, not_started: 1 })
    expect(matrix.readyToPublish).toBe(false)
    expect(getExamProgress('ex-mid')).toEqual({ done: 2, total: 4 })
  })

  it('Create exam sends a listed subject by its API id and a typed one by name', async () => {
    signInServer('aarambh', 'admin')
    await loadExams(stub({ '/v1/exams': list([]) }).api)
    const DRAWING = U(12)
    const created: ApiExam = {
      id: U(42),
      name: 'Unit Test 2',
      term: 'Term 2',
      status: 'draft',
      publishedOn: null,
      papers: [
        paper({ id: U(320), examId: U(42), subjectId: MATHS, maxMarks: 250, date: '2026-09-15', entered: 0 }),
        paper({ id: U(321), examId: U(42), subjectId: DRAWING, maxMarks: 50, date: '2026-09-16', entered: 0 }),
      ],
    }
    const posts: { body: unknown; key?: string }[] = []
    const client = {
      get: async () => list([]),
      post: async (_path: string, body: unknown, options?: { idempotencyKey?: string }) => {
        posts.push({ body, key: options?.idempotencyKey })
        return created
      },
    } as unknown as ApiClient
    const exam = await apiActions(createExamsApi(client), queryClient).addExam(
      {
        name: 'Unit Test 2',
        term: 'Term 2',
        sectionIds: ['sec-10a'],
        subjects: [
          { subjectId: 'sub-mat', maxMarks: 250, date: '2026-09-15' },
          { subjectName: 'Drawing', maxMarks: 50, date: '2026-09-16' },
        ],
      },
      { idempotencyKey: 'key-1' },
    )
    expect(posts).toEqual([
      {
        key: 'key-1',
        body: {
          name: 'Unit Test 2',
          term: 'Term 2',
          sectionIds: [SEC_10A],
          subjects: [
            { subjectId: MATHS, maxMarks: 250, date: '2026-09-15' },
            { subjectName: 'Drawing', maxMarks: 50, date: '2026-09-16' },
          ],
        },
      },
    ])
    expect(exam).toMatchObject({ id: U(42), status: 'draft' })
    expect(exam.subjects.map((s) => s.subjectId)).toEqual(['sub-mat', DRAWING])
  })
})

describe('Create exam in a mock session (Add subject)', () => {
  it('a typed name is the listed subject when it matches (any case), else a new subject with its own code', () => {
    const store = useDataStore.getState()
    expect(store.addExamSubject('  mathematics ').id).toBe('sub-mat')
    expect(store.addExamSubject('computer science').id).toBe('sub-cs')
    const san = store.addExamSubject('Sanskrit  Literature')
    expect(san).toMatchObject({ name: 'Sanskrit Literature', code: 'SL' })
    expect(useDataStore.getState().addExamSubject('sanskrit literature').id).toBe(san.id)
    // The code never repeats one the school has: Social Science is SST, Physical Education PE.
    expect(useDataStore.getState().addExamSubject('Psychology Education')).toMatchObject({ code: 'PE2' })
    expect(useDataStore.getState().extraSubjects).toHaveLength(2)
  })
})

describe('grading per the school’s scheme', () => {
  it('CBSE in the mock; the school’s scheme (ICSE here) in an API session', async () => {
    expect([gradeOf(70, 80), gradeVariant('A2')]).toEqual(['A2', 'good'])
    signInServer()
    const { api } = stub({ '/v1/exams': list([midTerm([paper()])], 'icse') })
    await loadExams(api)
    expect([gradeOf(70, 80), gradeVariant('B'), gradeOf(24, 80), gradeVariant('F')]).toEqual(['B', 'good', 'F', 'bad'])
  })
})

describe('session changes', () => {
  it('clears the exams cache when the person changes', async () => {
    clearCachesOnSessionChange()
    signInServer()
    const { api } = stub({ '/v1/exams': list([midTerm([paper()])]) })
    await loadExams(api)
    expect(useExamsCache.getState().examsLoaded).toBe(true)
    signInServer('aarambh', 'admin')
    expect(useExamsCache.getState().examsLoaded).toBe(false)
  })
})
