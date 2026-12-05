// Web push and the notification centre (Prompt 15; PRD COM-2, ATT-8) against Postgres: the push subscription's
// lifecycle (subscribe on sign-in, unsubscribe, sign-out, an ended session), dead subscriptions cleaned up through the
// gateway's result, the gateway's UAT and channel rules on push, the notifications API and its per-person isolation,
// and the absent-alert job (language, idempotency, the job queue). Push only ever reaches the log transport or a
// recording one here: no test talks to a push service or a device.
import { messagingKeys } from '../../messaging/mask'
import { randomBytes, randomUUID } from 'node:crypto'
import webpush from 'web-push'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { sql } from 'drizzle-orm'
import { renderPush, type NotificationPage, type PushConfig } from '@shared/notifications'
import { withSchool } from '../../db/school-scope'
import { loadSchool } from '../../db/seed/load'
import { syntheticSchool } from '../../db/seed/synthetic'
import { MessageGateway } from '../../messaging/gateway'
import { DeliveryGoneError, DeliveryRefusedError, type Transmission, type Transport } from '../../messaging/transports'
import { MemoryAbsenceSource } from '../../notifications/absence-source'
import { enqueueAbsentAlert, runAbsentAlert } from '../../notifications/absent-alert'
import { pushNotifications, PushRetryError } from '../../notifications/push'
import { MAX_DEVICES_PER_PERSON } from '../../notifications/store'
import { deleteExpiredAuth } from '../../auth/cleanup'
import { uuidv7 } from '../../lib/uuid'
import { TEST_NOW } from '../helpers'
import { Browser, createAuthHarness, lastCode, type Harness } from './auth-harness'
import { messageLog, setState, setWhitelist } from './platform-harness'

const vapid = webpush.generateVAPIDKeys()
const absences = new MemoryAbsenceSource()
const TEST_RECIPIENT_KEY = messagingKeys('test-recipient-key-at-least-32-bytes-long').recipient

let h: Harness
/** A live school with 20 students (two guardians each), for the tests that need many families. */
let d: { id: string }

beforeAll(async () => {
  h = await createAuthHarness({
    env: {
      VAPID_PUBLIC_KEY: vapid.publicKey,
      VAPID_PRIVATE_KEY: vapid.privateKey,
      VAPID_SUBJECT: 'mailto:push-test@school.test',
    },
    absenceSource: absences,
  })
  const loaded = await loadSchool(
    h.appDb,
    h.platformDb,
    syntheticSchool({ key: 'push-d', name: 'Push School D', students: 20, lifecycleState: 'live' }),
  )
  d = { id: loaded.schoolId }
}, 120_000)

afterAll(async () => {
  await h?.close()
}, 30_000)

beforeEach(async () => {
  h.runtime.deps.auth.outbox?.clear()
  h.runtime.clock.set(TEST_NOW)
  // Superuser: each test starts with no items, devices or log rows, every school live with no whitelist.
  await h.db.pool.query('DELETE FROM notifications')
  await h.db.pool.query('DELETE FROM push_subscriptions')
  await h.db.pool.query('DELETE FROM push_devices')
  await h.db.pool.query('DELETE FROM message_log')
  // Many sign-ins from one test "IP" at a fixed clock: start each test with fresh sign-in limits.
  await h.db.pool.query('DELETE FROM rate_limit_counters')
  for (const s of [h.a, h.b, h.c, d]) {
    await setState(h, s.id, 'live')
    await setWhitelist(h, s.id, [])
  }
})

const idem = () => ({ headers: { 'idempotency-key': randomUUID() } })

const b64url = (bytes: number) => randomBytes(bytes).toString('base64url')

/** A browser's PushSubscription.toJSON(), at Chrome's push service. */
function device() {
  return {
    endpoint: `https://fcm.googleapis.com/fcm/send/${b64url(30)}`,
    expirationTime: null,
    keys: { p256dh: b64url(65), auth: b64url(16) },
  }
}

async function signInParent(subdomain: string, phone: string): Promise<Browser> {
  const browser = new Browser(h.app, subdomain)
  await browser.open()
  expect((await browser.post('/api/v1/auth/otp/request', { phone })).status).toBe(202)
  const verified = await browser.post('/api/v1/auth/otp/verify', { phone, code: lastCode(h, phone)! })
  expect(verified.body).toMatchObject({ status: 'signed_in' })
  return browser
}

async function userIdOf(phone: string): Promise<string> {
  const { rows } = await h.db.pool.query<{ id: string }>('SELECT id FROM users WHERE phone = $1', [phone])
  return rows[0]!.id
}

/** A student at the school, its first name and its guardians' phones (each guardian a separate phone). */
async function family(schoolId: string, offset = 0) {
  const { rows } = await h.db.pool.query<{ id: string; first_name: string }>(
    `SELECT s.id, s.first_name FROM students s
      WHERE s.school_id = $1 AND EXISTS (SELECT 1 FROM student_guardians sg WHERE sg.student_id = s.id)
      ORDER BY s.admission_no OFFSET $2 LIMIT 1`,
    [schoolId, offset],
  )
  const student = rows[0]!
  const { rows: guardians } = await h.db.pool.query<{ id: string; phone: string }>(
    `SELECT g.id, g.phone FROM guardians g JOIN student_guardians sg ON sg.guardian_id = g.id
      WHERE sg.student_id = $1 ORDER BY sg.is_primary DESC, g.id`,
    [student.id],
  )
  return { studentId: student.id, firstName: student.first_name, guardians }
}

