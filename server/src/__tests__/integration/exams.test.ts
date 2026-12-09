// Exams and marks entry (Prompt 25; PRD ACA-1, ACA-2, ACA-3) end to end against Postgres: Create exam (the exam cell),
// open marks entry, the teacher's exams (only her class-subjects), saving a draft (partial, per row, idempotent),
// validation against the paper's max (and the database's own check), submit (a blank blocks it; it locks the paper so
// every later save and submit is refused, whoever asks), grading per the school's scheme, the marks sheet preview,
// who may do what, and school B never reaching school A's exams.
//
// School A (people harness): sections 1-A (class teacher T-001, "teacher") and 2-A (T-002, "otherTeacher"), two
// students each. Subject teachers: the teacher takes Maths in 1-A and 2-A; the other teacher takes English in both.
// The clock is fixed at Friday 2 October 2026, 10:00 IST.
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { ApiExam, ExamList, MarkRowProblem, MarksSheetPreview, PaperMarks } from '@shared/exams'
import type { Browser } from './auth-harness'
import { createPeopleHarness, type PeopleHarness, type Person } from './people-harness'

let p: PeopleHarness
let roster: { own: string[]; other: string[] }
let subjects: { mat: string; eng: string }
let exam: ApiExam
const paperOf = (sectionId: string, subjectId: string) =>
  exam.papers.find((x) => x.sectionId === sectionId && x.subjectId === subjectId)!.id

const key = () => ({ headers: { 'idempotency-key': p.key() } })
const q = async <T extends Record<string, unknown>>(text: string, params: unknown[] = []) =>
  (await p.h.db.pool.query<T>(text, params)).rows

const createBody = (overrides: Record<string, unknown> = {}) => ({
  name: 'Unit Test 2',
  term: 'Term 2',
  sectionIds: [p.sections.own, p.sections.other],
  subjects: [
    { subjectId: subjects.mat, maxMarks: 25, date: '2026-10-05' },
    { subjectId: subjects.eng, maxMarks: 25, date: '2026-10-06' },
  ],
  ...overrides,
})

async function save(b: Browser, paperId: string, rows: unknown[], expected = 200, headers = key()) {
  const r = await b.request<PaperMarks & { error?: { code: string; details?: MarkRowProblem[] } }>(
    'PUT',
    `/api/v1/exam-papers/${paperId}/marks`,
    { rows },
    headers,
  )
  expect(r.status, JSON.stringify(r.body)).toBe(expected)
  return r.body
}

async function submit(b: Browser, paperId: string, rows: unknown[], expected = 200) {
  const r = await b.post<PaperMarks & { error?: { code: string; message: string; details?: MarkRowProblem[] } }>(
    `/api/v1/exam-papers/${paperId}/submit`,
    { rows },
    key(),
  )
  expect(r.status, JSON.stringify(r.body)).toBe(expected)
  return r.body
}

const mark = (studentId: string, marks: number | null, absent = false) => ({ studentId, marks, absent })

beforeAll(async () => {
  p = await createPeopleHarness()
  const rosterOf = async (sectionId: string) =>
    (
      await q<{ id: string }>(
        `SELECT student_id AS id FROM enrolments WHERE section_id = $1 AND status = 'active' ORDER BY roll_no`,
        [sectionId],
      )
    ).map((r) => r.id)
  roster = { own: await rosterOf(p.sections.own), other: await rosterOf(p.sections.other) }
  const subjectRows = await q<{ id: string; code: string }>('SELECT id, code FROM subjects WHERE school_id = $1', [
    p.h.a.id,
  ])
  subjects = {
    mat: subjectRows.find((s) => s.code === 'MAT')!.id,
    eng: subjectRows.find((s) => s.code === 'ENG')!.id,
  }
  for (const [section, subject, teacher] of [
    [p.sections.own, subjects.mat, p.staffIds.teacher],
    [p.sections.other, subjects.mat, p.staffIds.teacher],
    [p.sections.own, subjects.eng, p.staffIds.otherTeacher],
    [p.sections.other, subjects.eng, p.staffIds.otherTeacher],
  ]) {
    await p.h.db.pool.query(
      'INSERT INTO subject_teachers (school_id, section_id, subject_id, teacher_id) VALUES ($1, $2, $3, $4)',
      [p.h.a.id, section, subject, teacher],
    )
  }
}, 120_000)

