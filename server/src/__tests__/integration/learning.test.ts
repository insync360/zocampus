// Homework and syllabus (Prompt 24; PRD COM-8) end to end against Postgres: posting (her own class-subjects only, by
// the timetable's subject teachers), the parents' bell item and push through the gateway, "seen by N of M" from real
// reads (a family once), the parent's Done tick per child, attachments through signed links, plans and chapters
// (expected % for the school's day, the stale rule, the teacher's update moving the principal's figure, the office's
// edits, Recalculate expected, Nudge teacher), and school B never reaching school A's homework or plans.
//
// School A (people harness): sections 1-A (class teacher T-001, "teacher") and 2-A (T-002, "otherTeacher"), two
// students each, each with a father and a mother. Subject teachers: the teacher takes Maths in 1-A and 2-A; the other
// teacher takes English in both, so the teacher is 1-A's class teacher without teaching its English. The parent signs
// in with phoneA (the father of 1-A's first student) and is also made a guardian of 2-A's first student. The clock is
// fixed at Friday 2 October 2026, 10:00 IST (week from Monday 28 September). The job queue isn't started, so pushes go
// inline after the commit.
import { randomBytes } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type {
  ApiHomework,
  HomeworkList,
  HomeworkUploadTicket,
  NudgeResult,
  SyllabusPlanList,
  SyllabusPlanResult,
} from '@shared/learning'
import { uuidv7 } from '../../lib/uuid'
import type { Browser } from './auth-harness'
import { createPeopleHarness, type PeopleHarness } from './people-harness'

let p: PeopleHarness
let roster: { own: string[]; other: string[] }
let subjects: { mat: string; eng: string }
let parentUserId: string
let teacherUserId: string

const key = () => ({ headers: { 'idempotency-key': p.key() } })
const pool = () => p.h.db.pool

async function rows<T extends Record<string, unknown>>(text: string, values: unknown[]): Promise<T[]> {
  return (await pool().query<T>(text, values)).rows
}

async function addDevice(userId: string) {
  const [session] = await rows<{ id: string }>(
    'SELECT id FROM sessions WHERE user_id = $1 AND school_id = $2 ORDER BY created_at DESC LIMIT 1',
    [userId, p.h.a.id],
  )
  await pool().query(
    `INSERT INTO push_subscriptions (id, school_id, user_id, session_id, endpoint, p256dh, auth, created_at, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, now(), now())`,
    [
      uuidv7(),
      p.h.a.id,
      userId,
      session!.id,
      `https://fcm.googleapis.com/fcm/send/${randomBytes(24).toString('base64url')}`,
      randomBytes(65).toString('base64url'),
      randomBytes(16).toString('base64url'),
    ],
  )
}

async function post(b: Browser, body: Record<string, unknown>, expected = 201) {
  const r = await b.post<ApiHomework>(
    '/api/v1/homework',
    { title: 'Exercise 4.2', description: 'Questions 1 to 8.', dueDate: '2026-10-05', ...body },
    key(),
  )
  expect(r.status, JSON.stringify(r.body)).toBe(expected)
  return r.body
}

async function classList(b: Browser, sectionId: string, subjectId?: string) {
  const q = `sectionId=${sectionId}${subjectId ? `&subjectId=${subjectId}` : ''}`
  const r = await b.get<HomeworkList>(`/api/v1/homework?${q}`)
  expect(r.status, JSON.stringify(r.body)).toBe(200)
  return r.body.homework
}

async function childList(b: Browser, studentId: string) {
  const r = await b.get<HomeworkList>(`/api/v1/homework/child/${studentId}`)
  expect(r.status, JSON.stringify(r.body)).toBe(200)
  return r.body.homework
}

const seenOf = async (homeworkId: string, sectionId: string) =>
  (await classList(await p.as('teacher'), sectionId)).find((h) => h.id === homeworkId)!

async function plans(b: Browser) {
  const r = await b.get<SyllabusPlanList>('/api/v1/syllabus/plans')
  expect(r.status, JSON.stringify(r.body)).toBe(200)
  return r.body
}