/** Adds a notification for a person straight into the table (ground truth for the API tests). */
async function addItem(schoolId: string, userId: string, at: string, read = false) {
  const id = uuidv7()
  await h.db.pool.query(
    `INSERT INTO notifications (id, school_id, user_id, title_key, title_vars, link, module, created_at, read_at)
     VALUES ($1, $2, $3, 'notice.absent', '{"name": "Asha", "date": "2026-09-10"}', '/parent/attendance', 'att',
             $4::timestamptz, CASE WHEN $5 THEN $4::timestamptz END)`,
    [id, schoolId, userId, at, read],
  )
  return id
}

const pushDeps = (gateway = h.runtime.deps.messaging.gateway) => ({
  db: h.runtime.deps.db,
  clock: h.runtime.clock,
  gateway,
  absences,
})

/** The push rows of the school's message log (sign-in codes are logged there too). */
const pushLog = async (schoolId: string) => (await messageLog(h, schoolId)).filter((r) => r.channel === 'push')

const pushOutbox = () => (h.runtime.deps.auth.outbox?.list() ?? []).filter((e) => e.channel === 'push')

describe('push subscriptions', () => {
  it('hands out the VAPID public key, never the private one', async () => {
    const parent = await signInParent('auth-a', h.phoneA)
    const config = await parent.get<PushConfig>('/api/v1/push/config')
    expect(config.body).toEqual({ publicKey: vapid.publicKey })
    expect(JSON.stringify(config.body)).not.toContain(vapid.privateKey)
    expect((await new Browser(h.app, 'auth-a').get('/api/v1/push/config')).status).toBe(401)
  })

  it('subscribes a device for the person and session, once per device, and unsubscribes only their own', async () => {
    const parent = await signInParent('auth-a', h.phoneA)
    const sub = device()
    const created = await parent.post<{ id: string }>('/api/v1/push/subscriptions', sub, idem())
    expect(created.status, JSON.stringify(created.body)).toBe(201)
    // The same device again (the next sign-in): still one row.
    expect((await parent.post('/api/v1/push/subscriptions', sub, idem())).status).toBe(201)
    const { rows } = await h.db.pool.query(
      `SELECT p.user_id, p.school_id, s.user_id AS session_user FROM push_subscriptions p
         JOIN sessions s ON s.id = p.session_id WHERE p.endpoint = $1`,
      [sub.endpoint],
    )
    expect(rows).toEqual([{ user_id: await userIdOf(h.phoneA), school_id: h.a.id, session_user: rows[0].user_id }])

    // Someone else can't remove it (and isn't told whether it exists).
    const other = await signInParent('auth-a', h.sharedPhone)
    expect((await other.post('/api/v1/push/subscriptions/remove', { endpoint: sub.endpoint }, idem())).body).toEqual({
      removed: 0,
    })
    expect((await parent.post('/api/v1/push/subscriptions/remove', { endpoint: sub.endpoint }, idem())).body).toEqual({
      removed: 1,
    })
  })

  it('refuses endpoints that are not a browser push service, and malformed keys', async () => {
    const parent = await signInParent('auth-a', h.phoneA)
    for (const endpoint of [
      'http://fcm.googleapis.com/fcm/send/x', // not https
      'https://169.254.169.254/latest/meta-data/', // the instance metadata service
      'https://localhost:3000/api/v1/notifications/read-all',
      'https://fcm.googleapis.com.evil.example/x',
      'https://evil.example/?u=https://fcm.googleapis.com/',
      'https://user:pw@fcm.googleapis.com/x',
    ]) {
      const res = await parent.post('/api/v1/push/subscriptions', { ...device(), endpoint }, idem())
      expect(res.status, endpoint).toBe(400)
    }
    const badKey = await parent.post(
      '/api/v1/push/subscriptions',
      { ...device(), keys: { p256dh: 'short', auth: b64url(16) } },
      idem(),
    )
    expect(badKey.status).toBe(400)
    // Mozilla's, Apple's and Windows' services are fine.
    for (const endpoint of [
      `https://updates.push.services.mozilla.com/wpush/v2/${b64url(20)}`,
      `https://web.push.apple.com/${b64url(20)}`,
      `https://wns2-pn1p.notify.windows.com/w/?token=${b64url(20)}`,
    ]) {
      expect((await parent.post('/api/v1/push/subscriptions', { ...device(), endpoint }, idem())).status).toBe(201)
    }
  })

  it('sign-out removes the session’s devices; a device of an ended session gets no push', async () => {
    const { studentId, guardians } = await family(d.id, 3)
    const phone = guardians[0]!.phone
    const parent = await signInParent('push-d', phone)
    const sub = device()
    await parent.post('/api/v1/push/subscriptions', sub, idem())
    // A second device, whose session is then revoked (as a password reset does): never pushed to.
    const second = await signInParent('push-d', phone)
    const stale = device()
    await second.post('/api/v1/push/subscriptions', stale, idem())
    await h.db.pool.query(
      `UPDATE sessions SET revoked_at = now() WHERE id = (SELECT session_id FROM push_subscriptions WHERE endpoint = $1)`,
      [stale.endpoint],
    )
    const registerId = uuidv7()
    absences.set(d.id, registerId, { date: '2026-09-10', studentIds: [studentId] })
    const result = await runAbsentAlert(pushDeps(), d.id, registerId)
    expect(result).toMatchObject({ messages: 1, delivered: 1 })
    const ids = (
      await h.db.pool.query('SELECT id, endpoint FROM push_subscriptions WHERE endpoint = ANY($1)', [
        [sub.endpoint, stale.endpoint],
      ])
    ).rows
    const live = ids.find((r) => r.endpoint === sub.endpoint)!.id
    expect(pushOutbox().map((e) => e.to)).toEqual([live])

    expect((await parent.post('/api/v1/auth/sign-out')).status).toBe(200)
    const left = await h.db.pool.query('SELECT endpoint FROM push_subscriptions WHERE endpoint = $1', [sub.endpoint])
    expect(left.rows).toEqual([])
  })
})

