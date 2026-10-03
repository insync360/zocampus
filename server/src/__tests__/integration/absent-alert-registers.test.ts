// The absent alert on real registers (Prompt 15 over Prompt 13), in the demo school: Farah submits 6-B's morning
// register with Ananya absent; that queues one absent-alert job in the same transaction; the job (pg-boss, as the
// running app does it) gives Suresh a bell item in his language and one push through the gateway (log transport). A
// replayed submission queues nothing and notifies nobody again. Kavita (Ananya's mother) has never signed in, so she
// has no account and gets nothing yet.
import { randomBytes, randomUUID } from 'node:crypto'
import webpush from 'web-push'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { MarkStatus } from '@shared/attendance'
import { renderPush, type NotificationPage } from '@shared/notifications'
import { readAarambh } from '../../db/seed/demo'
import { demoUsers } from '../../db/seed/demo-users'
import { seedId } from '../../db/seed/ids'
import { loadSchool } from '../../db/seed/load'
import { seedSchoolUsers } from '../../db/seed/users'
import { Browser, createAuthHarness, lastCode, type Harness } from './auth-harness'

const PASSWORD = 'correct horse battery'
const SURESH = '+919845022187'
const FARAH_EMAIL = 'farah@aarambh.test'
const DATE = '2026-10-02' // the test clock's day (Friday)
const vapid = webpush.generateVAPIDKeys()
const data = readAarambh()

let h: Harness
let schoolId: string
let ananya: string
let roster: string[]
let section6b: string

beforeAll(async () => {
  h = await createAuthHarness({
    env: {
      VAPID_PUBLIC_KEY: vapid.publicKey,
      VAPID_PRIVATE_KEY: vapid.privateKey,
      VAPID_SUBJECT: 'mailto:push-test@school.test',
    },
  })
  schoolId = (await loadSchool(h.appDb, h.platformDb, data)).schoolId
  const hasher = h.runtime.deps.auth.hasher
  // The demo people (Suresh as a parent), and Farah, 6-B's class teacher, who marks its morning register.
  await seedSchoolUsers(h.appDb, schoolId, demoUsers(data, PASSWORD), { hasher })
  await seedSchoolUsers(
    h.appDb,
    schoolId,
    [
      {
        name: 'Farah Siddiqui',
        email: FARAH_EMAIL,
        roles: ['teacher'],
        staffId: seedId('aarambh', 'staff:stf-farah'),
        password: PASSWORD,
      },
    ],
    { hasher },
  )
  // Suresh reads in Hindi.
  await h.db.pool.query(`UPDATE guardians SET language = 'hi' WHERE school_id = $1 AND phone = $2`, [schoolId, SURESH])
  ananya = seedId('aarambh', 'student:stu-ananya')
  // 6-B: Ananya's section this year.
  section6b = (
    await h.db.pool.query<{ id: string }>(
      `SELECT section_id AS id FROM enrolments WHERE school_id = $1 AND student_id = $2 AND status = 'active'`,
      [schoolId, ananya],
    )
  ).rows[0]!.id
  roster = (
    await h.db.pool.query<{ id: string }>(
      `SELECT student_id AS id FROM enrolments WHERE school_id = $1 AND section_id = $2 AND status = 'active'
        ORDER BY roll_no`,
      [schoolId, section6b],
    )
  ).rows.map((r) => r.id)
  await h.runtime.jobs.start()
}, 180_000)

afterAll(async () => {
  await h?.runtime.jobs.stop()
  await h?.close()
}, 30_000)

const idem = (key: string = randomUUID()) => ({ headers: { 'idempotency-key': key } })

async function signIn(): Promise<{ farah: Browser; suresh: Browser }> {
  const farah = new Browser(h.app, 'aarambh')
  await farah.open()
  const signedIn = await farah.post('/api/v1/auth/password/sign-in', { identifier: FARAH_EMAIL, password: PASSWORD })
  expect(signedIn.status, JSON.stringify(signedIn.body)).toBe(200)
  const suresh = new Browser(h.app, 'aarambh')
  await suresh.open()
  expect((await suresh.post('/api/v1/auth/otp/request', { phone: SURESH })).status).toBe(202)
  const verified = await suresh.post('/api/v1/auth/otp/verify', { phone: SURESH, code: lastCode(h, SURESH) })
  expect(verified.body).toMatchObject({ status: 'signed_in', activeRole: 'parent' })
  return { farah, suresh }
}

const jobs = async () =>
  (
    await h.db.pool.query<{ data: Record<string, string> }>(
      `SELECT data FROM ${h.db.jobsSchema}.job WHERE name = 'absent-alert'`,
    )
  ).rows.map((r) => r.data)

const alertLog = async () =>
  (
    await h.db.pool.query<{ status: string }>(
      `SELECT status FROM message_log WHERE school_id = $1 AND purpose = 'absent_alert'`,
      [schoolId],
    )
  ).rows

const pushCount = () => (h.runtime.deps.auth.outbox?.list() ?? []).filter((e) => e.channel === 'push').length

async function until<T>(read: () => Promise<T>, done: (value: T) => boolean): Promise<T> {
  const deadline = Date.now() + 20_000
  let value = await read()
  while (!done(value) && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 200))
    value = await read()
  }
  return value
}

