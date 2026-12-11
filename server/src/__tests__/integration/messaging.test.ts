// The messaging service (Prompt 21; PRD COM-3, COM-4, COM-5, AUTH-1) against Postgres: what each send costs and bills
// (message_log), the monthly cap at 79%, 80% and 100% with the admins' warning, the UAT and staging guards on every
// channel, the platform templates per language, the sign-in code's WhatsApp → SMS fallback, and the delivery
// callbacks. Every transport here is a recording fake: nothing reaches a real provider.
import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { DELIVERY_STATUSES, nextDeliveryStatus, type DeliveryStatus } from '@shared/messaging'
import { GatewayOtpSender } from '../../auth/otp-sender'
import { MessageGateway, type OutboundMessage } from '../../messaging/gateway'
import { messagingKeys, recipientHash } from '../../messaging/mask'
import { LogCallbackVerifier } from '../../messaging/providers'
import type { TransmitReceipt, Transmission, Transport } from '../../messaging/transports'
import { createAuthHarness, type Harness } from './auth-harness'
import { setState, setWhitelist } from './platform-harness'

let h: Harness
const sent: Transmission[] = []

/** A provider that really "sends" (live), at a fixed price, recording what it was handed. */
function liveTransport(costPaise: number, name = 'fake'): Transport {
  return {
    live: true,
    quotePaise: () => costPaise,
    transmit: async (m): Promise<TransmitReceipt> => {
      sent.push(m)
      return { provider: name, providerMessageId: randomUUID(), costPaise }
    },
  }
}
const stub: Transport = {
  transmit: async (m) => {
    sent.push(m)
    return { provider: 'log', providerMessageId: randomUUID(), costPaise: 0 }
  },
}

function gatewayWith(
  transports: Partial<Record<'sms' | 'whatsapp' | 'email' | 'push', Transport>>,
  extra: { outboundAllowlist?: { phones: string[]; emails: string[] } } = {},
): MessageGateway {
  return new MessageGateway({
    db: h.appDb,
    transport: stub,
    channelTransports: transports,
    log: h.runtime.deps.log,
    now: () => h.runtime.clock.now(),
    recipientKey: KEY,
    ...extra,
  })
}

const KEY = messagingKeys('messaging-test-secret-at-least-32-bytes-long').recipient
const PHONE = '+919845022187'
const OTHER = '+919000000001'

const paidSms = (phone: string, purpose: OutboundMessage['purpose'] = 'substitution'): OutboundMessage => ({
  channel: 'sms',
  to: phone,
  recipient: { phone },
  purpose,
  text: 'hello',
  // A wired SMS or WhatsApp provider sends only registered templates (beforeAll registers the seeded ones).
  template: { key: 'circular', vars: { school: 'Aarambh', title: 'Hello', link: 'https://x.test' } },
})

/** The school's paid channels, monthly cap and markup, as Settings saves them. */
const setMessaging = (schoolId: string, channels: string[], capPaise: number, markupPct = 20) =>
  h.db.pool.query(
    'UPDATE schools SET messaging_channels = $2, messaging_cap_paise = $3, messaging_markup_pct = $4 WHERE id = $1',
    [schoolId, channels, capPaise, markupPct],
  )

/** Spend already billed this month (or at `at`), as an earlier paid send would have logged it. */
const seedSpend = (schoolId: string, billedPaise: number, at = h.runtime.clock.now()) =>
  h.db.pool.query(
    `INSERT INTO message_log (id, school_id, created_at, channel, purpose, recipient_masked, status, provider,
                              provider_cost_paise, markup_pct, billed_paise)
     VALUES (gen_random_uuid(), $1, $2, 'sms', 'substitution', '••••0000', 'delivered', 'fake', 0, 20, $3)`,
    [schoolId, at, billedPaise],
  )

interface LogRow {
  channel: string
  purpose: string
  status: string
  provider: string | null
  provider_message_id: string | null
  provider_cost_paise: string
  markup_pct: number | null
  billed_paise: string
  recipient_hash: string | null
  template_key: string | null
  delivery_status: string | null
}

async function rows(schoolId: string): Promise<LogRow[]> {
  const { rows } = await h.db.pool.query<LogRow>(
    `SELECT m.channel, m.purpose, m.status, m.provider, m.provider_message_id, m.provider_cost_paise::text,
            m.markup_pct, m.billed_paise::text, m.recipient_hash, t.key AS template_key, m.delivery_status
       FROM message_log m LEFT JOIN platform_message_templates t ON t.id = m.template_id
      WHERE m.school_id = $1 AND m.recipient_masked <> '••••0000'
      ORDER BY m.created_at, m.id`,
    [schoolId],
  )
  return rows
}

/** Rows written at the same (fixed) time have no order: compare them as a set. */
const asSet = (items: unknown[][]) => items.map((i) => JSON.stringify(i)).sort()