describe('push subscriptions: takeover, limits and clean-up', () => {
  it('the same browser (same keys) moves to whoever signs in on it; another person’s endpoint alone is refused', async () => {
    const { guardians } = await family(d.id, 14)
    const first = await signInParent('push-d', guardians[0]!.phone)
    const second = await signInParent('push-d', guardians[1]!.phone)
    const sub = device()
    expect((await first.post('/api/v1/push/subscriptions', sub, idem())).status).toBe(201)
    // Knowing the endpoint isn't enough: different keys are someone else's browser.
    const stolen = await second.post('/api/v1/push/subscriptions', { ...sub, keys: device().keys }, idem())
    expect(stolen.status).toBe(409)
    const owner = async () =>
      (await h.db.pool.query('SELECT user_id FROM push_subscriptions WHERE endpoint = $1', [sub.endpoint])).rows[0]
        ?.user_id
    expect(await owner()).toBe(await userIdOf(guardians[0]!.phone))
    // The same browser (same keys), now signed in as the other parent: it moves.
    expect((await second.post('/api/v1/push/subscriptions', sub, idem())).status).toBe(201)
    expect(await owner()).toBe(await userIdOf(guardians[1]!.phone))
  })

  it(`keeps a person's newest ${MAX_DEVICES_PER_PERSON} devices`, async () => {
    const { guardians } = await family(d.id, 15)
    const parent = await signInParent('push-d', guardians[0]!.phone)
    for (let i = 0; i < MAX_DEVICES_PER_PERSON + 2; i++) {
      h.runtime.clock.set(new Date(Date.parse('2026-09-10T03:00:00Z') + i * 1000))
      expect((await parent.post('/api/v1/push/subscriptions', device(), idem())).status).toBe(201)
    }
    const userId = await userIdOf(guardians[0]!.phone)
    const { rows } = await h.db.pool.query('SELECT count(*)::int AS n FROM push_subscriptions WHERE user_id = $1', [
      userId,
    ])
    expect(rows[0].n).toBe(MAX_DEVICES_PER_PERSON)
  })

  it('a person’s devices are invisible to another person’s transactions (database policy)', async () => {
    const { guardians } = await family(d.id, 16)
    const parent = await signInParent('push-d', guardians[0]!.phone)
    await parent.post('/api/v1/push/subscriptions', device(), idem())
    const other = await userIdOf(h.phoneA)
    await withSchool(
      h.appDb,
      d.id,
      async ({ tx }) => {
        expect((await tx.execute(sql`SELECT id FROM push_subscriptions`)).rows).toEqual([])
        expect((await tx.execute(sql`DELETE FROM push_subscriptions`)).rowCount).toBe(0)
      },
      { userId: other, role: 'parent' },
    )
    expect((await h.db.pool.query('SELECT count(*)::int AS n FROM push_subscriptions')).rows[0].n).toBe(1)
  })

  it('the hourly auth clean-up deleting an ended session deletes its devices (as app_user, through the cascade)', async () => {
    const { guardians } = await family(d.id, 17)
    const parent = await signInParent('push-d', guardians[0]!.phone)
    const sub = device()
    await parent.post('/api/v1/push/subscriptions', sub, idem())
    await h.db.pool.query(
      `UPDATE sessions SET revoked_at = '2020-01-01' WHERE id = (SELECT session_id FROM push_subscriptions WHERE endpoint = $1)`,
      [sub.endpoint],
    )
    await deleteExpiredAuth(h.appDb, h.runtime.clock.now())
    expect(
      (await h.db.pool.query('SELECT 1 FROM push_subscriptions WHERE endpoint = $1', [sub.endpoint])).rows,
    ).toEqual([])
  })
})