afterAll(async () => {
  await p?.close()
}, 30_000)

describe('Create exam and open marks entry (the exam cell)', () => {
  it('creates a draft exam with a paper for every section × subject; audited', async () => {
    const r = await (await p.as('admin')).post<ApiExam>('/api/v1/exams', createBody(), key())
    expect(r.status, JSON.stringify(r.body)).toBe(201)
    exam = r.body
    expect(exam).toMatchObject({ name: 'Unit Test 2', term: 'Term 2', status: 'draft', publishedOn: null })
    expect(exam.papers).toHaveLength(4)
    expect(exam.papers.every((x) => x.status === 'draft' && x.entered === 0 && x.total === 2)).toBe(true)
    expect(exam.papers.find((x) => x.subjectId === subjects.eng)).toMatchObject({ maxMarks: 25, date: '2026-10-06' })
    const [entry] = await q(`SELECT action, after FROM audit_log WHERE entity_id = $1`, [exam.id])
    expect(entry).toMatchObject({ action: 'exam.create', after: { name: 'Unit Test 2', papers: 4 } })
  })

  it('refuses a name used this year, a Sunday, a day already gone, and a section of another school', async () => {
    const admin = await p.as('admin')
    expect((await admin.post('/api/v1/exams', createBody({ name: ' unit test 2 ' }), key())).status).toBe(409)
    const sunday = createBody({
      name: 'Sunday test',
      subjects: [{ subjectId: subjects.mat, maxMarks: 20, date: '2026-10-04' }],
    })
    expect((await admin.post('/api/v1/exams', sunday, key())).status).toBe(400)
    const past = createBody({
      name: 'Past test',
      subjects: [{ subjectId: subjects.mat, maxMarks: 20, date: '2026-10-01' }],
    })
    expect((await admin.post('/api/v1/exams', past, key())).status).toBe(400)
    const over = createBody({
      name: 'Over',
      subjects: [{ subjectId: subjects.mat, maxMarks: 1001, date: '2026-10-05' }],
    })
    expect((await admin.post('/api/v1/exams', over, key())).status).toBe(400)
    const fraction = createBody({
      name: 'Fraction',
      subjects: [{ subjectId: subjects.mat, maxMarks: 12.5, date: '2026-10-05' }],
    })
    expect((await admin.post('/api/v1/exams', fraction, key())).status).toBe(400)
  })

  it('takes max marks up to 1000, and a mark of 999.5 or 1000 on such a paper', async () => {
    const admin = await p.as('admin')
    const r = await admin.post<ApiExam>(
      '/api/v1/exams',
      createBody({
        name: 'Project 1000',
        sectionIds: [p.sections.own],
        subjects: [{ subjectId: subjects.mat, maxMarks: 1000, date: '2026-10-07' }],
      }),
      key(),
    )
    expect(r.status, JSON.stringify(r.body)).toBe(201)
    expect(r.body.papers[0]).toMatchObject({ maxMarks: 1000 })
    expect((await admin.post(`/api/v1/exams/${r.body.id}/open`, {}, key())).status).toBe(200)
    const saved = await save(await p.as('teacher'), r.body.papers[0]!.id, [
      mark(roster.own[0]!, 1000),
      mark(roster.own[1]!, 999.5),
    ])
    expect(saved).toBeTruthy()
    const rows = await q<{ marks: string }>(
      `SELECT m.marks::text AS marks FROM marks m WHERE m.paper_id = $1 ORDER BY m.marks`,
      [r.body.papers[0]!.id],
    )
    expect(rows.map((x) => x.marks)).toEqual(['999.5', '1000.0'])
  })

  // Create exam with typed subjects ("Add subject").
  const subjectsNamed = (schoolId: string, name: string) =>
    q<{ id: string; name: string; code: string }>(
      `SELECT id, name, code FROM subjects WHERE school_id = $1 AND lower(name) = lower($2)`,
      [schoolId, name],
    )

  it('a new name becomes a subject of the school, with its own code; audited', async () => {
    const admin = await p.as('admin')
    const r = await admin.post<ApiExam>(
      '/api/v1/exams',
      createBody({
        name: 'Typed subjects',
        sectionIds: [p.sections.own],
        subjects: [
          { subjectName: '  Computer   Science ', maxMarks: 100, date: '2026-10-05' },
          { subjectId: subjects.mat, maxMarks: 80, date: '2026-10-06' },
        ],
      }),
      key(),
    )
    expect(r.status, JSON.stringify(r.body)).toBe(201)
    const [cs] = await subjectsNamed(p.h.a.id, 'Computer Science')
    expect(cs).toMatchObject({ name: 'Computer Science', code: 'CS' })
    expect(r.body.papers.map((x) => x.subjectId).sort()).toEqual([cs!.id, subjects.mat].sort())
    expect(r.body.papers.find((x) => x.subjectId === cs!.id)).toMatchObject({ maxMarks: 100 })
    const [entry] = await q(`SELECT action, after FROM audit_log WHERE entity_type = 'subject' AND entity_id = $1`, [
      cs!.id,
    ])
    expect(entry).toMatchObject({ action: 'subject.create', after: { name: 'Computer Science', code: 'CS' } })
  })

  it('a name the school already has (any case) is that subject: no duplicate', async () => {
    const admin = await p.as('admin')
    const r = await admin.post<ApiExam>(
      '/api/v1/exams',
      createBody({
        name: 'Typed again',
        sectionIds: [p.sections.own],
        subjects: [
          { subjectName: 'computer science', maxMarks: 50, date: '2026-10-05' },
          { subjectName: 'MATHEMATICS', maxMarks: 50, date: '2026-10-06' },
        ],
      }),
      key(),
    )
    expect(r.status, JSON.stringify(r.body)).toBe(201)
    const cs = await subjectsNamed(p.h.a.id, 'Computer Science')
    expect(cs).toHaveLength(1)
    const [maths] = await q<{ name: string }>(`SELECT name FROM subjects WHERE id = $1`, [subjects.mat])
    if (maths!.name.toLowerCase() === 'mathematics') {
      expect(r.body.papers.map((x) => x.subjectId)).toContain(subjects.mat)
    }
    expect(r.body.papers.map((x) => x.subjectId)).toContain(cs[0]!.id)
  })

  it('refuses the same subject twice (by name, or by name and id), a blank name, and both id and name', async () => {
    const admin = await p.as('admin')
    const before = (
      await q<{ n: number }>(`SELECT count(*)::int AS n FROM subjects WHERE school_id = $1`, [p.h.a.id])
    )[0]!.n
    const bodies = [
      [
        { subjectName: 'Drawing', maxMarks: 50, date: '2026-10-05' },
        { subjectName: ' drawing ', maxMarks: 50, date: '2026-10-06' },
      ],
      [
        { subjectName: 'Computer science', maxMarks: 50, date: '2026-10-05' },
        { subjectId: (await subjectsNamed(p.h.a.id, 'Computer Science'))[0]!.id, maxMarks: 50, date: '2026-10-06' },
      ],
      [{ subjectName: '   ', maxMarks: 50, date: '2026-10-05' }],
      [{ subjectName: '12345', maxMarks: 50, date: '2026-10-05' }],
      [{ subjectName: 'x'.repeat(61), maxMarks: 50, date: '2026-10-05' }],
      [{ subjectId: subjects.mat, subjectName: 'Drawing', maxMarks: 50, date: '2026-10-05' }],
    ]
    for (const [i, list] of bodies.entries()) {
      const r = await admin.post('/api/v1/exams', createBody({ name: `Bad typed ${i}`, subjects: list }), key())
      expect(r.status, `${i}: ${JSON.stringify(r.body)}`).toBe(400)
    }
    // A refused exam leaves no subject behind (it's one transaction).
    const sunday = createBody({
      name: 'Sunday typed',
      subjects: [{ subjectName: 'Pottery', maxMarks: 50, date: '2026-10-04' }],
    })
    expect((await admin.post('/api/v1/exams', sunday, key())).status).toBe(400)
    const after = (
      await q<{ n: number }>(`SELECT count(*)::int AS n FROM subjects WHERE school_id = $1`, [p.h.a.id])
    )[0]!.n
    expect(after).toBe(before)
  })

  it('only the exam cell may add subjects this way', async () => {
    const teacher = await p.as('teacher')
    const r = await teacher.post(
      '/api/v1/exams',
      createBody({ name: 'Teacher typed', subjects: [{ subjectName: 'Gardening', maxMarks: 20, date: '2026-10-05' }] }),
      key(),
    )
    expect(r.status).toBe(403)
    expect(await subjectsNamed(p.h.a.id, 'Gardening')).toEqual([])
  })

  it('school isolation: names match only the school’s own subjects, and B never adds to A', async () => {
    // School B has a "Sanskrit"; school A typing it gets a Sanskrit of its own.
    const bSanskrit = '0195f000-0000-7000-8000-00000000b5a1'
    await p.h.db.pool.query(`INSERT INTO subjects (id, school_id, name, code) VALUES ($1, $2, 'Sanskrit', 'SAN')`, [
      bSanskrit,
      p.h.b.id,
    ])
    const admin = await p.as('admin')
    const r = await admin.post<ApiExam>(
      '/api/v1/exams',
      createBody({
        name: 'Sanskrit test',
        sectionIds: [p.sections.own],
        subjects: [{ subjectName: 'sanskrit', maxMarks: 40, date: '2026-10-05' }],
      }),
      key(),
    )
    expect(r.status, JSON.stringify(r.body)).toBe(201)
    const [aSanskrit] = await subjectsNamed(p.h.a.id, 'Sanskrit')
    expect(aSanskrit!.id).not.toBe(bSanskrit)
    expect(r.body.papers[0]!.subjectId).toBe(aSanskrit!.id)
    expect(await subjectsNamed(p.h.b.id, 'Sanskrit')).toHaveLength(1)
    // School B's admin, naming A's sections, adds no subject anywhere.
    const b = await p.as('adminB')
    const cross = await b.post(
      '/api/v1/exams',
      createBody({ name: 'Cross typed', subjects: [{ subjectName: 'Origami', maxMarks: 20, date: '2026-10-05' }] }),
      key(),
    )
    expect(cross.status).toBe(400)
    expect(await q(`SELECT id FROM subjects WHERE lower(name) = 'origami'`)).toEqual([])
  })

  it('only the exam cell creates exams and opens marks entry', async () => {
    for (const person of ['teacher', 'principal', 'accountant'] as Person[]) {
      const b = await p.as(person)
      expect((await b.post('/api/v1/exams', createBody({ name: `By ${person}` }), key())).status, person).toBe(403)
      expect((await b.post(`/api/v1/exams/${exam.id}/open`, {}, key())).status, person).toBe(403)
    }
  })

  it('a draft exam takes no marks until marks entry opens; opening twice is refused', async () => {
    const teacher = await p.as('teacher')
    const body = await save(teacher, paperOf(p.sections.own, subjects.mat), [mark(roster.own[0]!, 10)], 409)
    expect(body.error?.code).toBe('paper_locked')
    const admin = await p.as('admin')
    const opened = await admin.post<ApiExam>(`/api/v1/exams/${exam.id}/open`, {}, key())
    expect(opened.status).toBe(200)
    expect(opened.body.status).toBe('marks_entry')
    expect((await admin.post(`/api/v1/exams/${exam.id}/open`, {}, key())).status).toBe(409)
  })
})