beforeAll(async () => {
  p = await createPeopleHarness()
  const rosterOf = async (sectionId: string) =>
    (
      await rows<{ id: string }>(
        `SELECT student_id AS id FROM enrolments WHERE section_id = $1 AND status = 'active' ORDER BY roll_no`,
        [sectionId],
      )
    ).map((r) => r.id)
  roster = { own: await rosterOf(p.sections.own), other: await rosterOf(p.sections.other) }
  const subjectRows = await rows<{ id: string; code: string }>('SELECT id, code FROM subjects WHERE school_id = $1', [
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
    await pool().query(
      'INSERT INTO subject_teachers (school_id, section_id, subject_id, teacher_id) VALUES ($1, $2, $3, $4)',
      [p.h.a.id, section, subject, teacher],
    )
  }
  // The parent (phoneA) is also a guardian of 2-A's first student: two children in two classes.
  const [g] = await rows<{ id: string }>('SELECT id FROM guardians WHERE school_id = $1 AND phone = $2', [
    p.h.a.id,
    p.h.phoneA,
  ])
  await pool().query(
    `INSERT INTO student_guardians (school_id, student_id, guardian_id, relation) VALUES ($1, $2, $3, 'father')`,
    [p.h.a.id, roster.other[0], g!.id],
  )
  await p.asParent()
  parentUserId = (await rows<{ id: string }>('SELECT id FROM users WHERE phone = $1', [p.h.phoneA]))[0]!.id
  await addDevice(parentUserId)
  await p.as('teacher')
  teacherUserId = (
    await rows<{ id: string }>('SELECT user_id AS id FROM staff WHERE id = $1', [p.staffIds.teacher])
  )[0]!.id
  await addDevice(teacherUserId)
}, 120_000)

afterAll(async () => {
  await p?.close()
}, 30_000)

describe('posting homework', () => {
  it('a teacher posts for her class-subject; the class’s parents get a bell item and a push; audited', async () => {
    const before = (
      await rows<{ n: number }>(`SELECT count(*)::int AS n FROM message_log WHERE purpose = 'homework'`, [])
    )[0]!.n
    const hw = await post(await p.as('teacher'), { sectionId: p.sections.own, subjectId: subjects.mat })
    expect(hw).toMatchObject({
      sectionId: p.sections.own,
      subjectId: subjects.mat,
      teacherId: p.staffIds.teacher,
      title: 'Exercise 4.2',
      dueDate: '2026-10-05',
      postedAt: '2026-10-02T10:00',
      seen: 0,
      total: 2,
      doneStudentIds: [],
      attachment: null,
    })
    const [bell] = await rows<{
      title_key: string
      title_vars: Record<string, string>
      link: string
      pushed_at: Date | null
    }>('SELECT title_key, title_vars, link, pushed_at FROM notifications WHERE user_id = $1 AND dedupe_key = $2', [
      parentUserId,
      `homework:${hw.id}`,
    ])
    expect(bell).toMatchObject({
      title_key: 'notice.homework',
      title_vars: { title: 'Exercise 4.2', subject: 'Mathematics' },
      link: `/parent/learning?tab=homework&child=${roster.own[0]}&hw=${hw.id}`,
    })
    // Pushed through the one gateway (message_log, purpose homework) to the parent's device.
    expect(bell!.pushed_at).not.toBeNull()
    const after = (
      await rows<{ n: number }>(`SELECT count(*)::int AS n FROM message_log WHERE purpose = 'homework'`, [])
    )[0]!.n
    expect(after).toBe(before + 1)
    const [entry] = await rows<{ action: string; after: Record<string, unknown> }>(
      `SELECT action, after FROM audit_log WHERE school_id = $1 AND entity_id = $2`,
      [p.h.a.id, hw.id],
    )
    expect(entry).toMatchObject({ action: 'homework.post', after: { title: 'Exercise 4.2', notified: 1 } })
  })

  it('appears first for the class’s parents, newest first', async () => {
    const older = await post(await p.as('teacher'), {
      sectionId: p.sections.own,
      subjectId: subjects.mat,
      title: 'Older',
    })
    p.h.runtime.clock.advance(60_000)
    const newer = await post(await p.as('otherTeacher'), {
      sectionId: p.sections.own,
      subjectId: subjects.eng,
      title: 'Newer',
    })
    const list = await childList(await p.asParent(), roster.own[0]!)
    expect(list[0]!.id).toBe(newer.id)
    expect(list.findIndex((h) => h.id === older.id)).toBeGreaterThan(0)
    expect(list.every((h) => h.done === false && h.seen === undefined)).toBe(true)
  })

  it('only for her own class-subjects: not 1-A English (she is its class teacher, not its English teacher)', async () => {
    const teacher = await p.as('teacher')
    await post(teacher, { sectionId: p.sections.other, subjectId: subjects.mat }) // she teaches 2-A Maths
    await post(teacher, { sectionId: p.sections.own, subjectId: subjects.eng }, 403)
    await post(teacher, { sectionId: p.sections.other, subjectId: subjects.eng }, 403)
    await post(await p.as('otherTeacher'), { sectionId: p.sections.own, subjectId: subjects.mat }, 403)
    // Not the office, the principal or a parent: homework is the subject teacher's.
    await post(await p.as('admin'), { sectionId: p.sections.own, subjectId: subjects.mat }, 403)
    await post(await p.as('principal'), { sectionId: p.sections.own, subjectId: subjects.mat }, 403)
    await post(await p.asParent(), { sectionId: p.sections.own, subjectId: subjects.mat }, 403)
  })

  it('refuses a past due date and replays a repeated request without posting twice', async () => {
    const teacher = await p.as('teacher')
    await post(teacher, { sectionId: p.sections.own, subjectId: subjects.mat, dueDate: '2026-10-01' }, 400)
    const body = { sectionId: p.sections.own, subjectId: subjects.mat, title: 'Once', dueDate: '2026-10-06' }
    const headers = key()
    const first = await teacher.post<ApiHomework>('/api/v1/homework', body, headers)
    const again = await teacher.post<ApiHomework>('/api/v1/homework', body, headers)
    expect(first.status).toBe(201)
    expect(again.status).toBe(201)
    expect(again.headers.get('idempotent-replayed')).toBe('true')
    expect(again.body.id).toBe(first.body.id)
    const [{ n }] = (await rows<{ n: number }>(`SELECT count(*)::int AS n FROM homework WHERE title = 'Once'`, [])) as [
      { n: number },
    ]
    expect(n).toBe(1)
  })

  it('a teacher reads the classes she teaches or is class teacher of; a parent only her children’s', async () => {
    expect((await (await p.as('teacher')).get(`/api/v1/homework?sectionId=${p.sections.other}`)).status).toBe(200)
    expect((await (await p.as('otherTeacher')).get(`/api/v1/homework?sectionId=${p.sections.own}`)).status).toBe(200)
    expect((await (await p.asParent()).get(`/api/v1/homework?sectionId=${p.sections.own}`)).status).toBe(403)
    // A child that isn't hers: the same 403 whether or not it exists.
    expect((await (await p.asParent()).get(`/api/v1/homework/child/${roster.own[1]}`)).status).toBe(403)
    expect((await (await p.asParent()).get(`/api/v1/homework/child/${uuidv7()}`)).status).toBe(403)
    expect((await (await p.as('teacher')).get(`/api/v1/homework/child/${roster.own[0]}`)).status).toBe(403)
  })
})

describe('"seen by N of M" from real reads', () => {
  it('rises when a parent opens it, counts a family once, and never counts twice', async () => {
    const hw = await post(await p.as('teacher'), { sectionId: p.sections.own, subjectId: subjects.mat, title: 'Seen' })
    expect(await seenOf(hw.id, p.sections.own)).toMatchObject({ seen: 0, total: 2 })
    const parent = await p.asParent()
    const open = () => parent.post(`/api/v1/homework/${hw.id}/seen`, { studentId: roster.own[0] }, key())
    expect((await open()).status).toBe(200)
    expect(await seenOf(hw.id, p.sections.own)).toMatchObject({ seen: 1, total: 2 })
    // Opening it again, and the mother of the same child opening it, leave the family at one.
    expect((await open()).status).toBe(200)
    const [mother] = await rows<{ id: string }>(
      `SELECT g.id FROM guardians g JOIN student_guardians sg ON sg.guardian_id = g.id
        WHERE sg.student_id = $1 AND g.phone <> $2 LIMIT 1`,
      [roster.own[0], p.h.phoneA],
    )
    await pool().query(
      `INSERT INTO homework_reads (school_id, homework_id, student_id, guardian_id, read_at) VALUES ($1, $2, $3, $4, now())`,
      [p.h.a.id, hw.id, roster.own[0], mother!.id],
    )
    expect(await seenOf(hw.id, p.sections.own)).toMatchObject({ seen: 1, total: 2 })
    // The other family opening it makes two of two.
    const [otherParent] = await rows<{ id: string }>(
      'SELECT guardian_id AS id FROM student_guardians WHERE student_id = $1 LIMIT 1',
      [roster.own[1]],
    )
    await pool().query(
      `INSERT INTO homework_reads (school_id, homework_id, student_id, guardian_id, read_at) VALUES ($1, $2, $3, $4, now())`,
      [p.h.a.id, hw.id, roster.own[1], otherParent!.id],
    )
    expect(await seenOf(hw.id, p.sections.own)).toMatchObject({ seen: 2, total: 2 })
  })

  it('only for the child’s own class: another class’s homework is a 404, another family’s child a 403', async () => {
    const hw = await post(await p.as('teacher'), { sectionId: p.sections.other, subjectId: subjects.mat, title: '2-A' })
    const parent = await p.asParent()
    expect((await parent.post(`/api/v1/homework/${hw.id}/seen`, { studentId: roster.own[0] }, key())).status).toBe(404)
    expect((await parent.post(`/api/v1/homework/${hw.id}/seen`, { studentId: roster.other[0] }, key())).status).toBe(
      200,
    )
    expect((await parent.post(`/api/v1/homework/${hw.id}/seen`, { studentId: roster.other[1] }, key())).status).toBe(
      403,
    )
    expect((await parent.post(`/api/v1/homework/${uuidv7()}/seen`, { studentId: roster.own[0] }, key())).status).toBe(
      404,
    )
    // Staff don't mark homework seen.
    const teacher = await p.as('teacher')
    expect((await teacher.post(`/api/v1/homework/${hw.id}/seen`, { studentId: roster.other[0] }, key())).status).toBe(
      403,
    )
  })
})

describe('the parent’s Done tick', () => {
  it('is per child: ticking, the class’s figure, unticking; audited', async () => {
    const hw = await post(await p.as('teacher'), { sectionId: p.sections.own, subjectId: subjects.mat, title: 'Tick' })
    const parent = await p.asParent()
    const tick = (done: boolean, studentId = roster.own[0]) =>
      parent.request('PUT', `/api/v1/homework/${hw.id}/done`, { studentId, done }, key())
    const r = await tick(true)
    expect(r.status, JSON.stringify(r.body)).toBe(200)
    expect(r.body).toEqual({ homeworkId: hw.id, studentId: roster.own[0], done: true })
    expect((await childList(parent, roster.own[0]!)).find((h) => h.id === hw.id)!.done).toBe(true)
    expect((await seenOf(hw.id, p.sections.own)).doneStudentIds).toEqual([roster.own[0]])
    // Ticking again changes nothing; the sibling in 2-A is a different child (and this isn't their homework).
    expect((await tick(true)).status).toBe(200)
    expect((await tick(true, roster.other[0])).status).toBe(404)
    expect((await tick(true, roster.own[1])).status).toBe(403)
    expect((await tick(false)).status).toBe(200)
    expect((await childList(parent, roster.own[0]!)).find((h) => h.id === hw.id)!.done).toBe(false)
    const audited = await rows<{ action: string }>(
      `SELECT action FROM audit_log WHERE school_id = $1 AND entity_id = $2 ORDER BY occurred_at, id`,
      [p.h.a.id, hw.id],
    )
    expect(audited.map((a) => a.action)).toEqual(['homework.post', 'homework.done', 'homework.undone'])
  })
})

describe('attachments', () => {
  it('uploads through a signed link; the class’s parents and staff download it, others get a 404', async () => {
    const teacher = await p.as('teacher')
    const pdf = Buffer.from('%PDF-1.4 homework worksheet')
    const ticket = await teacher.post<HomeworkUploadTicket>(
      '/api/v1/homework/attachments',
      { fileName: 'Exercise-4.2.pdf', contentType: 'application/pdf', sizeBytes: pdf.length },
      key(),
    )
    expect(ticket.status, JSON.stringify(ticket.body)).toBe(201)
    const put = await p.h.app.request(ticket.body.url, {
      method: 'PUT',
      headers: ticket.body.headers,
      body: new Uint8Array(pdf),
    })
    expect(put.status).toBe(200)
    const attachment = {
      uploadId: ticket.body.uploadId,
      fileName: 'Exercise-4.2.pdf',
      contentType: 'application/pdf',
      sizeBytes: pdf.length,
    }
    await post(
      teacher,
      { sectionId: p.sections.own, subjectId: subjects.mat, attachment: { ...attachment, sizeBytes: 3 } },
      400,
    )
    const hw = await post(teacher, {
      sectionId: p.sections.own,
      subjectId: subjects.mat,
      title: 'With a file',
      attachment,
    })
    expect(hw.attachment).toMatchObject({ fileName: 'Exercise-4.2.pdf', hasFile: true })
    const link = await (await p.asParent()).get<{ url: string }>(`/api/v1/homework/${hw.id}/attachment`)
    expect(link.status, JSON.stringify(link.body)).toBe(200)
    expect(link.body.url).toContain('/api/dev/files/')
    expect((await (await p.as('admin')).get(`/api/v1/homework/${hw.id}/attachment`)).status).toBe(200)
    expect((await (await p.as('adminB')).get(`/api/v1/homework/${hw.id}/attachment`)).status).toBe(404)
    // A parent whose children aren't in 1-A... the parent here has a 1-A child; a 2-A-only homework isn't readable
    // through a 1-A child either way: covered by the read checks. A teacher outside the class gets 403.
    const other = await post(teacher, {
      sectionId: p.sections.other,
      subjectId: subjects.mat,
      title: '2-A file',
      attachment,
    })
    expect((await (await p.as('otherTeacher')).get(`/api/v1/homework/${other.id}/attachment`)).status).toBe(200)
  })
})

describe('syllabus plans', () => {
  let planId: string
  const chapters = [
    { title: 'Real Numbers', targetStart: '2026-09-01', targetEnd: '2026-09-30' },
    { title: 'Polynomials', targetStart: '2026-10-01', targetEnd: '2026-10-11' },
    { title: 'Triangles', targetStart: '2026-11-01', targetEnd: '2026-11-30' },
  ]

  it('the office creates a plan (counted as updated today); a duplicate class-subject is refused', async () => {
    const admin = await p.as('admin')
    const body = { sectionId: p.sections.own, subjectId: subjects.mat, teacherId: p.staffIds.teacher, chapters }
    const r = await admin.post<SyllabusPlanResult>('/api/v1/syllabus/plans', body, key())
    expect(r.status, JSON.stringify(r.body)).toBe(201)
    planId = r.body.plan.id
    expect(r.body).toMatchObject({
      today: '2026-10-02',
      weekStart: '2026-09-28',
      plan: {
        lastUpdated: '2026-10-02',
        stale: false,
        tracked: false,
        expectedPct: 37,
        actualPct: 0,
        gap: 37,
        behind: true,
      },
    })
    expect(r.body.plan.chapters.map((c) => [c.position, c.title, c.status])).toEqual([
      [1, 'Real Numbers', 'not_started'],
      [2, 'Polynomials', 'not_started'],
      [3, 'Triangles', 'not_started'],
    ])
    expect((await admin.post('/api/v1/syllabus/plans', body, key())).status).toBe(409)
    // Only the office plans syllabi.
    expect(
      (await (await p.as('principal')).post('/api/v1/syllabus/plans', { ...body, subjectId: subjects.eng }, key()))
        .status,
    ).toBe(403)
    expect(
      (await (await p.as('teacher')).post('/api/v1/syllabus/plans', { ...body, subjectId: subjects.eng }, key()))
        .status,
    ).toBe(403)
    const bad = await admin.post(
      '/api/v1/syllabus/plans',
      {
        ...body,
        subjectId: subjects.eng,
        chapters: [{ title: 'x', targetStart: '2026-10-05', targetEnd: '2026-10-01' }],
      },
      key(),
    )
    expect(bad.status).toBe(400)
  })

  it('a teacher’s update moves her last update and the principal’s gap figure, which the dashboard reads too', async () => {
    const principalBefore = (await plans(await p.as('principal'))).plans.find((x) => x.id === planId)!
    const teacher = await p.as('teacher')
    const ch = principalBefore.chapters
    // Make it stale first: last updated the Sunday before this week.
    await pool().query(`UPDATE syllabus_plans SET last_updated_on = '2026-09-27' WHERE id = $1`, [planId])
    expect((await plans(await p.as('principal'))).plans.find((x) => x.id === planId)!.stale).toBe(true)
    const r = await teacher.post<SyllabusPlanResult>(
      `/api/v1/syllabus/plans/${planId}/chapters/${ch[0]!.id}/progress`,
      { progressPct: 100, note: 'Finished with a recap test.' },
      key(),
    )
    expect(r.status, JSON.stringify(r.body)).toBe(200)
    expect(r.body.plan).toMatchObject({
      lastUpdated: '2026-10-02',
      stale: false,
      actualPct: 33,
      expectedPct: 37,
      gap: 4,
    })
    expect(r.body.plan.chapters[0]).toMatchObject({
      progressPct: 100,
      status: 'completed',
      actualEnd: '2026-10-02',
      note: 'Finished with a recap test.',
    })
    const principalAfter = (await plans(await p.as('principal'))).plans.find((x) => x.id === planId)!
    expect(principalBefore.gap).toBe(37)
    expect(principalAfter.gap).toBe(4)
    // The office's list (the dashboard's syllabus widget and alerts) shows the same figures.
    const adminView = (await plans(await p.as('admin'))).plans.find((x) => x.id === planId)!
    expect(adminView).toEqual(principalAfter)
    const [entry] = await rows<{ action: string; before: Record<string, unknown>; after: Record<string, unknown> }>(
      `SELECT action, before, after FROM audit_log WHERE school_id = $1 AND entity_id = $2`,
      [p.h.a.id, ch[0]!.id],
    )
    expect(entry).toMatchObject({
      action: 'syllabus_chapter.progress',
      before: { progressPct: 0, lastUpdated: '2026-09-27' },
      after: { progressPct: 100, lastUpdated: '2026-10-02' },
    })
  })

  it('progress only for her own class-subjects: not a class she is class teacher of without teaching it', async () => {
    const admin = await p.as('admin')
    const eng = await admin.post<SyllabusPlanResult>(
      '/api/v1/syllabus/plans',
      { sectionId: p.sections.own, subjectId: subjects.eng, teacherId: p.staffIds.otherTeacher, chapters },
      key(),
    )
    expect(eng.status).toBe(201)
    const chapterId = eng.body.plan.chapters[0]!.id
    const update = (b: Browser) =>
      b.post(`/api/v1/syllabus/plans/${eng.body.plan.id}/chapters/${chapterId}/progress`, { progressPct: 20 }, key())
    expect((await update(await p.as('teacher'))).status).toBe(403)
    expect((await update(await p.as('otherTeacher'))).status).toBe(200)
    expect((await update(await p.as('admin'))).status).toBe(403)
    // She may read it (it is her class's), just not update it.
    expect((await (await p.as('teacher')).get(`/api/v1/syllabus/plans/${eng.body.plan.id}`)).status).toBe(200)
    // A teacher's list: her plan, and the class-subjects she teaches; never another class's.
    const mine = (await plans(await p.as('teacher'))).plans.map((x) => x.id)
    expect(mine).toContain(planId)
    expect(mine).not.toContain(eng.body.plan.id)
    expect((await plans(await p.asParent())).plans).toEqual([])
    expect(
      (
        await (
          await p.as('otherTeacher')
        ).post(`/api/v1/syllabus/plans/${uuidv7()}/chapters/${chapterId}/progress`, { progressPct: 5 }, key())
      ).status,
    ).toBe(403)
  })

  it('the office’s inline edits keep the teacher’s last update; dates and completion are checked', async () => {
    const admin = await p.as('admin')
    const plan = (await plans(admin)).plans.find((x) => x.id === planId)!
    await pool().query(`UPDATE syllabus_plans SET last_updated_on = '2026-09-27' WHERE id = $1`, [planId])
    const edit = (chapterId: string, body: Record<string, unknown>) =>
      admin.request<SyllabusPlanResult>('PATCH', `/api/v1/syllabus/plans/${planId}/chapters/${chapterId}`, body, key())
    const second = plan.chapters[1]!.id
    expect((await edit(second, { targetEnd: '2026-09-01' })).status).toBe(400)
    expect((await edit(second, { actualEnd: '2026-10-01' })).status).toBe(400) // not at 100% yet
    const done = await edit(second, { progressPct: 100 })
    expect(done.status, JSON.stringify(done.body)).toBe(200)
    expect(done.body.plan.chapters[1]).toMatchObject({ progressPct: 100, actualEnd: '2026-10-02' })
    expect((await edit(second, { actualEnd: '2026-10-03' })).status).toBe(400) // later than today
    expect((await edit(second, { actualEnd: '2026-09-30' })).body.plan.chapters[1]!.actualEnd).toBe('2026-09-30')
    const moved = await edit(plan.chapters[2]!.id, { targetStart: '2026-12-10' })
    expect(moved.body.plan.chapters[2]).toMatchObject({ targetStart: '2026-12-10', targetEnd: '2026-12-10' })
    expect(moved.body.plan).toMatchObject({ lastUpdated: '2026-09-27', stale: true })
    expect(
      (
        await (
          await p.as('teacher')
        ).request('PATCH', `/api/v1/syllabus/plans/${planId}/chapters/${second}`, { progressPct: 50 }, key())
      ).status,
    ).toBe(403)
  })

  it('Recalculate expected spreads the unfinished chapters from today; refused when everything is done', async () => {
    const admin = await p.as('admin')
    const third = (await plans(admin)).plans.find((x) => x.id === planId)!.chapters[2]!.id
    // A chapter that hasn't started stays where it is; one that is under way (and late) is spread from today.
    const untouched = await admin.post<SyllabusPlanResult>(`/api/v1/syllabus/plans/${planId}/recalculate`, {}, key())
    expect(untouched.body.plan.chapters[2]).toMatchObject({ targetStart: '2026-12-10', targetEnd: '2026-12-10' })
    await admin.request(
      'PATCH',
      `/api/v1/syllabus/plans/${planId}/chapters/${third}`,
      { targetStart: '2026-09-20' },
      key(),
    )
    const before = (await plans(admin)).plans.find((x) => x.id === planId)!
    const r = await admin.post<SyllabusPlanResult>(`/api/v1/syllabus/plans/${planId}/recalculate`, {}, key())
    expect(r.status, JSON.stringify(r.body)).toBe(200)
    const open = r.body.plan.chapters.filter((c) => c.progressPct < 100)
    expect(open.every((c) => c.targetStart >= '2026-10-02')).toBe(true)
    expect(open[open.length - 1]!.targetEnd).toBe('2026-12-10')
    expect(r.body.plan.chapters.filter((c) => c.progressPct === 100).map((c) => c.targetEnd)).toEqual(
      before.chapters.filter((c) => c.progressPct === 100).map((c) => c.targetEnd),
    )
    const [entry] = await rows<{ after: Record<string, unknown> }>(
      `SELECT after FROM audit_log WHERE school_id = $1 AND entity_id = $2 AND action = 'syllabus_plan.recalculate'
        ORDER BY occurred_at DESC, id DESC LIMIT 1`,
      [p.h.a.id, planId],
    )
    expect(entry!.after).toMatchObject({ chaptersMoved: 1 })
    const last = r.body.plan.chapters[2]!.id
    await admin.request('PATCH', `/api/v1/syllabus/plans/${planId}/chapters/${last}`, { progressPct: 100 }, key())
    expect((await admin.post(`/api/v1/syllabus/plans/${planId}/recalculate`, {}, key())).status).toBe(409)
  })

  it('Nudge teacher: a bell item and a push to her, once a day per plan; the office and the principal only', async () => {
    const before = (
      await rows<{ n: number }>(`SELECT count(*)::int AS n FROM message_log WHERE purpose = 'syllabus_nudge'`, [])
    )[0]!.n
    const nudge = (b: Browser) => b.post<NudgeResult>(`/api/v1/syllabus/plans/${planId}/nudge`, {}, key())
    const first = await nudge(await p.as('principal'))
    expect(first.status, JSON.stringify(first.body)).toBe(200)
    expect(first.body).toEqual({ planId, notified: true })
    const [bell] = await rows<{
      title_key: string
      title_vars: Record<string, string>
      link: string
      pushed_at: Date | null
    }>(
      `SELECT title_key, title_vars, link, pushed_at FROM notifications WHERE user_id = $1 AND title_key = 'notice.syllabusNudge'`,
      [teacherUserId],
    )
    expect(bell).toMatchObject({ title_vars: { class: '1-A Mathematics' } })
    expect(bell!.link).toBe(`/staff/class?section=${p.sections.own}&subject=${subjects.mat}&tab=syllabus`)
    expect(bell!.pushed_at).not.toBeNull()
    const after = (
      await rows<{ n: number }>(`SELECT count(*)::int AS n FROM message_log WHERE purpose = 'syllabus_nudge'`, [])
    )[0]!.n
    expect(after).toBe(before + 1)
    expect((await nudge(await p.as('admin'))).body).toEqual({ planId, notified: false, reason: 'already_today' })
    expect((await nudge(await p.as('teacher'))).status).toBe(403)
    expect((await nudge(await p.asParent())).status).toBe(403)
    const audited = await rows<{ action: string }>(
      `SELECT action FROM audit_log WHERE school_id = $1 AND entity_id = $2 AND action = 'syllabus_plan.nudge'`,
      [p.h.a.id, planId],
    )
    expect(audited).toHaveLength(2)
  })
})

describe('review follow-ups', () => {
  it('pages the lists newest first with a cursor, and every page together is the whole list', async () => {
    const teacher = await p.as('teacher')
    const whole = await classList(teacher, p.sections.own)
    expect(whole.length).toBeGreaterThan(3)
    const seen: string[] = []
    let cursor: string | null = null
    do {
      const q: string = `sectionId=${p.sections.own}&limit=2${cursor ? `&cursor=${cursor}` : ''}`
      const r = await teacher.get<HomeworkList>(`/api/v1/homework?${q}`)
      expect(r.status, JSON.stringify(r.body)).toBe(200)
      expect(r.body.homework.length).toBeLessThanOrEqual(2)
      seen.push(...r.body.homework.map((h) => h.id))
      cursor = r.body.nextCursor
    } while (cursor)
    expect(seen).toEqual(whole.map((h) => h.id))
    const child = await (await p.asParent()).get<HomeworkList>(`/api/v1/homework/child/${roster.own[0]}?limit=1`)
    expect(child.body.homework).toHaveLength(1)
    expect(child.body.nextCursor).toEqual(expect.any(String))
    expect((await teacher.get(`/api/v1/homework?sectionId=${p.sections.own}&cursor=nonsense`)).status).toBe(400)
  })

  it('progress follows the timetable: a plan’s named teacher who no longer teaches it can read but not update it', async () => {
    const admin = await p.as('admin')
    // 2-A English is the other teacher's by the timetable; the plan names the teacher.
    const r = await admin.post<SyllabusPlanResult>(
      '/api/v1/syllabus/plans',
      {
        sectionId: p.sections.other,
        subjectId: subjects.eng,
        teacherId: p.staffIds.teacher,
        chapters: [{ title: 'Prose', targetStart: '2026-09-01', targetEnd: '2026-12-31' }],
      },
      key(),
    )
    expect(r.status, JSON.stringify(r.body)).toBe(201)
    const teacher = await p.as('teacher')
    expect((await teacher.get(`/api/v1/syllabus/plans/${r.body.plan.id}`)).status).toBe(200)
    const update = await teacher.post(
      `/api/v1/syllabus/plans/${r.body.plan.id}/chapters/${r.body.plan.chapters[0]!.id}/progress`,
      { progressPct: 10 },
      key(),
    )
    expect(update.status).toBe(403)
  })

  it('Recalculate refuses a plan whose last target date has passed', async () => {
    const admin = await p.as('admin')
    const r = await admin.post<SyllabusPlanResult>(
      '/api/v1/syllabus/plans',
      {
        sectionId: p.sections.other,
        subjectId: subjects.mat,
        teacherId: p.staffIds.teacher,
        chapters: [{ title: 'Old', targetStart: '2026-08-01', targetEnd: '2026-09-15' }],
      },
      key(),
    )
    expect(r.status).toBe(201)
    expect((await admin.post(`/api/v1/syllabus/plans/${r.body.plan.id}/recalculate`, {}, key())).status).toBe(409)
  })
})

describe('school isolation', () => {
  it('school B never reads or writes school A’s homework or plans', async () => {
    const b = await p.as('adminB')
    const hw = (await childList(await p.asParent(), roster.own[0]!))[0]!
    expect((await b.get<HomeworkList>(`/api/v1/homework?sectionId=${p.sections.own}`)).body.homework).toEqual([])
    // Another school's child is no child of this school: 404 (Prompt 36), not an empty list.
    expect((await b.get<HomeworkList>(`/api/v1/homework/child/${roster.own[0]}`)).status).toBe(404)
    expect((await b.get(`/api/v1/homework/${hw.id}/attachment`)).status).toBe(404)
    const list = await plans(b)
    expect(list.plans).toEqual([])
    const [plan] = await rows<{ id: string; chapter: string }>(
      `SELECT p.id, c.id AS chapter FROM syllabus_plans p JOIN syllabus_chapters c ON c.plan_id = p.id
        WHERE p.school_id = $1 LIMIT 1`,
      [p.h.a.id],
    )
    expect((await b.get(`/api/v1/syllabus/plans/${plan!.id}`)).status).toBe(404)
    expect((await b.post(`/api/v1/syllabus/plans/${plan!.id}/recalculate`, {}, key())).status).toBe(404)
    expect((await b.post(`/api/v1/syllabus/plans/${plan!.id}/nudge`, {}, key())).status).toBe(404)
    expect(
      (
        await b.request(
          'PATCH',
          `/api/v1/syllabus/plans/${plan!.id}/chapters/${plan!.chapter}`,
          { progressPct: 10 },
          key(),
        )
      ).status,
    ).toBe(404)
    // A plan in school B for school A's section can't be made (the section isn't B's).
    const cross = await b.post(
      '/api/v1/syllabus/plans',
      {
        sectionId: p.sections.own,
        subjectId: subjects.mat,
        teacherId: p.staffIds.teacher,
        chapters: [{ title: 'x', targetStart: '2026-10-02', targetEnd: '2026-10-03' }],
      },
      key(),
    )
    expect(cross.status).toBe(400)
  })
})
