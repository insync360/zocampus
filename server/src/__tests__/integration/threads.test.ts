// Messages, parent queries and PTM booking (Prompt 23; PRD COM-6, COM-7) end to end against Postgres: messaging hours
// on the server, who may message whom, each side's unread count, the bell item and push to the other side (never the
// message itself, in the push, the audit log or the logs), query numbering under concurrency, the 24 h / 48 h pills,
// replies as the school, PTM creation, invites through the gateway, one booking per child per PTM, two parents booking
// the same slot at once (one 201, one 409), and school B never reaching school A's threads, queries or PTMs.
//
// School A (people harness): sections 1-A (class teacher T-001, "teacher") and 2-A (T-002, "otherTeacher"), two
// students each, each with a father and a mother. The parent signs in with phoneA; a second parent (another family in
// the same section) signs in for the concurrent booking. The job queue is not started, so a message's push goes inline
// after the commit (routes/threads.ts pushIfInline). The clock is the harness's fixed clock: Friday 2 October 2026,
// 10:00 IST (a school day, inside messaging hours).
import { randomBytes } from 'node:crypto'
import { sql } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { ApiFamilyPtm, ApiParentQuery, ApiPtm, ApiThread, PtmInvitesResult, ThreadsPage } from '@shared/threads'
import type { InboxPage } from '@shared/circulars'
import { withSchool } from '../../db/school-scope'
import { uuidv7 } from '../../lib/uuid'
import { bookSlot } from '../../threads/ptm'
import { takeQueryNumber } from '../../threads/queries'
import { Browser, lastCode } from './auth-harness'
import { createPeopleHarness, type PeopleHarness } from './people-harness'

let p: PeopleHarness
let child: string // phoneA's child
let childSection: string
let classTeacher: string // the child's class teacher (staff id)
let otherTeacher: string // a teacher who doesn't teach the child
let otherFamilyChild: string // another family's child in the same section
let secondParentPhone: string
let parentUserId: string
let teacherUserId: string
let parentName: string

const key = () => ({ headers: { 'idempotency-key': p.key() } })
const pool = () => p.h.db.pool
const clock = () => p.h.runtime.clock
const TEST_NOW = '2026-10-02T04:30:00.000Z' // 10:00 IST, Friday
const ist = (local: string) => new Date(`${local}:00+05:30`)

async function one<T extends Record<string, unknown>>(text: string, values: unknown[]): Promise<T> {
  const { rows } = await pool().query<T>(text, values)
  return rows[0]!
}

/** A parent at school A signed in with a code (another phone than the harness's own parent). */
async function signInParent(phone: string): Promise<Browser> {
  const b = new Browser(p.h.app, p.h.a.subdomain)
  await b.open()
  expect((await b.post('/api/v1/auth/otp/request', { phone })).status).toBe(202)
  const r = await b.post('/api/v1/auth/otp/verify', { phone, code: lastCode(p.h, phone) })
  expect(r.status, JSON.stringify(r.body)).toBe(200)
  return b
}

/** A device for a person, in their newest session (pushes go to the log transport). */
async function subscribe(userId: string) {
  const session = await one<{ id: string }>(
    `SELECT id FROM sessions WHERE user_id = $1 AND school_id = $2 ORDER BY created_at DESC LIMIT 1`,
    [userId, p.h.a.id],
  )
  await pool().query(
    `INSERT INTO push_subscriptions (id, school_id, user_id, session_id, endpoint, p256dh, auth, created_at, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, now(), now())`,
    [
      uuidv7(),
      p.h.a.id,
      userId,
      session.id,
      `https://fcm.googleapis.com/fcm/send/${randomBytes(24).toString('base64url')}`,
      randomBytes(65).toString('base64url'),
      randomBytes(16).toString('base64url'),
    ],
  )
}

const patch = <T = Record<string, unknown>>(
  b: Browser,
  path: string,
  body: unknown,
  options?: Parameters<Browser['request']>[3],
) => b.request<T>('PATCH', path, body, options)

/** The second family's parent, signed in once (codes are rate limited per phone). */
let secondBrowser: Browser | undefined
async function secondParent(): Promise<Browser> {
  secondBrowser ??= await signInParent(secondParentPhone)
  return secondBrowser
}

async function threads(b: Browser) {
  const r = await b.get<ThreadsPage>('/api/v1/threads')
  expect(r.status, JSON.stringify(r.body)).toBe(200)
  return r.body
}