describe('the gateway on push', () => {
  /** A parent with one device and one unpushed item; returns the item id and the device row id. */
  async function parentWithDevice(offset: number) {
    const { guardians } = await family(d.id, offset)
    const phone = guardians[0]!.phone
    const parent = await signInParent('push-d', phone)
    const sub = device()
    const { body } = await parent.post<{ id: string }>('/api/v1/push/subscriptions', sub, idem())
    const userId = await userIdOf(phone)
    const item = await addItem(d.id, userId, '2026-09-10T08:00:00Z')
    return { phone, userId, item, subscriptionId: body.id }
  }

  it('in UAT pushes only to whitelisted people, logs the rest as suppressed (UAT), and logs no address', async () => {
    const listed = await parentWithDevice(4)
    const unlisted = await parentWithDevice(5)
    await setState(h, d.id, 'uat')
    await setWhitelist(h, d.id, [listed.phone])
    const result = await pushNotifications(pushDeps(), d.id, [listed.item, unlisted.item])
    expect(result).toMatchObject({ items: 2, messages: 2, delivered: 1, suppressed: 1 })
    expect(pushOutbox().map((e) => e.to)).toEqual([listed.subscriptionId])
    const log = await pushLog(d.id)
    expect(log.map((r) => [r.channel, r.purpose, r.status]).sort()).toEqual([
      ['push', 'absent_alert', 'delivered'],
      ['push', 'absent_alert', 'suppressed_uat'],
    ])
    expect(log.every((r) => /^push ••••[0-9a-f]{4}$/.test(r.recipient_masked))).toBe(true)
    // Both items are handled: a re-run pushes nothing again.
    expect(await pushNotifications(pushDeps(), d.id, [listed.item, unlisted.item])).toMatchObject({ items: 0 })
  })

  it('push is free: allowed with no paid channels and a zero cap, never re-routed to email', async () => {
    const parent = await parentWithDevice(6)
    await h.db.pool.query(`UPDATE schools SET messaging_channels = '{}', messaging_cap_paise = 0 WHERE id = $1`, [d.id])
    expect(await pushNotifications(pushDeps(), d.id, [parent.item])).toMatchObject({ delivered: 1 })
    expect(pushOutbox()).toHaveLength(1)
    expect((await pushLog(d.id)).map((r) => r.status)).toEqual(['delivered'])
  })

  it('a dead subscription (the push service answers 410) is logged as failed and deleted', async () => {
    const parent = await parentWithDevice(7)
    const sent: Transmission[] = []
    const gone: Transport = {
      transmit: async (m) => {
        sent.push(m)
        throw new DeliveryGoneError('push subscription gone (410)')
      },
    }
    const gateway = new MessageGateway({
      db: h.appDb,
      recipientKey: TEST_RECIPIENT_KEY,
      transport: { transmit: async () => undefined },
      channelTransports: { push: gone },
      log: h.runtime.deps.log,
      now: () => h.runtime.clock.now(),
    })
    expect(await pushNotifications(pushDeps(gateway), d.id, [parent.item])).toMatchObject({
      failed: 1,
      removed: 1,
    })
    // What reached the transport: the person's text and app path, the item's tag, the device's keys; no phone.
    expect(sent).toHaveLength(1)
    expect(sent[0]).toMatchObject({ channel: 'push', tag: parent.item, link: '/parent/attendance' })
    expect(JSON.stringify(sent[0])).not.toContain(parent.phone)
    expect(
      (await h.db.pool.query('SELECT 1 FROM push_subscriptions WHERE id = $1', [parent.subscriptionId])).rows,
    ).toEqual([])
    expect((await pushLog(d.id)).map((r) => r.status)).toEqual(['failed'])
  })
})

