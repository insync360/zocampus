// Moderation, publishing and report cards (Prompt 26; PRD ACA-3, ACA-4, ACA-5) end to end against Postgres: the
// paper's state machine (every move it isn't ready for is refused, by the API and by the database), the exam cell's
// edits with their trail (who, when, old, new, why) and the "never over a mark you didn't see" check, approve and send
// back racing each other, the marks lock for direct SQL as app_user, Approve all (all or none), publishing (one
// unapproved paper changes nothing; then a frozen card per student, families told through the gateway), what a parent
// can and cannot read before and after, a correction after publishing (the card stays as issued until it is reissued),
// who may do what, and school B never reaching school A.
//
// School A (people harness): sections 1-A (class teacher T-001, "teacher") and 2-A (T-002, "otherTeacher"), two
// students each; the parent is the father of 1-A's roll 1. The teacher takes Maths in both, the other teacher English.
// The clock is fixed at Friday 2 October 2026, 10:00 IST.
import { randomBytes } from 'node:crypto'
import { sql } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { ApiExam, ExamList, MarkConflict, PaperMarks, PublishBlocker, PublishResult } from '@shared/exams'
import { NOTIFICATION_KEYS } from '@shared/notifications'
import type { ExamAnalysis, ReissueResult, SectionReportCards, StudentResults } from '@shared/report-cards'
import { MESSAGE_PURPOSES } from '@shared/uat'
import { withSchool } from '../../db/school-scope'
import { uuidv7 } from '../../lib/uuid'
import type { Browser } from './auth-harness'
import { createPeopleHarness, type PeopleHarness, type Person } from './people-harness'

let p: PeopleHarness
let roster: { own: string[]; other: string[] }
let subjects: { mat: string; eng: string }
let parentUserId: string

type Failed = { error?: { code: string; message: string; details?: unknown } }
const key = () => ({ headers: { 'idempotency-key': p.key() } })
const q = async <T extends Record<string, unknown>>(text: string, params: unknown[] = []) =>
  (await p.h.db.pool.query<T>(text, params)).rows
const mark = (studentId: string, marks: number | null, absent = false) => ({ studentId, marks, absent })
/** A mark's value, as a moderation edit names the mark it was made on. */
const val = (marks: number | null, absent = false) => ({ marks, absent })

/** A statement as app_user inside school A (as the API runs), rolled back; the SQLSTATE it failed with, or 'ok'. */
async function asAppUser(text: string): Promise<string> {
  const rollback = new Error('rollback')
  try {
    await withSchool(p.h.appDb, p.h.a.id, async ({ tx }) => {
      await tx.execute(sql.raw(text))
      throw rollback
    })
  } catch (error) {
    if (error === rollback) return 'ok'
    let current: unknown = error
    for (let depth = 0; current && depth < 5; depth++) {
      const code = (current as { code?: unknown }).code
      if (typeof code === 'string' && /^[0-9A-Z]{5}$/.test(code)) return code
      current = (current as { cause?: unknown }).cause
    }
    throw error
  }
  return 'ok'
}

interface TestExam {
  exam: ApiExam
  paper: (section: 'own' | 'other', subject: 'mat' | 'eng') => string
}

let examNo = 0
/** A new exam in marks entry with its four papers (2 classes × Maths, English, out of 25). */
async function newExam(): Promise<TestExam> {
  const admin = await p.as('admin')
  const created = await admin.post<ApiExam>(
    '/api/v1/exams',
    {
      name: `Moderation test ${++examNo}`,
      term: 'Term 2',
      sectionIds: [p.sections.own, p.sections.other],
      subjects: [
        { subjectId: subjects.mat, maxMarks: 25, date: '2026-10-05' },
        { subjectId: subjects.eng, maxMarks: 25, date: '2026-10-06' },
      ],
    },
    key(),
  )
  expect(created.status, JSON.stringify(created.body)).toBe(201)
  expect((await admin.post(`/api/v1/exams/${created.body.id}/open`, {}, key())).status).toBe(200)
  return {
    exam: created.body,
    paper: (section, subject) =>
      created.body.papers.find((x) => x.sectionId === p.sections[section] && x.subjectId === subjects[subject])!.id,
  }
}

const teacherOf = (subject: 'mat' | 'eng'): Person => (subject === 'mat' ? 'teacher' : 'otherTeacher')

/** The teacher of the subject submits the paper with these marks (roll 1, roll 2). */
async function submitPaper(e: TestExam, section: 'own' | 'other', subject: 'mat' | 'eng', marks: [number, number]) {
  const b = await p.as(teacherOf(subject))
  const r = await b.post<PaperMarks>(
    `/api/v1/exam-papers/${e.paper(section, subject)}/submit`,
    { rows: roster[section].map((id, i) => mark(id, marks[i]!)) },
    key(),
  )
  expect(r.status, JSON.stringify(r.body)).toBe(200)
  return r.body
}

const act = (b: Browser, paperId: string, action: 'approve' | 'send-back' | 'reopen', body: unknown = {}) =>
  b.post<PaperMarks & Failed>(`/api/v1/exam-papers/${paperId}/${action}`, body, key())

const moderate = (b: Browser, paperId: string, body: unknown) =>
  b.request<PaperMarks & Failed>('PUT', `/api/v1/exam-papers/${paperId}/moderation`, body, key())

const paperRow = async (paperId: string) =>
  (
    await q<{
      status: string
      submitted_by: string | null
      submitted_by_user: string | null
      submitted_at: Date | null
      decided_by_role: string | null
      sent_back_reason: string | null
      changed_in_moderation: boolean
    }>(
      `SELECT status, submitted_by, submitted_by_user, submitted_at, decided_by_role, sent_back_reason,
              changed_in_moderation FROM exam_papers WHERE id = $1`,
      [paperId],
    )
  )[0]!
const examStatus = async (examId: string) =>
  (await q<{ status: string }>('SELECT status FROM exams WHERE id = $1', [examId]))[0]!.status

/** Every paper submitted (roll 1 and roll 2 of each class) and approved by the exam cell. */
async function approvedExam(marks: Record<string, [number, number]> = {}): Promise<TestExam> {
  const e = await newExam()
  const admin = await p.as('admin')
  for (const section of ['own', 'other'] as const) {
    for (const subject of ['mat', 'eng'] as const) {
      await submitPaper(e, section, subject, marks[`${section}.${subject}`] ?? [20, 15])
      expect((await act(admin, e.paper(section, subject), 'approve')).status).toBe(200)
    }
  }
  return e
}

const publish = (b: Browser, examId: string) =>
  b.post<PublishResult & Failed>(`/api/v1/exams/${examId}/publish`, {}, key())

const results = async (b: Browser, studentId: string) =>
  b.get<StudentResults & Failed>(`/api/v1/students/${studentId}/results`)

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
  // The parent signs in (the father of 1-A's roll 1) and has a device, so a push has somewhere to go.
  await p.asParent()
  parentUserId = (
    await q<{ user_id: string }>(
      `SELECT s.user_id FROM sessions s JOIN user_roles ur ON ur.user_id = s.user_id AND ur.role = 'parent'
        WHERE s.school_id = $1 ORDER BY s.created_at DESC LIMIT 1`,
      [p.h.a.id],
    )
  )[0]!.user_id
  const [session] = await q<{ id: string }>(
    'SELECT id FROM sessions WHERE user_id = $1 AND school_id = $2 ORDER BY created_at DESC LIMIT 1',
    [parentUserId, p.h.a.id],
  )
  await p.h.db.pool.query(
    `INSERT INTO push_subscriptions (id, school_id, user_id, session_id, endpoint, p256dh, auth, created_at, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, now(), now())`,
    [
      uuidv7(),
      p.h.a.id,
      parentUserId,
      session!.id,
      `https://fcm.googleapis.com/fcm/send/${randomBytes(24).toString('base64url')}`,
      randomBytes(65).toString('base64url'),
      randomBytes(16).toString('base64url'),
    ],
  )
}, 120_000)

afterAll(async () => {
  await p?.close()
}, 30_000)