beforeAll(async () => {
  p = await createPeopleHarness()
  const mine = await one<{ student_id: string; section_id: string; name: string }>(
    `SELECT sg.student_id, e.section_id, g.name FROM guardians g
       JOIN student_guardians sg ON sg.guardian_id = g.id
       JOIN enrolments e ON e.student_id = sg.student_id AND e.status = 'active'
      WHERE g.school_id = $1 AND g.phone = $2 LIMIT 1`,
    [p.h.a.id, p.h.phoneA],
  )
  child = mine.student_id
  childSection = mine.section_id
  parentName = mine.name
  const own = childSection === p.sections.own
  classTeacher = own ? p.staffIds.teacher : p.staffIds.otherTeacher
  otherTeacher = own ? p.staffIds.otherTeacher : p.staffIds.teacher
  const other = await one<{ student_id: string; phone: string }>(
    `SELECT e.student_id, g.phone FROM enrolments e
       JOIN student_guardians sg ON sg.student_id = e.student_id
       JOIN guardians g ON g.id = sg.guardian_id
      WHERE e.section_id = $1 AND e.student_id <> $2 AND e.status = 'active' ORDER BY g.phone LIMIT 1`,
    [childSection, child],
  )
  otherFamilyChild = other.student_id
  secondParentPhone = other.phone
  await p.asParent()
  parentUserId = (await one<{ id: string }>('SELECT id FROM users WHERE phone = $1', [p.h.phoneA])).id
  await p.as(own ? 'teacher' : 'otherTeacher')
  teacherUserId = (await one<{ user_id: string }>('SELECT user_id FROM staff WHERE id = $1', [classTeacher])).user_id
  await subscribe(parentUserId)
  await subscribe(teacherUserId)
}, 120_000)

afterAll(async () => {
  await p?.close()
}, 30_000)

const asClassTeacher = () => p.as(classTeacher === p.staffIds.teacher ? 'teacher' : 'otherTeacher')
const asOtherTeacher = () => p.as(classTeacher === p.staffIds.teacher ? 'otherTeacher' : 'teacher')

describe('messaging hours (COM-6), enforced on the server', () => {
  const write = async (text = 'Is the test on Monday?') =>
    (await p.asParent()).post<ApiThread>(
      '/api/v1/threads/messages',
      { studentId: child, staffId: classTeacher, text },
      key(),
    )

  it('refuses before 9 AM, from 5 PM, on Sunday and on a holiday; says so in the list', async () => {
    try {
      for (const at of ['2026-10-02T08:59', '2026-10-02T17:00', '2026-10-04T11:00']) {
        clock().set(ist(at))
        const r = await write()
        expect(r.status, at).toBe(409)
        expect(r.body).toMatchObject({ error: { code: 'messaging_closed' } })
        expect((await threads(await p.asParent())).canMessageNow).toBe(false)
      }
      clock().set(TEST_NOW)
      const yearId = (await one<{ id: string }>('SELECT id FROM academic_years WHERE school_id = $1', [p.h.a.id])).id
      const holiday = uuidv7()
      await pool().query(
        `INSERT INTO holidays (id, school_id, academic_year_id, starts_on, ends_on, name, kind)
         VALUES ($1, $2, $3, '2026-10-02', '2026-10-02', 'Gandhi Jayanti', 'national')`,
        [holiday, p.h.a.id, yearId],
      )
      expect((await write()).status).toBe(409)
      await pool().query('DELETE FROM holidays WHERE id = $1', [holiday])
      // Nothing was written by any of them.
      expect(
        (await one<{ n: number }>('SELECT count(*)::int AS n FROM thread_messages WHERE school_id = $1', [p.h.a.id])).n,
      ).toBe(0)
    } finally {
      clock().set(TEST_NOW)
    }
  })

  it('accepts at 9 AM sharp, and the teacher may answer within hours only', async () => {
    try {
      clock().set(ist('2026-10-02T09:00'))
      expect((await threads(await p.asParent())).canMessageNow).toBe(true)
      const r = await write('Good morning, ma’am.')
      expect(r.status, JSON.stringify(r.body)).toBe(201)
      clock().set(ist('2026-10-02T17:30'))
      const late = await (
        await asClassTeacher()
      ).post(`/api/v1/threads/${r.body.id}/messages`, { text: 'Hello' }, key())
      expect(late.status).toBe(409)
    } finally {
      clock().set(TEST_NOW)
    }
  })
})

