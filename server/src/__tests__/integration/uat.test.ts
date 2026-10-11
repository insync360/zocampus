// UAT (Prompt 11; PRD PLAT-3, COM-5) against Postgres: the outbound gateway delivers only to the whitelist of a school
// in test mode and logs the rest as suppressed (UAT); schools not in test mode are unaffected; sign-in codes go through
// it; the platform's test message; the banner state; payment test mode; and the endpoints' isolation.
import { messagingKeys } from '../../messaging/mask'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { LIFECYCLE_STATES } from '@shared/lifecycle'
import type { PlatformSchoolSettingsView } from '@shared/onboarding'
import type { SchoolStatus } from '@shared/platform'
import { effectivePaymentMode, type MessageLogPage, type TestMessageResult } from '@shared/uat'
import { MessageGateway, OutboundRefusedError, type OutboundMessage } from '../../messaging/gateway'
import type { Transmission, Transport } from '../../messaging/transports'
import { paymentModeFor } from '../../payments/mode'
import { withSchool } from '../../db/school-scope'
import { Browser, createAuthHarness, lastCode, type Harness } from './auth-harness'
import {
  idem,
  messageLog,
  platformPeople,
  setState,
  setWhitelist,
  staffSignIn,
  type PlatformPeople,
} from './platform-harness'

const TEST_RECIPIENT_KEY = messagingKeys('test-recipient-key-at-least-32-bytes-long').recipient

let h: Harness
let p: PlatformPeople
const sent: Transmission[] = []
const recording: Transport = { transmit: async (m) => void sent.push(m) }
let gateway: MessageGateway

beforeAll(async () => {
  h = await createAuthHarness()
  p = await platformPeople(h)
  gateway = new MessageGateway({
    db: h.appDb,
    recipientKey: TEST_RECIPIENT_KEY,
    transport: recording,
    log: h.runtime.deps.log,
    now: () => h.runtime.clock.now(),
  })
}, 120_000)

afterAll(async () => {
  await h?.close()
}, 30_000)

beforeEach(async () => {
  sent.length = 0
  h.runtime.deps.auth.outbox?.clear()
  await h.db.pool.query('DELETE FROM message_log') // superuser: tests start from an empty log
  for (const s of [h.a, h.b, h.c]) {
    await setState(h, s.id, 'live')
    await setWhitelist(h, s.id, [])
    await setChannels(s.id, [], 0)
  }
})

/** The school's paid channels and monthly cap (paise), as Settings saves them. */
const setChannels = (schoolId: string, channels: string[], capPaise: number) =>
  h.db.pool.query('UPDATE schools SET messaging_channels = $2, messaging_cap_paise = $3 WHERE id = $1', [
    schoolId,
    channels,
    capPaise,
  ])

const sms = (phone: string): OutboundMessage => ({
  channel: 'sms',
  to: phone,
  recipient: { phone },
  purpose: 'test_message',
  text: 'hello',
})
const email = (address: string): OutboundMessage => ({
  channel: 'email',
  to: address,
  recipient: { email: address },
  purpose: 'test_message',
  text: 'hello',
})