describe('the paper’s state machine', () => {
  let e: TestExam
  beforeAll(async () => {
    e = await newExam()
  })

  it('a draft can’t be approved, sent back, reopened or moderated', async () => {
    const admin = await p.as('admin')
    const paperId = e.paper('own', 'mat')
    for (const action of ['approve', 'send-back', 'reopen'] as const) {
      const r = await act(admin, paperId, action)
      expect([action, r.status, r.body.error?.code]).toEqual([action, 409, 'transition_not_allowed'])
    }
    const edit = await moderate(admin, paperId, {
      reason: 'Totalling error',
      rows: [{ ...mark(roster.own[0]!, 10), expected: null }],
    })
    expect([edit.status, edit.body.error?.code]).toEqual([409, 'paper_locked'])
    expect((await paperRow(paperId)).status).toBe('draft')
    expect(await q('SELECT 1 FROM marks WHERE paper_id = $1', [paperId])).toEqual([])
  })

  it('a submitted paper is locked for the teacher and can’t be reopened; the exam is in moderation once no paper is a draft', async () => {
    const submitted = await submitPaper(e, 'own', 'mat', [18, 12])
    expect(submitted.paper).toMatchObject({ status: 'submitted', submittedBy: p.staffIds.teacher, moderations: 0 })
    const paperId = e.paper('own', 'mat')
    const teacher = await p.as('teacher')
    const save = await teacher.request<Failed>(
      'PUT',
      `/api/v1/exam-papers/${paperId}/marks`,
      { rows: [mark(roster.own[0]!, 3)] },
      key(),
    )
    expect([save.status, save.body.error?.code]).toEqual([409, 'paper_locked'])
    const again = await teacher.post<Failed>(`/api/v1/exam-papers/${paperId}/submit`, { rows: [] }, key())
    expect([again.status, again.body.error?.code]).toEqual([409, 'paper_locked'])
    const reopen = await act(await p.as('admin'), paperId, 'reopen')
    expect([reopen.status, reopen.body.error?.code]).toEqual([409, 'transition_not_allowed'])
    // Three papers are still drafts: the exam still takes marks.
    expect(await examStatus(e.exam.id)).toBe('marks_entry')
    await submitPaper(e, 'other', 'mat', [20, 21])
    await submitPaper(e, 'own', 'eng', [15, 16])
    await submitPaper(e, 'other', 'eng', [9, 22])
    expect(await examStatus(e.exam.id)).toBe('moderation')
    const list = await (await p.as('principal')).get<ExamList>('/api/v1/exams')
    expect(list.body.exams.find((x) => x.id === e.exam.id)!.status).toBe('moderation')
  })

  it('send back: a draft again with no submitter, the reason kept for the teacher, and the exam back in marks entry', async () => {
    const paperId = e.paper('own', 'mat')
    const sent = await act(await p.as('principal'), paperId, 'send-back', { reason: 'Roll 2 looks low: please check.' })
    expect(sent.status, JSON.stringify(sent.body)).toBe(200)
    expect(sent.body.paper).toMatchObject({
      status: 'draft',
      submittedBy: null,
      submittedAt: null,
      sentBackBy: p.staffIds.principal,
      sentBackReason: 'Roll 2 looks low: please check.',
    })
    expect(sent.body.refs.teachers.map((t) => t.id)).toContain(p.staffIds.principal)
    expect(await paperRow(paperId)).toMatchObject({
      status: 'draft',
      submitted_by: null,
      submitted_by_user: null,
      submitted_at: null,
    })
    expect(await examStatus(e.exam.id)).toBe('marks_entry')
    const [entry] = await q(`SELECT before, after FROM audit_log WHERE entity_id = $1 AND action = 'marks.send_back'`, [
      paperId,
    ])
    expect(entry).toMatchObject({
      before: { status: 'submitted', submittedBy: p.staffIds.teacher },
      after: { status: 'draft', submittedBy: null, reason: 'Roll 2 looks low: please check.' },
    })
    // Unlocked for the teacher: she changes the mark and submits again, which clears the note.
    const teacher = await p.as('teacher')
    const fixed = await teacher.post<PaperMarks>(
      `/api/v1/exam-papers/${paperId}/submit`,
      { rows: [mark(roster.own[1]!, 14)] },
      key(),
    )
    expect(fixed.status, JSON.stringify(fixed.body)).toBe(200)
    expect(fixed.body.paper).toMatchObject({ status: 'submitted', sentBackReason: null, sentBackAt: null })
    expect(await examStatus(e.exam.id)).toBe('moderation')
  })

  it('approve: approved as it was, by whom and as whom; then nothing moves it but reopen and publishing', async () => {
    const paperId = e.paper('own', 'mat')
    const approved = await act(await p.as('principal'), paperId, 'approve')
    expect(approved.status, JSON.stringify(approved.body)).toBe(200)
    expect(approved.body.paper).toMatchObject({
      status: 'approved',
      decidedBy: p.staffIds.principal,
      decidedByRole: 'principal',
      decidedAt: '2026-10-02T10:00',
    })
    const admin = await p.as('admin')
    for (const action of ['approve', 'send-back'] as const) {
      const r = await act(admin, paperId, action)
      expect([action, r.status, r.body.error?.code]).toEqual([action, 409, 'transition_not_allowed'])
    }
    const edit = await moderate(admin, paperId, {
      reason: 'Totalling error',
      rows: [{ ...mark(roster.own[0]!, 10), expected: val(18) }],
    })
    expect([edit.status, edit.body.error?.code]).toEqual([409, 'paper_locked'])
    const teacher = await p.as('teacher')
    const save = await teacher.request<Failed>(
      'PUT',
      `/api/v1/exam-papers/${paperId}/marks`,
      { rows: [mark(roster.own[0]!, 3)] },
      key(),
    )
    expect([save.status, save.body.error?.code]).toEqual([409, 'paper_locked'])
    const reopened = await act(admin, paperId, 'reopen')
    expect(reopened.status).toBe(200)
    expect(reopened.body.paper).toMatchObject({ status: 'submitted', decidedBy: null, decidedByRole: null })
    expect(
      (await q(`SELECT action FROM audit_log WHERE entity_id = $1 ORDER BY occurred_at, id`, [paperId])).map(
        (r) => r.action,
      ),
    ).toEqual(['marks.submit', 'marks.send_back', 'marks.submit', 'marks.approve', 'marks.reopen'])
  })

  it('the database refuses a status change outside the state machine, whoever writes it', async () => {
    const draft = (await newExam()).paper('own', 'mat')
    const submitted = e.paper('own', 'mat')
    // As app_user (the API's role) and as the owner alike.
    expect(await asAppUser(`UPDATE exam_papers SET status = 'published' WHERE id = '${draft}'`)).toBe('EX001')
    expect(
      await asAppUser(
        `UPDATE exam_papers SET status = 'approved', decided_at = now(), decided_by_role = 'admin' WHERE id = '${draft}'`,
      ),
    ).toBe('EX001')
    expect(await asAppUser(`UPDATE exam_papers SET status = 'published' WHERE id = '${submitted}'`)).toBe('EX001')
    const owner = await p.h.db.pool
      .query(`UPDATE exam_papers SET status = 'moderated' WHERE id = $1`, [draft])
      .catch((error: { code?: string }) => error.code)
    expect(owner).toBe('EX001')
    // An exam: never straight to published, never back from it, and published only with every paper.
    expect(await asAppUser(`UPDATE exams SET status = 'draft' WHERE id = '${e.exam.id}'`)).toBe('EX002')
    expect(
      await asAppUser(`UPDATE exams SET status = 'published', published_on = '2026-10-02' WHERE id = '${e.exam.id}'`),
    ).toBe('EX002')
  })
})