describe('the teacher’s exams', () => {
  it('lists only the papers of class-subjects she teaches, with the school’s grading scheme and day', async () => {
    const r = await (await p.as('teacher')).get<ExamList>('/api/v1/exams')
    expect(r.status).toBe(200)
    expect(r.body).toMatchObject({ gradingScheme: 'cbse', today: '2026-10-02' })
    const mine = r.body.exams.find((e) => e.id === exam.id)!
    expect(mine.papers.map((x) => x.subjectId)).toEqual([subjects.mat, subjects.mat])
    expect(r.body.refs.sections.map((s) => s.label).sort()).toEqual(['1-A', '2-A'])
    const other = await (await p.as('otherTeacher')).get<ExamList>('/api/v1/exams')
    expect(other.body.exams.find((e) => e.id === exam.id)!.papers.map((x) => x.subjectId)).toEqual([
      subjects.eng,
      subjects.eng,
    ])
    // The principal and the exam cell see every paper.
    const all = await (await p.as('principal')).get<ExamList>('/api/v1/exams')
    expect(all.body.exams.find((e) => e.id === exam.id)!.papers).toHaveLength(4)
  })

  it('parents and the accountant get 403', async () => {
    expect((await (await p.asParent()).get('/api/v1/exams')).status).toBe(403)
    expect((await (await p.as('accountant')).get('/api/v1/exams')).status).toBe(403)
    expect(
      (await (await p.asParent()).get(`/api/v1/exam-papers/${paperOf(p.sections.own, subjects.mat)}/marks`)).status,
    ).toBe(403)
  })
})