async function capWarnings(schoolId: string): Promise<{ user_id: string; title_vars: Record<string, string> }[]> {
  const { rows } = await h.db.pool.query(
    `SELECT user_id, title_vars FROM notifications WHERE school_id = $1 AND title_key = 'notice.messagingCap'`,
    [schoolId],
  )
  return rows
}

let adminA: string
/** Set while a test checks that a school's spend lock is free during a send. */
let lockFree: (() => Promise<boolean>) | undefined

beforeAll(async () => {
  h = await createAuthHarness()
  adminA = randomUUID()
  await h.db.pool.query(`INSERT INTO users (id, name, email) VALUES ($1, 'Asha Admin', 'asha@msg.test')`, [adminA])
  await h.db.pool.query(
    `INSERT INTO user_roles (id, school_id, user_id, role, scope) VALUES (gen_random_uuid(), $1, $2, 'admin', 'school')`,
    [h.a.id, adminA],
  )
  // As if the seeded templates were registered with DLT and approved by Meta (they ship with no ids).
  await h.db.pool.query(
    `UPDATE platform_message_templates
        SET dlt_template_id = '1207160000000000001', whatsapp_template_name = 'zocampus_' || key,
            whatsapp_language = language`,
  )
}, 120_000)

afterAll(async () => {
  await h?.close()
}, 30_000)

beforeEach(async () => {
  sent.length = 0
  await h.db.pool.query('DELETE FROM message_log')
  await h.db.pool.query(`DELETE FROM notifications WHERE title_key = 'notice.messagingCap'`)
  for (const s of [h.a, h.b, h.c]) {
    await setState(h, s.id, 'live')
    await setWhitelist(h, s.id, [])
    await setMessaging(s.id, [], 0)
  }
})

describe('billing: each send logs its provider cost and billed amount', () => {
  it('bills a paid school message at cost plus markup, rounded half up, and logs the provider and its id', async () => {
    await setMessaging(h.a.id, ['sms'], 100_000, 20)
    const gateway = gatewayWith({ sms: liveTransport(13) })
    const result = await gateway.dispatch([paidSms(PHONE)], { scope: { schools: [h.a.id] } })
    expect(result).toMatchObject({ delivered: 1, billedPaise: 16 })
    const [row] = await rows(h.a.id)
    expect(row).toMatchObject({
      status: 'delivered',
      provider: 'fake',
      provider_cost_paise: '13',
      markup_pct: 20,
      billed_paise: '16', // 13 × 1.2 = 15.6 → 16
      recipient_hash: recipientHash(KEY, PHONE),
    })
    expect(row!.provider_message_id).toMatch(/^[0-9a-f-]{36}$/)
  })

  it('bills nothing for a free send (the logging stub), and never stores the address', async () => {
    await setMessaging(h.a.id, ['sms'], 100_000, 20)
    const gateway = gatewayWith({})
    await gateway.dispatch([paidSms(PHONE)], { scope: { schools: [h.a.id] } })
    const [row] = await rows(h.a.id)
    expect(row).toMatchObject({ status: 'delivered', provider: 'log', provider_cost_paise: '0', billed_paise: '0' })
    const { rows: raw } = await h.db.pool.query(`SELECT row_to_json(m)::text AS j FROM message_log m`)
    expect(raw.map((r) => r.j).join()).not.toContain('9845022187')
  })

  it('records a sign-in code’s cost as the platform’s, never billed to the school', async () => {
    await setMessaging(h.a.id, [], 0) // no paid channels, no cap: codes still go
    const gateway = gatewayWith({ sms: liveTransport(13) })
    await gateway.dispatch([{ ...paidSms(PHONE, 'sign_in_code'), code: '123456' }], { scope: { schools: [h.a.id] } })
    expect(await rows(h.a.id)).toMatchObject([
      { status: 'delivered', provider_cost_paise: '13', markup_pct: null, billed_paise: '0' },
    ])
  })

  it('applies the school’s own markup', async () => {
    await setMessaging(h.a.id, ['whatsapp'], 100_000, 50)
    const gateway = gatewayWith({ whatsapp: liveTransport(25) })
    await gateway.dispatch([{ ...paidSms(PHONE), channel: 'whatsapp' }], { scope: { schools: [h.a.id] } })
    expect(await rows(h.a.id)).toMatchObject([{ provider_cost_paise: '25', markup_pct: 50, billed_paise: '38' }]) // 37.5
  })
})