describe('who may message whom (COM-6)', () => {
  it('a parent sees each child’s class teacher, ready to write to', async () => {
    const page = await threads(await p.asParent())
    const t = page.threads.find((x) => x.student.id === child && x.staff.id === classTeacher)
    expect(t).toBeDefined()
    expect(t!.id).not.toBeNull() // written to above
    expect(page.canMessageNow).toBe(true)
  })

  it('a parent may not write to a teacher who doesn’t teach the child, until they teach the section', async () => {
    const parent = await p.asParent()
    const text = 'Can we talk about the project?'
    const refused = await parent.post(
      '/api/v1/threads/messages',
      { studentId: child, staffId: otherTeacher, text },
      key(),
    )
    expect(refused.status).toBe(403)
    // A subject teacher of the child's section may be written to.
    const subject = await one<{ id: string }>('SELECT id FROM subjects WHERE school_id = $1 LIMIT 1', [p.h.a.id])
    await pool().query(
      'INSERT INTO subject_teachers (school_id, section_id, subject_id, teacher_id) VALUES ($1, $2, $3, $4)',
      [p.h.a.id, childSection, subject.id, otherTeacher],
    )
    try {
      const ok = await parent.post<ApiThread>(
        '/api/v1/threads/messages',
        { studentId: child, staffId: otherTeacher, text },
        key(),
      )
      expect(ok.status, JSON.stringify(ok.body)).toBe(201)
      expect(ok.body).toMatchObject({ staff: { id: otherTeacher }, waiting: true })
    } finally {
      await pool().query('DELETE FROM subject_teachers WHERE school_id = $1 AND teacher_id = $2', [
        p.h.a.id,
        otherTeacher,
      ])
    }
  })

  it('a parent may not write about another family’s child', async () => {
    const r = await (
      await p.asParent()
    ).post('/api/v1/threads/messages', { studentId: otherFamilyChild, staffId: classTeacher, text: 'Hello' }, key())
    expect(r.status).toBe(403)
  })

  it('only the teacher in a thread reads or writes it; the admin and another teacher get 404', async () => {
    const t = (await threads(await p.asParent())).threads.find((x) => x.staff.id === classTeacher)!
    const other = await asOtherTeacher()
    expect((await threads(other)).threads.some((x) => x.id === t.id)).toBe(false)
    expect((await other.post(`/api/v1/threads/${t.id}/messages`, { text: 'Hi' }, key())).status).toBe(404)
    expect((await other.post(`/api/v1/threads/${t.id}/read`, {}, key())).status).toBe(404)
    const admin = await p.as('admin')
    expect((await threads(admin)).threads.some((x) => x.id === t.id)).toBe(false)
    expect((await admin.post(`/api/v1/threads/${t.id}/messages`, { text: 'Hi' }, key())).status).toBe(404)
    // Another family's parent doesn't see it either.
    const second = await secondParent()
    expect((await threads(second)).threads.some((x) => x.id === t.id)).toBe(false)
    expect((await second.post(`/api/v1/threads/${t.id}/messages`, { text: 'Hi' }, key())).status).toBe(404)
  })

  it('validates the text and needs an idempotency key', async () => {
    const parent = await p.asParent()
    const body = { studentId: child, staffId: classTeacher, text: '   ' }
    expect((await parent.post('/api/v1/threads/messages', body, key())).status).toBe(400)
    const long = { ...body, text: 'x'.repeat(2001) }
    expect((await parent.post('/api/v1/threads/messages', long, key())).status).toBe(400)
    expect((await parent.post('/api/v1/threads/messages', { ...body, text: 'Hello' })).status).toBe(400)
  })
})