describe('moderation: the exam cell’s edits', () => {
  let e: TestExam
  let paperId: string
  beforeAll(async () => {
    e = await newExam()
    paperId = e.paper('own', 'mat')
    await submitPaper(e, 'own', 'mat', [18, 12])
  })

  it('changes a mark with a reason and records who, when, the old and the new value; the paper stays locked', async () => {
    const admin = await p.as('admin')
    const headers = key()
    const body = {
      reason: 'Totalling error on page 2',
      rows: [{ ...mark(roster.own[1]!, 14.5), expected: val(12) }],
    }
    const r = await admin.request<PaperMarks>('PUT', `/api/v1/exam-papers/${paperId}/moderation`, body, headers)
    expect(r.status, JSON.stringify(r.body)).toBe(200)
    expect(r.body.paper).toMatchObject({ status: 'submitted', moderations: 1, submittedBy: p.staffIds.teacher })
    expect(r.body.marks.find((m) => m.studentId === roster.own[1])).toMatchObject({ marks: 14.5, absent: false })
    expect(r.body.moderations).toEqual([
      {
        id: expect.any(String),
        studentId: roster.own[1],
        kind: 'moderation',
        oldMarks: 12,
        oldAbsent: false,
        newMarks: 14.5,
        newAbsent: false,
        reason: 'Totalling error on page 2',
        byStaffId: p.staffIds.admin,
        at: '2026-10-02T10:00',
      },
    ])
    expect(r.body.refs.teachers.map((t) => t.id)).toContain(p.staffIds.admin)
    // The trail row itself, written by the database with the change.
    const [trail] = await q(
      `SELECT kind, had_mark, old_marks, new_marks, reason, by_user IS NOT NULL AS by_user, by_staff
         FROM mark_moderations WHERE paper_id = $1`,
      [paperId],
    )
    expect(trail).toEqual({
      kind: 'moderation',
      had_mark: true,
      old_marks: '12.0',
      new_marks: '14.5',
      reason: 'Totalling error on page 2',
      by_user: true,
      by_staff: p.staffIds.admin,
    })
    const [entry] = await q(`SELECT before, after FROM audit_log WHERE entity_id = $1 AND action = 'marks.moderate'`, [
      paperId,
    ])
    expect(entry).toEqual({
      before: { marks: { [roster.own[1]!]: 12 } },
      after: { marks: { [roster.own[1]!]: 14.5 }, reason: 'Totalling error on page 2' },
    })
    // The same request again is a replay: one trail row, one audit entry.
    const replay = await admin.request<PaperMarks>('PUT', `/api/v1/exam-papers/${paperId}/moderation`, body, headers)
    expect(replay.body).toEqual(r.body)
    expect(await q('SELECT 1 FROM mark_moderations WHERE paper_id = $1', [paperId])).toHaveLength(1)
    // The teacher sees what was changed and why, and still can't change the paper herself.
    const seen = await (await p.as('teacher')).get<PaperMarks>(`/api/v1/exam-papers/${paperId}/marks`)
    expect(seen.body.moderations).toHaveLength(1)
    expect(seen.body.moderations[0]).toMatchObject({
      reason: 'Totalling error on page 2',
      oldMarks: 12,
      newMarks: 14.5,
    })
  })

  it('never writes over a mark the moderator did not see: 409 marks_changed, nothing written', async () => {
    const admin = await p.as('admin')
    const r = await moderate(admin, paperId, {
      reason: 'Re-totalled',
      rows: [
        { ...mark(roster.own[0]!, 19), expected: val(18) },
        // She opened the paper before the edit above: she still thinks roll 2 has 12.
        { ...mark(roster.own[1]!, 13), expected: val(12) },
      ],
    })
    expect([r.status, r.body.error?.code]).toEqual([409, 'marks_changed'])
    expect(r.body.error?.details as MarkConflict[]).toEqual([
      { studentId: roster.own[1], expected: val(12), actual: val(14.5) },
    ])
    const marks = await q<{ student_id: string; marks: string }>(
      'SELECT student_id, marks FROM marks WHERE paper_id = $1 ORDER BY marks',
      [paperId],
    )
    expect(marks.map((m) => m.marks)).toEqual(['14.5', '18.0'])
    expect(await q('SELECT 1 FROM mark_moderations WHERE paper_id = $1', [paperId])).toHaveLength(1)
    // "No mark" is a value too: an edit that expects a blank where there is a mark is refused the same way.
    const blank = await moderate(admin, paperId, {
      reason: 'Entering a missing mark',
      rows: [{ ...mark(roster.own[0]!, 20), expected: null }],
    })
    expect([blank.status, blank.body.error?.code]).toEqual([409, 'marks_changed'])
  })

  it('needs a reason, valid marks and students of the class; a blank is not a moderation', async () => {
    const admin = await p.as('admin')
    const row = { ...mark(roster.own[0]!, 19), expected: val(18) }
    expect((await moderate(admin, paperId, { rows: [row] })).status).toBe(400)
    expect((await moderate(admin, paperId, { reason: '  ', rows: [row] })).status).toBe(400)
    expect((await moderate(admin, paperId, { reason: 'ok', rows: [row] })).status).toBe(400)
    expect((await moderate(admin, paperId, { reason: 'Re-totalled', rows: [] })).status).toBe(400)
    for (const [bad, code] of [
      [{ ...row, marks: 26 }, 'over_max'],
      [{ ...row, marks: 10.3 }, 'not_a_mark'],
      [{ ...row, marks: null, absent: false }, 'blank'],
      [{ ...row, marks: 5, absent: true }, 'absent_with_marks'],
      [{ ...row, studentId: roster.other[0]! }, 'not_in_class'],
    ] as const) {
      const r = await moderate(admin, paperId, { reason: 'Re-totalled', rows: [bad] })
      expect([code, r.status, r.body.error?.code]).toEqual([code, 400, 'marks_invalid'])
      expect((r.body.error!.details as { code: string }[])[0]!.code).toBe(code)
    }
    // An edit that changes nothing writes nothing and leaves no entry.
    const same = await moderate(admin, paperId, {
      reason: 'Checked, no change',
      rows: [row].map((x) => ({ ...x, marks: 18 })),
    })
    expect(same.status).toBe(200)
    expect(await q('SELECT 1 FROM mark_moderations WHERE paper_id = $1', [paperId])).toHaveLength(1)
    expect(
      await q(`SELECT 1 FROM audit_log WHERE entity_id = $1 AND action = 'marks.moderate'`, [paperId]),
    ).toHaveLength(1)
  })

  it('an absent mark and a mark for a student who had none are moderated the same way', async () => {
    const admin = await p.as('admin')
    const r = await moderate(admin, paperId, {
      reason: 'Was absent: medical certificate',
      rows: [{ ...mark(roster.own[0]!, null, true), expected: val(18) }],
    })
    expect(r.status, JSON.stringify(r.body)).toBe(200)
    expect(r.body.moderations.at(-1)).toMatchObject({ oldMarks: 18, oldAbsent: false, newMarks: null, newAbsent: true })
    expect(r.body.paper.moderations).toBe(2)
  })

  it('approving a paper changed in moderation leaves it "moderated"; an untouched one "approved"', async () => {
    const admin = await p.as('admin')
    const approved = await act(admin, paperId, 'approve')
    expect(approved.body.paper).toMatchObject({
      status: 'moderated',
      decidedBy: p.staffIds.admin,
      decidedByRole: 'admin',
    })
    await submitPaper(e, 'other', 'mat', [20, 21])
    const plain = await act(admin, e.paper('other', 'mat'), 'approve')
    expect(plain.body.paper.status).toBe('approved')
    const [entry] = await q(`SELECT before, after FROM audit_log WHERE entity_id = $1 AND action = 'marks.approve'`, [
      paperId,
    ])
    expect(entry).toEqual({ before: { status: 'submitted' }, after: { status: 'moderated', as: 'admin' } })
  })

  it('a paper with a student who has no marks can’t be approved until the exam cell enters them', async () => {
    const f = await newExam()
    const id = f.paper('own', 'eng')
    await submitPaper(f, 'own', 'eng', [10, 11])
    // A student joins the class after the teacher submitted (2-A's roll 2 moves to 1-A as roll 3).
    const donor = { id: roster.other[1]! }
    await p.h.db.pool.query(
      `UPDATE enrolments SET section_id = $2, roll_no = 3 WHERE student_id = $1 AND school_id = $3`,
      [donor.id, p.sections.own, p.h.a.id],
    )
    try {
      const admin = await p.as('admin')
      const refused = await act(admin, id, 'approve')
      expect([refused.status, refused.body.error?.code]).toEqual([400, 'marks_invalid'])
      expect(refused.body.error?.details).toEqual([expect.objectContaining({ studentId: donor.id, code: 'blank' })])
      const entered = await moderate(admin, id, {
        reason: 'Joined after the paper was submitted',
        rows: [{ ...mark(donor.id, null, true), expected: null }],
      })
      expect(entered.status, JSON.stringify(entered.body)).toBe(200)
      expect(entered.body.moderations[0]).toMatchObject({ oldMarks: null, oldAbsent: false, newAbsent: true })
      expect((await act(admin, id, 'approve')).body.paper.status).toBe('moderated')
    } finally {
      await p.h.db.pool.query(
        `UPDATE enrolments SET section_id = $2, roll_no = 2 WHERE student_id = $1 AND school_id = $3`,
        [donor.id, p.sections.other, p.h.a.id],
      )
    }
  })
})

describe('the exam cell entering marks on a paper the teacher still has', () => {
  it('fills blanks only, naming what it saw: it never overwrites what the teacher typed', async () => {
    const e = await newExam()
    const paperId = e.paper('own', 'mat')
    const put = (b: Browser, rows: unknown[]) =>
      b.request<PaperMarks & Failed>('PUT', `/api/v1/exam-papers/${paperId}/marks`, { rows }, key())
    const admin = await p.as('admin')
    // The exam cell opened a blank paper; the teacher then entered roll 1.
    expect((await put(await p.as('teacher'), [mark(roster.own[0]!, 17)])).status).toBe(200)
    const stale = await put(admin, [
      { ...mark(roster.own[0]!, 12), expected: null },
      { ...mark(roster.own[1]!, 9), expected: null },
    ])
    expect([stale.status, stale.body.error?.code]).toEqual([409, 'marks_changed'])
    expect(stale.body.error?.details).toEqual([{ studentId: roster.own[0], expected: null, actual: val(17) }])
    // Nothing of the refused save was kept, roll 2's row included.
    expect(await q('SELECT marks FROM marks WHERE paper_id = $1', [paperId])).toEqual([{ marks: '17.0' }])
    // A mark the teacher entered is hers until she submits: the exam cell can't change it here, even on what it sees.
    const over = await put(admin, [{ ...mark(roster.own[0]!, 17.5), expected: val(17) }])
    expect([over.status, over.body.error?.code]).toEqual([409, 'conflict'])
    expect(await q('SELECT marks FROM marks WHERE paper_id = $1', [paperId])).toEqual([{ marks: '17.0' }])
    // The blank it fills.
    const fresh = await put(admin, [{ ...mark(roster.own[1]!, 9), expected: null }])
    expect(fresh.status, JSON.stringify(fresh.body)).toBe(200)
    expect(fresh.body.paper).toMatchObject({ status: 'draft', entered: 2, moderations: 0 })
    // Its own fill-in it may still correct (a typo), but not clear the teacher's mark, mark her student absent, or
    // slip a change in with a submit.
    expect((await put(admin, [{ ...mark(roster.own[1]!, 19), expected: val(9) }])).status).toBe(200)
    expect((await put(admin, [mark(roster.own[0]!, null)])).body.error?.code).toBe('conflict')
    expect((await put(admin, [mark(roster.own[0]!, null, true)])).body.error?.code).toBe('conflict')
    const bySubmit = await admin.post<Failed>(
      `/api/v1/exam-papers/${paperId}/submit`,
      { rows: [mark(roster.own[0]!, 1)] },
      key(),
    )
    expect([bySubmit.status, bySubmit.body.error?.code]).toEqual([409, 'conflict'])
    expect(await q('SELECT marks FROM marks WHERE paper_id = $1 ORDER BY marks', [paperId])).toEqual([
      { marks: '17.0' },
      { marks: '19.0' },
    ])
    expect((await paperRow(paperId)).status).toBe('draft')
    // The teacher still changes her own.
    expect((await put(await p.as('teacher'), [mark(roster.own[0]!, 18)])).status).toBe(200)
    // A draft's marks are entry, not moderation: no trail row, the ordinary audit entry.
    expect(await q('SELECT 1 FROM mark_moderations WHERE paper_id = $1', [paperId])).toEqual([])
  })
})