describe('the monthly cap', () => {
  const CAP = 10_000 // ₹100

  it('at 79% sends and does not warn', async () => {
    await setMessaging(h.a.id, ['sms'], CAP)
    await seedSpend(h.a.id, 7_884) // + 16 = 7,900: 79%
    const result = await gatewayWith({ sms: liveTransport(13) }).dispatch([paidSms(PHONE)], {
      scope: { schools: [h.a.id] },
    })
    expect(result.delivered).toBe(1)
    expect(await capWarnings(h.a.id)).toEqual([])
  })

  it('at 80% warns the admins once a month, however many sends follow', async () => {
    await setMessaging(h.a.id, ['sms'], CAP)
    await seedSpend(h.a.id, 7_984) // + 16 = 8,000: exactly 80%
    const gateway = gatewayWith({ sms: liveTransport(13) })
    await gateway.dispatch([paidSms(PHONE)], { scope: { schools: [h.a.id] } })
    expect(await capWarnings(h.a.id)).toEqual([{ user_id: adminA, title_vars: { percent: '80', cap: '₹100' } }])
    // More sends the same month: still one warning (idempotent), and the sends still go.
    const again = await gateway.dispatch([paidSms(OTHER)], { scope: { schools: [h.a.id] } })
    expect(again.delivered).toBe(1)
    expect(await capWarnings(h.a.id)).toHaveLength(1)
    // The warning is the bell's (in-app only): never pushed.
    const { rows: pushed } = await h.db.pool.query(
      `SELECT pushed_at, link, module FROM notifications WHERE title_key = 'notice.messagingCap'`,
    )
    expect(pushed).toEqual([{ pushed_at: null, link: '/admin/settings?section=integrations', module: 'com' }])
  })

  it('counts only this IST month: last month’s spend is gone at IST midnight', async () => {
    await setMessaging(h.a.id, ['sms'], CAP)
    // 30 Sep 23:59 IST: September. TEST_NOW is 2 Oct.
    await seedSpend(h.a.id, CAP, new Date('2026-09-30T18:29:59Z'))
    const result = await gatewayWith({ sms: liveTransport(13) }).dispatch([paidSms(PHONE)], {
      scope: { schools: [h.a.id] },
    })
    expect(result.delivered).toBe(1)
    expect(await capWarnings(h.a.id)).toEqual([])
  })

  it('at 100% falls back to push only: paid messages stop, push still goes, sign-in codes still go', async () => {
    await setMessaging(h.a.id, ['sms'], CAP)
    await seedSpend(h.a.id, CAP)
    const gateway = gatewayWith({ sms: liveTransport(13), push: liveTransport(0, 'webpush') })
    const result = await gateway.dispatch(
      [
        paidSms(PHONE),
        {
          channel: 'push',
          to: randomUUID(),
          recipient: { phone: PHONE },
          purpose: 'absent_alert',
          title: 'Attendance alert',
          text: 'x',
          push: { endpoint: 'https://fcm.googleapis.com/fcm/send/x', p256dh: 'k'.repeat(87), auth: 'a'.repeat(22) },
        },
      ],
      { scope: { schools: [h.a.id] } },
    )
    expect(result.byStatus).toMatchObject({ suppressed_cap: 1, delivered: 1 })
    expect(sent.map((m) => m.channel)).toEqual(['push'])
    // A sign-in code is exempt from the cap.
    await gateway.dispatch([{ ...paidSms(PHONE, 'sign_in_code'), code: '123456' }], { scope: { schools: [h.a.id] } })
    expect(sent.map((m) => m.channel)).toEqual(['push', 'sms'])
    expect(asSet((await rows(h.a.id)).map((r) => [r.channel, r.purpose, r.status]))).toEqual(
      asSet([
        ['sms', 'substitution', 'suppressed_cap'],
        ['push', 'absent_alert', 'delivered'],
        ['sms', 'sign_in_code', 'delivered'],
      ]),
    )
  })

  it('never overshoots within a batch: a message goes only while its billed amount fits', async () => {
    await setMessaging(h.a.id, ['sms'], 50)
    const phones = ['+919000000011', '+919000000012', '+919000000013', '+919000000014', '+919000000015']
    const result = await gatewayWith({ sms: liveTransport(13) }).dispatch(
      phones.map((p) => paidSms(p)),
      { scope: { schools: [h.a.id] } },
    )
    // 16 + 16 + 16 = 48; a fourth would make 64 > 50.
    expect(result.byStatus).toMatchObject({ delivered: 3, suppressed_cap: 2 })
    expect(result.billedPaise).toBe(48)
    const { rows: total } = await h.db.pool.query(
      'SELECT sum(billed_paise)::int AS n FROM message_log WHERE school_id = $1',
      [h.a.id],
    )
    expect(total[0].n).toBe(48)
    expect(await capWarnings(h.a.id)).toHaveLength(1) // 48 of 50 is past 80%
  })

  it('never overshoots across concurrent dispatches, and holds no transaction while a provider answers', async () => {
    await setMessaging(h.a.id, ['sms'], 160) // room for 10 messages at 16
    // A slow provider: while it works, the school's spend lock must be free (no transaction waits on a provider).
    let lockedWhileSending = 0
    const slow: Transport = {
      live: true,
      quotePaise: () => 13,
      transmit: async (m) => {
        if (lockFree) lockedWhileSending += (await lockFree()) ? 0 : 1
        await new Promise((r) => setTimeout(r, 15))
        sent.push(m)
        return { provider: 'fake', providerMessageId: randomUUID(), costPaise: 13 }
      },
    }
    const gateway = gatewayWith({ sms: slow })
    const batches = [0, 1, 2, 3].map((b) =>
      gateway.dispatch(
        [0, 1, 2, 3, 4].map((i) => paidSms(`+9190000${b}${i}000`)),
        { scope: { schools: [h.a.id] } },
      ),
    )
    const results = await Promise.all(batches)
    expect(results.reduce((n, r) => n + r.delivered, 0)).toBe(10)
    expect(results.reduce((n, r) => n + r.byStatus.suppressed_cap, 0)).toBe(10)
    const { rows: total } = await h.db.pool.query(
      'SELECT sum(billed_paise)::int AS n FROM message_log WHERE school_id = $1',
      [h.a.id],
    )
    expect(total[0].n).toBe(160)
    // While one dispatch alone is with its provider, no app_user transaction is open (none holds the lock or a row).
    // One dispatch alone: while it is with its provider, its school's spend lock is free.
    await setMessaging(h.b.id, ['sms'], 160)
    lockFree = async () => {
      const client = await h.db.pool.connect()
      try {
        const key = `messaging-spend:${h.b.id}`
        const { rows } = await client.query('SELECT pg_try_advisory_lock(hashtextextended($1, 0)) AS ok', [key])
        if (rows[0].ok) await client.query('SELECT pg_advisory_unlock(hashtextextended($1, 0))', [key])
        return rows[0].ok as boolean
      } finally {
        client.release()
      }
    }
    await gatewayWith({ sms: slow }).dispatch([paidSms('+919000000099')], { scope: { schools: [h.b.id] } })
    lockFree = undefined
    expect(sent.length).toBe(11)
    expect(lockedWhileSending).toBe(0)
    // Every hold was released once its rows were written.
    const { rows: holds } = await h.db.pool.query('SELECT count(*)::int AS n FROM messaging_spend_holds')
    expect(holds[0].n).toBe(0)
  })

  it('counts a live hold (a dispatch still sending) against the cap, and ignores an expired one', async () => {
    await setMessaging(h.a.id, ['sms'], 100)
    const hold = (amount: number, expiresInMs: number) =>
      h.db.pool.query(
        `INSERT INTO messaging_spend_holds (id, school_id, amount_paise, created_at, expires_at)
         VALUES (gen_random_uuid(), $1, $2, $3::timestamptz - interval '1 minute',
                 $3::timestamptz + $4 * interval '1 millisecond')`,
        [h.a.id, amount, h.runtime.clock.now(), expiresInMs],
      )
    await hold(90, 60_000)
    const gateway = gatewayWith({ sms: liveTransport(13) })
    expect((await gateway.dispatch([paidSms(PHONE)], { scope: { schools: [h.a.id] } })).byStatus.suppressed_cap).toBe(1)
    await h.db.pool.query('DELETE FROM messaging_spend_holds')
    await hold(90, -1) // expired: a dispatch that died long ago
    expect((await gateway.dispatch([paidSms(PHONE)], { scope: { schools: [h.a.id] } })).delivered).toBe(1)
    const { rows } = await h.db.pool.query('SELECT count(*)::int AS n FROM messaging_spend_holds')
    expect(rows[0].n).toBe(0) // the expired hold was cleared
  })

  it('bills at most the estimate the cap approved, and doesn’t believe an absurd cost', async () => {
    await setMessaging(h.a.id, ['sms'], 100_000)
    const over = (cost: number): Transport => ({
      live: true,
      quotePaise: () => 13,
      transmit: async () => ({ provider: 'fake', providerMessageId: randomUUID(), costPaise: cost }),
    })
    await gatewayWith({ sms: over(20) }).dispatch([paidSms(PHONE)], { scope: { schools: [h.a.id] } })
    await gatewayWith({ sms: over(5_000_000) }).dispatch([paidSms(OTHER)], { scope: { schools: [h.a.id] } })
    expect(asSet((await rows(h.a.id)).map((r) => [r.provider_cost_paise, r.billed_paise]))).toEqual(
      asSet([
        ['20', '16'], // 20 × 1.2 = 24, but the cap approved 16
        ['13', '16'], // ₹50,000 isn't believed: the quote is recorded
      ]),
    )
  })

  it('logs (and bills) a send whatever a provider puts in its receipt', async () => {
    await setMessaging(h.a.id, ['sms'], 100_000)
    const odd = (receipt: TransmitReceipt): Transport => ({
      live: true,
      quotePaise: () => 13,
      transmit: async () => receipt,
    })
    const scope = { scope: { schools: [h.a.id] as [string] } }
    await gatewayWith({ sms: odd({ provider: 'Bad Name', providerMessageId: 'x', costPaise: 13 }) }).dispatch(
      [paidSms(PHONE)],
      scope,
    )
    await gatewayWith({ sms: odd({ provider: 'fake', providerMessageId: '   ', costPaise: 13 }) }).dispatch(
      [paidSms(OTHER)],
      scope,
    )
    await gatewayWith({ sms: odd({ provider: 'fake', providerMessageId: 'same', costPaise: 13 }) }).dispatch(
      [paidSms('+919000000005'), paidSms('+919000000006')],
      scope,
    )
    expect(asSet((await rows(h.a.id)).map((r) => [r.provider, r.provider_message_id, r.billed_paise]))).toEqual(
      asSet([
        [null, null, '16'],
        ['fake', null, '16'],
        ['fake', 'same', '16'],
        ['fake', 'same', '16'],
      ]),
    )
  })

  it('keeps one school’s spend and warning away from another', async () => {
    await setMessaging(h.a.id, ['sms'], CAP)
    await setMessaging(h.b.id, ['sms'], CAP)
    await seedSpend(h.b.id, CAP)
    const result = await gatewayWith({ sms: liveTransport(13) }).dispatch([paidSms(PHONE)], {
      scope: { schools: [h.a.id] },
    })
    expect(result.delivered).toBe(1)
    expect(await capWarnings(h.b.id)).toEqual([])
  })
})