describe('the outbound gateway', () => {
  it('in UAT delivers only to the whitelist and logs the rest as suppressed (UAT)', async () => {
    await setState(h, h.a.id, 'uat')
    await setWhitelist(h, h.a.id, ['+919845022187'], ['qa@school.in'])
    await setChannels(h.a.id, ['sms'], 500_000)
    const result = await gateway.dispatch(
      [sms('+919845022187'), sms('+919000000001'), email('QA@school.in'), email('parent@gmail.com')],
      { scope: { schools: [h.a.id] } },
    )
    expect(result).toMatchObject({ delivered: 2, suppressed: 2, failed: 0, testModes: { [h.a.id]: 'uat' } })
    expect(sent.map((m) => m.to)).toEqual(['+919845022187', 'QA@school.in'])
    // One send's rows share a time; compare them as a set.
    const byRecipient = (rows: Awaited<ReturnType<typeof messageLog>>) =>
      [...rows].sort((x, y) => x.recipient_masked.localeCompare(y.recipient_masked))
    expect(byRecipient(await messageLog(h, h.a.id))).toEqual(
      byRecipient([
        {
          channel: 'sms',
          purpose: 'test_message',
          recipient_masked: '••••2187',
          status: 'delivered',
          test_mode: 'uat',
          batch_id: null,
        },
        {
          channel: 'sms',
          purpose: 'test_message',
          recipient_masked: '••••0001',
          status: 'suppressed_uat',
          test_mode: 'uat',
          batch_id: null,
        },
        {
          channel: 'email',
          purpose: 'test_message',
          recipient_masked: 'Q•••@school.in',
          status: 'delivered',
          test_mode: 'uat',
          batch_id: null,
        },
        {
          channel: 'email',
          purpose: 'test_message',
          recipient_masked: 'p•••@gmail.com',
          status: 'suppressed_uat',
          test_mode: 'uat',
          batch_id: null,
        },
      ]),
    )
    // The log never holds an address or the content.
    const { rows } = await h.db.pool.query(`SELECT row_to_json(m)::text AS j FROM message_log m WHERE school_id = $1`, [
      h.a.id,
    ])
    for (const r of rows) expect(r.j).not.toMatch(/9000000001|parent@gmail|hello/)
  })

  it('Handover is still test mode', async () => {
    await setState(h, h.a.id, 'handover')
    const result = await gateway.dispatch([sms('+919000000001')], { scope: { schools: [h.a.id] } })
    expect(result).toMatchObject({ delivered: 0, suppressed: 1, testModes: { [h.a.id]: 'handover' } })
    expect(sent).toEqual([])
  })

  it('a school not in test mode is unaffected: everything delivered, logged without a test mode', async () => {
    const invite = (m: OutboundMessage): OutboundMessage => ({ ...m, purpose: 'invite', text: undefined, link: 'x' })
    for (const state of ['setup', 'live', 'suspended'] as const) {
      sent.length = 0
      await setState(h, h.b.id, state)
      const result = await gateway.dispatch([invite(sms('+919000000002')), invite(email('x@y.in'))], {
        scope: { schools: [h.b.id] },
      })
      expect(result, state).toMatchObject({ delivered: 2, suppressed: 0 })
      expect(sent).toHaveLength(2)
    }
    // Logged at a suspended school too (people still sign in there): the log is exempt from the read-only rule.
    expect((await messageLog(h, h.b.id)).every((r) => r.status === 'delivered' && r.test_mode === null)).toBe(true)
    expect(await messageLog(h, h.b.id)).toHaveLength(6)
  })

  it('a failed delivery is logged as failed and never throws', async () => {
    const failing = new MessageGateway({
      db: h.appDb,
      recipientKey: TEST_RECIPIENT_KEY,
      transport: { transmit: async () => Promise.reject(new Error('provider down')) },
      log: h.runtime.deps.log,
      now: () => h.runtime.clock.now(),
    })
    const invite = { ...sms('+919000000003'), purpose: 'invite' as const }
    expect(await failing.dispatch([invite], { scope: { schools: [h.b.id] } })).toMatchObject({ failed: 1 })
    expect((await messageLog(h, h.b.id)).map((r) => r.status)).toEqual(['failed'])
  })

  it('a sign-in code about several schools is delivered if any would deliver it, and logged in each', async () => {
    await setState(h, h.a.id, 'uat')
    const code = { ...sms(h.sharedPhone), purpose: 'sign_in_code' as const, text: undefined, code: '123456' }
    const result = await gateway.dispatch([code], { scope: { schools: [h.a.id, h.c.id] } })
    expect(result.delivered).toBe(1)
    expect(await messageLog(h, h.a.id)).toHaveLength(1)
    expect(await messageLog(h, h.c.id)).toHaveLength(1)
    // Both in test mode, not whitelisted: suppressed, logged in both.
    await setState(h, h.c.id, 'uat')
    sent.length = 0
    expect(await gateway.dispatch([code], { scope: { schools: [h.a.id, h.c.id] } })).toMatchObject({
      suppressed: 1,
    })
    expect(sent).toEqual([])
  })
})

