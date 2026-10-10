// Prompt 26's data layer: the '@/mock' result and report-card selectors read the results cache in an API session (a
// parent's published results with the frozen card and no class comparison, the exam cell's class cards and preview,
// the analysis), never the mock's marks (the demo school included); the moderation actions send the reason and the
// mark the panel showed, put the answer in the cache and refresh what changed; the principal's queue comes from the
// API's papers; and the server's result maths gives exactly what the mock's gave for the demo school's exams. The API
// client is a stub.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ApiExam, ApiPaper, ExamList, PaperMarks } from '@shared/exams'
import type { LearningRefs } from '@shared/learning'
import { classResults, forFamily, type ApiReportCard, type ExamAnalysis, type SectionReportCards, type StudentResults } from '@shared/report-cards'
import { ApiError, type ApiClient } from '@/lib/api'
import {
  getExam,
  getExamAnalytics,
  getExamResult,
  getExamScores,
  getExamsForSection,
  getLatestExamMarks,
  getLatestExamPct,
  getMarkModerations,
  getMarks,
  getMarkSubmission,
  getPaperSentBack,
  getPaperStatus,
  getPendingApprovals,
  getPrincipalQueue,
  getReportCard,
  getReportCardRoster,
} from '@/mock'
import { exams as fixtureExams, marks as fixtureMarks } from '@/mock/data/academics'
import { subjects as fixtureSubjects } from '@/mock/data/school'
import { staff } from '@/mock/data/staff'
import { students } from '@/mock/data/students'
import { useDataStore } from '@/store/data'
import { useExamsCache } from '@/store/examsCache'
import { usePeopleCache } from '@/store/peopleCache'
import { useResultsCache } from '@/store/resultsCache'
import { useSession } from '@/store/session'
import { clearCachesOnSessionChange, queryClient } from '@/data/queryClient'
import { createExamsApi } from '@/data/exams/api'
import { examsKeys, loadExams, loadPaperMarks } from '@/data/exams/loaders'
import { apiActions, isMarksChanged, isMovedOn } from '@/data/exams/moderation-actions'
import { loadExamAnalysis, loadSectionCards, loadStudentResults, resultsKeys } from '@/data/exams/results-loaders'

const U = (n: number) => `0199c000-0000-7000-8000-${String(n).padStart(12, '0')}`
const SEC_10A = U(1)
const MATHS = U(10)
const ENGLISH = U(11)
const PRIYA = U(20)
const RAMESH = U(21)
const MEERA = U(22)
const MID = U(40)
const UT1 = U(41)
const RAHUL = U(1012)
const employeeIdOf = (id: string) => staff.find((s) => s.id === id)!.employeeId
const tenA = students.filter((s) => s.sectionId === 'sec-10a').sort((a, b) => a.rollNo - b.rollNo)
const rahul = students.find((s) => s.id === 'stu-rahul')!
const apiStudent = (i: number) => U(1000 + i)

const refs: LearningRefs = {
  sections: [{ id: SEC_10A, className: '10', sectionName: 'A', label: '10-A' }],
  subjects: [
    { id: MATHS, code: 'MAT', name: 'Mathematics', shortName: 'Maths' },
    { id: ENGLISH, code: 'ENG', name: 'English', shortName: null },
  ],
  teachers: [
    { id: PRIYA, employeeId: employeeIdOf('stf-priya'), name: 'Priya Sharma' },
    { id: RAMESH, employeeId: employeeIdOf('stf-ramesh'), name: 'Ramesh Pai' },
    { id: MEERA, employeeId: employeeIdOf('stf-meera'), name: 'Meera Nair' },
  ],
}