describe('the UAT guard holds on every channel, wired or not', () => {
  const pushMessage = (phone: string): OutboundMessage => ({
    channel: 'push',
    to: randomUUID(),
    recipient: { phone },
    purpose: 'absent_alert',
    title: 't',
    text: 'x',
    push: { endpoint: 'https://fcm.googleapis.com/fcm/send/x', p256dh: 'k'.repeat(87), auth: 'a'.repeat(22) },
  })
  const cases: [string, (to: string) => OutboundMessage][] = [
    ['sms', (p) => paidSms(p)],
    ['whatsapp', (p) => ({ ...paidSms(p), channel: 'whatsapp' })],
    [
      'email',
      (p) => ({
        channel: 'email',
        to: p === PHONE ? 'qa@school.in' : 'parent@gmail.com',
        recipient: { email: p === PHONE ? 'qa@school.in' : 'parent@gmail.com' },
        purpose: 'substitution',
        text: 'hello',
      }),
    ],
    ['push', pushMessage],
  ]
  for (const [channel, make] of cases) {
    it(`${channel}: a non-whitelisted recipient in UAT never reaches the provider`, async () => {
      await setState(h, h.a.id, 'uat')
      await setWhitelist(h, h.a.id, [PHONE], ['qa@school.in'])
      await setMessaging(h.a.id, ['sms', 'whatsapp'], 100_000)
      const gateway = gatewayWith({ [channel]: liveTransport(13) })
      const result = await gateway.dispatch([make(OTHER), make(PHONE)], { scope: { schools: [h.a.id] } })
      expect(result.byStatus).toMatchObject({ suppressed_uat: 1, delivered: 1 })
      expect(sent).toHaveLength(1)
      if (channel !== 'push') expect(sent[0]!.to).toBe(make(PHONE).to)
      expect(asSet((await rows(h.a.id)).map((r) => [r.channel, r.status]))).toEqual(
        asSet([
          [channel, 'suppressed_uat'],
          [channel, 'delivered'],
        ]),
      )
    })
  }

  it('also holds a sign-in code to a non-whitelisted phone in UAT', async () => {
    await setState(h, h.a.id, 'uat')
    await setWhitelist(h, h.a.id, [PHONE])
    const gateway = gatewayWith({ sms: liveTransport(13), whatsapp: liveTransport(10) })
    await new GatewayOtpSender(gateway).deliver({
      channel: 'sms',
      to: OTHER,
      purpose: 'sign_in_code',
      code: '123456',
      schoolIds: [h.a.id],
    })
    expect(sent).toEqual([])
    expect((await rows(h.a.id)).map((r) => [r.channel, r.status])).toEqual([['whatsapp', 'suppressed_uat']])
  })
})