describe('the gateway’s scope is checked, not trusted', () => {
  it('refuses a message without a school, except a reset code at the root address', async () => {
    const none = await gateway
      .dispatch([sms('+919000000005')], { scope: { schools: [] as unknown as [string] } })
      .catch((e: unknown) => e)
    expect(none).toBeInstanceOf(OutboundRefusedError)
    const unscoped = await gateway
      .dispatch([sms('+919000000005')], { scope: { unscoped: 'root_password_reset' } })
      .catch((e: unknown) => e)
    expect(unscoped).toBeInstanceOf(OutboundRefusedError)
    const reset = { ...sms('+919000000005'), purpose: 'reset_code' as const, code: '654321' }
    expect(await gateway.dispatch([reset], { scope: { unscoped: 'root_password_reset' } })).toMatchObject({
      delivered: 1,
    })
    expect(sent.map((m) => m.to)).toEqual(['+919000000005'])
  })

  it('anything but a code names exactly one school (a UAT school can’t borrow a live one’s policy)', async () => {
    await setState(h, h.a.id, 'uat')
    const r = await gateway
      .dispatch([sms('+919000000006')], { scope: { schools: [h.a.id, h.b.id] } })
      .catch((e: unknown) => e)
    expect(r).toBeInstanceOf(OutboundRefusedError)
    expect(sent).toEqual([])
    expect(await messageLog(h, h.a.id)).toEqual([])
  })

  it('a test message is refused when the school is not in test mode at dispatch (it went live meanwhile)', async () => {
    // b is live: the platform's earlier check would have said UAT, the gateway re-reads and refuses.
    const r = await gateway.dispatch([sms('+919000000007')], { scope: { schools: [h.b.id] } }).catch((e: unknown) => e)
    expect(r).toBeInstanceOf(OutboundRefusedError)
    expect(sent).toEqual([])
    expect(await messageLog(h, h.b.id)).toEqual([])
  })
})

describe('sign-in codes go through the gateway', () => {
  it('a UAT school sends a parent’s code only when the number is whitelisted; otherwise it is suppressed and logged', async () => {
    await setState(h, h.a.id, 'uat')
    const parent = new Browser(h.app, 'auth-a')
    await parent.open()
    expect((await parent.post('/api/v1/auth/otp/request', { phone: h.phoneA })).status).toBe(202)
    expect(lastCode(h, h.phoneA)).toBeUndefined()
    expect(await messageLog(h, h.a.id)).toEqual([
      expect.objectContaining({ purpose: 'sign_in_code', status: 'suppressed_uat', test_mode: 'uat' }),
    ])

    await setWhitelist(h, h.a.id, [h.phoneA])
    h.runtime.clock.advance(60_000)
    expect((await parent.post('/api/v1/auth/otp/request', { phone: h.phoneA })).status).toBe(202)
    const code = lastCode(h, h.phoneA)
    expect(code).toMatch(/^\d{6}$/)
    expect((await parent.post('/api/v1/auth/otp/verify', { phone: h.phoneA, code })).status).toBe(200)
  })

  it('a password reset at the root address is still guarded by the person’s UAT school (schools_for_user)', async () => {
    await setState(h, h.a.id, 'uat')
    const staff = await staffSignIn(h, h.a, 'T-002', ['teacher'])
    const root = new Browser(h.app)
    await root.open()
    expect((await root.post('/api/v1/auth/password/forgot', { identifier: staff.email })).status).toBeLessThan(300)
    expect(h.runtime.deps.auth.outbox!.latest(staff.email)?.code).toBeUndefined()
    expect(await messageLog(h, h.a.id)).toEqual([
      expect.objectContaining({ purpose: 'reset_code', status: 'suppressed_uat', test_mode: 'uat' }),
    ])
  })

  it('a live school’s codes are delivered as before (and logged)', async () => {
    const parent = new Browser(h.app, 'auth-b')
    await parent.open()
    await parent.post('/api/v1/auth/otp/request', { phone: h.phoneB })
    expect(lastCode(h, h.phoneB)).toMatch(/^\d{6}$/)
    expect((await messageLog(h, h.b.id)).map((r) => r.status)).toEqual(['delivered'])
  })
})

