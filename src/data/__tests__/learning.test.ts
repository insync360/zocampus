// Prompt 24's data layer: the '@/mock' homework and syllabus selectors read the learning cache in an API session (the
// class's homework with real "seen by" figures, a parent's Done ticks, the plans with the server's figures and day, so
// "behind" and "not updated this week" agree with the API), a real school never sees the demo's, the demo bridge keeps
// the mock's ids, actions send the right bodies with idempotency keys and refresh the cache, and the cache clears on a
// session change. The API client is a stub.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ApiHomework, ApiSyllabusPlan, LearningRefs, SyllabusPlanList } from '@shared/learning'
import type { ApiClient } from '@/lib/api'
import {
  getAttentionAlerts,
  getClassHomework,
  getHomework,
  getHomeworkCompletion,
  getHomeworkSeen,
  getSchoolSyllabus,
  getSyllabus,
  getTeacherPlans,
  isHomeworkDone,
  isStaleSyllabus,
  learningToday,
  weekStartISO,
} from '@/mock'
import { staff } from '@/mock/data/staff'
import { useDataStore } from '@/store/data'
import { useLearningCache } from '@/store/learningCache'
import { usePeopleCache } from '@/store/peopleCache'
import { useSession } from '@/store/session'
import { clearCachesOnSessionChange, queryClient } from '@/data/queryClient'
import { createLearningApi } from '@/data/learning/api'
import { apiActions, homeworkFileProblem } from '@/data/learning/actions'
import { loadChildHomework, loadPlans, loadSectionHomework } from '@/data/learning/loaders'

const U = (n: number) => `0199c000-0000-7000-8000-${String(n).padStart(12, '0')}`
const SEC_10A = U(1)
const SEC_7B = U(2)
const MATHS = U(10)
const PRIYA = U(20)
const MEENAKSHI = U(21)
const RAHUL = U(30)
const employeeIdOf = (id: string) => staff.find((s) => s.id === id)!.employeeId

const refs: LearningRefs = {
  sections: [
    { id: SEC_10A, className: '10', sectionName: 'A', label: '10-A' },
    { id: SEC_7B, className: '7', sectionName: 'B', label: '7-B' },
  ],
  subjects: [{ id: MATHS, code: 'MAT', name: 'Mathematics', shortName: 'Maths' }],
  teachers: [
    { id: PRIYA, employeeId: employeeIdOf('stf-priya'), name: 'Priya Sharma' },
    { id: MEENAKSHI, employeeId: employeeIdOf('stf-meenakshi'), name: 'Meenakshi Sundaram' },
  ],
}

function signInServer(subdomain = 'aarambh', role: 'parent' | 'teacher' | 'admin' | 'principal' = 'admin') {
  useSession.setState({
    source: 'server',
    serverRole: role,
    school: { name: 'School', subdomain },
    currentRole: role,
    currentUser: { id: role === 'parent' ? 'gdn-suresh' : 'stf-priya', name: 'Someone', title: '', kind: role === 'parent' ? 'guardian' : 'staff' },
    permissions: null,
  })
}

/** A stub client: answers by path suffix, records every call. */
function stub(routes: Record<string, unknown>) {
  const calls: { method: string; path: string; body?: unknown; key?: string; query?: unknown }[] = []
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
    get: async (path: string, options?: { query?: unknown }) => {
      calls.push({ method: 'GET', path, query: options?.query })
      return answer(path)
    },
    post: write('POST'),
    put: write('PUT'),
    patch: write('PATCH'),
  } as unknown as ApiClient
  return { api: createLearningApi(client), calls }
}

const homework = (over: Partial<ApiHomework> = {}): ApiHomework => ({
  id: U(100),
  sectionId: SEC_10A,
  subjectId: MATHS,
  teacherId: PRIYA,
  title: 'Exercise 4.2',
  description: 'Questions 1 to 8.',
  dueDate: '2026-09-11',
  postedAt: '2026-09-09T16:10',
  attachment: { fileName: 'Exercise-4.2.pdf', contentType: 'application/pdf', sizeBytes: 1000, hasFile: true },
  ...over,
})