describe('the staging guard: a real provider reaches only OUTBOUND_ALLOWLIST', () => {
  const allow = { phones: [PHONE], emails: ['qa@school.in'] }

  for (const channel of ['sms', 'whatsapp', 'email'] as const) {
    it(`${channel}: a live school on staging still can't reach anyone off the allowlist`, async () => {
      await setMessaging(h.a.id, ['sms', 'whatsapp'], 100_000)
      const gateway = gatewayWith({ [channel]: liveTransport(13) }, { outboundAllowlist: allow })
      const to = (p: string) =>
        channel === 'email'
          ? ({
              channel,
              to: p === PHONE ? 'qa@school.in' : 'real.parent@gmail.com',
              recipient: { email: p === PHONE ? 'qa@school.in' : 'real.parent@gmail.com' },
              purpose: 'substitution',
              text: 'x',
            } satisfies OutboundMessage)
          : { ...paidSms(p), channel }
      const result = await gateway.dispatch([to(OTHER), to(PHONE)], { scope: { schools: [h.a.id] } })
      expect(result.byStatus).toMatchObject({ suppressed_staging: 1, delivered: 1 })
      expect(sent).toHaveLength(1)
      expect(asSet((await rows(h.a.id)).map((r) => [r.status]))).toEqual(asSet([['suppressed_staging'], ['delivered']]))
    })
  }

  it('leaves the logging stub alone (nothing real is sent), so staging’s "code from the log" still works', async () => {
    const gateway = gatewayWith({}, { outboundAllowlist: { phones: [], emails: [] } })
    await gateway.dispatch([{ ...paidSms(OTHER, 'sign_in_code'), code: '123456' }], { scope: { schools: [h.a.id] } })
    expect(sent.map((m) => m.to)).toEqual([OTHER])
  })
})