describe('the platform’s "Send test message to all staff and guardians"', () => {
  it('reaches only the whitelisted numbers; the rest are suppressed (UAT), in one batch, audited', async () => {
    await setState(h, h.a.id, 'uat')
    const { rows: staff } = await h.db.pool.query<{ phone: string }>(
      `SELECT phone FROM staff WHERE school_id = $1 ORDER BY employee_id LIMIT 1`,
      [h.a.id],
    )
    await setWhitelist(h, h.a.id, [h.phoneA, staff[0]!.phone])
    // The school has SMS on, with room under its monthly cap.
    await setChannels(h.a.id, ['sms'], 500_000)
    const r = await p.owner.post<TestMessageResult>(`/api/platform/schools/${h.a.id}/test-message`, {}, idem())
    expect(r.status, JSON.stringify(r.body)).toBe(200)
    // 4 staff with phones, and the guardians' distinct phones (4 students × 2).
    expect(r.body).toMatchObject({ recipients: 12, delivered: 2, suppressed: 10, failed: 0, testMode: 'uat' })
    const outbox = h.runtime.deps.auth.outbox!.list().filter((m) => m.purpose === 'test_message')
    expect(outbox.map((m) => m.to).sort()).toEqual([h.phoneA, staff[0]!.phone].sort())
    expect(outbox[0]!.text).toContain('Auth School A')

    const log = await p.owner.get<MessageLogPage>(`/api/platform/schools/${h.a.id}/messages?batch=${r.body.batchId}`)
    expect(log.body.counts).toEqual({
      delivered: 2,
      suppressed_uat: 10,
      suppressed_channel_off: 0,
      suppressed_cap: 0,
      suppressed_staging: 0,
      suppressed_consent: 0,
      failed: 0,
    })
    expect(log.body.entries).toHaveLength(12)
    const suppressed = await p.owner.get<MessageLogPage>(
      `/api/platform/schools/${h.a.id}/messages?status=suppressed_uat&limit=4`,
    )
    expect(suppressed.body.entries).toHaveLength(4)
    expect(suppressed.body.nextCursor).toBeTruthy()
    const next = await p.owner.get<MessageLogPage>(
      `/api/platform/schools/${h.a.id}/messages?status=suppressed_uat&limit=4&cursor=${suppressed.body.nextCursor}`,
    )
    expect(next.body.entries.map((e) => e.id)).not.toContain(suppressed.body.entries[0]!.id)

    const { rows } = await h.db.pool.query(
      `SELECT actor_type, after FROM platform_audit WHERE school_id = $1 AND action = 'school.test_message_sent'`,
      [h.a.id],
    )
    expect(rows).toEqual([
      { actor_type: 'platform', after: expect.objectContaining({ recipients: 12, delivered: 2, suppressed: 10 }) },
    ])
  })

  it('never uses a paid channel the school has off: email when the person has one, else suppressed (channel off)', async () => {
    await setState(h, h.a.id, 'uat')
    const { rows: staff } = await h.db.pool.query<{ phone: string; email: string }>(
      `SELECT phone, email FROM staff WHERE school_id = $1 ORDER BY employee_id LIMIT 1`,
      [h.a.id],
    )
    // SMS and WhatsApp off (Settings: no paid channels). The whitelist has a guardian's phone and a staff email.
    await setWhitelist(h, h.a.id, [h.phoneA, staff[0]!.phone], [staff[0]!.email])
    const r = await p.owner.post<TestMessageResult>(`/api/platform/schools/${h.a.id}/test-message`, {}, idem())
    expect(r.status, JSON.stringify(r.body)).toBe(200)
    const log = await messageLog(h, h.a.id)
    // Nothing went by SMS at all, even to the whitelisted phones.
    expect(log.filter((m) => m.channel === 'sms' && m.status === 'delivered')).toEqual([])
    // Guardians have no email: suppressed because the channel is off. Staff fell back to email; the UAT whitelist
    // still applies on top (only the whitelisted address got it).
    expect(log.filter((m) => m.status === 'suppressed_channel_off')).toHaveLength(8)
    expect(log.filter((m) => m.channel === 'email' && m.status === 'delivered')).toHaveLength(1)
    expect(log.filter((m) => m.channel === 'email' && m.status === 'suppressed_uat')).toHaveLength(3)
    const outbox = h.runtime.deps.auth.outbox!.list().filter((m) => m.purpose === 'test_message')
    expect(outbox.map((m) => [m.channel, m.to])).toEqual([['email', staff[0]!.email]])
    expect(r.body).toMatchObject({ delivered: 1, suppressedUat: 3, suppressedChannelOff: 8, suppressedCap: 0 })
  })

  it('two people whose SMS falls back to the same email get it once', async () => {
    await setState(h, h.a.id, 'uat')
    await setWhitelist(h, h.a.id, [], ['shared@family.in'])
    const fallback = (phone: string): OutboundMessage => ({
      ...sms(phone),
      recipient: { phone, email: 'shared@family.in' },
    })
    const r = await gateway.dispatch([fallback('+919000000011'), fallback('+919000000012')], {
      scope: { schools: [h.a.id] },
    })
    expect(r).toMatchObject({ delivered: 1, suppressed: 0 })
    expect(sent.map((m) => [m.channel, m.to])).toEqual([['email', 'shared@family.in']])
  })

  it('stops paid school messages at the monthly cap (a zero cap allows none), logged as suppressed (cap)', async () => {
    await setState(h, h.a.id, 'uat')
    await setWhitelist(h, h.a.id, [h.phoneA])
    await setChannels(h.a.id, ['sms'], 0)
    const r = await p.owner.post<TestMessageResult>(`/api/platform/schools/${h.a.id}/test-message`, {}, idem())
    expect(r.status).toBe(200)
    expect(r.body.delivered).toBe(0)
    const log = await messageLog(h, h.a.id)
    expect(log.filter((m) => m.status === 'suppressed_cap').map((m) => m.recipient_masked)).toEqual([
      `••••${h.phoneA.slice(-4)}`,
    ])
  })

  it('system messages ignore the school’s channels and cap: a code still goes by SMS with every paid channel off', async () => {
    await setState(h, h.a.id, 'uat')
    await setWhitelist(h, h.a.id, [h.phoneA])
    await setChannels(h.a.id, [], 0)
    const parent = new Browser(h.app, 'auth-a')
    await parent.open()
    await parent.post('/api/v1/auth/otp/request', { phone: h.phoneA })
    expect(lastCode(h, h.phoneA)).toMatch(/^\d{6}$/)
    expect((await messageLog(h, h.a.id)).map((m) => [m.channel, m.status])).toEqual([['sms', 'delivered']])
  })

  it('is refused for a live school (it would message real people), for support, and for school sessions', async () => {
    const live = await p.owner.post(`/api/platform/schools/${h.b.id}/test-message`, {}, idem())
    expect(live.status).toBe(409)
    expect(await messageLog(h, h.b.id)).toEqual([])
    await setState(h, h.b.id, 'uat')
    expect((await p.support.post(`/api/platform/schools/${h.b.id}/test-message`, {}, idem())).status).toBe(403)
    const admin = await staffSignIn(h, h.b, 'N-001', ['admin'])
    expect((await admin.browser.post(`/api/platform/schools/${h.b.id}/test-message`, {}, idem())).status).toBe(401)
    expect((await admin.browser.get(`/api/platform/schools/${h.b.id}/messages`)).status).toBe(401)
    expect(await messageLog(h, h.b.id)).toEqual([])
  })

  it('the message log of an unknown school is a 404', async () => {
    expect((await p.owner.get('/api/platform/schools/00000000-0000-4000-8000-000000000000/messages')).status).toBe(404)
  })
})