describe('the absent alert on a submitted register', () => {
  it('queues one job with the register; Suresh gets the bell item in Hindi and one push; a replay adds nothing', async () => {
    const { farah, suresh } = await signIn()
    const device = {
      endpoint: `https://fcm.googleapis.com/fcm/send/${randomBytes(30).toString('base64url')}`,
      keys: { p256dh: randomBytes(65).toString('base64url'), auth: randomBytes(16).toString('base64url') },
    }
    expect((await suresh.post('/api/v1/push/subscriptions', device, idem())).status).toBe(201)

    expect(roster).toContain(ananya)
    const body = {
      sectionId: section6b,
      date: DATE,
      period: null,
      marks: roster.map((studentId) => ({
        studentId,
        status: (studentId === ananya ? 'absent' : 'present') as MarkStatus,
      })),
    }
    const key = randomUUID()
    const submitted = await farah.post<{ id: string }>('/api/v1/attendance/registers', body, idem(key))
    expect(submitted.status, JSON.stringify(submitted.body)).toBe(201)
    const registerId = submitted.body.id

    // One job, ids only, for this register.
    expect(await jobs()).toEqual([{ registerId, schoolId }])

    // The job runs to the end (its push logged), then: Suresh's bell item, in Hindi, linking to Ananya's attendance.
    await until(alertLog, (rows) => rows.length > 0)
    const items = (
      await h.db.pool.query(
        `SELECT n.title_key, n.title_vars, n.link, n.language, n.pushed_at IS NOT NULL AS pushed
           FROM notifications n JOIN users u ON u.id = n.user_id WHERE n.school_id = $1 AND u.phone = $2`,
        [schoolId, SURESH],
      )
    ).rows
    expect(items).toEqual([
      {
        title_key: 'notice.absent',
        title_vars: { name: 'Ananya', date: DATE },
        link: `/parent/attendance?child=${ananya}`,
        language: 'hi',
        pushed: true,
      },
    ])
    const bell = await suresh.get<NotificationPage>('/api/v1/notifications')
    expect(bell.body.unread).toBe(1)

    // One push through the gateway (the log transport in tests), in Hindi, logged as an absent alert.
    const pushes = (h.runtime.deps.auth.outbox?.list() ?? []).filter((e) => e.channel === 'push')
    const expected = renderPush('notice.absent', { name: 'Ananya', date: DATE }, 'hi')
    expect(pushes.map((p) => ({ purpose: p.purpose, title: p.title, text: p.text, link: p.link }))).toEqual([
      {
        purpose: 'absent_alert',
        title: expected.title,
        text: expected.body,
        link: `/parent/attendance?child=${ananya}`,
      },
    ])
    expect(await alertLog()).toEqual([{ status: 'delivered' }])
    // Kavita has no account yet: nobody else was notified.
    expect(
      (await h.db.pool.query('SELECT count(*)::int AS n FROM notifications WHERE school_id = $1', [schoolId])).rows[0]
        .n,
    ).toBe(1)

    // The offline phone resends the same submission: the stored answer comes back (the same register, 201 replayed),
    // and nothing runs again.
    const replay = await farah.post<{ id: string }>('/api/v1/attendance/registers', body, idem(key))
    expect(replay.status).toBe(201)
    expect(replay.headers.get('idempotent-replayed')).toBe('true')
    expect(replay.body.id).toBe(registerId)
    // Days later, after the key store forgot the key: the register is found by its submission key (200), still
    // without a second job.
    await h.db.pool.query('DELETE FROM idempotency_keys')
    const late = await farah.post<{ id: string }>('/api/v1/attendance/registers', body, idem(key))
    expect(late.status).toBe(200)
    expect(late.body.id).toBe(registerId)
    expect(await jobs()).toHaveLength(1)
    expect(
      (await h.db.pool.query('SELECT count(*)::int AS n FROM notifications WHERE school_id = $1', [schoolId])).rows[0]
        .n,
    ).toBe(1)
  }, 60_000)

  it('a correction queues the alert only when it newly marks someone absent', async () => {
    const { farah } = await signIn()
    const registerId = (
      await h.db.pool.query<{ id: string }>(
        `SELECT id FROM attendance_registers WHERE school_id = $1 AND section_id = $2 AND register_date = $3`,
        [schoolId, section6b, DATE],
      )
    ).rows[0]!.id
    const other = roster.find((id) => id !== ananya)!
    const correct = (studentId: string, status: MarkStatus) =>
      farah.post(
        `/api/v1/attendance/registers/${registerId}/corrections`,
        { reason: 'Marked wrongly', marks: [{ studentId, status }] },
        idem(),
      )
    // Ananya was absent already; marking her late is no new absence.
    expect((await correct(ananya, 'late')).status).toBe(200)
    expect(await jobs()).toHaveLength(1)
    // A classmate newly absent: a second job for the register.
    expect((await correct(other, 'absent')).status).toBe(200)
    expect(await jobs()).toEqual([
      { registerId, schoolId },
      { registerId, schoolId },
    ])
    // The second job runs: Ananya was told already today (no second item or push), and the classmate's guardians
    // have no accounts.
    const done = await until(
      async () =>
        (
          await h.db.pool.query<{ n: number }>(
            `SELECT count(*)::int AS n FROM ${h.db.jobsSchema}.job WHERE name = 'absent-alert' AND state = 'completed'`,
          )
        ).rows[0]!.n,
      (n) => n === 2,
    )
    expect(done).toBe(2)
    expect(
      (await h.db.pool.query('SELECT count(*)::int AS n FROM notifications WHERE school_id = $1', [schoolId])).rows[0]
        .n,
    ).toBe(1)
    expect(pushCount()).toBe(1)
  }, 60_000)
})