describe('the guards check the address really used', () => {
  it('a recipient that disagrees with the address can’t slip past the UAT whitelist or the staging allowlist', async () => {
    await setState(h, h.a.id, 'uat')
    await setWhitelist(h, h.a.id, [PHONE])
    await setMessaging(h.a.id, ['sms'], 100_000)
    const lying: OutboundMessage = { ...paidSms(OTHER), recipient: { phone: PHONE } }
    const uat = await gatewayWith({ sms: liveTransport(13) }).dispatch([lying], { scope: { schools: [h.a.id] } })
    expect(uat.byStatus.suppressed_uat).toBe(1)
    await setState(h, h.a.id, 'live')
    const staging = await gatewayWith(
      { sms: liveTransport(13) },
      { outboundAllowlist: { phones: [PHONE], emails: [] } },
    ).dispatch([lying], { scope: { schools: [h.a.id] } })
    expect(staging.byStatus.suppressed_staging).toBe(1)
    expect(sent).toEqual([])
  })

  it('a wired SMS provider never gets a message without a registered template: email, else none (a code fails)', async () => {
    await setMessaging(h.a.id, ['sms'], 100_000)
    const result = await gatewayWith({ sms: liveTransport(13) }).dispatch(
      [
        { ...paidSms(PHONE), template: undefined, recipient: { phone: PHONE, email: 'asha@school.in' } },
        { ...paidSms(OTHER), template: undefined },
        { ...paidSms('+919000000007', 'sign_in_code'), code: '1', template: undefined },
      ],
      { scope: { schools: [h.a.id] } },
    )
    expect(result.byStatus).toMatchObject({ delivered: 1, suppressed_channel_off: 1, failed: 1 })
    expect(sent.map((m) => [m.channel, m.to])).toEqual([['email', 'asha@school.in']])
  })
})

describe('the platform templates', () => {
  const alert = (language: string): OutboundMessage => ({
    ...paidSms(PHONE, 'absent_alert'),
    template: { key: 'absent_alert', vars: { student_name: 'Ananya', date: '2 Oct', school: 'Aarambh' } },
    language,
  })

  it('reach the provider in the person’s language, with English as the fallback, and are logged by id', async () => {
    await setMessaging(h.a.id, ['sms'], 100_000)
    const gateway = gatewayWith({ sms: liveTransport(13) })
    await gateway.dispatch([alert('hi')], { scope: { schools: [h.a.id] } })
    await gateway.dispatch([{ ...alert('kn'), to: OTHER, recipient: { phone: OTHER } }], {
      scope: { schools: [h.a.id] },
    })
    await gateway.dispatch([{ ...alert('ta'), to: '+919000000003', recipient: { phone: '+919000000003' } }], {
      scope: { schools: [h.a.id] },
    })
    await gateway.dispatch([{ ...alert('te'), to: '+919000000004', recipient: { phone: '+919000000004' } }], {
      scope: { schools: [h.a.id] },
    })
    expect(sent.map((m) => [m.template?.language, m.template?.text])).toEqual([
      [
        'hi',
        'प्रिय अभिभावक, Ananya को 2 Oct को अनुपस्थित दर्ज किया गया। यदि आपको इसकी जानकारी नहीं थी, तो कृपया Aarambh को फ़ोन करें।',
      ],
      [
        'kn',
        'ಆತ್ಮೀಯ ಪೋಷಕರೇ, 2 Oct ರಂದು ಗೈರುಹಾಜರು ಎಂದು ಗುರುತಿಸಲಾಗಿದೆ: Ananya. ಇದು ನಿಮಗೆ ತಿಳಿದಿಲ್ಲದಿದ್ದರೆ, ದಯವಿಟ್ಟು ಶಾಲೆಗೆ ಕರೆ ಮಾಡಿ: Aarambh.',
      ],
      ['en', 'Dear parent, Ananya was marked absent on 2 Oct. If you did not expect this, please call Aarambh.'],
      [
        'te',
        'ప్రియమైన తల్లిదండ్రులకు, 2 Oct న గైర్హాజరుగా నమోదు చేయబడింది: Ananya. ఇది మీకు తెలియకపోతే, దయచేసి పాఠశాలకు ఫోన్ చేయండి: Aarambh.',
      ],
    ])
    expect(sent[0]!.template?.params).toEqual(['Ananya', '2 Oct', 'Aarambh'])
    expect((await rows(h.a.id)).map((r) => r.template_key)).toEqual([
      'absent_alert',
      'absent_alert',
      'absent_alert',
      'absent_alert',
    ])
  })

  it('are read by every school and written by none (app_user and platform_app)', async () => {
    const { rows: seeded } = await h.db.appPool.query(
      `SELECT key, language FROM platform_message_templates ORDER BY key, language`,
    )
    expect(seeded.map((r) => `${r.key}:${r.language}`)).toEqual([
      'absent_alert:en',
      'absent_alert:hi',
      'absent_alert:kn',
      'absent_alert:te',
      'circular:en',
      'circular:hi',
      'circular:kn',
      'circular:te',
      'fee_reminder:en',
      'fee_reminder:hi',
      'fee_reminder:kn',
      'fee_reminder:te',
      'otp:en',
      'otp:hi',
      'otp:kn',
      'otp:te',
      'test_message:en',
    ])
    for (const pool of [h.db.appPool, h.db.platformPool]) {
      const write = await pool
        .query(`UPDATE platform_message_templates SET body = 'x'`)
        .catch((e: { code?: string }) => e.code)
      expect(write).toBe('42501')
    }
  })
})