const paper = (over: Partial<ApiPaper> = {}): ApiPaper => ({
  id: U(300),
  examId: MID,
  sectionId: SEC_10A,
  subjectId: MATHS,
  maxMarks: 80,
  date: '2026-08-31',
  status: 'draft',
  entered: 40,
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
const submittedPaper = (over: Partial<ApiPaper> = {}) => paper({ status: 'submitted', submittedBy: PRIYA, submittedAt: '2026-09-10T13:10', ...over })
const midTerm = (papers: ApiPaper[], status: ApiExam['status'] = 'marks_entry'): ApiExam => ({ id: MID, name: 'Mid-term Examination', term: 'Term 1', status, publishedOn: null, papers })
const list = (exams: ApiExam[]): ExamList => ({ exams, refs, gradingScheme: 'cbse', today: '2026-09-10' })

const paperMarks = (over: Partial<PaperMarks> = {}): PaperMarks => ({
  exam: { id: MID, name: 'Mid-term Examination', term: 'Term 1', status: 'moderation', publishedOn: null },
  paper: submittedPaper(),
  students: tenA.map((s, i) => ({ id: apiStudent(i), admissionNo: s.admissionNo, firstName: s.firstName, lastName: s.lastName, rollNo: s.rollNo })),
  marks: tenA.map((_, i) => ({ studentId: apiStudent(i), marks: 60, absent: false })),
  moderations: [],
  gradingScheme: 'cbse',
  refs,
  ...over,
})

/** Rahul's Unit Test 1 card as the server freezes it: 127 of 150, rank 3 of 24. */
const card = (over: Partial<ApiReportCard> = {}): ApiReportCard => ({
  subjects: [
    { subjectId: MATHS, name: 'Mathematics', code: 'MAT', maxMarks: 25, marks: 22, absent: false, grade: 'A2', classAvg: 17.5 },
    { subjectId: ENGLISH, name: 'English', code: 'ENG', maxMarks: 25, marks: null, absent: true, grade: null, classAvg: 16 },
  ],
  total: 22,
  totalMax: 25,
  fullMax: 50,
  pct: 88,
  grade: 'A2',
  rank: null,
  rankOf: 24,
  classSize: 40,
  classAvgTotal: 33.5,
  classAvgPct: 67,
  school: { name: 'Aarambh Public School', address: 'Jayanagar, Bengaluru', board: 'CBSE', logoUrl: null, academicYear: '2026-27' },
  exam: { id: UT1, name: 'Unit Test 1', term: 'Term 1', publishedOn: '2026-08-28' },
  student: { id: RAHUL, admissionNo: rahul.admissionNo, firstName: 'Rahul', lastName: 'Sharma', dob: '2011-03-14', rollNo: 12, sectionId: SEC_10A, className: '10', sectionName: 'A' },
  guardians: { father: 'Suresh Sharma', mother: 'Kavita Sharma' },
  classTeacher: 'Priya Sharma',
  principal: 'Meera Nair',
  gradingScheme: 'cbse',
  attendance: { attended: 46.5, working: 50, pct: 93, from: '2026-07-01', to: '2026-08-28' },
  coScholastic: [{ area: 'Discipline', grade: 'A' }],
  remark: 'Rahul has shown consistent improvement this term.',
  version: 1,
  issuedAt: '2026-08-28T10:00',
  ...over,
})

const studentResults = (family: boolean): StudentResults => ({
  studentId: RAHUL,
  sectionId: SEC_10A,
  results: [
    {
      exam: {
        id: UT1,
        name: 'Unit Test 1',
        term: 'Term 1',
        from: '2026-07-20',
        to: '2026-07-21',
        publishedOn: '2026-08-28',
        papers: [
          { subjectId: MATHS, maxMarks: 25, date: '2026-07-20' },
          { subjectId: ENGLISH, maxMarks: 25, date: '2026-07-21' },
        ],
      },
      card: family ? forFamily(card()) : card(),
    },
  ],
  pending: [
    {
      id: MID,
      name: 'Mid-term Examination',
      term: 'Term 1',
      from: '2026-08-31',
      to: '2026-09-01',
      publishedOn: null,
      papers: [
        { subjectId: MATHS, maxMarks: 80, date: '2026-08-31' },
        { subjectId: ENGLISH, maxMarks: 80, date: '2026-09-01' },
      ],
    },
  ],
  gradingScheme: 'cbse',
  refs: { ...refs, teachers: [] },
})

function signInServer(subdomain = 'aarambh', role: 'teacher' | 'admin' | 'principal' | 'parent' = 'admin') {
  useSession.setState({
    source: 'server',
    serverRole: role,
    school: { name: 'School', subdomain },
    currentRole: role,
    currentUser: { id: role === 'parent' ? 'gdn-suresh' : 'stf-ramesh', name: 'Someone', title: '', kind: role === 'parent' ? 'guardian' : 'staff' },
    permissions: null,
  })
}

function stub(routes: Record<string, unknown>) {
  const calls: { method: string; path: string; body?: unknown; key?: string }[] = []
  const answer = (path: string) => {
    const hit = Object.entries(routes).find(([p]) => path.endsWith(p) || path.includes(`${p}?`) || (p.endsWith('/') && path.includes(p)))
    if (!hit) throw new Error(`no stub for ${path}`)
    if (hit[1] instanceof Error) throw hit[1]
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

/** The people cache knows Rahul by the mock's id (the parent's children, loaded by the shell). */
function knowRahul() {
  usePeopleCache.setState((s) => ({ apiId: { ...s.apiId, 'stu-rahul': RAHUL }, appId: { ...s.appId, [RAHUL]: 'stu-rahul' } }))
}

beforeEach(() => {
  useExamsCache.getState().reset()
  useResultsCache.getState().reset()
  usePeopleCache.getState().reset()
  useDataStore.getState().reset()
  queryClient.clear()
})
afterEach(() => {
  useSession.setState({ source: null, serverRole: null, school: null, currentRole: null, currentUser: null, permissions: null })
  vi.restoreAllMocks()
})

describe('a signed-in session reads results from the API only', () => {
  it('the demo school shows none of the mock’s marks or results until its own have loaded', () => {
    // A dev-switcher session: the mock, as before.
    expect(getExamResult('ex-ut1', 'stu-rahul')?.total).toBeGreaterThan(0)
    expect(getLatestExamMarks('stu-rahul')?.exam.id).toBe('ex-ut1')
    expect(getReportCard('stu-rahul', 'ex-ut1')?.published).toBe(true)
    signInServer('aarambh', 'parent')
    expect(getExamResult('ex-ut1', 'stu-rahul')).toBeUndefined()
    expect(getLatestExamMarks('stu-rahul')).toBeUndefined()
    expect(getLatestExamPct('stu-rahul')).toBeUndefined()
    expect(getReportCard('stu-rahul', 'ex-ut1')).toBeUndefined()
    expect(getExamScores('ex-ut1')).toEqual([])
    expect(getExamAnalytics('ex-ut1')).toBeUndefined()
    expect(getExam('ex-ut1')).toBeUndefined()
    expect(getMarks('ex-ut1', 'sec-10a', 'sub-mat').every((m) => m.marks === null && !m.absent)).toBe(true)
    expect(getPaperStatus('ex-mid', 'sec-10a', 'sub-sci')).toMatchObject({ status: 'not_started', entered: 0, total: 0 })
  })

  it('any other school never sees them either', () => {
    signInServer('pilot-one', 'admin')
    expect(getExamResult('ex-ut1', 'stu-rahul')).toBeUndefined()
    expect(getReportCard('stu-rahul', 'ex-ut1')).toBeUndefined()
    expect(getExamsForSection('sec-10a')).toEqual([])
    expect(getPrincipalQueue().filter((i) => i.kind === 'marks' || i.kind === 'exam')).toEqual([])
  })
})

describe('a parent’s results', () => {
  it('the published exam with its frozen card, the exam to come by name only, and no comparison with the class', async () => {
    signInServer('aarambh', 'parent')
    knowRahul()
    const { api, calls } = stub({ [`/v1/students/${RAHUL}/results`]: studentResults(true) })
    expect(await loadStudentResults('stu-rahul', api)).toBe(1)
    expect(calls[0]).toMatchObject({ method: 'GET', path: `/v1/students/${RAHUL}/results` })
    // A parent has no exams list of her own: the Marks tab's exams are these (the demo's ids kept by name).
    expect(useExamsCache.getState().examsLoaded).toBe(true)
    expect(getExamsForSection('sec-10a').map((e) => [e.id, e.status])).toEqual([
      ['ex-ut1', 'published'],
      ['ex-mid', 'marks_entry'],
    ])
    const result = getExamResult('ex-ut1', 'stu-rahul')!
    expect(result).toMatchObject({ total: 22, totalMax: 25, pct: 88, rank: undefined, rankOf: 24, classSize: 40, classAvgTotal: null, classAvgPct: null })
    expect(result.exam).toMatchObject({ id: 'ex-ut1', name: 'Unit Test 1', status: 'published' })
    expect(result.rows).toEqual([
      { subjectId: 'sub-mat', maxMarks: 25, marks: 22, absent: false, classAvg: null, name: 'Mathematics', grade: 'A2' },
      { subjectId: 'sub-eng', maxMarks: 25, marks: null, absent: true, classAvg: null, name: 'English', grade: null },
    ])
    // The exam still to come has no result at all.
    expect(getExamResult('ex-mid', 'stu-rahul')).toBeUndefined()
    expect(getLatestExamMarks('stu-rahul')).toMatchObject({ exam: { id: 'ex-ut1' }, rows: [{ subjectId: 'sub-mat', marks: 22 }, { subjectId: 'sub-eng', absent: true }] })
    expect(getLatestExamPct('stu-rahul')?.pct).toBe(88)
  })

  it('the report card prints from the frozen card: the school, the names, attendance and the remark as issued', async () => {
    signInServer('aarambh', 'parent')
    knowRahul()
    const { api } = stub({ [`/v1/students/${RAHUL}/results`]: studentResults(true) })
    await loadStudentResults('stu-rahul', api)
    const view = getReportCard('stu-rahul', 'ex-ut1')!
    expect(view).toMatchObject({
      published: true,
      version: 1,
      classLabel: '10-A',
      school: { name: 'Aarambh Public School', board: 'CBSE', academicYear: '2026-27' },
      father: 'Suresh Sharma',
      mother: 'Kavita Sharma',
      classTeacher: 'Priya Sharma',
      principal: 'Meera Nair',
      attendance: { attended: 46.5, working: 50, pct: 93, from: '2026-07-01', to: '2026-08-28' },
      coScholastic: [{ area: 'Discipline', grade: 'A' }],
      remark: 'Rahul has shown consistent improvement this term.',
    })
    expect(view.student).toMatchObject({ id: 'stu-rahul', firstName: 'Rahul', rollNo: 12, sectionId: 'sec-10a', admissionNo: rahul.admissionNo })
    expect(view.outdated).toBeUndefined()
    expect(getReportCard('stu-rahul', 'ex-mid')).toBeUndefined()
  })

  it('two children who sat the same exam in different classes each get it on their own Marks tab', async () => {
    signInServer('aarambh', 'parent')
    knowRahul()
    const ANANYA = U(2007)
    const SEC_6B = U(2)
    const ananya = students.find((x) => x.id === 'stu-ananya')!
    usePeopleCache.setState((st) => ({ apiId: { ...st.apiId, 'stu-ananya': ANANYA }, appId: { ...st.appId, [ANANYA]: 'stu-ananya' } }))
    const hers = studentResults(true)
    const sister: StudentResults = {
      ...hers,
      studentId: ANANYA,
      sectionId: SEC_6B,
      results: hers.results.map((r) => ({
        ...r,
        card: { ...r.card, total: 41, student: { ...r.card.student, id: ANANYA, admissionNo: ananya.admissionNo, firstName: 'Ananya', rollNo: 7, sectionId: SEC_6B, className: '6', sectionName: 'B' } },
      })),
      refs: { ...hers.refs, sections: [{ id: SEC_6B, className: '6', sectionName: 'B', label: '6-B' }] },
    }
    await loadStudentResults('stu-rahul', stub({ '/results': studentResults(true) }).api)
    await loadStudentResults('stu-ananya', stub({ '/results': sister }).api)
    expect(getExamsForSection('sec-10a').map((e) => e.id)).toEqual(['ex-ut1', 'ex-mid'])
    expect(getExamsForSection('sec-6b').map((e) => e.id)).toEqual(['ex-ut1', 'ex-mid'])
    expect(getExamResult('ex-ut1', 'stu-ananya')?.total).toBe(41)
    expect(getExamResult('ex-ut1', 'stu-rahul')?.total).toBe(22)
    expect(getReportCard('stu-ananya', 'ex-ut1')?.classLabel).toBe('6-B')
  })

  it('a child the API refuses (or doesn’t have) loads as no results: the screen shows its own empty state', async () => {
    signInServer('aarambh', 'parent')
    knowRahul()
    const { api } = stub({ '/results': new ApiError({ code: 'forbidden', status: 403, message: 'No.' }) })
    expect(await loadStudentResults('stu-rahul', api)).toBe(0)
    expect(getExamResult('ex-ut1', 'stu-rahul')).toBeUndefined()
    expect(getExamsForSection('sec-10a')).toEqual([])
    // An id nobody has heard of never reaches the API.
    const { api: unused, calls } = stub({})
    expect(await loadStudentResults('stu-nobody', unused)).toBe(0)
    expect(calls).toEqual([])
  })
})

describe('the exam cell’s report cards', () => {
  const cards = (published: boolean, over: Partial<ApiReportCard> = {}): SectionReportCards => ({
    examId: UT1,
    sectionId: SEC_10A,
    published,
    cards: [card({ ...(published ? {} : { version: 0, issuedAt: null }), ...over })],
    refs: { ...refs, teachers: [] },
  })
  const unitTest: ApiExam = { id: UT1, name: 'Unit Test 1', term: 'Term 1', status: 'published', publishedOn: '2026-08-28', papers: [paper({ id: U(310), examId: UT1, maxMarks: 25, status: 'published' })] }

  it('a class’s frozen cards, with the class average staff see and the card a correction left behind', async () => {
    signInServer('aarambh', 'admin')
    const { api, calls } = stub({ '/v1/exams': list([unitTest]), '/report-cards': cards(true, { outdated: true }) })
    await loadExams(api)
    expect(await loadSectionCards('ex-ut1', 'sec-10a', api)).toBe(1)
    expect(calls.at(-1)!.path).toBe(`/v1/exams/${UT1}/report-cards?sectionId=${SEC_10A}`)
    expect(getReportCardRoster('ex-ut1', 'sec-10a').map((s) => [s.id, s.rollNo])).toEqual([['stu-rahul', 12]])
    const view = getReportCard('stu-rahul', 'ex-ut1')!
    expect(view).toMatchObject({ published: true, outdated: true, version: 1 })
    expect(view.result.rows[0]).toMatchObject({ subjectId: 'sub-mat', classAvg: 17.5 })
    expect(view.result).toMatchObject({ classAvgTotal: 33.5, classAvgPct: 67 })
  })

  it('before publishing: a preview (version 0, not published); a class the API refuses has no cards', async () => {
    signInServer('aarambh', 'admin')
    const { api } = stub({ '/v1/exams': list([midTerm([paper()])]), '/report-cards': { ...cards(false), examId: MID } })
    await loadExams(api)
    await loadSectionCards('ex-mid', 'sec-10a', api)
    expect(getReportCard('stu-rahul', 'ex-mid')).toMatchObject({ published: false, version: 0, issuedAt: null })
    const refusing = { ...api, sectionCards: () => Promise.reject(new ApiError({ code: 'conflict', status: 409, message: 'Not yet.' })) }
    await loadSectionCards('ex-mid', 'sec-10a', refusing)
    expect(getReportCardRoster('ex-mid', 'sec-10a')).toEqual([])
    expect(getReportCard('stu-rahul', 'ex-mid')).toBeUndefined()
  })

  it('the analysis: scores, class and subject averages in the exam’s own order, and the earlier exam for the drops', async () => {
    signInServer('aarambh', 'admin')
    const analysis: ExamAnalysis = {
      examId: MID,
      scores: [{ studentId: RAHUL, admissionNo: rahul.admissionNo, name: 'Rahul Sharma', sectionId: SEC_10A, rollNo: 12, total: 398, max: 480, pct: 82.9, complete: true }],
      byClass: [{ sectionId: SEC_10A, students: 40, avgPct: 71.2, top: [{ studentId: RAHUL, name: 'Rahul Sharma', pct: 82.9 }] }],
      bySubject: [
        { subjectId: ENGLISH, avgPct: 64 },
        { subjectId: MATHS, avgPct: 70 },
      ],
      previous: { examId: UT1, name: 'Unit Test 1', scores: [{ studentId: RAHUL, pct: 95, complete: true }] },
      gradingScheme: 'cbse',
      refs: { ...refs, teachers: [] },
    }
    const published = midTerm([paper({ status: 'published' }), paper({ id: U(301), subjectId: ENGLISH, date: '2026-09-01', status: 'published' })], 'published')
    const { api } = stub({ '/v1/exams': list([{ ...published, publishedOn: '2026-09-10' }]), '/analysis': analysis })
    await loadExams(api)
    await loadExamAnalysis('ex-mid', api)
    expect(getExamScores('ex-mid')).toEqual([{ studentId: 'stu-rahul', name: 'Rahul Sharma', sectionId: 'sec-10a', rollNo: 12, total: 398, max: 480, pct: 82.9, complete: true }])
    const a = getExamAnalytics('ex-mid')!
    expect(a.byClass).toEqual([{ sectionId: 'sec-10a', students: 40, avgPct: 71.2, top: [{ studentId: 'stu-rahul', name: 'Rahul Sharma', pct: 82.9 }] }])
    // The exam's subjects are in paper order (Maths, then English), whatever order the API listed the averages in.
    expect(a.bySubject).toEqual([
      { subjectId: 'sub-mat', avgPct: 70 },
      { subjectId: 'sub-eng', avgPct: 64 },
    ])
    // The earlier exam's percentages came along, for "students who dropped".
    expect(getExamScores('ex-ut1')).toEqual([expect.objectContaining({ studentId: 'stu-rahul', pct: 95, complete: true })])
  })
})

describe('moderation actions', () => {
  const ref = { examId: 'ex-mid', sectionId: 'sec-10a', subjectId: 'sub-mat' }
  async function open(routes: Record<string, unknown> = {}) {
    signInServer('aarambh', 'admin')
    const s = stub({ '/v1/exams': list([midTerm([submittedPaper()], 'moderation')]), [`/v1/exam-papers/${U(300)}/marks`]: paperMarks(), ...routes })
    await loadExams(s.api)
    await loadPaperMarks('ex-mid', 'sec-10a', 'sub-mat', s.api)
    return s
  }

  it('a moderation edit sends the reason and, for each mark, the mark the panel showed; the trail comes back', async () => {
    const moderated = paperMarks({
      paper: submittedPaper({ moderations: 1 }),
      marks: tenA.map((_, i) => ({ studentId: apiStudent(i), marks: i === 11 ? 64.5 : 60, absent: false })),
      moderations: [{ id: U(900), studentId: apiStudent(11), kind: 'moderation', oldMarks: 60, oldAbsent: false, newMarks: 64.5, newAbsent: false, reason: 'Totalling error', byStaffId: RAMESH, at: '2026-09-10T13:20' }],
    })
    const { api, calls } = await open({ '/moderation': moderated })
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries')
    await apiActions(api, queryClient).moderateMarks(ref, 'Totalling error', [{ studentId: tenA[11]!.id, marks: 64.5, absent: false, seen: { marks: 60, absent: false } }])
    const put = calls.find((c) => c.path.endsWith('/moderation'))!
    expect(put).toMatchObject({ method: 'PUT', path: `/v1/exam-papers/${U(300)}/moderation` })
    expect(put.key).toEqual(expect.any(String))
    expect(put.body).toEqual({ reason: 'Totalling error', rows: [{ studentId: apiStudent(11), marks: 64.5, absent: false, expected: { marks: 60, absent: false } }] })
    expect(invalidate.mock.calls.map((c) => c[0]?.queryKey)).toEqual([examsKeys.list])
    expect(getMarks('ex-mid', 'sec-10a', 'sub-mat').find((m) => m.student.rollNo === 12)?.marks).toBe(64.5)
    expect(getMarkModerations('ex-mid', 'sec-10a', 'sub-mat')).toEqual([
      { id: U(900), studentId: tenA[11]!.id, kind: 'moderation', from: 60, to: 64.5, reason: 'Totalling error', by: 'stf-ramesh', at: '2026-09-10T13:20' },
    ])
    expect(getPaperStatus('ex-mid', 'sec-10a', 'sub-mat').status).toBe('submitted')
  })

  it('the exam cell’s entry on a draft names what it saw too; a blank it saw is null', async () => {
    const { api, calls } = await open({ [`/v1/exam-papers/${U(300)}/marks`]: paperMarks({ paper: paper({ entered: 39 }) }) })
    await apiActions(api, queryClient).enterMarks(ref, [{ studentId: tenA[0]!.id, marks: null, absent: true, seen: null }])
    expect(calls.find((c) => c.method === 'PUT')!.body).toEqual({ rows: [{ studentId: apiStudent(0), marks: null, absent: true, expected: null }] })
  })

  it('approve, send back and reopen put the paper’s new state in the cache: the teacher’s screen follows', async () => {
    const approved = paperMarks({ paper: submittedPaper({ status: 'approved', decidedBy: MEERA, decidedByRole: 'principal', decidedAt: '2026-09-10T14:00' }) })
    const back = paperMarks({ paper: paper({ sentBackBy: RAMESH, sentBackAt: '2026-09-10T14:05', sentBackReason: 'Roll 12 looks low' }), exam: { ...paperMarks().exam, status: 'marks_entry' } })
    const { api, calls } = await open({ '/approve': approved, '/send-back': back, '/reopen': paperMarks() })
    const actions = apiActions(api, queryClient)
    await actions.approvePaper({ ...ref, by: 'stf-meera' })
    expect(getPaperStatus('ex-mid', 'sec-10a', 'sub-mat').status).toBe('moderated')
    expect(getMarkSubmission('ex-mid', 'sec-10a', 'sub-mat')).toMatchObject({ status: 'approved', decidedBy: 'stf-meera', decidedByRole: 'principal', by: 'stf-priya' })
    await actions.reopenPaper(ref)
    expect(getMarkSubmission('ex-mid', 'sec-10a', 'sub-mat')).toEqual({ ...ref, by: 'stf-priya', at: '2026-09-10T13:10' })
    await actions.sendBackPaper({ ...ref, by: 'stf-ramesh' }, '  Roll 12 looks low ')
    expect(calls.find((c) => c.path.endsWith('/send-back'))!.body).toEqual({ reason: 'Roll 12 looks low' })
    // A draft again: no submission, and the note for the teacher.
    expect(getMarkSubmission('ex-mid', 'sec-10a', 'sub-mat')).toBeUndefined()
    expect(getPaperSentBack('ex-mid', 'sec-10a', 'sub-mat')).toEqual({ by: 'stf-ramesh', at: '2026-09-10T14:05', reason: 'Roll 12 looks low' })
    expect(getExam('ex-mid')?.status).toBe('marks_entry')
  })

  it('a refusal says which kind it is, and the paper and the list are read again', async () => {
    const { api } = await open()
    const changed = new ApiError({ code: 'marks_changed', status: 409, message: 'A mark changed.' })
    const moved = new ApiError({ code: 'transition_not_allowed', status: 409, message: 'Already approved.' })
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries')
    const a = await apiActions({ ...api, moderate: () => Promise.reject(changed) }, queryClient)
      .moderateMarks(ref, 'Reason', [])
      .catch((e: unknown) => e)
    expect([isMarksChanged(a), isMovedOn(a)]).toEqual([true, false])
    expect(invalidate.mock.calls.map((c) => c[0]?.queryKey)).toEqual([examsKeys.paper('ex-mid', 'sec-10a', 'sub-mat'), examsKeys.list])
    const b = await apiActions({ ...api, approve: () => Promise.reject(moved) }, queryClient)
      .approvePaper({ ...ref, by: 'stf-ramesh' })
      .catch((e: unknown) => e)
    expect([isMarksChanged(b), isMovedOn(b)]).toEqual([false, true])
  })

  it('Approve all names exactly the papers the screen listed; Publish refreshes the exams and every result', async () => {
    const { api, calls } = await open({
      '/approve-all': { exam: midTerm([submittedPaper({ status: 'approved' })], 'moderation'), approved: 1 },
      '/publish': { exam: midTerm([paper({ status: 'published' })], 'published'), reportCards: 40, notified: 12 },
    })
    const actions = apiActions(api, queryClient)
    expect(await actions.approveAll('ex-mid', [ref], 'stf-ramesh')).toBe(1)
    expect(calls.find((c) => c.path.endsWith('/approve-all'))).toMatchObject({ path: `/v1/exams/${MID}/approve-all`, body: { paperIds: [U(300)] } })
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries')
    expect(await actions.publishExam('ex-mid')).toEqual({ reportCards: 40 })
    expect(calls.find((c) => c.path.endsWith('/publish'))).toMatchObject({ method: 'POST', path: `/v1/exams/${MID}/publish` })
    const keys = invalidate.mock.calls.map((c) => JSON.stringify(c[0]?.queryKey))
    expect(keys).toContain(JSON.stringify(examsKeys.list))
    expect(keys).toContain(JSON.stringify(resultsKeys.all))
  })

  it('a remark and a reissue go to the API with the student’s API id', async () => {
    const { api, calls } = await open({ '/report-card-notes/': { studentId: apiStudent(11), remark: 'Steady', coScholastic: [] }, '/reissue': { reissued: 1, unchanged: 0, notified: 1 } })
    const actions = apiActions(api, queryClient)
    await actions.saveReportCardRemark('ex-mid', tenA[11]!.id, 'Steady')
    expect(calls.at(-1)).toMatchObject({ method: 'PUT', path: `/v1/exams/${MID}/report-card-notes/${apiStudent(11)}`, body: { remark: 'Steady' } })
    expect(await actions.reissueReportCards('ex-mid', [tenA[11]!.id], 'Re-checked')).toEqual({ reissued: 1, unchanged: 0 })
    expect(calls.at(-1)).toMatchObject({ path: `/v1/exams/${MID}/report-cards/reissue`, body: { studentIds: [apiStudent(11)], reason: 'Re-checked' } })
  })
})

describe('the principal’s queue', () => {
  it('lists the papers waiting for approval, and an exam once every one of its papers is approved', async () => {
    signInServer('aarambh', 'principal')
    const waiting = list([midTerm([submittedPaper(), paper({ id: U(301), subjectId: ENGLISH, date: '2026-09-01', status: 'approved', decidedByRole: 'admin', decidedAt: '2026-09-10T12:00' })], 'moderation')])
    const { api } = stub({ '/v1/exams': waiting })
    await loadExams(api)
    const queue = getPrincipalQueue()
    expect(queue.filter((i) => i.kind === 'marks')).toEqual([
      { kind: 'marks', id: 'marks-ex-mid-sec-10a-sub-mat', submission: { examId: 'ex-mid', sectionId: 'sec-10a', subjectId: 'sub-mat', by: 'stf-priya', at: '2026-09-10T13:10' } },
    ])
    // One paper still waits: nothing to publish yet.
    expect(queue.filter((i) => i.kind === 'exam')).toEqual([])
    expect(getPendingApprovals().filter((a) => a.kind === 'marks')).toEqual([])

    const ready = list([midTerm([submittedPaper({ status: 'moderated', decidedByRole: 'admin', decidedAt: '2026-09-10T12:00' }), paper({ id: U(301), subjectId: ENGLISH, date: '2026-09-01', status: 'approved', decidedByRole: 'principal', decidedAt: '2026-09-10T12:00' })], 'moderation')])
    await loadExams(stub({ '/v1/exams': ready }).api)
    expect(getPrincipalQueue().filter((i) => i.kind === 'marks')).toEqual([])
    expect(getPrincipalQueue().filter((i) => i.kind === 'exam')).toEqual([expect.objectContaining({ kind: 'exam', examId: 'ex-mid' })])
  })
})

describe('session changes', () => {
  it('clears the results cache when the person changes', async () => {
    clearCachesOnSessionChange()
    signInServer('aarambh', 'parent')
    knowRahul()
    await loadStudentResults('stu-rahul', stub({ '/results': studentResults(true) }).api)
    expect(Object.keys(useResultsCache.getState().students)).toEqual(['stu-rahul'])
    signInServer('aarambh', 'admin')
    expect(useResultsCache.getState().students).toEqual({})
  })
})

describe('the server’s result maths is the mock’s', () => {
  it('gives every student of every class the mock’s total, percentage, rank and class averages for each published exam', () => {
    // A dev-switcher session: getExamResult is the mock's own calculation, over the same marks the seed exports.
    const sectionOf = new Map(students.map((s) => [s.id, s.sectionId]))
    for (const exam of fixtureExams.filter((e) => e.status === 'published')) {
      for (const sectionId of exam.sectionIds) {
        const roster = students.filter((s) => s.sectionId === sectionId)
        const marks = new Map(
          fixtureMarks.filter((m) => m.examId === exam.id && sectionOf.get(m.studentId) === sectionId).map((m) => [`${m.studentId}|${m.subjectId}`, m]),
        )
        const results = classResults(
          'cbse',
          exam.subjects.map((s) => ({ subjectId: s.subjectId, name: fixtureSubjects.find((x) => x.id === s.subjectId)?.name ?? '', code: '', maxMarks: s.maxMarks })),
          roster.map((s) => s.id),
          (studentId, subjectId) => {
            const m = marks.get(`${studentId}|${subjectId}`)
            return m && (m.marks !== null || m.absent) ? { marks: m.absent ? null : m.marks, absent: m.absent } : undefined
          },
        )
        for (const student of roster) {
          const mock = getExamResult(exam.id, student.id)!
          const ours = results.get(student.id)!
          const where = `${exam.id} ${student.id}`
          expect([ours.total, ours.totalMax, ours.rank ?? undefined, ours.rankOf], where).toEqual([mock.total, mock.totalMax, mock.rank, mock.rankOf])
          // The number ranked is never the class size unless everyone sat every paper; both say the class is 40.
          expect([ours.classSize, mock.classSize], where).toEqual([roster.length, roster.length])
          expect(ours.rankOf, where).toBeLessThanOrEqual(roster.length)
          expect(ours.pct ?? -1, where).toBeCloseTo(mock.pct ?? -1, 9)
          expect(ours.classAvgTotal ?? -1, where).toBeCloseTo(mock.classAvgTotal ?? -1, 9)
          expect(ours.subjects.map((s) => [s.subjectId, s.marks, s.absent]), where).toEqual(mock.rows.map((r) => [r.subjectId, r.marks, r.absent]))
          ours.subjects.forEach((s, i) => expect(s.classAvg ?? -1, where).toBeCloseTo(mock.rows[i]!.classAvg ?? -1, 9))
        }
      }
    }
  })
})