describe('a new message notifies the other side, and each side has its own unread count', () => {
  const SECRET = 'My son has a fever; please excuse him. Ref 9845012345.'

  it('parent → teacher: a bell item and a push naming the parent, never the message', async () => {
    const outbox = p.h.runtime.deps.messaging.outbox!
    outbox.clear()
    const before = p.h.runtime.logs.length
    const r = await (
      await p.asParent()
    ).post<ApiThread>('/api/v1/threads/messages', { studentId: child, staffId: classTeacher, text: SECRET }, key())
    expect(r.status, JSON.stringify(r.body)).toBe(201)
    const message = r.body.messages.at(-1)!
    expect(message).toMatchObject({ from: 'parent', text: SECRET, authorName: parentName })
    const bell = await one<{
      title_key: string
      title_vars: Record<string, string>
      link: string
      pushed_at: Date | null
    }>('SELECT title_key, title_vars, link, pushed_at FROM notifications WHERE user_id = $1 AND dedupe_key = $2', [
      teacherUserId,
      `message:${message.id}`,
    ])
    expect(bell).toMatchObject({
      title_key: 'notice.message',
      title_vars: { name: parentName },
      link: '/staff?messages=open',
    })
    expect(bell.pushed_at).not.toBeNull()
    const pushes = outbox.list().filter((m) => m.channel === 'push')
    expect(pushes).toEqual([
      expect.objectContaining({ purpose: 'message', title: 'New message', text: `New message from ${parentName}` }),
    ])
    expect(JSON.stringify(pushes)).not.toContain('fever')
    // The message is personal data: not in the audit log, not in the logs.
    const audit = await one<{ action: string; after: Record<string, unknown> }>(
      `SELECT action, after FROM audit_log WHERE school_id = $1 AND action = 'thread.message_sent' ORDER BY occurred_at DESC, id DESC LIMIT 1`,
      [p.h.a.id],
    )
    expect(audit.after).toMatchObject({ messageId: message.id, from: 'parent', length: SECRET.length })
    expect(JSON.stringify(audit.after)).not.toContain('fever')
    expect(JSON.stringify(p.h.runtime.logs.slice(before))).not.toContain('fever')
    // No bell item for the parent who wrote it.
    expect(
      (
        await one<{ n: number }>(
          'SELECT count(*)::int AS n FROM notifications WHERE user_id = $1 AND dedupe_key = $2',
          [parentUserId, `message:${message.id}`],
        )
      ).n,
    ).toBe(0)
  })

  it('the teacher sees it waiting and unread; opening it clears her side only', async () => {
    const teacher = await asClassTeacher()
    const t = (await threads(teacher)).threads.find((x) => x.student.id === child && x.staff.id === classTeacher)!
    expect(t).toMatchObject({ waiting: true })
    expect(t.unread).toBeGreaterThanOrEqual(1)
    expect((await teacher.post(`/api/v1/threads/${t.id}/read`, {}, key())).status).toBe(200)
    expect((await threads(teacher)).threads.find((x) => x.id === t.id)!.unread).toBe(0)
    // The parent's side: they wrote last, so nothing unread.
    expect((await threads(await p.asParent())).threads.find((x) => x.id === t.id)!.unread).toBe(0)
  })

  it('teacher → parent: the reply reaches the family’s bell and devices, and is unread for the parent', async () => {
    const outbox = p.h.runtime.deps.messaging.outbox!
    outbox.clear()
    const teacher = await asClassTeacher()
    const t = (await threads(teacher)).threads.find((x) => x.student.id === child && x.staff.id === classTeacher)!
    const r = await teacher.post<ApiThread>(`/api/v1/threads/${t.id}/messages`, { text: 'Get well soon.' }, key())
    expect(r.status, JSON.stringify(r.body)).toBe(201)
    expect(r.body).toMatchObject({ waiting: false, unread: 0 })
    const teacherName = (await one<{ name: string }>('SELECT name FROM staff WHERE id = $1', [classTeacher])).name
    const bell = await one<{ title_vars: Record<string, string>; link: string; language: string }>(
      'SELECT title_vars, link, language FROM notifications WHERE user_id = $1 AND dedupe_key = $2',
      [parentUserId, `message:${r.body.messages.at(-1)!.id}`],
    )
    expect(bell).toMatchObject({ title_vars: { name: teacherName }, link: '/parent/inbox?tab=messages' })
    expect(outbox.list().filter((m) => m.channel === 'push' && m.purpose === 'message')).toHaveLength(1)
    const parentView = (await threads(await p.asParent())).threads.find((x) => x.id === t.id)!
    expect(parentView.unread).toBe(1)
    expect(parentView.messages.at(-1)).toMatchObject({ from: 'staff', authorName: teacherName, text: 'Get well soon.' })
    // A replay of the same request returns the stored answer and sends nothing again.
  })

  it('an idempotent replay doesn’t write or notify twice', async () => {
    const parent = await p.asParent()
    const headers = key()
    const body = { studentId: child, staffId: classTeacher, text: 'Thank you!' }
    const first = await parent.post<ApiThread>('/api/v1/threads/messages', body, headers)
    const again = await parent.post<ApiThread>('/api/v1/threads/messages', body, headers)
    expect(first.status).toBe(201)
    expect(again.status).toBe(201)
    expect(again.headers.get('idempotent-replayed')).toBe('true')
    const n = await one<{ n: number }>(`SELECT count(*)::int AS n FROM thread_messages WHERE body = 'Thank you!'`, [])
    expect(n.n).toBe(1)
  })
})