const chapter = (n: number, over: Partial<ApiSyllabusPlan['chapters'][number]> = {}) => ({
  id: U(500 + n),
  position: n,
  title: `Chapter ${n}`,
  targetStart: '2026-08-01',
  targetEnd: '2026-08-31',
  actualEnd: null,
  progressPct: 50,
  status: 'in_progress' as const,
  note: null,
  ...over,
})

const plan = (over: Partial<ApiSyllabusPlan> = {}): ApiSyllabusPlan => ({
  id: U(200),
  sectionId: SEC_10A,
  subjectId: MATHS,
  teacherId: PRIYA,
  lastUpdated: '2026-09-08',
  tracked: false,
  expectedPct: 75,
  actualPct: 61,
  gap: 14,
  behind: true,
  stale: false,
  chapters: [chapter(2), chapter(1)],
  ...over,
})

const tracked = plan({
  id: U(201),
  sectionId: SEC_7B,
  subjectId: MATHS,
  teacherId: MEENAKSHI,
  lastUpdated: '2026-09-02',
  tracked: true,
  expectedPct: 70,
  actualPct: 57,
  gap: 13,
  stale: true,
  chapters: [],
})

const planList = (plans: ApiSyllabusPlan[], today = '2026-09-10', weekStart = '2026-09-07'): SyllabusPlanList => ({ today, weekStart, plans, refs })

beforeEach(() => {
  useLearningCache.getState().reset()
  usePeopleCache.getState().reset()
  useDataStore.getState().reset()
  queryClient.clear()
})
afterEach(() => {
  useSession.setState({ source: null, serverRole: null, school: null, currentRole: null, currentUser: null, permissions: null })
  vi.restoreAllMocks()
})