describe('fan-out to app devices (native app Phase 0, lane 0c)', () => {
  const fcmToken = () => `fcm:${b64url(60)}`

  /** A parent with an unpushed item; returns what the tests need to register devices and read the result. */
  async function parentWithItem(offset: number) {
    const { guardians } = await family(d.id, offset)
    const phone = guardians[0]!.phone
    const parent = await signInParent('push-d', phone)
    const userId = await userIdOf(phone)
    const item = await addItem(d.id, userId, '2026-09-10T08:00:00Z')
    return { phone, parent, userId, item }
  }

  const registerApp = async (parent: Browser, token = fcmToken()) => {
    const res = await parent.request('PUT', '/api/v1/push/devices', {
      fcmToken: token,
      platform: 'android',
      variant: 'staging',
    })
    expect(res.status).toBe(204)
    return token
  }

  /** A gateway whose app-device transport records what it is handed, and whose web push transport does the same. */
  function recordingGateway(fcm: (m: Transmission) => Promise<void> = async () => undefined) {
    const web: Transmission[] = []
    const app: Transmission[] = []
    const gateway = new MessageGateway({
      db: h.appDb,
      recipientKey: TEST_RECIPIENT_KEY,
      transport: { transmit: async () => undefined },
      channelTransports: {
        push: {
          transmit: async (m) => {
            web.push(m)
          },
        },
      },
      fcmTransport: {
        transmit: async (m) => {
          app.push(m)
          await fcm(m)
        },
      },
      log: h.runtime.deps.log,
      now: () => h.runtime.clock.now(),
    })
    return { gateway, web, app }
  }

  it('a person with a web subscription and an app device gets both', async () => {
    const p = await parentWithItem(8)
    const subscription = await p.parent.post<{ id: string }>('/api/v1/push/subscriptions', device(), idem())
    const token = await registerApp(p.parent)
    const { gateway, web, app } = recordingGateway()
    expect(await pushNotifications(pushDeps(gateway), d.id, [p.item])).toMatchObject({
      items: 1,
      messages: 2,
      delivered: 2,
    })
    // The browser gets a web push, the app a push carrying its token and no subscription keys; both the same text.
    expect(web).toHaveLength(1)
    expect(web[0]).toMatchObject({ channel: 'push', to: subscription.body.id, tag: p.item, link: '/parent/attendance' })
    expect(web[0]!.fcm).toBeUndefined()
    expect(app).toHaveLength(1)
    expect(app[0]).toMatchObject({ channel: 'push', fcm: { token }, tag: p.item, link: '/parent/attendance' })
    expect(app[0]!.push).toBeUndefined()
    expect(app[0]!.title).toBe(web[0]!.title)
    expect(app[0]!.text).toBe(web[0]!.text)
    expect(JSON.stringify(app[0])).not.toContain(p.phone)
    // Through the default (logging) gateway both reach the outbox, and the token never does.
    await h.db.pool.query('UPDATE notifications SET pushed_at = NULL')
    h.runtime.deps.auth.outbox?.clear()
    expect(await pushNotifications(pushDeps(), d.id, [p.item])).toMatchObject({ messages: 2, delivered: 2 })
    expect(pushOutbox()).toHaveLength(2)
    expect(JSON.stringify(pushOutbox())).not.toContain(token)
  })

  it('app device whose session is revoked gets nothing', async () => {
    const p = await parentWithItem(9)
    const live = await registerApp(p.parent)
    const second = await signInParent('push-d', p.phone)
    const stale = await registerApp(second)
    await h.db.pool.query(
      `UPDATE sessions SET revoked_at = now() WHERE id = (SELECT session_id FROM push_devices WHERE fcm_token = $1)`,
      [stale],
    )
    const { gateway, app } = recordingGateway()
    expect(await pushNotifications(pushDeps(gateway), d.id, [p.item])).toMatchObject({ messages: 1, delivered: 1 })
    expect(app.map((m) => m.fcm?.token)).toEqual([live])
  })

  it('gone FCM token deletes the push_devices row', async () => {
    const p = await parentWithItem(0)
    const subscription = await p.parent.post<{ id: string }>('/api/v1/push/subscriptions', device(), idem())
    const token = await registerApp(p.parent)
    const { gateway } = recordingGateway(async () => {
      throw new DeliveryGoneError('fcm token gone (404 UNREGISTERED)')
    })
    expect(await pushNotifications(pushDeps(gateway), d.id, [p.item])).toMatchObject({
      failed: 1,
      delivered: 1,
      removed: 1,
    })
    expect((await h.db.pool.query('SELECT 1 FROM push_devices WHERE fcm_token = $1', [token])).rows).toEqual([])
    // The person's web subscription is a different table and stays.
    expect(
      (await h.db.pool.query('SELECT 1 FROM push_subscriptions WHERE id = $1', [subscription.body.id])).rows,
    ).toHaveLength(1)
    expect((await pushLog(d.id)).map((r) => r.status).sort()).toEqual(['delivered', 'failed'])
  })

  it('UAT whitelist still applies to app devices', async () => {
    const listed = await parentWithItem(1)
    const unlisted = await parentWithItem(2)
    const listedToken = await registerApp(listed.parent)
    await registerApp(unlisted.parent)
    await setState(h, d.id, 'uat')
    await setWhitelist(h, d.id, [listed.phone])
    const { gateway, app } = recordingGateway()
    expect(await pushNotifications(pushDeps(gateway), d.id, [listed.item, unlisted.item])).toMatchObject({
      messages: 2,
      delivered: 1,
      suppressed: 1,
    })
    expect(app.map((m) => m.fcm?.token)).toEqual([listedToken])
    expect((await pushLog(d.id)).map((r) => r.status).sort()).toEqual(['delivered', 'suppressed_uat'])
  })
})