describe('marks entry', () => {
  it('saves a draft in parts; the same request again is a replay; "1 of 2 entered"', async () => {
    const teacher = await p.as('teacher')
    const paperId = paperOf(p.sections.own, subjects.mat)
    const headers = key()
    const first = await save(teacher, paperId, [mark(roster.own[0]!, 18.5)], 200, headers)
    expect(first.paper).toMatchObject({ entered: 1, total: 2, status: 'draft' })
    expect(first.marks).toEqual([{ studentId: roster.own[0], marks: 18.5, absent: false }])
    expect(first.students.map((s) => s.id)).toEqual(roster.own)
    expect(first.gradingScheme).toBe('cbse')
    const replay = await save(teacher, paperId, [mark(roster.own[0]!, 18.5)], 200, headers)
    expect(replay).toEqual(first)
    const [entry] = await q(
      `SELECT action, before, after FROM audit_log WHERE entity_id = $1 AND action = 'marks.save'`,
      [paperId],
    )
    expect(entry).toMatchObject({ after: { marks: { [roster.own[0]!]: 18.5 } } })
    // Saving the same marks again changes nothing; clearing a row deletes its mark.
    await save(teacher, paperId, [mark(roster.own[1]!, null, true)])
    const cleared = await save(teacher, paperId, [mark(roster.own[1]!, null)])
    expect(cleared.paper.entered).toBe(1)
  })

  it('validates every row against the paper’s max: the answer names each row, and nothing is saved', async () => {
    const teacher = await p.as('teacher')
    const paperId = paperOf(p.sections.own, subjects.mat)
    const body = await save(
      teacher,
      paperId,
      [mark(roster.own[0]!, 26), mark(roster.own[1]!, 12.25), mark(roster.other[0]!, 5), mark(roster.own[1]!, 3, true)],
      400,
    )
    expect(body.error?.code).toBe('marks_invalid')
    expect(body.error?.details?.map((d) => [d.studentId, d.code])).toEqual([
      [roster.own[0], 'over_max'],
      [roster.own[1], 'not_a_mark'],
      [roster.other[0], 'not_in_class'],
      [roster.own[1], 'repeated'],
      [roster.own[1], 'absent_with_marks'],
    ])
    const [row] = await q<{ marks: string }>(`SELECT marks FROM marks WHERE paper_id = $1 AND student_id = $2`, [
      paperId,
      roster.own[0],
    ])
    expect(row!.marks).toBe('18.5')
  })

  it('the database refuses marks above the paper’s max even from a writer that skips the API’s check', async () => {
    const paperId = paperOf(p.sections.own, subjects.mat)
    await expect(
      p.h.db.pool.query(`UPDATE marks SET marks = 30 WHERE paper_id = $1 AND student_id = $2`, [
        paperId,
        roster.own[0],
      ]),
    ).rejects.toThrow(/above the paper's max/)
  })

  it('a teacher enters marks only for class-subjects she teaches; the exam cell for any open paper', async () => {
    const own = paperOf(p.sections.own, subjects.mat)
    const english = paperOf(p.sections.own, subjects.eng)
    // Her own class (1-A) but not her subject: she may read it (class teacher), not enter it.
    expect((await (await p.as('teacher')).get(`/api/v1/exam-papers/${english}/marks`)).status).toBe(200)
    await save(await p.as('teacher'), english, [mark(roster.own[0]!, 10)], 403)
    await save(await p.as('otherTeacher'), own, [mark(roster.own[0]!, 10)], 403)
    // 2-A Maths: she teaches it though it isn't her class.
    await save(await p.as('teacher'), paperOf(p.sections.other, subjects.mat), [mark(roster.other[0]!, 20)])
    // The principal reads, but doesn't enter marks.
    expect((await (await p.as('principal')).get(`/api/v1/exam-papers/${own}/marks`)).status).toBe(200)
    await save(await p.as('principal'), own, [mark(roster.own[0]!, 10)], 403)
    // The exam cell may fill a paper still open.
    await save(await p.as('admin'), paperOf(p.sections.other, subjects.eng), [mark(roster.other[0]!, 21)])
  })

  it('a teacher reads only her class-subjects and her own class; a paper that does not exist is the same 403 for her', async () => {
    // 1-A Maths: the other teacher neither teaches it nor is 1-A's class teacher.
    const other = await p.as('otherTeacher')
    expect((await other.get(`/api/v1/exam-papers/${paperOf(p.sections.own, subjects.mat)}/marks`)).status).toBe(403)
    const missing = '019d4657-0000-7000-8000-00000000dead'
    expect((await other.get(`/api/v1/exam-papers/${missing}/marks`)).status).toBe(403)
    expect((await other.request('PUT', `/api/v1/exam-papers/${missing}/marks`, { rows: [] }, key())).status).toBe(403)
    // A whole-school role learns it is missing.
    expect((await (await p.as('admin')).get(`/api/v1/exam-papers/${missing}/marks`)).status).toBe(404)
  })

  it('a save that changes nothing writes nothing and leaves no audit entry', async () => {
    const paperId = paperOf(p.sections.other, subjects.eng)
    const count = async () =>
      (await q<{ n: number }>(`SELECT count(*)::int AS n FROM audit_log WHERE entity_id = $1`, [paperId]))[0]!.n
    const before = await count()
    await save(await p.as('admin'), paperId, [mark(roster.other[0]!, 21)])
    await save(await p.as('admin'), paperId, [])
    expect(await count()).toBe(before)
  })

  // An exam in moderation or published takes no marks either: moderation.test.ts, which reaches those states the way
  // a school does (the database refuses to be put there by hand since migration 0026).
})

describe('submit for moderation', () => {
  it('a blank blocks the submit (every student needs marks or absent), and nothing it sent is kept', async () => {
    const paperId = paperOf(p.sections.own, subjects.mat)
    const body = await submit(await p.as('teacher'), paperId, [mark(roster.own[0]!, 19)], 400)
    expect(body.error?.code).toBe('marks_invalid')
    expect(body.error?.details).toEqual([expect.objectContaining({ studentId: roster.own[1], code: 'blank' })])
    const [row] = await q<{ marks: string; status: string }>(
      `SELECT m.marks, p.status FROM marks m JOIN exam_papers p ON p.id = m.paper_id WHERE m.paper_id = $1 AND m.student_id = $2`,
      [paperId, roster.own[0]],
    )
    expect(row).toEqual({ marks: '18.5', status: 'draft' })
  })

  it('a save and two submits at the same moment: one submit wins, and nothing changes after the lock', async () => {
    // 2-A English: roll 1 has 21 (the exam cell's draft). Together: the teacher and the exam cell submit, and the exam
    // cell saves a different mark for roll 1.
    const paperId = paperOf(p.sections.other, subjects.eng)
    const [teacher, admin, admin2] = [await p.as('otherTeacher'), await p.as('admin'), await p.as('admin')]
    const final = { rows: [mark(roster.other[1]!, 15)] }
    const [s1, s2, saved] = await Promise.all([
      teacher.post<PaperMarks>(`/api/v1/exam-papers/${paperId}/submit`, final, key()),
      admin.post<PaperMarks>(`/api/v1/exam-papers/${paperId}/submit`, final, key()),
      admin2.request<PaperMarks>(
        'PUT',
        `/api/v1/exam-papers/${paperId}/marks`,
        { rows: [mark(roster.other[0]!, 5)] },
        key(),
      ),
    ])
    expect([s1.status, s2.status].sort()).toEqual([200, 409])
    expect([200, 409]).toContain(saved.status)
    const won = s1.status === 200 ? s1 : s2
    const [paper] = await q<{ status: string; submitted_by_user: string }>(
      `SELECT status, submitted_by_user FROM exam_papers WHERE id = $1`,
      [paperId],
    )
    expect(paper!.status).toBe('submitted')
    const rows = await q<{ student_id: string; marks: string }>(
      `SELECT student_id, marks FROM marks WHERE paper_id = $1 ORDER BY marks`,
      [paperId],
    )
    // The save either landed before the lock (roll 1 = 5, and the winning submit's answer shows it) or was refused
    // (roll 1 keeps 21): never a change after the paper was submitted.
    const first = rows.find((r) => r.student_id === roster.other[0])!.marks
    expect(first).toBe(saved.status === 200 ? '5.0' : '21.0')
    expect(won.body.marks.find((m) => m.studentId === roster.other[0])!.marks).toBe(Number(first))
    expect(await q(`SELECT 1 FROM audit_log WHERE entity_id = $1 AND action = 'marks.submit'`, [paperId])).toHaveLength(
      1,
    )
  })

  it('the same submit again (a lost answer) replays its answer; a new one is refused', async () => {
    // 1-A English, by its teacher.
    const paperId = paperOf(p.sections.own, subjects.eng)
    const b = await p.as('otherTeacher')
    const body = { rows: [mark(roster.own[0]!, 12), mark(roster.own[1]!, 24.5)] }
    const headers = key()
    const first = await b.post<PaperMarks>(`/api/v1/exam-papers/${paperId}/submit`, body, headers)
    expect(first.status, JSON.stringify(first.body)).toBe(200)
    const again = await b.post<PaperMarks>(`/api/v1/exam-papers/${paperId}/submit`, body, headers)
    expect(again.status).toBe(200)
    expect(again.body).toEqual(first.body)
    expect((await submit(b, paperId, body.rows, 409)).error?.code).toBe('paper_locked')
    expect(await q(`SELECT 1 FROM audit_log WHERE entity_id = $1 AND action = 'marks.submit'`, [paperId])).toHaveLength(
      1,
    )
  })

  it('locks the paper: submitted by her, then every save and submit is refused, whoever asks', async () => {
    const paperId = paperOf(p.sections.own, subjects.mat)
    const teacher = await p.as('teacher')
    const done = await submit(teacher, paperId, [mark(roster.own[1]!, null, true)])
    expect(done.paper).toMatchObject({
      status: 'submitted',
      submittedBy: p.staffIds.teacher,
      submittedAt: '2026-10-02T10:00',
      entered: 2,
      total: 2,
    })
    const [entry] = await q(`SELECT after FROM audit_log WHERE entity_id = $1 AND action = 'marks.submit'`, [paperId])
    expect(entry).toMatchObject({ after: { status: 'submitted', entered: 2, absent: 1 } })
    for (const person of ['teacher', 'admin'] as Person[]) {
      const b = await p.as(person)
      expect((await save(b, paperId, [mark(roster.own[0]!, 5)], 409)).error?.code).toBe('paper_locked')
      expect((await submit(b, paperId, [], 409)).error?.code).toBe('paper_locked')
      const preview = await b.post(`/api/v1/exam-papers/${paperId}/import-preview`, {
        fileName: 'marks.csv',
        contentBase64: Buffer.from('Roll no,Marks\n1,5\n').toString('base64'),
      })
      expect(preview.status).toBe(409)
    }
    const [row] = await q<{ marks: string }>(`SELECT marks FROM marks WHERE paper_id = $1 AND student_id = $2`, [
      paperId,
      roster.own[0],
    ])
    expect(row!.marks).toBe('18.5')
    // Still readable, with who submitted it among the refs.
    const read = await teacher.get<PaperMarks>(`/api/v1/exam-papers/${paperId}/marks`)
    expect(read.body.refs.teachers.map((t) => t.id)).toEqual([p.staffIds.teacher])
  })
})

describe('grading and the marks sheet', () => {
  it('the paper carries the school’s grading scheme (school settings)', async () => {
    await p.h.db.pool.query(`UPDATE schools SET grading_scheme = 'icse' WHERE id = $1`, [p.h.a.id])
    try {
      const r = await (
        await p.as('teacher')
      ).get<PaperMarks>(`/api/v1/exam-papers/${paperOf(p.sections.own, subjects.mat)}/marks`)
      expect(r.body.gradingScheme).toBe('icse')
    } finally {
      await p.h.db.pool.query(`UPDATE schools SET grading_scheme = 'cbse' WHERE id = $1`, [p.h.a.id])
    }
  })

  it('previews a sheet against the class: a row above max and an unknown roll are flagged; nothing is written', async () => {
    const paperId = paperOf(p.sections.other, subjects.mat)
    const names = await q<{ name: string; roll: number }>(
      `SELECT s.first_name || ' ' || s.last_name AS name, e.roll_no AS roll FROM enrolments e JOIN students s ON s.id = e.student_id
        WHERE e.section_id = $1 AND e.status = 'active' ORDER BY e.roll_no`,
      [p.sections.other],
    )
    const text = [
      'Roll no,Student name,Marks (out of 25)',
      `${names[0]!.roll},${names[0]!.name},30`,
      `${names[1]!.roll},${names[1]!.name},AB`,
      '17,Rohan Mehta,12',
    ].join('\r\n')
    const r = await (
      await p.as('teacher')
    ).post<MarksSheetPreview>(`/api/v1/exam-papers/${paperId}/import-preview`, {
      fileName: 'Mid-term-marks.csv',
      contentBase64: Buffer.from(text).toString('base64'),
    })
    expect(r.status, JSON.stringify(r.body)).toBe(200)
    expect(r.body).toMatchObject({ ready: 1, problems: 2 })
    expect(r.body.rows.map((x) => [x.rowNo, x.rollNo, x.error, x.absent])).toEqual([
      [2, names[0]!.roll, 'over_max', false],
      [3, names[1]!.roll, null, true],
      [4, 17, 'not_found', false],
    ])
    expect((await q(`SELECT count(*)::int AS n FROM marks WHERE paper_id = $1`, [paperId]))[0]).toEqual({ n: 1 })
    const bad = await (
      await p.as('teacher')
    ).post(`/api/v1/exam-papers/${paperId}/import-preview`, {
      fileName: 'notes.txt',
      contentBase64: Buffer.from('hello').toString('base64'),
    })
    expect(bad.status).toBe(400)
  })
})

describe('school isolation', () => {
  it('school B never reads or writes school A’s exams, papers or marks', async () => {
    const b = await p.as('adminB')
    const list = await b.get<ExamList>('/api/v1/exams')
    expect(list.body.exams).toEqual([])
    const paperId = paperOf(p.sections.other, subjects.mat)
    expect((await b.get(`/api/v1/exam-papers/${paperId}/marks`)).status).toBe(404)
    expect((await b.request('PUT', `/api/v1/exam-papers/${paperId}/marks`, { rows: [] }, key())).status).toBe(404)
    expect((await b.post(`/api/v1/exam-papers/${paperId}/submit`, { rows: [] }, key())).status).toBe(404)
    expect(
      (
        await b.post(`/api/v1/exam-papers/${paperId}/import-preview`, {
          fileName: 'a.csv',
          contentBase64: Buffer.from('Roll no,Marks\n1,5').toString('base64'),
        })
      ).status,
    ).toBe(404)
    expect((await b.post(`/api/v1/exams/${exam.id}/open`, {}, key())).status).toBe(404)
    // An exam in school B for school A's sections can't be made (they aren't B's).
    expect((await b.post('/api/v1/exams', createBody({ name: 'Cross' }), key())).status).toBe(400)
  })
})