describe('parent queries (COM-6)', () => {
  let q: ApiParentQuery

  it('a parent raises one: Q-1001, open, in their list; not in another family’s', async () => {
    const parent = await p.asParent()
    const r = await parent.post<ApiParentQuery>(
      '/api/v1/queries',
      { studentId: child, category: 'Fees', text: 'I paid Term 2 online but have no receipt.' },
      key(),
    )
    expect(r.status, JSON.stringify(r.body)).toBe(201)
    q = r.body
    expect(q).toMatchObject({
      ref: 'Q-1001',
      number: 1001,
      status: 'open',
      category: 'Fees',
      pill: 'good',
      ageHours: 0,
    })
    expect(q.guardianPhone).toBeUndefined()
    expect(q.messages).toEqual([expect.objectContaining({ from: 'parent', author: parentName })])
    const list = await parent.get<ApiParentQuery[]>('/api/v1/queries')
    expect(list.body.map((x) => x.id)).toContain(q.id)
    const second = await secondParent()
    expect((await second.get<ApiParentQuery[]>('/api/v1/queries')).body.map((x) => x.id)).not.toContain(q.id)
    expect((await second.post(`/api/v1/queries/${q.id}/messages`, { text: 'Me too' }, key())).status).toBe(404)
    // Another family's child can't be named.
    const other = await parent.post(
      '/api/v1/queries',
      { studentId: otherFamilyChild, category: 'Fees', text: 'Something here.' },
      key(),
    )
    expect(other.status).toBe(403)
  })

  it('numbers stay gapless and unique when parents raise at the same time', async () => {
    const results = await Promise.all(
      Array.from({ length: 8 }, () =>
        withSchool(p.h.appDb, p.h.a.id, async (scope) => {
          const number = await takeQueryNumber(scope)
          await scope.tx.execute(
            // A raise holds the lock to the end of its transaction: insert as the API does.
            sql`
              INSERT INTO parent_queries (id, school_id, number, student_id, guardian_id, category, status, raised_at,
                                          last_activity_at)
              SELECT ${uuidv7()}::uuid, ${p.h.a.id}::uuid, ${number}, sg.student_id, sg.guardian_id, 'Other', 'open',
                     now(), now()
                FROM student_guardians sg WHERE sg.student_id = ${child}::uuid LIMIT 1`,
          )
          return number
        }),
      ),
    )
    expect([...results].sort((a, b) => a - b)).toEqual([1002, 1003, 1004, 1005, 1006, 1007, 1008, 1009])
    // Through the API too: two at once get the next two numbers.
    const parent = await p.asParent()
    const [a, b] = await Promise.all(
      [1, 2].map(() =>
        parent.post<ApiParentQuery>(
          '/api/v1/queries',
          { studentId: child, category: 'Other', text: 'Two at the same time.' },
          key(),
        ),
      ),
    )
    expect([a!.status, b!.status]).toEqual([201, 201])
    expect([a!.body.number, b!.body.number].sort()).toEqual([1010, 1011])
  })

  it('the console sees every query with the phone (field rule); a teacher sees none', async () => {
    const admin = await p.as('admin')
    const list = await admin.get<ApiParentQuery[]>('/api/v1/queries')
    expect(list.status).toBe(200)
    const mine = list.body.find((x) => x.id === q.id)!
    expect(mine.guardianPhone).toBe(p.h.phoneA)
    const teacher = await asClassTeacher()
    expect((await teacher.get<ApiParentQuery[]>('/api/v1/queries')).body).toEqual([])
    // A whole-school role that doesn't answer queries for the school (the counsellor) doesn't read them either.
    expect((await (await p.as('counsellor')).get<ApiParentQuery[]>('/api/v1/queries')).body).toEqual([])
    expect((await teacher.post(`/api/v1/queries/${q.id}/replies`, { text: 'x' }, key())).status).toBe(403)
  })

  it('the school replies under the team’s name; open moves to in progress; the parent sees it', async () => {
    const admin = await p.as('admin')
    const r = await admin.post<ApiParentQuery>(
      `/api/v1/queries/${q.id}/replies`,
      { text: 'We are checking with the bank.' },
      key(),
    )
    expect(r.status, JSON.stringify(r.body)).toBe(201)
    expect(r.body).toMatchObject({ status: 'in_progress' })
    // The answer carries only the reply (the stored replay holds no second copy of the conversation).
    expect(r.body.messages).toEqual([expect.objectContaining({ from: 'school', author: 'Accounts office' })])
    const parentView = (await (await p.asParent()).get<ApiParentQuery[]>('/api/v1/queries')).body.find(
      (x) => x.id === q.id,
    )!
    expect(parentView.messages.at(-1)).toMatchObject({ from: 'school', text: 'We are checking with the bank.' })
    const audit = await one<{ after: Record<string, unknown> }>(
      `SELECT after FROM audit_log WHERE entity_id = $1 AND action = 'query.replied'`,
      [q.id],
    )
    expect(JSON.stringify(audit.after)).not.toContain('bank')
  })

  it('an academic query is with the class teacher, and the console answers it as "Class teacher", never in her name', async () => {
    const raised = await (
      await p.asParent()
    ).post<ApiParentQuery>(
      '/api/v1/queries',
      { studentId: child, category: 'Academics', text: 'Could you share the revision plan?' },
      key(),
    )
    expect(raised.status, JSON.stringify(raised.body)).toBe(201)
    expect(raised.body.assignee).toMatchObject({ id: classTeacher })
    const r = await (
      await p.as('admin')
    ).post<ApiParentQuery>(`/api/v1/queries/${raised.body.id}/replies`, { text: 'Shared in class.' }, key())
    expect(r.body.messages).toEqual([expect.objectContaining({ from: 'school', author: 'Class teacher' })])
    // The assignee can be cleared.
    const cleared = await patch<ApiParentQuery>(
      await p.as('admin'),
      `/api/v1/queries/${raised.body.id}`,
      { assigneeStaffId: null },
      key(),
    )
    expect(cleared.status, JSON.stringify(cleared.body)).toBe(200)
    expect(cleared.body).toMatchObject({ assignee: null, messages: [] })
  })

  it('status and assignee; a resolved query takes no more parent messages', async () => {
    const admin = await p.as('admin')
    const assigned = await patch<ApiParentQuery>(
      admin,
      `/api/v1/queries/${q.id}`,
      { assigneeStaffId: classTeacher },
      key(),
    )
    expect(assigned.status, JSON.stringify(assigned.body)).toBe(200)
    expect(assigned.body.assignee).toMatchObject({ id: classTeacher })
    expect((await patch(admin, `/api/v1/queries/${q.id}`, {}, key())).status).toBe(400)
    expect((await patch(admin, `/api/v1/queries/${q.id}`, { assigneeStaffId: uuidv7() }, key())).status).toBe(400)
    const resolved = await patch<ApiParentQuery>(admin, `/api/v1/queries/${q.id}`, { status: 'resolved' }, key())
    expect(resolved.body).toMatchObject({ status: 'resolved' })
    expect(resolved.body.resolvedAt).not.toBeNull()
    const parent = await p.asParent()
    expect((await patch(parent, `/api/v1/queries/${q.id}`, { status: 'open' }, key())).status).toBe(403)
    expect((await parent.post(`/api/v1/queries/${q.id}/messages`, { text: 'Still waiting' }, key())).status).toBe(409)
    const reopened = await patch<ApiParentQuery>(admin, `/api/v1/queries/${q.id}`, { status: 'open' }, key())
    expect(reopened.body).toMatchObject({ status: 'open', resolvedAt: null })
  })

  it('the 24 h / 48 h pills come from the timestamps', async () => {
    const admin = await p.as('admin')
    const at = (hoursAgo: number) => new Date(Date.parse(TEST_NOW) - hoursAgo * 3_600_000).toISOString()
    const age = async (hoursAgo: number, resolvedAfter?: number) => {
      await pool().query(
        `UPDATE parent_queries SET raised_at = $2, last_activity_at = $3, status = $4, resolved_at = $5 WHERE id = $1`,
        [
          q.id,
          at(hoursAgo),
          at(resolvedAfter === undefined ? 0 : hoursAgo - resolvedAfter),
          resolvedAfter === undefined ? 'open' : 'resolved',
          resolvedAfter === undefined ? null : at(hoursAgo - resolvedAfter),
        ],
      )
      return (await admin.get<ApiParentQuery[]>('/api/v1/queries')).body.find((x) => x.id === q.id)!
    }
    expect(await age(5)).toMatchObject({ ageHours: 5, pill: 'good' })
    expect(await age(30)).toMatchObject({ ageHours: 30, pill: 'warn' })
    expect(await age(50)).toMatchObject({ ageHours: 50, pill: 'bad' })
    // Resolved after 27 hours: its age stops there, however long ago it was raised.
    expect(await age(100, 27)).toMatchObject({ ageHours: 27, pill: 'warn', status: 'resolved' })
  })
})