describe('the notifications API', () => {
  it('lists a person’s own items newest first, in pages, with the unread count', async () => {
    const parent = await signInParent('auth-a', h.phoneA)
    const me = await userIdOf(h.phoneA)
    const other = await userIdOf(h.sharedPhone).catch(() => null)
    for (let i = 0; i < 25; i++)
      await addItem(h.a.id, me, `2026-09-${String(1 + (i % 9)).padStart(2, '0')}T0${i % 10}:00:00Z`, i < 5)
    if (other) await addItem(h.a.id, other, '2026-09-10T09:00:00Z')
    const seen: string[] = []
    let cursor: string | null = null
    let pages = 0
    do {
      const page: { status: number; body: NotificationPage } = await parent.get<NotificationPage>(
        `/api/v1/notifications?limit=10${cursor ? `&cursor=${cursor}` : ''}`,
      )
      expect(page.status).toBe(200)
      expect(page.body.unread).toBe(20)
      seen.push(...page.body.entries.map((e) => e.id))
      const times = page.body.entries.map((e) => e.createdAt)
      expect([...times].sort().reverse()).toEqual(times)
      cursor = page.body.nextCursor
      pages++
    } while (cursor)
    expect(pages).toBe(3)
    expect(new Set(seen).size).toBe(25)
    expect((await parent.get('/api/v1/notifications/unread-count')).body).toEqual({ unread: 20 })
    expect((await parent.get('/api/v1/notifications?limit=51')).status).toBe(400)
    expect((await parent.get('/api/v1/notifications?cursor=nope')).status).toBe(400)
  })

  it('marks one or all read, only the person’s own; another person’s id is a 404', async () => {
    const parent = await signInParent('auth-a', h.phoneA)
    const me = await userIdOf(h.phoneA)
    const mine = await addItem(h.a.id, me, '2026-09-10T08:00:00Z')
    await addItem(h.a.id, me, '2026-09-10T08:05:00Z')
    const neighbour = await signInParent('auth-a', h.sharedPhone)
    const theirs = await addItem(h.a.id, await userIdOf(h.sharedPhone), '2026-09-10T08:10:00Z')

    const read = await parent.post<{ id: string; readAt: string }>(`/api/v1/notifications/${mine}/read`, {}, idem())
    expect(read.status).toBe(200)
    expect(read.body).toEqual({ id: mine, readAt: h.runtime.clock.now().toISOString() })
    expect((await parent.post(`/api/v1/notifications/${theirs}/read`, {}, idem())).status).toBe(404)
    expect((await parent.get('/api/v1/notifications/unread-count')).body).toEqual({ unread: 1 })
    expect((await parent.post('/api/v1/notifications/read-all', {}, idem())).body).toEqual({ updated: 1 })
    expect((await parent.get('/api/v1/notifications/unread-count')).body).toEqual({ unread: 0 })
    // The neighbour's item is untouched, and they never see the parent's.
    expect((await neighbour.get('/api/v1/notifications/unread-count')).body).toEqual({ unread: 1 })
    const list = await neighbour.get<NotificationPage>('/api/v1/notifications')
    expect(list.body.entries.map((e) => e.id)).toEqual([theirs])
    // Writes need an Idempotency-Key, and a session.
    expect((await parent.post('/api/v1/notifications/read-all', {})).status).toBe(400)
    expect((await new Browser(h.app, 'auth-a').get('/api/v1/notifications')).status).toBe(401)
  })

  it('the database keeps a person to their own items when the transaction names them', async () => {
    const me = await userIdOf(h.phoneA)
    const someone = await userIdOf(h.sharedPhone)
    await addItem(h.a.id, me, '2026-09-10T08:00:00Z')
    const theirs = await addItem(h.a.id, someone, '2026-09-10T08:00:00Z')
    await withSchool(
      h.appDb,
      h.a.id,
      async ({ tx }) => {
        const seen = await tx.execute<{ user_id: string }>(
          // Deliberately unfiltered: the RESTRICTIVE policy is what limits it.
          sql`SELECT user_id FROM notifications`,
        )
        expect(seen.rows.every((r) => r.user_id === me)).toBe(true)
        const touched = await tx.execute(sql`UPDATE notifications SET read_at = now() WHERE id = ${theirs}`)
        expect(touched.rowCount).toBe(0)
      },
      { userId: me, role: 'parent' },
    )
  })

  it('a school sees only its own items (the session’s school, never the request’s)', async () => {
    const parentB = await signInParent('auth-b', h.phoneB)
    const me = await userIdOf(h.phoneB)
    const own = await addItem(h.b.id, me, '2026-09-10T08:00:00Z')
    // The same person with an item at school A: not visible from B's session.
    await addItem(h.a.id, me, '2026-09-10T09:00:00Z')
    const list = await parentB.get<NotificationPage>('/api/v1/notifications', { headers: { 'x-school': 'auth-a' } })
    expect(list.body.entries.map((e) => e.id)).toEqual([own])
  })
})