describe('the "Test mode" banner (GET /api/v1/school)', () => {
  it('says test mode to every user of a school in UAT or Handover, and nothing to a live one', async () => {
    const admin = await staffSignIn(h, h.c, 'N-001', ['admin'])
    const teacher = await staffSignIn(h, h.c, 'T-001', ['teacher'])
    for (const [state, mode] of [
      ['uat', 'uat'],
      ['handover', 'handover'],
      ['live', null],
    ] as const) {
      await setState(h, h.c.id, state)
      for (const who of [admin, teacher]) {
        const r = await who.browser.get<SchoolStatus>('/api/v1/school')
        expect(r.body, state).toMatchObject({ testMode: mode, paymentMode: 'test' })
      }
    }
  })
})

describe('payment gateway test mode', () => {
  it('the platform may configure live, but UAT and Handover force test mode, enforced by the database', async () => {
    await setState(h, h.c.id, 'uat')
    const put = await p.owner.request<PlatformSchoolSettingsView>(
      'PUT',
      `/api/platform/schools/${h.c.id}/settings`,
      { paymentMode: 'live' },
      idem(),
    )
    expect(put.status, JSON.stringify(put.body)).toBe(200)
    expect(put.body).toMatchObject({ settings: { paymentMode: 'live' }, paymentModeEffective: 'test' })
    expect(await withSchool(h.appDb, h.c.id, paymentModeFor)).toBe('test')
    // Live but never signed off (seeded or inserted live): still test.
    await setState(h, h.c.id, 'live')
    expect(await withSchool(h.appDb, h.c.id, paymentModeFor)).toBe('test')
    const signer = (await h.db.pool.query('SELECT id FROM users LIMIT 1')).rows[0].id
    await h.db.pool.query('UPDATE schools SET handover_signed_at = now(), handover_signed_by = $2 WHERE id = $1', [
      h.c.id,
      signer,
    ])
    expect(await withSchool(h.appDb, h.c.id, paymentModeFor)).toBe('live')
    // Every state, configured live or test: the generated column agrees with shared/uat.ts.
    for (const state of LIFECYCLE_STATES) {
      for (const configured of ['test', 'live'] as const) {
        await h.db.pool.query('UPDATE schools SET lifecycle_state = $2, payment_mode = $3 WHERE id = $1', [
          h.c.id,
          state,
          configured,
        ])
        const { rows } = await h.db.pool.query('SELECT payment_mode_effective AS m FROM schools WHERE id = $1', [
          h.c.id,
        ])
        expect(rows[0].m, `${state} ${configured}`).toBe(effectivePaymentMode(state, false, configured, true))
      }
    }
    await h.db.pool.query(
      `UPDATE schools SET payment_mode = 'test', handover_signed_at = NULL, handover_signed_by = NULL WHERE id = $1`,
      [h.c.id],
    )
  })

  it('nobody can write the effective mode, and app_user can’t change the configured one', async () => {
    const asPlatform = await h.db.platformPool
      .query(`UPDATE schools SET payment_mode_effective = 'live' WHERE id = $1`, [h.c.id])
      .catch((e: Error) => e)
    expect(asPlatform).toBeInstanceOf(Error)
    const asApp = await withSchool(h.appDb, h.c.id, ({ tx }) =>
      tx.execute(`UPDATE schools SET payment_mode = 'live'` as never),
    ).catch((e: Error) => e)
    expect(asApp).toBeInstanceOf(Error)
  })
})