describe('the marks lock in the database', () => {
  let e: TestExam
  beforeAll(async () => {
    e = await newExam()
    await submitPaper(e, 'own', 'mat', [18, 12])
    await submitPaper(e, 'other', 'mat', [20, 21])
    expect((await act(await p.as('admin'), e.paper('other', 'mat'), 'approve')).status).toBe(200)
    // 1-A English stays a draft with one mark in.
    const saved = await (
      await p.as('otherTeacher')
    ).request('PUT', `/api/v1/exam-papers/${e.paper('own', 'eng')}/marks`, { rows: [mark(roster.own[0]!, 7)] }, key())
    expect(saved.status).toBe(200)
  })

  it('direct SQL as app_user can’t insert, change or delete a mark on a submitted or approved paper', async () => {
    for (const paperId of [e.paper('own', 'mat'), e.paper('other', 'mat')]) {
      const student = paperId === e.paper('own', 'mat') ? roster.own[0]! : roster.other[0]!
      expect(await asAppUser(`UPDATE marks SET marks = 1 WHERE paper_id = '${paperId}'`)).toBe('EX003')
      expect(await asAppUser(`DELETE FROM marks WHERE paper_id = '${paperId}'`)).toBe('EX003')
      expect(
        await asAppUser(
          `INSERT INTO marks (school_id, paper_id, student_id, marks) VALUES ('${p.h.a.id}', '${paperId}', '${student}', 1)
           ON CONFLICT (school_id, paper_id, student_id) DO UPDATE SET marks = 1`,
        ),
      ).toBe('EX003')
    }
    const marks = await q<{ marks: string }>('SELECT marks FROM marks WHERE paper_id = $1 ORDER BY marks', [
      e.paper('own', 'mat'),
    ])
    expect(marks.map((m) => m.marks)).toEqual(['12.0', '18.0'])
  })

  it('a draft paper still takes marks; a mark can’t be moved to another paper', async () => {
    const draft = e.paper('own', 'eng')
    expect(await asAppUser(`UPDATE marks SET marks = 8 WHERE paper_id = '${draft}'`)).toBe('ok')
    expect(await asAppUser(`DELETE FROM marks WHERE paper_id = '${draft}'`)).toBe('ok')
    expect(await asAppUser(`UPDATE marks SET paper_id = '${draft}' WHERE paper_id = '${e.paper('own', 'mat')}'`)).toBe(
      '42501',
    )
  })

  it('with a moderation context a submitted paper’s mark changes, and the database records it; an approved one never does', async () => {
    const context = JSON.stringify({ userId: uuidv7(), staffId: null, reason: 'By hand, with a reason' })
    const withContext = (statement: string) =>
      asAppUser(`SELECT set_config('app.marks_moderation', '${context}', true); ${statement}`)
    // Checked inside the transaction: the write and its trail row are there together.
    const seen = await withSchool(p.h.appDb, p.h.a.id, async ({ tx }) => {
      await tx.execute(sql`SELECT set_config('app.marks_moderation', ${context}, true)`)
      await tx.execute(
        sql`UPDATE marks SET marks = 13 WHERE paper_id = ${e.paper('own', 'mat')} AND student_id = ${roster.own[1]}`,
      )
      const { rows } = await tx.execute<{ old_marks: string; new_marks: string; reason: string }>(
        sql`SELECT old_marks, new_marks, reason FROM mark_moderations WHERE paper_id = ${e.paper('own', 'mat')}`,
      )
      return rows
    })
    expect(seen).toEqual([{ old_marks: '12.0', new_marks: '13.0', reason: 'By hand, with a reason' }])
    // Undo it the same way, so the paper is as the teacher submitted it for the tests below.
    await withSchool(p.h.appDb, p.h.a.id, async ({ tx }) => {
      await tx.execute(sql`SELECT set_config('app.marks_moderation', ${context}, true)`)
      await tx.execute(
        sql`UPDATE marks SET marks = 12 WHERE paper_id = ${e.paper('own', 'mat')} AND student_id = ${roster.own[1]}`,
      )
    })
    expect(await withContext(`UPDATE marks SET marks = 2 WHERE paper_id = '${e.paper('other', 'mat')}'`)).toBe('EX003')
    // A context with no reason is no context; a delete is never a moderation.
    const noReason = JSON.stringify({ userId: uuidv7(), reason: '  ' })
    expect(
      await asAppUser(
        `SELECT set_config('app.marks_moderation', '${noReason}', true); UPDATE marks SET marks = 2 WHERE paper_id = '${e.paper('own', 'mat')}'`,
      ),
    ).toBe('EX003')
    expect(await withContext(`DELETE FROM marks WHERE paper_id = '${e.paper('own', 'mat')}'`)).toBe('EX003')
  })

  it('the trail is written only by a mark’s change and never edited or deleted', async () => {
    const [row] = await q<{ id: string }>('SELECT id FROM mark_moderations WHERE paper_id = $1 LIMIT 1', [
      e.paper('own', 'mat'),
    ])
    expect(row).toBeDefined()
    expect(
      await asAppUser(
        `INSERT INTO mark_moderations (id, school_id, paper_id, student_id, kind, had_mark, new_marks, new_absent, reason, by_user)
         VALUES ('${uuidv7()}', '${p.h.a.id}', '${e.paper('own', 'mat')}', '${roster.own[0]}', 'moderation', false, 5, false, 'Forged', '${uuidv7()}')`,
      ),
    ).toBe('42501')
    expect(await asAppUser(`UPDATE mark_moderations SET reason = 'Edited' WHERE id = '${row!.id}'`)).toBe('42501')
    // Live school A is not a demo, a sandbox or a draft: no purge, even when asked for.
    expect(
      await asAppUser(
        `SELECT set_config('app.exam_purge', '${p.h.a.id}', true); DELETE FROM mark_moderations WHERE id = '${row!.id}'`,
      ),
    ).toBe('23001')
    const owner = await p.h.db.pool
      .query(`UPDATE mark_moderations SET reason = 'Edited' WHERE id = $1`, [row!.id])
      .catch((error: { code?: string }) => error.code)
    expect(owner).toBe('23001')
  })
})

describe('approve and send back at the same moment', () => {
  it('exactly one wins, and the paper is in the state the winner left', async () => {
    const e = await newExam()
    const papers = [
      ['own', 'mat'],
      ['other', 'mat'],
      ['own', 'eng'],
      ['other', 'eng'],
    ] as const
    for (const [section, subject] of papers) await submitPaper(e, section, subject, [20, 15])
    const admin = await p.as('admin')
    const principal = await p.as('principal')
    for (const [section, subject] of papers) {
      const paperId = e.paper(section, subject)
      const [approve, sendBack] = await Promise.all([
        act(admin, paperId, 'approve'),
        act(principal, paperId, 'send-back', { reason: 'Please re-check' }),
      ])
      expect([approve.status, sendBack.status].sort()).toEqual([200, 409])
      const loser = approve.status === 409 ? approve : sendBack
      expect(loser.body.error?.code).toBe('transition_not_allowed')
      const row = await paperRow(paperId)
      if (approve.status === 200) {
        expect(row).toMatchObject({ status: 'approved', decided_by_role: 'admin', sent_back_reason: null })
        expect(row.submitted_at).not.toBeNull()
      } else {
        expect(row).toMatchObject({ status: 'draft', submitted_by: null, decided_by_role: null })
        expect(row.sent_back_reason).toBe('Please re-check')
      }
    }
    // The exam's own status agrees with its papers, whichever way each race went.
    const statuses = (
      await q<{ status: string }>('SELECT status FROM exam_papers WHERE exam_id = $1', [e.exam.id])
    ).map((r) => r.status)
    expect(await examStatus(e.exam.id)).toBe(statuses.includes('draft') ? 'marks_entry' : 'moderation')
  })

  it('two approvals of one paper: one approves, the other is told it is already approved', async () => {
    const e = await newExam()
    await submitPaper(e, 'own', 'mat', [20, 15])
    const paperId = e.paper('own', 'mat')
    const [a, b] = await Promise.all([
      act(await p.as('admin'), paperId, 'approve'),
      act(await p.as('principal'), paperId, 'approve'),
    ])
    expect([a.status, b.status].sort()).toEqual([200, 409])
    expect(
      await q(`SELECT 1 FROM audit_log WHERE entity_id = $1 AND action = 'marks.approve'`, [paperId]),
    ).toHaveLength(1)
  })
})

describe('Approve all', () => {
  it('approves exactly the papers named, or none of them', async () => {
    const e = await newExam()
    await submitPaper(e, 'own', 'mat', [20, 15])
    await submitPaper(e, 'other', 'mat', [20, 15])
    const admin = await p.as('admin')
    const all = (paperIds: string[]) =>
      admin.post<{ exam: ApiExam; approved: number } & Failed>(
        `/api/v1/exams/${e.exam.id}/approve-all`,
        { paperIds },
        key(),
      )
    // One of the three is still a draft: nothing is approved.
    const mixed = await all([e.paper('own', 'mat'), e.paper('other', 'mat'), e.paper('own', 'eng')])
    expect([mixed.status, mixed.body.error?.code]).toEqual([409, 'transition_blocked'])
    expect(mixed.body.error?.details).toEqual([
      { paperId: e.paper('own', 'eng'), code: 'not_submitted', status: 'draft', blanks: 2 },
    ])
    expect((await paperRow(e.paper('own', 'mat'))).status).toBe('submitted')
    // A paper of another exam is not this exam's to approve.
    const other = await newExam()
    expect((await all([other.paper('own', 'mat')])).status).toBe(400)
    expect((await all([])).status).toBe(400)
    const done = await all([e.paper('own', 'mat'), e.paper('other', 'mat')])
    expect(done.status, JSON.stringify(done.body)).toBe(200)
    expect(done.body.approved).toBe(2)
    expect(done.body.exam.papers.filter((x) => x.status === 'approved')).toHaveLength(2)
    expect(done.body.exam.papers.filter((x) => x.status === 'draft')).toHaveLength(2)
    expect(
      await q(
        `SELECT 1 FROM audit_log WHERE action = 'marks.approve' AND entity_id = ANY($1::uuid[]) AND after ->> 'approveAll' = 'true'`,
        [[e.paper('own', 'mat'), e.paper('other', 'mat')]],
      ),
    ).toHaveLength(2)
    // Already approved: naming them again approves nothing.
    expect((await all([e.paper('own', 'mat')])).status).toBe(409)
  })
})