describe('the absent alert', () => {
  it('notifies each signed-up parent in their language, with the child’s first name and a link to her attendance', async () => {
    const fam = await family(d.id, 10)
    const [first, second] = fam.guardians
    await h.db.pool.query(`UPDATE guardians SET language = 'hi' WHERE id = $1`, [first!.id])
    if (second) await h.db.pool.query(`UPDATE guardians SET language = 'kn' WHERE id = $1`, [second.id])
    const parents = [await signInParent('push-d', first!.phone)]
    if (second) parents.push(await signInParent('push-d', second.phone))
    for (const p of parents) await p.post('/api/v1/push/subscriptions', device(), idem())

    const registerId = uuidv7()
    absences.set(d.id, registerId, { date: '2026-09-10', studentIds: [fam.studentId] })
    const result = await runAbsentAlert(pushDeps(), d.id, registerId)
    expect(result).toMatchObject({ absent: 1, notified: parents.length, delivered: parents.length })

    // One per parent, in each parent's language (Hindi first here).
    const pushes = pushOutbox().sort((x, y) =>
      x.title === 'उपस्थिति सूचना' ? -1 : y.title === 'उपस्थिति सूचना' ? 1 : 0,
    )
    expect(pushes).toHaveLength(parents.length)
    expect(pushes[0]).toMatchObject({
      purpose: 'absent_alert',
      title: 'उपस्थिति सूचना',
      text: renderPush('notice.absent', { name: fam.firstName, date: '2026-09-10' }, 'hi').body,
      link: `/parent/attendance?child=${fam.studentId}`,
    })
    expect(pushes[0]!.text).toContain(`${fam.firstName} को 10 `)
    if (second) expect(pushes[1]).toMatchObject({ title: 'ಹಾಜರಾತಿ ಸೂಚನೆ' })
    // Nothing but the first name about the child: no surname, no phone.
    for (const p of pushes) {
      expect(JSON.stringify(p)).not.toContain(first!.phone)
    }
    const { rows } = await h.db.pool.query(
      `SELECT title_key, title_vars, params, link, module, language FROM notifications ORDER BY language`,
    )
    expect(rows[0]).toMatchObject({
      title_key: 'notice.absent',
      title_vars: { name: fam.firstName, date: '2026-09-10' },
      params: { studentId: fam.studentId, registerId },
      module: 'att',
      language: 'hi',
    })
    // The parent sees it in the bell.
    const bell = await parents[0]!.get<NotificationPage>('/api/v1/notifications')
    expect(bell.body.entries).toHaveLength(1)
    expect(bell.body.unread).toBe(1)
  })

  it('is idempotent per register and student: a re-run, or another register the same day, sends nothing more', async () => {
    const fam = await family(d.id, 11)
    const parent = await signInParent('push-d', fam.guardians[0]!.phone)
    await parent.post('/api/v1/push/subscriptions', device(), idem())
    const registerId = uuidv7()
    absences.set(d.id, registerId, { date: '2026-09-10', studentIds: [fam.studentId, fam.studentId] })
    expect(await runAbsentAlert(pushDeps(), d.id, registerId)).toMatchObject({ notified: 1, delivered: 1 })
    expect(await runAbsentAlert(pushDeps(), d.id, registerId)).toMatchObject({ items: 0, messages: 0 })
    const period = uuidv7()
    absences.set(d.id, period, { date: '2026-09-10', studentIds: [fam.studentId] })
    expect(await runAbsentAlert(pushDeps(), d.id, period)).toMatchObject({ items: 0 })
    expect(pushOutbox()).toHaveLength(1)
    const { rows } = await h.db.pool.query('SELECT count(*)::int AS n FROM notifications')
    expect(rows[0].n).toBe(1)
    // The next day is a new alert.
    const tomorrow = uuidv7()
    absences.set(d.id, tomorrow, { date: '2026-09-11', studentIds: [fam.studentId] })
    expect(await runAbsentAlert(pushDeps(), d.id, tomorrow)).toMatchObject({ notified: 1, delivered: 1 })
  })

  it('pushes an item an earlier run wrote but did not push (it failed in between)', async () => {
    const fam = await family(d.id, 12)
    const parent = await signInParent('push-d', fam.guardians[0]!.phone)
    await parent.post('/api/v1/push/subscriptions', device(), idem())
    const registerId = uuidv7()
    absences.set(d.id, registerId, { date: '2026-09-10', studentIds: [fam.studentId] })
    // The gateway can't read the school (a crash stand-in): the job fails after writing the item.
    const broken = { ...pushDeps(), gateway: { dispatch: () => Promise.reject(new Error('down')) } as never }
    await expect(runAbsentAlert(broken, d.id, registerId)).rejects.toThrow('down')
    expect(pushOutbox()).toHaveLength(0)
    // The item was written the first time (notified 0 now), and is pushed now.
    expect(await runAbsentAlert(pushDeps(), d.id, registerId)).toMatchObject({ notified: 0, items: 1, delivered: 1 })
    expect(pushOutbox()).toHaveLength(1)
  })

  it('a push service error leaves the item to push again: the job fails and its retry delivers it', async () => {
    const fam = await family(d.id, 18)
    const parent = await signInParent('push-d', fam.guardians[0]!.phone)
    await parent.post('/api/v1/push/subscriptions', device(), idem())
    const registerId = uuidv7()
    absences.set(d.id, registerId, { date: '2026-09-10', studentIds: [fam.studentId] })
    const down = new MessageGateway({
      db: h.appDb,
      recipientKey: TEST_RECIPIENT_KEY,
      transport: { transmit: async () => undefined },
      channelTransports: { push: { transmit: async () => Promise.reject(new Error('web push failed (503)')) } },
      log: h.runtime.deps.log,
      now: () => h.runtime.clock.now(),
    })
    await expect(runAbsentAlert(pushDeps(down), d.id, registerId)).rejects.toBeInstanceOf(PushRetryError)
    const pending = await h.db.pool.query('SELECT pushed_at FROM notifications')
    expect(pending.rows).toEqual([{ pushed_at: null }])
    expect(await runAbsentAlert(pushDeps(), d.id, registerId)).toMatchObject({ notified: 0, items: 1, delivered: 1 })
    expect(pushOutbox()).toHaveLength(1)
  })

  it('a push the service refuses for good (e.g. 403) is logged as failed and not retried', async () => {
    const fam = await family(d.id, 9)
    const parent = await signInParent('push-d', fam.guardians[0]!.phone)
    await parent.post('/api/v1/push/subscriptions', device(), idem())
    const registerId = uuidv7()
    absences.set(d.id, registerId, { date: '2026-09-10', studentIds: [fam.studentId] })
    const refusing = new MessageGateway({
      db: h.appDb,
      recipientKey: TEST_RECIPIENT_KEY,
      transport: { transmit: async () => undefined },
      channelTransports: {
        push: { transmit: async () => Promise.reject(new DeliveryRefusedError('web push failed (403)')) },
      },
      log: h.runtime.deps.log,
      now: () => h.runtime.clock.now(),
    })
    expect(await runAbsentAlert(pushDeps(refusing), d.id, registerId)).toMatchObject({ failed: 1, removed: 0 })
    expect((await h.db.pool.query('SELECT pushed_at IS NOT NULL AS done FROM notifications')).rows).toEqual([
      { done: true },
    ])
    expect((await pushLog(d.id)).map((r) => r.status)).toEqual(['failed'])
  })

  it('two runs at once push each item once', async () => {
    const fam = await family(d.id, 19)
    const parent = await signInParent('push-d', fam.guardians[0]!.phone)
    await parent.post('/api/v1/push/subscriptions', device(), idem())
    const registerId = uuidv7()
    absences.set(d.id, registerId, { date: '2026-09-10', studentIds: [fam.studentId] })
    await runAbsentAlert(pushDeps(), d.id, registerId).catch(() => undefined)
    h.runtime.deps.auth.outbox?.clear()
    await h.db.pool.query('UPDATE notifications SET pushed_at = NULL')
    const ids = (await h.db.pool.query<{ id: string }>('SELECT id FROM notifications')).rows.map((r) => r.id)
    const runs = await Promise.all([1, 2, 3].map(() => pushNotifications(pushDeps(), d.id, ids)))
    expect(runs.reduce((n, r) => n + r.messages, 0)).toBe(1)
    expect(pushOutbox()).toHaveLength(1)
  })

  it('sends nothing for an unknown register, another school’s register, a parent with no account, or a read-only school', async () => {
    expect(await runAbsentAlert(pushDeps(), h.a.id, uuidv7())).toEqual({ skipped: 'no_register' })
    const famB = await family(h.b.id, 1)
    const registerB = uuidv7()
    absences.set(h.b.id, registerB, { date: '2026-09-10', studentIds: [famB.studentId] })
    expect(await runAbsentAlert(pushDeps(), h.a.id, registerB)).toEqual({ skipped: 'no_register' })
    // B's parents never signed in: no account, so nothing to notify yet.
    expect(await runAbsentAlert(pushDeps(), h.b.id, registerB)).toMatchObject({ absent: 1, notified: 0, messages: 0 })
    await setState(h, h.b.id, 'suspended')
    expect(await runAbsentAlert(pushDeps(), h.b.id, registerB)).toEqual({ skipped: 'read_only' })
    expect((await h.db.pool.query('SELECT count(*)::int AS n FROM notifications')).rows[0].n).toBe(0)
  })

  it('runs as the absent-alert job, enqueued in the register’s transaction', async () => {
    const fam = await family(d.id, 13)
    await signInParent('push-d', fam.guardians[0]!.phone)
    const registerId = uuidv7()
    absences.set(d.id, registerId, { date: '2026-09-10', studentIds: [fam.studentId] })
    await h.runtime.jobs.start()
    try {
      await withSchool(h.appDb, d.id, (scope) => enqueueAbsentAlert(h.runtime.deps.jobs.enqueue, scope, registerId))
      const deadline = Date.now() + 20_000
      let n = 0
      while (Date.now() < deadline) {
        n = (await h.db.pool.query('SELECT count(*)::int AS n FROM notifications')).rows[0].n
        if (n) break
        await new Promise((resolve) => setTimeout(resolve, 200))
      }
      expect(n).toBe(1)
      const { rows } = await h.db.pool.query(`SELECT data FROM ${h.db.jobsSchema}.job WHERE name = 'absent-alert'`)
      // Ids only in the job row.
      expect(rows.map((r) => Object.keys(r.data).sort())).toEqual([['registerId', 'schoolId']])
    } finally {
      await h.runtime.jobs.stop()
    }
  }, 40_000)
})