describe('homework', () => {
  it('a dev-switcher session reads the mock; an API session the class’s homework with real "seen by" figures', async () => {
    // Mock: hw-1 is 31 of 40.
    const mock = getClassHomework('sec-10a', 'sub-mat')
    expect(mock[0]!.title).toBe('Exercise 4.2')
    expect(getHomeworkSeen(mock[0]!)).toEqual({ seen: 31, total: 40 })

    signInServer('aarambh', 'teacher')
    usePeopleCache.setState({ apiId: { 'sec-10a': SEC_10A } })
    const { api, calls } = stub({
      '/v1/homework': {
        homework: [homework({ seen: 1, total: 40, doneStudentIds: [RAHUL] }), homework({ id: U(101), title: 'Older', postedAt: '2026-09-01T10:00' })],
        refs,
      },
    })
    await loadSectionHomework('sec-10a', api)
    expect(calls[0]).toMatchObject({ method: 'GET', path: '/v1/homework', query: { sectionId: SEC_10A } })
    // The demo bridge keeps the mock's section, subject and teacher ids.
    const list = getClassHomework('sec-10a', 'sub-mat')
    expect(list.map((h) => h.title)).toEqual(['Exercise 4.2', 'Older'])
    expect(list[0]).toMatchObject({ sectionId: 'sec-10a', subjectId: 'sub-mat', teacherId: 'stf-priya', attachmentName: 'Exercise-4.2.pdf' })
    expect(getHomeworkSeen(list[0]!)).toEqual({ seen: 1, total: 40 })
    // The parents' Done ticks reach the teacher's student profile.
    usePeopleCache.setState({ apiId: { 'sec-10a': SEC_10A, 'stu-rahul': RAHUL } })
    expect(isHomeworkDone('stu-rahul', U(100))).toBe(true)
  })

  it('a real school never sees the demo’s homework', () => {
    signInServer('pilot-one', 'teacher')
    expect(getHomework('sec-10a')).toEqual([])
  })

  it('a parent’s child: the list and the Done ticks, a tick goes to the API, and "seen" is sent once per child', async () => {
    signInServer('aarambh', 'parent')
    usePeopleCache.setState({ apiId: { 'stu-rahul': RAHUL } })
    const { api, calls } = stub({
      ['/homework/child/' + RAHUL]: { homework: [homework({ done: true }), homework({ id: U(101), title: 'Second', done: false })], refs },
      '/done': { homeworkId: U(101), studentId: RAHUL, done: true },
      '/seen': { homeworkId: U(101), studentId: RAHUL, seenAt: 'x' },
    })
    await loadChildHomework('stu-rahul', 'sec-10a', api)
    expect(getHomework('sec-10a')).toHaveLength(2)
    expect(isHomeworkDone('stu-rahul', U(100))).toBe(true)
    expect(isHomeworkDone('stu-rahul', U(101))).toBe(false)
    expect(getHomeworkCompletion('stu-rahul')).toEqual({ done: 1, total: 2 })

    const actions = apiActions(api, queryClient)
    await actions.toggleHomeworkDone('stu-rahul', U(101), true)
    expect(isHomeworkDone('stu-rahul', U(101))).toBe(true)
    expect(calls.find((c) => c.method === 'PUT')).toMatchObject({ path: `/v1/homework/${U(101)}/done`, body: { studentId: RAHUL, done: true } })

    await actions.markHomeworkSeen('stu-rahul', U(101))
    await actions.markHomeworkSeen('stu-rahul', U(101))
    expect(calls.filter((c) => c.path.endsWith('/seen'))).toEqual([expect.objectContaining({ body: { studentId: RAHUL } })])
  })

  it('a failed tick is undone in the cache', async () => {
    signInServer('aarambh', 'parent')
    usePeopleCache.setState({ apiId: { 'stu-rahul': RAHUL } })
    const { api } = stub({ ['/homework/child/' + RAHUL]: { homework: [homework({ done: false })], refs } })
    await loadChildHomework('stu-rahul', 'sec-10a', api)
    const failing = { ...api, setDone: async () => Promise.reject(new Error('offline')) }
    await expect(apiActions(failing, queryClient).toggleHomeworkDone('stu-rahul', U(100), true)).rejects.toThrow('offline')
    expect(isHomeworkDone('stu-rahul', U(100))).toBe(false)
  })

  it('posts with the API’s ids and one idempotency key, uploading the file first', async () => {
    signInServer('aarambh', 'teacher')
    usePeopleCache.setState({ apiId: { 'sec-10a': SEC_10A } })
    useLearningCache.setState({ apiId: { 'sub-mat': MATHS }, appId: { [MATHS]: 'sub-mat' } })
    const fetchMock = vi.fn(async () => new Response(null, { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)
    const { api, calls } = stub({
      '/homework/attachments': { uploadId: U(900), method: 'PUT', url: 'https://files.test/put', headers: { 'content-type': 'application/pdf' }, expiresAt: 'x' },
      '/v1/homework': homework({ id: U(102), title: 'New', seen: 0, total: 40 }),
    })
    const file = new File(['%PDF'], 'sheet.pdf', { type: 'application/pdf' })
    const created = await apiActions(api, queryClient).addHomework(
      { sectionId: 'sec-10a', subjectId: 'sub-mat', teacherId: 'stf-priya', title: 'New', description: '', dueDate: '2026-09-11', file },
      { idempotencyKey: 'key-1' },
    )
    vi.unstubAllGlobals()
    expect(fetchMock).toHaveBeenCalledOnce()
    const post = calls.find((c) => c.path === '/v1/homework')!
    expect(post.key).toBe('key-1')
    expect(post.body).toEqual({
      sectionId: SEC_10A,
      subjectId: MATHS,
      title: 'New',
      dueDate: '2026-09-11',
      attachment: { fileName: 'sheet.pdf', contentType: 'application/pdf', sizeBytes: 4, uploadId: U(900) },
    })
    expect(created).toMatchObject({ id: U(102), sectionId: 'sec-10a', subjectId: 'sub-mat', teacherId: 'stf-priya' })
    // It shows in the class's list at once.
    useLearningCache.setState({ homeworkSections: ['sec-10a'] })
    expect(getClassHomework('sec-10a', 'sub-mat').map((h) => h.id)).toContain(U(102))
  })

  it('only PDF, JPG and PNG files up to 10 MB attach', () => {
    expect(homeworkFileProblem({ name: 'a.pdf', type: 'application/pdf', size: 10 })).toBeNull()
    expect(homeworkFileProblem({ name: 'a.jpeg', type: '', size: 10 })).toBeNull()
    expect(homeworkFileProblem({ name: 'a.docx', type: 'application/msword', size: 10 })).toBe('type')
    expect(homeworkFileProblem({ name: 'a.png', type: 'image/png', size: 11 * 1024 * 1024 })).toBe('size')
  })
})

describe('syllabus', () => {
  it('a dev-switcher session keeps the mock’s figures: 10-A Maths 61% of 75%, 3 classes behind, 4 teachers stale', () => {
    const tenA = getSchoolSyllabus().find((r) => r.sectionId === 'sec-10a' && r.subjectId === 'sub-mat')!
    expect([tenA.actualPct, tenA.expectedPct]).toEqual([61, 75])
    const alerts = getAttentionAlerts()
    expect(alerts.find((a) => a.kind === 'syllabus-behind')?.count).toBe(3)
    expect(alerts.find((a) => a.kind === 'stale-progress')?.count).toBe(4)
  })

  it('reads the API’s plans with the server’s figures and day; tracked rows have no chapter plan', async () => {
    signInServer('aarambh', 'admin')
    const { api } = stub({ '/syllabus/plans': planList([plan(), tracked]) })
    await loadPlans(api)
    const rows = getSchoolSyllabus()
    expect(rows.map((r) => [r.sectionId, r.subjectId, r.teacherId, r.expectedPct, r.actualPct, r.gap])).toEqual([
      ['sec-10a', 'sub-mat', 'stf-priya', 75, 61, 14],
      ['sec-7b', 'sub-mat', 'stf-meenakshi', 70, 57, 13],
    ])
    // Chapters in their order; the tracked row has none.
    expect(getSyllabus('sec-10a', 'sub-mat')!.chapters.map((c) => c.title)).toEqual(['Chapter 1', 'Chapter 2'])
    expect(getSyllabus('sec-7b', 'sub-mat')).toBeUndefined()
    expect(getTeacherPlans('stf-priya')).toHaveLength(1)
    expect(learningToday()).toBe('2026-09-10')
    expect(weekStartISO()).toBe('2026-09-07')
  })

  it('behind and stale follow the server’s day, so the dashboard and the principal agree with it', async () => {
    signInServer('aarambh', 'principal')
    const { api } = stub({ '/syllabus/plans': planList([plan(), tracked]) })
    await loadPlans(api)
    const alerts = getAttentionAlerts()
    expect(alerts.find((a) => a.kind === 'syllabus-behind')?.count).toBe(2)
    expect(alerts.find((a) => a.kind === 'stale-progress')).toMatchObject({ count: 1, meta: 'Meenakshi Sundaram' })

    // A week later on the server: both are stale now.
    useLearningCache.getState().reset()
    const later = stub({ '/syllabus/plans': planList([plan(), tracked], '2026-09-15', '2026-09-14') })
    await loadPlans(later.api)
    expect(getSchoolSyllabus().filter(isStaleSyllabus)).toHaveLength(2)
  })

  it('a real school never sees the demo’s plans', () => {
    signInServer('pilot-one', 'admin')
    expect(getSchoolSyllabus()).toEqual([])
    expect(getSyllabus('sec-10a', 'sub-mat')).toBeUndefined()
  })

  it('a progress update sends the note with its key and moves the figures everyone reads', async () => {
    signInServer('aarambh', 'teacher')
    const { api, calls } = stub({
      '/syllabus/plans': planList([plan()]),
      '/progress': { today: '2026-09-10', weekStart: '2026-09-07', plan: plan({ actualPct: 63, gap: 12, lastUpdated: '2026-09-10' }), refs },
    })
    await loadPlans(api)
    const ch = getSyllabus('sec-10a', 'sub-mat')!.chapters[0]!
    const now = await apiActions(api, queryClient).updateChapter(U(200), ch, 80, '  revision next  ', { idempotencyKey: 'k-2' })
    expect(now).toBe(63)
    expect(calls.find((c) => c.path.endsWith('/progress'))).toMatchObject({
      path: `/v1/syllabus/plans/${U(200)}/chapters/${U(501)}/progress`,
      body: { progressPct: 80, note: 'revision next' },
      key: 'k-2',
    })
    expect(getSchoolSyllabus()[0]).toMatchObject({ actualPct: 63, gap: 12, lastUpdated: '2026-09-10' })
  })

  it('the console’s inline edit sends only what changed; Recalculate and Nudge call their endpoints', async () => {
    signInServer('aarambh', 'admin')
    const result = { today: '2026-09-10', weekStart: '2026-09-07', plan: plan({ expectedPct: 60, gap: -1 }), refs }
    const { api, calls } = stub({
      '/syllabus/plans': planList([plan()]),
      [`/chapters/${U(501)}`]: result,
      '/recalculate': result,
      '/nudge': { planId: U(200), notified: true },
    })
    await loadPlans(api)
    const actions = apiActions(api, queryClient)
    const ch = getSyllabus('sec-10a', 'sub-mat')!.chapters[0]!
    await actions.editChapter(U(200), { ...ch, targetEnd: '2026-09-20' }, { targetEnd: '2026-09-20' })
    expect(calls.find((c) => c.method === 'PATCH')).toMatchObject({ body: { targetEnd: '2026-09-20' } })
    expect(await actions.recalculateExpected(U(200), [])).toBe(60)
    expect(await actions.nudgeTeacher(U(200))).toEqual({ planId: U(200), notified: true })
    expect(calls.filter((c) => c.method === 'POST').map((c) => c.path)).toEqual([
      `/v1/syllabus/plans/${U(200)}/recalculate`,
      `/v1/syllabus/plans/${U(200)}/nudge`,
    ])
  })

  it('creates a plan with the API’s ids', async () => {
    signInServer('aarambh', 'admin')
    useLearningCache.setState({ apiId: { 'sec-10a': SEC_10A, 'sub-mat': MATHS, 'stf-priya': PRIYA } })
    const { api, calls } = stub({ '/syllabus/plans': { today: '2026-09-10', weekStart: '2026-09-07', plan: plan({ id: U(250) }), refs } })
    const created = await apiActions(api, queryClient).addSyllabusPlan(
      { sectionId: 'sec-10a', subjectId: 'sub-mat', teacherId: 'stf-priya', chapters: [{ id: '', title: 'One', targetStart: '2026-09-11', targetEnd: '2026-09-20', progressPct: 0, status: 'not_started' }] },
      { idempotencyKey: 'k-3' },
    )
    expect(created.id).toBe(U(250))
    expect(calls[0]).toMatchObject({
      method: 'POST',
      key: 'k-3',
      body: { sectionId: SEC_10A, subjectId: MATHS, teacherId: PRIYA, chapters: [{ title: 'One', targetStart: '2026-09-11', targetEnd: '2026-09-20' }] },
    })
  })
})

describe('the cache follows the session', () => {
  it('clears when the person changes', async () => {
    clearCachesOnSessionChange()
    signInServer('aarambh', 'admin')
    const { api } = stub({ '/syllabus/plans': planList([plan()]) })
    await loadPlans(api)
    expect(useLearningCache.getState().plansLoaded).toBe(true)
    signInServer('aarambh', 'principal')
    expect(useLearningCache.getState().plansLoaded).toBe(false)
  })
})