describe('who may moderate, approve and publish', () => {
  it('a teacher, the accountant and a parent can do none of it; the principal approves and publishes but changes no mark', async () => {
    const e = await newExam()
    await submitPaper(e, 'own', 'mat', [20, 15])
    const paperId = e.paper('own', 'mat')
    const edit = { reason: 'Totalling error', rows: [{ ...mark(roster.own[0]!, 19), expected: val(20) }] }
    for (const person of ['teacher', 'otherTeacher', 'accountant', 'counsellor', 'frontOffice'] as Person[]) {
      const b = await p.as(person)
      expect((await moderate(b, paperId, edit)).status, person).toBe(403)
      for (const action of ['approve', 'send-back', 'reopen'] as const) {
        expect((await act(b, paperId, action)).status, `${person} ${action}`).toBe(403)
      }
      expect(
        (await b.post(`/api/v1/exams/${e.exam.id}/approve-all`, { paperIds: [paperId] }, key())).status,
        person,
      ).toBe(403)
      expect((await publish(b, e.exam.id)).status, person).toBe(403)
      expect(
        (
          await b.post(
            `/api/v1/exams/${e.exam.id}/report-cards/reissue`,
            { studentIds: [roster.own[0]], reason: 'Corrected' },
            key(),
          )
        ).status,
        person,
      ).toBe(403)
    }
    const parent = await p.asParent()
    expect((await moderate(parent, paperId, edit)).status).toBe(403)
    expect((await act(parent, paperId, 'approve')).status).toBe(403)
    expect((await publish(parent, e.exam.id)).status).toBe(403)
    // The principal has Academics approve, not edit: no marks from her.
    const principal = await p.as('principal')
    expect((await moderate(principal, paperId, edit)).status).toBe(403)
    expect((await act(principal, paperId, 'approve')).status).toBe(200)
    expect((await paperRow(paperId)).status).toBe('approved')
  })

  it('switching the principal’s Academics approve off in Settings switches her approvals off', async () => {
    const e = await newExam()
    await submitPaper(e, 'own', 'mat', [20, 15])
    const admin = await p.as('admin')
    const set = (levels: string[]) =>
      admin.request('PUT', '/api/v1/settings/permissions', { matrix: { principal: { aca: levels } } }, key())
    expect((await set(['view'])).status).toBe(200)
    try {
      const principal = await p.as('principal')
      expect((await act(principal, e.paper('own', 'mat'), 'approve')).status).toBe(403)
      expect((await publish(principal, e.exam.id)).status).toBe(403)
    } finally {
      expect((await set(['view', 'approve'])).status).toBe(200)
    }
    expect((await act(await p.as('principal'), e.paper('own', 'mat'), 'approve')).status).toBe(200)
  })
})