describe('PTM (COM-7)', () => {
  let ptm: ApiPtm

  it('the office creates a PTM on the calendar; a Sunday or a past date is refused', async () => {
    const admin = await p.as('admin')
    const body = {
      date: '2026-10-10',
      start: '09:00',
      end: '12:30',
      slotMinutes: 15,
      teacherIds: [classTeacher],
      sectionIds: [childSection],
    }
    expect((await admin.post('/api/v1/ptm', { ...body, date: '2026-10-11' }, key())).status).toBe(400) // Sunday
    expect((await admin.post('/api/v1/ptm', { ...body, date: '2026-10-01' }, key())).status).toBe(400)
    expect((await admin.post('/api/v1/ptm', { ...body, end: '08:00' }, key())).status).toBe(400)
    // Shorter than one slot: a clear 400, never the database's CHECK as a 500.
    expect(
      (await admin.post('/api/v1/ptm', { ...body, start: '10:00', end: '10:05', slotMinutes: 10 }, key())).status,
    ).toBe(400)
    expect(
      (await admin.post('/api/v1/ptm', { ...body, start: '23:55', end: '23:59', slotMinutes: 10 }, key())).status,
    ).toBe(400)
    expect((await (await asClassTeacher()).post('/api/v1/ptm', body, key())).status).toBe(403)
    const r = await admin.post<ApiPtm>('/api/v1/ptm', body, key())
    expect(r.status, JSON.stringify(r.body)).toBe(201)
    ptm = r.body
    expect(ptm).toMatchObject({
      date: '2026-10-10',
      start: '09:00',
      end: '12:30',
      slotMinutes: 15,
      invitedAt: null,
      bookings: [],
    })
    expect(ptm.teachers).toEqual([expect.objectContaining({ id: classTeacher })])
    const calendar = await admin.get<{ id: string; type: string }[]>('/api/v1/calendar?from=2026-10-01&to=2026-10-31')
    expect(calendar.body).toContainEqual(expect.objectContaining({ id: ptm.eventId, type: 'ptm' }))
  })

  it('the parent sees it with every slot free', async () => {
    const list = await (await p.asParent()).get<ApiFamilyPtm[]>('/api/v1/ptm/family')
    expect(list.status).toBe(200)
    expect(list.body.find((x) => x.eventId === ptm.eventId)).toMatchObject({ taken: {}, bookings: [] })
  })

  it('two parents booking the same slot at the same time: exactly one succeeds, the other gets a clear 409', async () => {
    const first = await p.asParent()
    const second = await secondParent()
    const book = (b: Browser, studentId: string) =>
      b.post<ApiFamilyPtm>(
        `/api/v1/ptm/${ptm.eventId}/bookings`,
        { studentId, staffId: classTeacher, time: '10:30' },
        key(),
      )
    const results = await Promise.all([book(first, child), book(second, otherFamilyChild)])
    const statuses = results.map((r) => r.status).sort()
    expect(statuses).toEqual([201, 409])
    const loser = results.find((r) => r.status === 409)!
    expect(loser.body).toMatchObject({
      error: { code: 'slot_taken', message: 'That slot was just taken by another family. Pick another time.' },
    })
    const rows = await pool().query(
      `SELECT student_id FROM ptm_bookings b JOIN ptm_setups s ON s.id = b.ptm_id WHERE s.event_id = $1 AND b.slot_time = '10:30'`,
      [ptm.eventId],
    )
    expect(rows.rowCount).toBe(1)
    // Whoever lost sees 10:30 as taken (never by whom) and books another slot.
    const loserBrowser = results[0]!.status === 409 ? first : second
    const loserChild = results[0]!.status === 409 ? child : otherFamilyChild
    const view = (await loserBrowser.get<ApiFamilyPtm[]>('/api/v1/ptm/family')).body.find(
      (x) => x.eventId === ptm.eventId,
    )!
    expect(view.taken[classTeacher]).toEqual(['10:30'])
    expect(JSON.stringify(view)).not.toContain('guardianName')
    const retry = await loserBrowser.post(
      `/api/v1/ptm/${ptm.eventId}/bookings`,
      { studentId: loserChild, staffId: classTeacher, time: '10:45' },
      key(),
    )
    expect(retry.status, JSON.stringify(retry.body)).toBe(201)
  })

  it('in the database: a second booking of a slot waits for the first and then inserts nothing (real concurrency)', async () => {
    const admin = await p.as('admin')
    const created = await admin.post<ApiPtm>(
      '/api/v1/ptm',
      {
        date: '2026-10-17',
        start: '09:00',
        end: '10:00',
        slotMinutes: 15,
        teacherIds: [classTeacher],
        sectionIds: [childSection],
      },
      key(),
    )
    expect(created.status).toBe(201)
    const guardianOf = async (studentId: string) =>
      (
        await one<{ id: string }>('SELECT guardian_id AS id FROM student_guardians WHERE student_id = $1 LIMIT 1', [
          studentId,
        ])
      ).id
    const now = new Date(TEST_NOW)
    let release!: () => void
    const held = new Promise<void>((resolve) => (release = resolve))
    let inserted!: () => void
    const firstInserted = new Promise<void>((resolve) => (inserted = resolve))
    // T1 books 09:00 and keeps its transaction open.
    const t1 = withSchool(p.h.appDb, p.h.a.id, async (scope) => {
      const booked = await bookSlot(
        scope,
        {
          eventId: created.body.eventId,
          studentId: child,
          staffId: classTeacher,
          time: '09:00',
          guardianId: await guardianOf(child),
          userId: parentUserId,
        },
        now,
      )
      inserted()
      await held
      return booked
    })
    await firstInserted
    // T2 books the same slot for another family while T1 is still open: its insert must wait on T1's row.
    const t2 = withSchool(p.h.appDb, p.h.a.id, async (scope) =>
      bookSlot(
        scope,
        {
          eventId: created.body.eventId,
          studentId: otherFamilyChild,
          staffId: classTeacher,
          time: '09:00',
          guardianId: await guardianOf(otherFamilyChild),
          userId: parentUserId,
        },
        now,
      ),
    ).then(
      () => 'booked' as const,
      (error: unknown) => error,
    )
    // Wait until T2 is blocked on T1's lock (observable state, no sleeps).
    for (;;) {
      const { rows } = await pool().query<{ n: number }>(
        `SELECT count(*)::int AS n FROM pg_stat_activity
          WHERE datname = current_database() AND wait_event_type = 'Lock' AND query ILIKE '%INSERT INTO ptm_bookings%'`,
      )
      if (rows[0]!.n > 0) break
      await new Promise((resolve) => setImmediate(resolve))
    }
    release()
    expect(await t1).toMatchObject({ id: expect.any(String) })
    const second = await t2
    expect(second).toMatchObject({ code: 'slot_taken', status: 409 })
    const n = await one<{ n: number }>(
      `SELECT count(*)::int AS n FROM ptm_bookings b JOIN ptm_setups s ON s.id = b.ptm_id WHERE s.event_id = $1`,
      [created.body.eventId],
    )
    expect(n.n).toBe(1)
  })

  it('one booking per child per PTM', async () => {
    const r = await (
      await p.asParent()
    ).post(`/api/v1/ptm/${ptm.eventId}/bookings`, { studentId: child, staffId: classTeacher, time: '11:00' }, key())
    expect(r.status).toBe(409)
    expect(r.body).toMatchObject({ error: { code: 'already_booked' } })
  })

  it('refuses a time that isn’t a slot, a teacher not at the PTM, another family’s child and a teacher', async () => {
    const parent = await p.asParent()
    const book = (body: Record<string, unknown>, b: Browser = parent) =>
      b.post(
        `/api/v1/ptm/${ptm.eventId}/bookings`,
        { studentId: child, staffId: classTeacher, time: '11:30', ...body },
        key(),
      )
    await pool().query('DELETE FROM ptm_bookings WHERE student_id = $1', [child])
    expect((await book({ time: '10:35' })).status).toBe(400)
    expect((await book({ time: '12:30' })).status).toBe(400)
    expect((await book({ staffId: otherTeacher })).status).toBe(400)
    expect((await book({ studentId: otherFamilyChild })).status).toBe(403)
    expect((await book({}, await asClassTeacher())).status).toBe(403)
    expect(
      (
        await (
          await p.asParent()
        ).post(`/api/v1/ptm/${uuidv7()}/bookings`, { studentId: child, staffId: classTeacher, time: '11:30' }, key())
      ).status,
    ).toBe(404)
  })

  it('on the day itself, a slot that has gone can’t be booked', async () => {
    try {
      clock().set(ist('2026-10-10T10:40'))
      const r = await (
        await p.asParent()
      ).post(`/api/v1/ptm/${ptm.eventId}/bookings`, { studentId: child, staffId: classTeacher, time: '10:15' }, key())
      expect(r.status).toBe(400)
      expect(r.body).toMatchObject({ error: { message: 'That slot has already gone. Pick a later time.' } })
    } finally {
      clock().set(TEST_NOW)
    }
  })

  it('the console grid shows each booking with the family', async () => {
    await (
      await p.asParent()
    ).post(`/api/v1/ptm/${ptm.eventId}/bookings`, { studentId: child, staffId: classTeacher, time: '11:30' }, key())
    const list = await (await p.as('admin')).get<ApiPtm[]>('/api/v1/ptm')
    const grid = list.body.find((x) => x.eventId === ptm.eventId)!
    expect(grid.bookings).toHaveLength(2)
    expect(grid.bookings).toContainEqual(
      expect.objectContaining({
        staffId: classTeacher,
        time: '11:30',
        guardianName: parentName,
        inApp: true,
        student: expect.objectContaining({ id: child }),
      }),
    )
    expect((await (await p.asParent()).get('/api/v1/ptm')).status).toBe(403)
    expect((await (await p.as('counsellor')).get('/api/v1/ptm')).status).toBe(403)
  })

  it('Send invites: a circular through the gateway to the PTM’s classes, in the parents’ inboxes', async () => {
    const admin = await p.as('admin')
    expect((await (await asClassTeacher()).post(`/api/v1/ptm/${ptm.eventId}/invites`, {}, key())).status).toBe(403)
    const r = await admin.post<PtmInvitesResult>(`/api/v1/ptm/${ptm.eventId}/invites`, {}, key())
    expect(r.status, JSON.stringify(r.body)).toBe(200)
    expect(r.body.circularIds).toHaveLength(1)
    expect(r.body.recipients).toBe(4) // the section's two families, father and mother each
    const inbox = await (await p.asParent()).get<InboxPage>('/api/v1/circulars/inbox')
    expect(inbox.body.entries.find((e) => e.id === r.body.circularIds[0])).toMatchObject({
      title: 'Parent-teacher meeting: Sat, 10 Oct',
    })
    const grid = (await admin.get<ApiPtm[]>('/api/v1/ptm')).body.find((x) => x.eventId === ptm.eventId)!
    expect(grid.invitedAt).not.toBeNull()
    // Once sent, they don't go again by accident (a double click, a second admin): only when asked for.
    const again = await admin.post(`/api/v1/ptm/${ptm.eventId}/invites`, {}, key())
    expect(again.status).toBe(409)
    expect(again.body).toMatchObject({ error: { code: 'already_invited' } })
    const resent = await admin.post<PtmInvitesResult>(`/api/v1/ptm/${ptm.eventId}/invites`, { resend: true }, key())
    expect(resent.status, JSON.stringify(resent.body)).toBe(200)
    expect(resent.body.audiences).toEqual([expect.stringMatching(/^Class \d+-A parents$/)])
  })
})

describe('school B never reaches school A', () => {
  it('threads, queries and PTMs', async () => {
    const adminB = await p.as('adminB')
    const t = (await threads(await p.asParent())).threads.find((x) => x.id)!
    expect((await adminB.post(`/api/v1/threads/${t.id}/messages`, { text: 'x' }, key())).status).toBe(404)
    expect((await adminB.get<ApiParentQuery[]>('/api/v1/queries')).body).toEqual([])
    const queryA = await one<{ id: string }>('SELECT id FROM parent_queries WHERE school_id = $1 LIMIT 1', [p.h.a.id])
    expect((await adminB.post(`/api/v1/queries/${queryA.id}/replies`, { text: 'x' }, key())).status).toBe(404)
    expect((await patch(adminB, `/api/v1/queries/${queryA.id}`, { status: 'resolved' }, key())).status).toBe(404)
    expect((await adminB.get<ApiPtm[]>('/api/v1/ptm')).body).toEqual([])
    const eventA = await one<{ event_id: string }>('SELECT event_id FROM ptm_setups WHERE school_id = $1 LIMIT 1', [
      p.h.a.id,
    ])
    expect((await adminB.post(`/api/v1/ptm/${eventA.event_id}/invites`, {}, key())).status).toBe(404)
  })
})