describe('the sign-in code: WhatsApp first, SMS when WhatsApp fails', () => {
  const failing: Transport = {
    live: true,
    transmit: async () => {
      throw new Error('whatsapp: 503')
    },
  }

  it('falls back to SMS when WhatsApp can’t take it, both as the otp template, never billed', async () => {
    await setMessaging(h.a.id, [], 0)
    const gateway = gatewayWith({ whatsapp: failing, sms: liveTransport(15) })
    await new GatewayOtpSender(gateway).deliver({
      channel: 'sms',
      to: PHONE,
      purpose: 'sign_in_code',
      code: '482913',
      schoolIds: [h.a.id],
    })
    expect(sent.map((m) => [m.channel, m.template?.key, m.template?.text])).toEqual([
      ['sms', 'otp', '482913 is your ZoCampus sign-in code. Do not share it with anyone.'],
    ])
    expect(asSet((await rows(h.a.id)).map((r) => [r.channel, r.status, r.billed_paise, r.template_key]))).toEqual(
      asSet([
        ['whatsapp', 'failed', '0', 'otp'],
        ['sms', 'delivered', '0', 'otp'],
      ]),
    )
  })

  it('falls back to SMS when WhatsApp is wired before Meta approved the otp template', async () => {
    await h.db.pool.query(
      `UPDATE platform_message_templates SET whatsapp_template_name = NULL, whatsapp_language = NULL WHERE key = 'otp'`,
    )
    try {
      const gateway = gatewayWith({ whatsapp: liveTransport(11), sms: liveTransport(15) })
      await new GatewayOtpSender(gateway).deliver({
        channel: 'sms',
        to: PHONE,
        purpose: 'sign_in_code',
        code: '482913',
        schoolIds: [h.a.id],
      })
      expect(sent.map((m) => m.channel)).toEqual(['sms'])
      expect(asSet((await rows(h.a.id)).map((r) => [r.channel, r.status]))).toEqual(
        asSet([
          ['whatsapp', 'failed'],
          ['sms', 'delivered'],
        ]),
      )
    } finally {
      await h.db.pool.query(
        `UPDATE platform_message_templates SET whatsapp_template_name = 'zocampus_' || key, whatsapp_language = language
          WHERE key = 'otp'`,
      )
    }
  })

  it('uses WhatsApp alone when it takes the code', async () => {
    const gateway = gatewayWith({ whatsapp: liveTransport(11), sms: liveTransport(15) })
    await new GatewayOtpSender(gateway).deliver({
      channel: 'sms',
      to: PHONE,
      purpose: 'sign_in_code',
      code: '482913',
      schoolIds: [h.a.id],
    })
    expect(sent.map((m) => m.channel)).toEqual(['whatsapp'])
  })

  it('with only the logging stubs, goes on "sms" to the log as before', async () => {
    const gateway = gatewayWith({})
    expect(gateway.wired('whatsapp')).toBe(false)
    await new GatewayOtpSender(gateway).deliver({
      channel: 'sms',
      to: PHONE,
      purpose: 'sign_in_code',
      code: '482913',
      schoolIds: [h.a.id],
    })
    expect(sent.map((m) => [m.channel, m.code])).toEqual([['sms', '482913']])
  })
})