describe('publishing', () => {
  let e: TestExam
  const child = () => roster.own[0]!

  it('before publishing a parent sees no result, only that the exam is to come', async () => {
    e = await newExam()
    // 1-A: roll 1 scores 20 + 18 = 38 of 50, roll 2 scores 22 + 12 = 34. 2-A: 10 + 24, 25 + 9.
    await submitPaper(e, 'own', 'mat', [20, 22])
    await submitPaper(e, 'own', 'eng', [18, 12])
    await submitPaper(e, 'other', 'mat', [10, 25])
    await submitPaper(e, 'other', 'eng', [24, 9])
    const parent = await p.asParent()
    const before = await results(parent, child())
    expect(before.status, JSON.stringify(before.body)).toBe(200)
    expect(before.body.results.filter((x) => x.exam.id === e.exam.id)).toEqual([])
    const pending = before.body.pending.find((x) => x.id === e.exam.id)!
    expect(pending).toEqual({
      id: e.exam.id,
      name: e.exam.name,
      term: 'Term 2',
      from: '2026-10-05',
      to: '2026-10-06',
      publishedOn: null,
      papers: [
        { subjectId: subjects.mat, maxMarks: 25, date: '2026-10-05' },
        { subjectId: subjects.eng, maxMarks: 25, date: '2026-10-06' },
      ],
    })
    // Nothing else of the exam is open to her.
    expect((await parent.get('/api/v1/exams')).status).toBe(403)
    expect((await parent.get(`/api/v1/exam-papers/${e.paper('own', 'mat')}/marks`)).status).toBe(403)
    expect((await parent.get(`/api/v1/exams/${e.exam.id}/report-cards?sectionId=${p.sections.own}`)).status).toBe(403)
    expect((await parent.get(`/api/v1/exams/${e.exam.id}/analysis`)).status).toBe(403)
  })

  it('with one paper not approved, publishing fails and changes nothing', async () => {
    const admin = await p.as('admin')
    // An edit in moderation whose reason must never reach a family.
    await moderate(admin, e.paper('own', 'mat'), {
      reason: 'INTERNAL-NOTE: totalling error',
      rows: [{ ...mark(roster.own[1]!, 16), expected: val(22) }],
    })
    for (const [section, subject] of [
      ['own', 'mat'],
      ['own', 'eng'],
      ['other', 'mat'],
    ] as const) {
      expect((await act(admin, e.paper(section, subject), 'approve')).status).toBe(200)
    }
    const notices = async () =>
      (await q<{ n: number }>(`SELECT count(*)::int AS n FROM notifications WHERE title_key = 'notice.results'`))[0]!.n
    const noticesBefore = await notices()
    const r = await publish(admin, e.exam.id)
    expect([r.status, r.body.error?.code]).toEqual([409, 'transition_blocked'])
    expect(r.body.error?.details as PublishBlocker[]).toEqual([
      { code: 'paper_not_approved', paperId: e.paper('other', 'eng'), status: 'submitted' },
    ])
    expect(await examStatus(e.exam.id)).toBe('moderation')
    expect(
      (
        await q<{ status: string }>('SELECT status FROM exam_papers WHERE exam_id = $1 ORDER BY status', [e.exam.id])
      ).map((x) => x.status),
    ).toEqual(['approved', 'approved', 'moderated', 'submitted'])
    expect(await q('SELECT 1 FROM report_cards WHERE exam_id = $1', [e.exam.id])).toEqual([])
    expect(await notices()).toBe(noticesBefore)
    expect(
      await q(`SELECT 1 FROM audit_log WHERE entity_id = $1 AND action = 'exam.results_published'`, [e.exam.id]),
    ).toEqual([])
    const parent = await results(await p.asParent(), child())
    expect(parent.body.results.filter((x) => x.exam.id === e.exam.id)).toEqual([])
    // A draft exam, and one with nothing submitted, can't be published either.
    const fresh = await newExam()
    expect((await publish(admin, fresh.exam.id)).body.error?.code).toBe('transition_blocked')
  })

  it('publishes everything at once: a frozen card per student, the papers and the exam published, the family told', async () => {
    const admin = await p.as('admin')
    expect((await act(admin, e.paper('other', 'eng'), 'approve')).status).toBe(200)
    const pushesBefore = (
      await q<{ n: number }>(`SELECT count(*)::int AS n FROM message_log WHERE purpose = 'results'`)
    )[0]!.n
    const headers = key()
    const r = await admin.post<PublishResult>(`/api/v1/exams/${e.exam.id}/publish`, {}, headers)
    expect(r.status, JSON.stringify(r.body)).toBe(200)
    expect(r.body).toMatchObject({ reportCards: 4, notified: 1 })
    expect(r.body.exam).toMatchObject({ status: 'published', publishedOn: '2026-10-02' })
    expect(r.body.exam.papers.every((x) => x.status === 'published')).toBe(true)
    expect(
      await q('SELECT 1 FROM report_cards WHERE exam_id = $1 AND is_current AND version = 1', [e.exam.id]),
    ).toHaveLength(4)
    const [entry] = await q(
      `SELECT before, after FROM audit_log WHERE entity_id = $1 AND action = 'exam.results_published'`,
      [e.exam.id],
    )
    expect(entry).toEqual({
      before: { status: 'moderation', publishedOn: null },
      after: { status: 'published', publishedOn: '2026-10-02', papers: 4, reportCards: 4, notified: 1 },
    })
    // The same request again is a replay; a new one finds it published.
    const replay = await admin.post<PublishResult>(`/api/v1/exams/${e.exam.id}/publish`, {}, headers)
    expect(replay.body).toEqual(r.body)
    const again = await publish(await p.as('principal'), e.exam.id)
    expect([again.status, again.body.error?.code]).toEqual([409, 'transition_blocked'])
    expect(await q('SELECT 1 FROM report_cards WHERE exam_id = $1', [e.exam.id])).toHaveLength(4)
    // The parent's bell item, pushed through the one gateway (message_log, purpose "results"): the child and the exam,
    // no marks.
    const [bell] = await q<{
      title_key: string
      title_vars: Record<string, string>
      link: string
      pushed_at: Date | null
    }>(`SELECT title_key, title_vars, link, pushed_at FROM notifications WHERE user_id = $1 AND dedupe_key = $2`, [
      parentUserId,
      `results:${e.exam.id}:${child()}:v1`,
    ])
    expect(bell).toMatchObject({
      title_key: 'notice.results',
      title_vars: { exam: e.exam.name, name: expect.any(String) },
      link: `/parent/learning?tab=marks&child=${child()}&exam=${e.exam.id}`,
    })
    expect(bell!.pushed_at).not.toBeNull()
    const pushes = (await q<{ n: number }>(`SELECT count(*)::int AS n FROM message_log WHERE purpose = 'results'`))[0]!
      .n
    expect(pushes).toBe(pushesBefore + 1)
  })

  it('the parent now sees her own child’s result and report card: marks, grades and rank, no class comparison', async () => {
    const parent = await p.asParent()
    const r = await results(parent, child())
    expect(r.status).toBe(200)
    const mine = r.body.results.find((x) => x.exam.id === e.exam.id)!
    expect(mine.exam).toMatchObject({
      name: e.exam.name,
      publishedOn: '2026-10-02',
      from: '2026-10-05',
      to: '2026-10-06',
    })
    expect(mine.card).toMatchObject({
      version: 1,
      issuedAt: '2026-10-02T10:00',
      total: 38,
      totalMax: 50,
      fullMax: 50,
      pct: 76,
      grade: 'B1',
      // Roll 2 was moderated from 22 to 16 in Maths: 16 + 12 = 28, so roll 1 leads the class of two.
      rank: 1,
      rankOf: 2,
      gradingScheme: 'cbse',
      classTeacher: 'Teacher One',
      remark: '',
    })
    expect(mine.card.subjects).toEqual([
      {
        subjectId: subjects.mat,
        name: 'Mathematics',
        code: 'MAT',
        maxMarks: 25,
        marks: 20,
        absent: false,
        grade: 'B1',
      },
      { subjectId: subjects.eng, name: 'English', code: 'ENG', maxMarks: 25, marks: 18, absent: false, grade: 'B1' },
    ])
    expect(mine.card.student).toMatchObject({ id: child(), rollNo: 1, className: '1', sectionName: 'A' })
    expect(mine.card.guardians.father).toMatch(/^Father /)
    // Nothing of the class, of moderation or of anyone else's child is in what she receives.
    const text = JSON.stringify(r.body)
    for (const hidden of ['classAvg', 'outdated', 'INTERNAL-NOTE', 'moderation', roster.own[1]!, roster.other[0]!]) {
      expect(text.includes(hidden), hidden).toBe(false)
    }
    // Another family's child, and a student who doesn't exist, are the same 403 to her.
    expect((await results(parent, roster.own[1]!)).status).toBe(403)
    expect((await results(parent, roster.other[0]!)).status).toBe(403)
    expect((await results(parent, uuidv7())).status).toBe(403)
    // Still no way to the marks themselves or the class's cards.
    expect((await parent.get(`/api/v1/exam-papers/${e.paper('own', 'mat')}/marks`)).status).toBe(403)
    expect((await parent.get(`/api/v1/exams/${e.exam.id}/report-cards?sectionId=${p.sections.own}`)).status).toBe(403)
    expect((await parent.get(`/api/v1/exams/${e.exam.id}/analysis`)).status).toBe(403)
  })

  it('staff read the class’s frozen cards (the print run): the class teacher her own class only', async () => {
    const cards = (b: Browser, sectionId: string) =>
      b.get<SectionReportCards & Failed>(`/api/v1/exams/${e.exam.id}/report-cards?sectionId=${sectionId}`)
    const own = await cards(await p.as('teacher'), p.sections.own)
    expect(own.status, JSON.stringify(own.body)).toBe(200)
    expect(own.body.published).toBe(true)
    expect(own.body.cards.map((x) => [x.student.rollNo, x.total, x.rank, x.rankOf])).toEqual([
      [1, 38, 1, 2],
      [2, 28, 2, 2],
    ])
    // Staff see the class average: (20 + 16) / 2 in Maths, (18 + 12) / 2 in English.
    expect(own.body.cards[0]!.subjects.map((s) => s.classAvg)).toEqual([18, 15])
    expect(own.body.cards[0]).toMatchObject({ classAvgTotal: 33, classAvgPct: 66 })
    expect((await cards(await p.as('teacher'), p.sections.other)).status).toBe(403)
    expect((await cards(await p.as('otherTeacher'), p.sections.other)).status).toBe(200)
    const admin = await cards(await p.as('admin'), p.sections.other)
    expect(admin.body.cards.map((x) => [x.total, x.rank, x.outdated])).toEqual([
      [34, 1, false],
      [34, 1, false],
    ])
    expect((await cards(await p.as('accountant'), p.sections.own)).status).toBe(403)
  })

  it('the analysis comes from the frozen cards, for the exam cell and the principal', async () => {
    const r = await (await p.as('principal')).get<ExamAnalysis>(`/api/v1/exams/${e.exam.id}/analysis`)
    expect(r.status, JSON.stringify(r.body)).toBe(200)
    expect(r.body.scores).toHaveLength(4)
    expect(r.body.scores.find((s) => s.studentId === child())).toMatchObject({
      total: 38,
      max: 50,
      pct: 76,
      complete: true,
    })
    expect(r.body.bySubject.map((s) => s.subjectId)).toEqual([subjects.mat, subjects.eng])
    // Maths 20, 16, 10 and 25 of 25; English 18, 12, 24 and 9.
    expect(r.body.bySubject[0]!.avgPct).toBeCloseTo(71)
    expect(r.body.bySubject[1]!.avgPct).toBeCloseTo(63)
    expect(r.body.byClass.find((x) => x.sectionId === p.sections.own)).toMatchObject({ students: 2, avgPct: 66 })
    expect((await (await p.as('teacher')).get(`/api/v1/exams/${e.exam.id}/analysis`)).status).toBe(403)
    // Not before publishing.
    const fresh = await newExam()
    expect((await (await p.as('admin')).get(`/api/v1/exams/${fresh.exam.id}/analysis`)).status).toBe(409)
  })

  it('a published paper is locked to everyone; its status never moves again', async () => {
    const paperId = e.paper('own', 'mat')
    const admin = await p.as('admin')
    for (const action of ['approve', 'send-back', 'reopen'] as const) {
      const r = await act(admin, paperId, action)
      expect([action, r.status, r.body.error?.code]).toEqual([action, 409, 'transition_not_allowed'])
    }
    const save = await admin.request<Failed>(
      'PUT',
      `/api/v1/exam-papers/${paperId}/marks`,
      { rows: [mark(child(), 3)] },
      key(),
    )
    expect([save.status, save.body.error?.code]).toEqual([409, 'paper_locked'])
    expect(await asAppUser(`UPDATE marks SET marks = 1 WHERE paper_id = '${paperId}'`)).toBe('EX003')
    expect(await asAppUser(`UPDATE exam_papers SET status = 'submitted' WHERE id = '${paperId}'`)).toBe('EX001')
    expect(
      await asAppUser(`UPDATE exams SET status = 'moderation', published_on = NULL WHERE id = '${e.exam.id}'`),
    ).toBe('EX002')
  })

  it('a mark corrected after publishing doesn’t change the frozen card; a reissue does, as a new version', async () => {
    const admin = await p.as('admin')
    const paperId = e.paper('own', 'eng')
    const corrected = await moderate(admin, paperId, {
      reason: 'Answer sheet re-checked',
      rows: [{ ...mark(child(), 23), expected: val(18) }],
    })
    expect(corrected.status, JSON.stringify(corrected.body)).toBe(200)
    expect(corrected.body.paper.status).toBe('published')
    expect(corrected.body.moderations.at(-1)).toMatchObject({ kind: 'correction', oldMarks: 18, newMarks: 23 })
    expect(await q(`SELECT after FROM audit_log WHERE entity_id = $1 AND action = 'marks.correct'`, [paperId])).toEqual(
      [{ after: { marks: { [child()]: 23 }, reason: 'Answer sheet re-checked' } }],
    )
    // The card is as it was issued, for the family and in the table.
    const parent = await p.asParent()
    const still = (await results(parent, child())).body.results.find((x) => x.exam.id === e.exam.id)!
    expect(still.card).toMatchObject({ version: 1, total: 38 })
    expect(still.card.subjects[1]).toMatchObject({ marks: 18 })
    // The exam cell sees which card the correction has left behind.
    const cards = await admin.get<SectionReportCards>(
      `/api/v1/exams/${e.exam.id}/report-cards?sectionId=${p.sections.own}`,
    )
    expect(cards.body.cards.map((x) => [x.student.rollNo, x.total, x.outdated])).toEqual([
      [1, 38, true],
      [2, 28, false],
    ])
    // The frozen row can't be edited or deleted, by the API's role or the owner.
    expect(await asAppUser(`UPDATE report_cards SET data = '{}' WHERE exam_id = '${e.exam.id}'`)).toBe('42501')
    expect(await asAppUser(`DELETE FROM report_cards WHERE exam_id = '${e.exam.id}'`)).toBe('23001')
    const owner = await p.h.db.pool
      .query(`UPDATE report_cards SET data = '{}'::jsonb WHERE exam_id = $1`, [e.exam.id])
      .catch((error: { code?: string }) => error.code)
    expect(owner).toBe('23001')

    const reissue = (studentIds: string[], reason = 'Answer sheet re-checked') =>
      admin.post<ReissueResult & Failed>(
        `/api/v1/exams/${e.exam.id}/report-cards/reissue`,
        { studentIds, reason },
        key(),
      )
    expect((await reissue([child()], '')).status).toBe(400)
    expect((await reissue([uuidv7()])).status).toBe(400)
    const done = await reissue([child(), roster.own[1]!])
    expect(done.status, JSON.stringify(done.body)).toBe(200)
    // Roll 2's card would be the same, so only roll 1's is reissued.
    expect(done.body).toEqual({ reissued: 1, unchanged: 1, notified: 1 })
    const versions = await q<{ version: number; is_current: boolean; total: number; reason: string | null }>(
      `SELECT version, is_current, (data ->> 'total')::int AS total, reason FROM report_cards
        WHERE exam_id = $1 AND student_id = $2 ORDER BY version`,
      [e.exam.id, child()],
    )
    expect(versions).toEqual([
      { version: 1, is_current: false, total: 38, reason: null },
      { version: 2, is_current: true, total: 43, reason: 'Answer sheet re-checked' },
    ])
    const now = (await results(parent, child())).body.results.find((x) => x.exam.id === e.exam.id)!
    expect(now.card).toMatchObject({ version: 2, total: 43, pct: 86, grade: 'A2', rank: 1 })
    expect(
      await q(`SELECT 1 FROM notifications WHERE user_id = $1 AND dedupe_key = $2`, [
        parentUserId,
        `results:${e.exam.id}:${child()}:v2`,
      ]),
    ).toHaveLength(1)
    const [entry] = await q(
      `SELECT before, after FROM audit_log WHERE entity_id = $1 AND action = 'report_card.reissue'`,
      [e.exam.id],
    )
    expect(entry).toMatchObject({
      before: { cards: { [child()]: { total: 38, totalMax: 50, rank: 1 } } },
      after: {
        cards: { [child()]: { total: 43, totalMax: 50, rank: 1, version: 2 } },
        reason: 'Answer sheet re-checked',
      },
    })
    // Nothing left to reissue.
    expect((await reissue([child()])).body).toEqual({ reissued: 0, unchanged: 1, notified: 0 })
    // Only a published exam has cards to reissue.
    const fresh = await newExam()
    const early = await admin.post<Failed>(
      `/api/v1/exams/${fresh.exam.id}/report-cards/reissue`,
      { studentIds: [child()], reason: 'Too early' },
      key(),
    )
    expect([early.status, early.body.error?.code]).toEqual([409, 'transition_not_allowed'])
  })

  it('two people publishing at once publish once', async () => {
    const f = await approvedExam()
    const [a, b] = await Promise.all([
      publish(await p.as('admin'), f.exam.id),
      publish(await p.as('principal'), f.exam.id),
    ])
    expect([a.status, b.status].sort()).toEqual([200, 409])
    expect(await q('SELECT 1 FROM report_cards WHERE exam_id = $1', [f.exam.id])).toHaveLength(4)
    expect(
      await q(`SELECT 1 FROM audit_log WHERE entity_id = $1 AND action = 'exam.results_published'`, [f.exam.id]),
    ).toHaveLength(1)
  })
})

describe('the report card’s notes and preview', () => {
  it('the class teacher writes her own class’s remarks until publishing; the exam cell previews the card', async () => {
    const e = await approvedExam({ 'own.mat': [25, 25], 'own.eng': [10, 20] })
    const note = (b: Browser, studentId: string, body: unknown) =>
      b.request<{ remark: string } & Failed>(
        'PUT',
        `/api/v1/exams/${e.exam.id}/report-card-notes/${studentId}`,
        body,
        key(),
      )
    const teacher = await p.as('teacher')
    const saved = await note(teacher, roster.own[0]!, {
      remark: 'Reads fluently and helps classmates.',
      coScholastic: [{ area: 'Discipline', grade: 'A' }],
    })
    expect(saved.status, JSON.stringify(saved.body)).toBe(200)
    expect(saved.body).toEqual({
      studentId: roster.own[0],
      remark: 'Reads fluently and helps classmates.',
      coScholastic: [{ area: 'Discipline', grade: 'A' }],
    })
    // Not another class's student, not a grade outside the scale, not a parent.
    expect((await note(teacher, roster.other[0]!, { remark: 'x' })).status).toBe(403)
    expect((await note(teacher, roster.own[0]!, { coScholastic: [{ area: 'Discipline', grade: 'Z' }] })).status).toBe(
      400,
    )
    expect((await note(teacher, roster.own[0]!, {})).status).toBe(400)
    expect((await note(await p.asParent(), roster.own[0]!, { remark: 'x' })).status).toBe(403)
    expect((await note(await p.as('principal'), roster.own[0]!, { remark: 'x' })).status).toBe(403)

    // A preview from the marks as they are: nothing is frozen, and only those who publish get it.
    const preview = (b: Browser) =>
      b.get<SectionReportCards & Failed>(`/api/v1/exams/${e.exam.id}/report-cards?sectionId=${p.sections.own}`)
    const before = await preview(await p.as('admin'))
    expect(before.status, JSON.stringify(before.body)).toBe(200)
    expect(before.body.published).toBe(false)
    expect(before.body.cards.map((x) => [x.version, x.issuedAt, x.total, x.rank])).toEqual([
      [0, null, 35, 2],
      [0, null, 45, 1],
    ])
    expect(before.body.cards[0]).toMatchObject({
      remark: 'Reads fluently and helps classmates.',
      coScholastic: [{ area: 'Discipline', grade: 'A' }],
    })
    expect((await preview(teacher)).status).toBe(409)
    expect(await q('SELECT 1 FROM report_cards WHERE exam_id = $1', [e.exam.id])).toEqual([])

    expect((await publish(await p.as('admin'), e.exam.id)).status).toBe(200)
    const frozen = await preview(teacher)
    expect(frozen.body.cards[0]).toMatchObject({ version: 1, remark: 'Reads fluently and helps classmates.' })
    // Published: the remark is final.
    const late = await note(teacher, roster.own[0]!, { remark: 'Changed my mind' })
    expect([late.status, late.body.error?.code]).toEqual([409, 'conflict'])
  })
})

describe('ties, absences and attendance on the card', () => {
  it('ties share a rank; a student absent from a paper has no rank and isn’t counted among the ranked', async () => {
    const e = await newExam()
    // 1-A: roll 1 is absent in English; 2-A: both total 30.
    await submitPaper(e, 'own', 'mat', [20, 15])
    const eng = await (
      await p.as('otherTeacher')
    ).post(
      `/api/v1/exam-papers/${e.paper('own', 'eng')}/submit`,
      { rows: [mark(roster.own[0]!, null, true), mark(roster.own[1]!, 10)] },
      key(),
    )
    expect(eng.status).toBe(200)
    await submitPaper(e, 'other', 'mat', [20, 10])
    await submitPaper(e, 'other', 'eng', [10, 20])
    const admin = await p.as('admin')
    const all = await admin.post(
      `/api/v1/exams/${e.exam.id}/approve-all`,
      { paperIds: e.exam.papers.map((x) => x.id) },
      key(),
    )
    expect(all.status).toBe(200)
    // A register for 1-A on the day, so the card has attendance to show: roll 1 present, roll 2 a half day.
    const registerId = uuidv7()
    await p.h.db.pool.query(
      `INSERT INTO attendance_registers (id, school_id, section_id, register_date, period, submitted_by, submitted_by_staff_id, submitted_by_name, submitted_at)
       VALUES ($1, $2, $3, '2026-10-01', NULL, $4, $5, 'Teacher One', '2026-10-01T03:30:00Z')`,
      [registerId, p.h.a.id, p.sections.own, parentUserId, p.staffIds.teacher],
    )
    for (const [studentId, status] of [
      [roster.own[0], 'present'],
      [roster.own[1], 'halfday'],
    ]) {
      await p.h.db.pool.query(
        'INSERT INTO attendance_marks (school_id, register_id, student_id, status) VALUES ($1, $2, $3, $4)',
        [p.h.a.id, registerId, studentId, status],
      )
    }
    expect((await publish(admin, e.exam.id)).status).toBe(200)
    const cards = async (sectionId: string) =>
      (await admin.get<SectionReportCards>(`/api/v1/exams/${e.exam.id}/report-cards?sectionId=${sectionId}`)).body.cards
    const own = await cards(p.sections.own)
    expect(own.map((x) => [x.total, x.totalMax, x.pct, x.rank, x.rankOf])).toEqual([
      [20, 25, 80, null, 1],
      [25, 50, 50, 1, 1],
    ])
    expect(own[0]!.subjects[1]).toMatchObject({ marks: null, absent: true, grade: null })
    expect(own.map((x) => x.attendance)).toEqual([
      { attended: 1, working: 1, pct: 100, from: '2026-10-01', to: '2026-10-01' },
      { attended: 0.5, working: 1, pct: 50, from: '2026-10-01', to: '2026-10-01' },
    ])
    const other = await cards(p.sections.other)
    expect(other.map((x) => [x.total, x.rank, x.rankOf])).toEqual([
      [30, 1, 2],
      [30, 1, 2],
    ])
  })
})