describe('delivery callbacks', () => {
  const verifier = () => new LogCallbackVerifier(messagingKeys(h.runtime.deps.config.auth.secret).logCallback)
  const post = (body: string, signature?: string, provider = 'log') =>
    h.app.request(`/api/webhooks/messaging/${provider}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(signature ? { 'x-stub-signature': signature } : {}) },
      body,
    })

  async function loggedSend(): Promise<string> {
    // Through the app's own gateway: the logging stub names each message (provider "log").
    await h.runtime.deps.messaging.gateway.dispatch([{ ...paidSms(PHONE, 'sign_in_code'), code: '1' }], {
      scope: { schools: [h.a.id] },
    })
    const [row] = await rows(h.a.id)
    return row!.provider_message_id!
  }

  it('moves the status forward on a signed report, ignores replays and late reports', async () => {
    const id = await loggedSend()
    const report = (status: DeliveryStatus) => JSON.stringify({ reports: [{ id, status, at: '2026-10-02T04:31:00Z' }] })
    const send = (status: DeliveryStatus) => post(report(status), verifier().sign(report(status)))
    expect(await (await send('delivered')).json()).toEqual({ updated: 1, unchanged: 0, unknown: 0 })
    expect(await (await send('delivered')).json()).toEqual({ updated: 0, unchanged: 1, unknown: 0 }) // replay
    expect(await (await send('sent')).json()).toEqual({ updated: 0, unchanged: 1, unknown: 0 }) // late
    expect(await (await send('read')).json()).toEqual({ updated: 1, unchanged: 0, unknown: 0 })
    expect(await (await send('failed')).json()).toEqual({ updated: 0, unchanged: 1, unknown: 0 }) // after delivery
    const [row] = await rows(h.a.id)
    expect(row!.delivery_status).toBe('read')
    const unknown = JSON.stringify({ reports: [{ id: randomUUID(), status: 'delivered' }] })
    expect(await (await post(unknown, verifier().sign(unknown))).json()).toEqual({
      updated: 0,
      unchanged: 0,
      unknown: 1,
    })
  })

  it('refuses an unsigned or wrongly signed report, a tampered body, and an unknown provider', async () => {
    const id = await loggedSend()
    const body = JSON.stringify({ reports: [{ id, status: 'delivered' }] })
    expect((await post(body)).status).toBe(401)
    expect((await post(body, `sha256=${'0'.repeat(64)}`)).status).toBe(401)
    const tampered = JSON.stringify({ reports: [{ id, status: 'read' }] })
    expect((await post(tampered, verifier().sign(body))).status).toBe(401)
    // Signed with another deployment's key.
    const other = new LogCallbackVerifier(messagingKeys('another-secret-that-is-32-bytes-long!!').logCallback)
    expect((await post(body, other.sign(body))).status).toBe(401)
    expect((await post(body, verifier().sign(body), 'twilio')).status).toBe(404)
    expect((await post(body, verifier().sign(body), '../x')).status).toBe(404)
    expect((await rows(h.a.id))[0]!.delivery_status).toBeNull()
    // A signed body that isn't a report, a report with a blank id, or bytes that aren't UTF-8.
    for (const junk of ['{"reports":"x"}', JSON.stringify({ reports: [{ id: '  ', status: 'read' }] })]) {
      expect((await post(junk, verifier().sign(junk))).status).toBe(400)
    }
    const bytes = new Uint8Array([0x7b, 0xff, 0x7d])
    const signed = await h.app.request('/api/webhooks/messaging/log', {
      method: 'POST',
      headers: { 'x-stub-signature': verifier().sign(bytes) },
      body: bytes,
    })
    expect(signed.status).toBe(400)
  })

  it('touches only the delivery status, through the one function: app_user still can’t UPDATE message_log', async () => {
    const write = await h.db.appPool.query(`UPDATE message_log SET billed_paise = 0`).catch((e) => e.code)
    expect(write).toBe('42501')
  })

  it('follows the same forward-only rule in the database as in shared/messaging.ts', async () => {
    const states: (DeliveryStatus | null)[] = [null, ...DELIVERY_STATUSES]
    for (const current of states) {
      for (const incoming of DELIVERY_STATUSES) {
        await h.db.pool.query('DELETE FROM message_log')
        const id = randomUUID()
        await h.db.pool.query(
          `INSERT INTO message_log (id, school_id, created_at, channel, purpose, recipient_masked, status, provider,
                                    provider_message_id, delivery_status, delivery_updated_at)
           VALUES (gen_random_uuid(), $1, now(), 'sms', 'sign_in_code', '••••1', 'delivered', 'p1', $2, $3,
                   CASE WHEN $3::text IS NULL THEN NULL ELSE now() END)`,
          [h.a.id, id, current],
        )
        const { rows: out } = await h.db.appPool.query(
          `SELECT record_message_delivery('p1', $1, $2, now()) AS outcome`,
          [id, incoming],
        )
        const { rows: after } = await h.db.pool.query('SELECT delivery_status FROM message_log')
        const expected = nextDeliveryStatus(current, incoming)
        expect([current, incoming, out[0].outcome, after[0].delivery_status]).toEqual([
          current,
          incoming,
          expected ? 'updated' : 'unchanged',
          expected ?? current,
        ])
      }
    }
  })
})