describe('a class that changes after results are out', () => {
  it('a student who leaves changes nobody’s card: nothing reads as outdated, his mark can still be corrected and his card reissued among the same classmates', async () => {
    const e = await approvedExam({ 'own.mat': [20, 22], 'own.eng': [18, 12] })
    const admin = await p.as('admin')
    expect((await publish(admin, e.exam.id)).status).toBe(200)
    const cards = async () =>
      (await admin.get<SectionReportCards>(`/api/v1/exams/${e.exam.id}/report-cards?sectionId=${p.sections.own}`)).body
        .cards
    expect((await cards()).map((x) => [x.student.rollNo, x.total, x.rank, x.rankOf, x.outdated])).toEqual([
      [1, 38, 1, 2, false],
      [2, 34, 2, 2, false],
    ])
    // Roll 2 moves to the other class after the results went out.
    const leaver = roster.own[1]!
    await p.h.db.pool.query(
      `UPDATE enrolments SET section_id = $2, roll_no = 9 WHERE student_id = $1 AND school_id = $3`,
      [leaver, p.sections.other, p.h.a.id],
    )
    try {
      // The published paper still shows the class it was sat by: both students, counted as such, for the exam cell
      // and for the list.
      const paper = await admin.get<PaperMarks>(`/api/v1/exam-papers/${e.paper('own', 'eng')}/marks`)
      expect(paper.body.students.map((x) => x.id)).toEqual([roster.own[0], leaver])
      expect(paper.body.paper).toMatchObject({ status: 'published', entered: 2, total: 2 })
      const listed = (await admin.get<ExamList>('/api/v1/exams')).body.exams.find((x) => x.id === e.exam.id)!
      expect(listed.papers.map((x) => [x.entered, x.total])).toEqual([
        [2, 2],
        [2, 2],
        [2, 2],
        [2, 2],
      ])
      // The class the cards were issued to is still the class they are compared with: nothing is "outdated".
      expect((await cards()).map((x) => [x.student.rollNo, x.rank, x.rankOf, x.outdated])).toEqual([
        [1, 1, 2, false],
        [2, 2, 2, false],
      ])
      // His English mark was wrong: it is corrected on the published paper although he has left the class…
      const corrected = await moderate(admin, e.paper('own', 'eng'), {
        reason: 'Answer sheet re-checked',
        rows: [{ ...mark(leaver, 23), expected: val(12) }],
      })
      expect(corrected.status, JSON.stringify(corrected.body)).toBe(200)
      // …which leaves both cards behind: his total, and his classmate's rank.
      expect((await cards()).map((x) => [x.student.rollNo, x.total, x.outdated])).toEqual([
        [1, 38, true],
        [2, 34, true],
      ])
      const reissued = await admin.post<ReissueResult>(
        `/api/v1/exams/${e.exam.id}/report-cards/reissue`,
        { studentIds: [roster.own[0], leaver], reason: 'Answer sheet re-checked' },
        key(),
      )
      expect(reissued.status, JSON.stringify(reissued.body)).toBe(200)
      expect(reissued.body.reissued).toBe(2)
      expect(
        (await cards()).map((x) => [x.student.rollNo, x.total, x.rank, x.rankOf, x.classSize, x.version, x.outdated]),
      ).toEqual([
        [1, 38, 2, 2, 2, 2, false],
        [2, 45, 1, 2, 2, 2, false],
      ])
      // The correction and the reissue carry the real time (the fixed clock's 10:00 on 2 October).
      const issued = await q<{ at: string }>(
        `SELECT to_char(max(issued_at) AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD HH24:MI') AS at FROM report_cards
          WHERE exam_id = $1 AND version = 2`,
        [e.exam.id],
      )
      expect(issued).toEqual([{ at: '2026-10-02 10:00' }])
    } finally {
      await p.h.db.pool.query(
        `UPDATE enrolments SET section_id = $2, roll_no = 2 WHERE student_id = $1 AND school_id = $3`,
        [leaver, p.sections.own, p.h.a.id],
      )
    }
  })

  it('a student who joins a class after its papers were approved blocks publishing rather than getting a blank card', async () => {
    const e = await approvedExam()
    const joiner = roster.other[1]!
    await p.h.db.pool.query(
      `UPDATE enrolments SET section_id = $2, roll_no = 3 WHERE student_id = $1 AND school_id = $3`,
      [joiner, p.sections.own, p.h.a.id],
    )
    try {
      const r = await publish(await p.as('admin'), e.exam.id)
      expect([r.status, r.body.error?.code]).toEqual([409, 'transition_blocked'])
      // Caught by the papers' own counts (each now has a blank); the per-card check behind it is a backstop.
      expect((r.body.error!.details as PublishBlocker[]).map((b) => [b.code, 'blanks' in b ? b.blanks : null])).toEqual(
        [
          ['paper_incomplete', 1],
          ['paper_incomplete', 1],
        ],
      )
      expect(await q('SELECT 1 FROM report_cards WHERE exam_id = $1', [e.exam.id])).toEqual([])
      expect(await examStatus(e.exam.id)).toBe('moderation')
    } finally {
      await p.h.db.pool.query(
        `UPDATE enrolments SET section_id = $2, roll_no = 2 WHERE student_id = $1 AND school_id = $3`,
        [joiner, p.sections.other, p.h.a.id],
      )
    }
  })
})

describe('the rank’s "of N" and the published date', () => {
  it('"of N" is the students ranked, and the card carries the class size beside it', async () => {
    const e = await newExam()
    // 1-A: roll 1 is absent from English, so one of the class of two is ranked.
    await submitPaper(e, 'own', 'mat', [20, 15])
    const eng = await (
      await p.as('otherTeacher')
    ).post(
      `/api/v1/exam-papers/${e.paper('own', 'eng')}/submit`,
      { rows: [mark(roster.own[0]!, null, true), mark(roster.own[1]!, 10)] },
      key(),
    )
    expect(eng.status).toBe(200)
    await submitPaper(e, 'other', 'mat', [20, 10])
    await submitPaper(e, 'other', 'eng', [10, 20])
    const admin = await p.as('admin')
    expect(
      (await admin.post(`/api/v1/exams/${e.exam.id}/approve-all`, { paperIds: e.exam.papers.map((x) => x.id) }, key()))
        .status,
    ).toBe(200)
    expect((await publish(admin, e.exam.id)).status).toBe(200)
    const cards = (
      await admin.get<SectionReportCards>(`/api/v1/exams/${e.exam.id}/report-cards?sectionId=${p.sections.own}`)
    ).body.cards
    expect(cards.map((x) => [x.rank, x.rankOf, x.classSize])).toEqual([
      [null, 1, 2],
      [1, 1, 2],
    ])
    // The family's copy has both numbers too.
    const mine = (await results(await p.asParent(), roster.own[0]!)).body.results.find((x) => x.exam.id === e.exam.id)!
    expect(mine.card).toMatchObject({ rank: null, rankOf: 1, classSize: 2 })
  })

  it('the demo school’s results are published on the real day, not its fixed demo day', async () => {
    const e = await approvedExam()
    // School A as the demo school: its "today" for seeded data is 10 September 2026; the clock says 2 October.
    await p.h.db.pool.query('UPDATE schools SET is_demo = true WHERE id = $1', [p.h.a.id])
    try {
      const r = await publish(await p.as('admin'), e.exam.id)
      expect(r.status, JSON.stringify(r.body)).toBe(200)
      expect(r.body.exam.publishedOn).toBe('2026-10-02')
      const [row] = await q<{ on: string; issued: string }>(
        `SELECT e.published_on::text AS on,
                (SELECT to_char(min(c.issued_at) AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD HH24:MI') FROM report_cards c
                  WHERE c.exam_id = e.id) AS issued
           FROM exams e WHERE e.id = $1`,
        [e.exam.id],
      )
      expect(row).toEqual({ on: '2026-10-02', issued: '2026-10-02 10:00' })
      const mine = (await results(await p.asParent(), roster.own[0]!)).body.results.find(
        (x) => x.exam.id === e.exam.id,
      )!
      expect([mine.exam.publishedOn, mine.card.exam.publishedOn, mine.card.issuedAt]).toEqual([
        '2026-10-02',
        '2026-10-02',
        '2026-10-02T10:00',
      ])
      const list = await (await p.as('admin')).get<ExamList>('/api/v1/exams')
      expect(list.body.exams.find((x) => x.id === e.exam.id)!.publishedOn).toBe('2026-10-02')
    } finally {
      await p.h.db.pool.query('UPDATE schools SET is_demo = false WHERE id = $1', [p.h.a.id])
    }
  })
})

describe('school isolation', () => {
  it('school B never moderates, approves, publishes or reads school A’s results', async () => {
    const e = await newExam()
    await submitPaper(e, 'own', 'mat', [20, 15])
    const b = await p.as('adminB')
    const paperId = e.paper('own', 'mat')
    const edit = { reason: 'Cross-school', rows: [{ ...mark(roster.own[0]!, 1), expected: val(20) }] }
    expect((await moderate(b, paperId, edit)).status).toBe(404)
    for (const action of ['approve', 'send-back', 'reopen'] as const) {
      expect((await act(b, paperId, action)).status, action).toBe(404)
    }
    expect((await b.post(`/api/v1/exams/${e.exam.id}/approve-all`, { paperIds: [paperId] }, key())).status).toBe(404)
    expect((await publish(b, e.exam.id)).status).toBe(404)
    expect((await b.get(`/api/v1/exams/${e.exam.id}/analysis`)).status).toBe(404)
    expect((await b.get(`/api/v1/exams/${e.exam.id}/report-cards?sectionId=${p.sections.own}`)).status).toBe(404)
    expect((await results(b, roster.own[0]!)).status).toBe(404)
    expect(
      (
        await b.request(
          'PUT',
          `/api/v1/exams/${e.exam.id}/report-card-notes/${roster.own[0]}`,
          { remark: 'Cross-school' },
          key(),
        )
      ).status,
    ).toBe(404)
    expect(
      (
        await b.post(
          `/api/v1/exams/${e.exam.id}/report-cards/reissue`,
          { studentIds: [roster.own[0]], reason: 'Cross-school' },
          key(),
        )
      ).status,
    ).toBe(404)
    expect((await paperRow(paperId)).status).toBe('submitted')
    expect(await q('SELECT 1 FROM mark_moderations WHERE paper_id = $1', [paperId])).toEqual([])
  })
})

describe('the widened CHECKs (migration 0026)', () => {
  it('keep every notification kind and message purpose the app knows, and take the new ones', async () => {
    const def = async (name: string) =>
      (
        await q<{ def: string }>(
          `SELECT pg_get_constraintdef(c.oid) AS def FROM pg_constraint c WHERE c.conname = $1 AND c.connamespace = $2::regnamespace`,
          [name, p.h.db.schema],
        )
      )[0]!.def
    const titleKeys = await def('notifications_title_key_check')
    for (const k of NOTIFICATION_KEYS) expect(titleKeys.includes(`'${k}'`), k).toBe(true)
    const purposes = await def('message_log_purpose_check')
    for (const purpose of MESSAGE_PURPOSES) expect(purposes.includes(`'${purpose}'`), purpose).toBe(true)
  })
})
