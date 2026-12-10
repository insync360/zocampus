// Circulars, templates and the calendar (Prompt 22; PRD COM-1, COM-7) end to end against Postgres: audience
// resolution (one copy per guardian, siblings in two classes included), sending through the gateway with in-app items,
// bell items and pushes, read and delivered figures, resend to failed, scheduling, templates and "Translate", the
// calendar on the one holiday list, who may see what (parents never see staff notices), attachments through signed
// links for allowed readers only, and school B never reaching school A's circulars.
//
// School A (people harness): sections 1-A (teacher T-001) and 2-A, two students each, each student with a father (on
// WhatsApp, English) and a mother (no WhatsApp, Hindi). The parent signs in with phoneA (the father of the first
// student of 1-A); beforeAll also makes him a guardian of a 2-A student (siblings in two classes). The job queue is not
// started, so a send hands its messages to the gateway inline (routes/circulars.ts dispatchIfInline); scheduling is
// exercised through createCircular with a recording enqueue and runCircularJob.
import { randomBytes, randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type {
  ApiCalendarEntry,
  ApiCircular,
  ApiCircularRecipient,
  ApiMessageTemplate,
  AttachmentUploadTicket,
  CircularReach,
  InboxPage,
} from '@shared/circulars'
import { DEFAULT_MESSAGE_TEMPLATES } from '@shared/message-templates'
import { billedPaise } from '@shared/messaging'
import { createCircular, runCircularJob } from '../../circulars/create'
import { estimateReach } from '../../circulars/estimate'
import { dispatchCircular, type CircularDeps } from '../../circulars/send'
import { withSchool } from '../../db/school-scope'
import type { SchoolEnqueue } from '../../jobs/enqueue'
import { MessageGateway } from '../../messaging/gateway'
import type { TransmitReceipt, Transport } from '../../messaging/transports'
import { uuidv7 } from '../../lib/uuid'
import type { Browser } from './auth-harness'
import { createPeopleHarness, type PeopleHarness } from './people-harness'

let p: PeopleHarness
/** School A's students by section, roll order. */
let roster: { own: string[]; other: string[] }
let parentUserId: string
let parentGuardianId: string

const key = () => ({ headers: { 'idempotency-key': p.key() } })
const pool = () => p.h.db.pool

async function one<T extends Record<string, unknown>>(text: string, values: unknown[]): Promise<T> {
  const { rows } = await pool().query<T>(text, values)
  return rows[0]!
}

/** The school's paid channels, cap and markup, as the platform sets them. */
const setMessaging = (channels: string[], capPaise = 1_000_000, markupPct = 20) =>
  pool().query(
    'UPDATE schools SET messaging_channels = $2, messaging_cap_paise = $3, messaging_markup_pct = $4 WHERE id = $1',
    [p.h.a.id, channels, capPaise, markupPct],
  )

async function send(b: Browser, body: Record<string, unknown>, expected = 201) {
  const r = await b.post<ApiCircular>('/api/v1/circulars', { channels: ['push'], body: 'Please read.', ...body }, key())
  expect(r.status, JSON.stringify(r.body)).toBe(expected)
  return r.body
}

async function inbox(b: Browser) {
  const r = await b.get<InboxPage>('/api/v1/circulars/inbox')
  expect(r.status, JSON.stringify(r.body)).toBe(200)
  return r.body
}

async function stats(id: string) {
  const r = await (await p.as('admin')).get<ApiCircular>(`/api/v1/circulars/${id}`)
  expect(r.status, JSON.stringify(r.body)).toBe(200)
  return r.body.stats!
}

beforeAll(async () => {
  p = await createPeopleHarness()
  const rosterOf = async (sectionId: string) =>
    (
      await pool().query<{ id: string }>(
        `SELECT student_id AS id FROM enrolments WHERE section_id = $1 AND status = 'active' ORDER BY roll_no`,
        [sectionId],
      )
    ).rows.map((r) => r.id)
  roster = { own: await rosterOf(p.sections.own), other: await rosterOf(p.sections.other) }
  // The signed-in parent (phoneA) is also a guardian of a 2-A student: siblings in two classes.
  const g = await one<{ id: string }>('SELECT id FROM guardians WHERE school_id = $1 AND phone = $2', [
    p.h.a.id,
    p.h.phoneA,
  ])
  parentGuardianId = g.id
  await pool().query(
    `INSERT INTO student_guardians (school_id, student_id, guardian_id, relation) VALUES ($1, $2, $3, 'father')`,
    [p.h.a.id, roster.other[0], g.id],
  )
  // The six templates every school starts with (onboarding seeds them; the synthetic school has none).
  for (const t of DEFAULT_MESSAGE_TEMPLATES) {
    await pool().query(
      `INSERT INTO message_templates (id, school_id, key, name, use_note, title, variables, bodies)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [uuidv7(), p.h.a.id, t.id, t.name, t.use, t.title, t.variables, JSON.stringify(t.bodies)],
    )
  }
  // The parent signs in (an account: in-app delivery) and allows notifications on one device (push via the log).
  await p.asParent()
  parentUserId = (await one<{ id: string }>('SELECT id FROM users WHERE phone = $1', [p.h.phoneA])).id
  const session = await one<{ id: string }>(
    `SELECT id FROM sessions WHERE user_id = $1 AND school_id = $2 ORDER BY created_at DESC LIMIT 1`,
    [parentUserId, p.h.a.id],
  )
  await pool().query(
    `INSERT INTO push_subscriptions (id, school_id, user_id, session_id, endpoint, p256dh, auth, created_at, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, now(), now())`,
    [
      uuidv7(),
      p.h.a.id,
      parentUserId,
      session.id,
      `https://fcm.googleapis.com/fcm/send/${randomBytes(24).toString('base64url')}`,
      randomBytes(65).toString('base64url'),
      randomBytes(16).toString('base64url'),
    ],
  )
}, 120_000)

afterAll(async () => {
  await p?.close()
}, 30_000)

describe('audience resolution', () => {
  it('all parents: one copy per guardian, siblings in two classes once, with both children', async () => {
    const admin = await p.as('admin')
    const reach = await admin.post<CircularReach>('/api/v1/circulars/estimate', {
      audience: { kind: 'all_parents' },
      channels: ['push'],
    })
    expect(reach.status, JSON.stringify(reach.body)).toBe(200)
    // 4 students × 2 guardians = 8 guardian records, the parent among them once.
    expect(reach.body).toMatchObject({ label: 'All parents', unit: 'parents', recipients: 8, inApp: 1 })
    const c = await send(admin, { title: 'Sports day', audience: { kind: 'all_parents' } })
    const { rows } = await pool().query<{ guardian_id: string; student_ids: string[] }>(
      'SELECT guardian_id, student_ids FROM circular_recipients WHERE circular_id = $1',
      [c.id],
    )
    expect(rows).toHaveLength(8)
    const mine = rows.filter((r) => r.guardian_id === parentGuardianId)
    expect(mine).toHaveLength(1)
    expect([...mine[0]!.student_ids].sort()).toEqual([roster.own[0], roster.other[0]].sort())
    // In the parent's inbox once, for both children.
    const entry = (await inbox(await p.asParent())).entries.find((e) => e.id === c.id)!
    expect([...entry.studentIds].sort()).toEqual([roster.own[0], roster.other[0]].sort())
  })

  it('a class, a section and a custom list reach only who they name; a route is refused', async () => {
    const admin = await p.as('admin')
    const reach = async (audience: unknown) =>
      admin.post<CircularReach>('/api/v1/circulars/estimate', { audience, channels: ['push'] })
    // Class 2: its four guardians plus the parent (his second child is in 2-A).
    expect((await reach({ kind: 'class', className: '2' })).body.recipients).toBe(5)
    expect((await reach({ kind: 'section', className: '1', sectionName: 'A' })).body.recipients).toBe(4)
    expect((await reach({ kind: 'section', className: '9', sectionName: 'Z' })).status).toBe(404)
    // A guardian's own number on a custom list is that guardian (it reaches their app too); another number is a number.
    const custom = await reach({ kind: 'custom', phones: [p.h.phoneA, '98450 00001', '+91 98450 00001'] })
    expect(custom.body).toMatchObject({ unit: 'numbers', recipients: 2, inApp: 1 })
    expect((await reach({ kind: 'custom', phones: ['12345'] })).status).toBe(400)
    const route = await reach({ kind: 'route', routeId: 'rt-3' })
    expect(route.status).toBe(409)
    expect(route.body).toMatchObject({ error: { code: 'module_unavailable' } })
    // Staff: the school's staff who haven't left.
    const staff = await reach({ kind: 'all_staff' })
    expect(staff.body).toMatchObject({ unit: 'staff', label: 'All staff' })
    expect(staff.body.recipients).toBeGreaterThan(0)
  })

  it('an audience with nobody in it is not sent', async () => {
    const admin = await p.as('admin')
    const r = await admin.post(
      '/api/v1/circulars',
      { title: 'Nobody', body: 'x', audience: { kind: 'class', className: '7' }, channels: ['push'] },
      key(),
    )
    expect(r.status).toBe(400)
  })
})

describe('sending (COM-1)', () => {
  let classOne: ApiCircular

  it('arrives unread in the parent’s inbox, with a bell item and a push through the gateway; audited', async () => {
    const admin = await p.as('admin')
    p.h.runtime.deps.messaging.outbox!.clear()
    classOne = await send(admin, { title: 'Class 1 picnic', audience: { kind: 'class', className: '1' } })
    expect(classOne).toMatchObject({ status: 'sent', audience: { kind: 'class', label: 'Class 1 parents' } })
    const page = await inbox(await p.asParent())
    expect(page.entries.find((e) => e.id === classOne.id)).toMatchObject({ unread: true, title: 'Class 1 picnic' })
    expect(page.unread).toBeGreaterThanOrEqual(1)
    const bell = await one<{ title_key: string; title_vars: Record<string, string>; link: string; pushed_at: Date }>(
      `SELECT title_key, title_vars, link, pushed_at FROM notifications WHERE user_id = $1 AND dedupe_key = $2`,
      [parentUserId, `circular:${classOne.id}`],
    )
    expect(bell).toMatchObject({
      title_key: 'notice.circular',
      title_vars: { title: 'Class 1 picnic' },
      link: `/parent/inbox?tab=circulars&id=${classOne.id}`,
    })
    expect(bell.pushed_at).not.toBeNull()
    // The push went through the gateway's log transport (never a real push service) and is in message_log.
    const pushes = p.h.runtime.deps.messaging.outbox!.list().filter((m) => m.channel === 'push')
    expect(pushes).toEqual([
      expect.objectContaining({ purpose: 'circular', title: 'New circular', text: 'Class 1 picnic' }),
    ])
    const log = await one<{ n: number }>(
      `SELECT count(*)::int AS n FROM message_log WHERE school_id = $1 AND channel = 'push' AND purpose = 'circular'
          AND status = 'delivered'`,
      [p.h.a.id],
    )
    expect(log.n).toBeGreaterThanOrEqual(1)
    const entry = await one<{ action: string; after: Record<string, unknown> }>(
      `SELECT action, after FROM audit_log WHERE entity_id = $1`,
      [classOne.id],
    )
    expect(entry).toMatchObject({ action: 'circular.sent', after: { audience: 'Class 1 parents', recipients: 4 } })
  })

  it('the read count rises when the parent opens it; the unread count and the bell item follow', async () => {
    const before = await stats(classOne.id)
    expect(before).toMatchObject({ recipients: 4, read: 0 })
    const parent = await p.asParent()
    const unreadBefore = (await inbox(parent)).unread
    const r = await parent.post(`/api/v1/circulars/${classOne.id}/read`, {}, key())
    expect(r.status, JSON.stringify(r.body)).toBe(200)
    expect((await stats(classOne.id)).read).toBe(1)
    expect((await inbox(parent)).unread).toBe(unreadBefore - 1)
    const bell = await one<{ read_at: Date | null }>(
      'SELECT read_at FROM notifications WHERE user_id = $1 AND dedupe_key = $2',
      [parentUserId, `circular:${classOne.id}`],
    )
    expect(bell.read_at).not.toBeNull()
    // Opening it again changes nothing.
    await parent.post(`/api/v1/circulars/${classOne.id}/read`, {}, key())
    expect((await stats(classOne.id)).read).toBe(1)
  })

  it('a retried send (same idempotency key) writes one circular', async () => {
    const admin = await p.as('admin')
    const headers = key()
    const body = { title: 'Once only', body: 'x', audience: { kind: 'class', className: '2' }, channels: ['push'] }
    const first = await admin.post<ApiCircular>('/api/v1/circulars', body, headers)
    const again = await admin.post<ApiCircular>('/api/v1/circulars', body, headers)
    expect(first.status).toBe(201)
    expect(again.body.id).toBe(first.body.id)
    const n = await one<{ n: number }>(`SELECT count(*)::int AS n FROM circulars WHERE title = 'Once only'`, [])
    expect(n.n).toBe(1)
  })
})

describe('who may send and see what', () => {
  it('only the office and the principal send; parents and teachers get 403', async () => {
    const body = { title: 'x', body: 'x', audience: { kind: 'all_parents' }, channels: ['push'] }
    expect((await (await p.asParent()).post('/api/v1/circulars', body, key())).status).toBe(403)
    expect((await (await p.as('teacher')).post('/api/v1/circulars', body, key())).status).toBe(403)
    expect((await (await p.as('accountant')).post('/api/v1/circulars', body, key())).status).toBe(403)
    expect((await (await p.as('principal')).post('/api/v1/circulars', body, key())).status).toBe(201)
    // The console's list and figures are the whole school's: not for parents or teachers.
    expect((await (await p.asParent()).get('/api/v1/circulars')).status).toBe(403)
    expect((await (await p.as('teacher')).get('/api/v1/circulars')).status).toBe(403)
  })

  it('staff notices never reach parents; staff see their own', async () => {
    const admin = await p.as('admin')
    const notice = await send(admin, { title: 'Staff meeting', audience: { kind: 'all_staff' } })
    const parent = await p.asParent()
    expect((await inbox(parent)).entries.map((e) => e.id)).not.toContain(notice.id)
    expect((await parent.post(`/api/v1/circulars/${notice.id}/read`, {}, key())).status).toBe(404)
    const teacher = await p.as('teacher')
    const mine = await inbox(teacher)
    expect(mine.entries.find((e) => e.id === notice.id)).toMatchObject({ unread: true, studentIds: [] })
    expect((await teacher.post(`/api/v1/circulars/${notice.id}/read`, {}, key())).status).toBe(200)
    expect((await stats(notice.id)).read).toBe(1)
    // A teacher's inbox has no parents' circulars.
    expect(mine.entries.every((e) => e.audienceLabel === 'All staff')).toBe(true)
  })

  it('a parent sees only circulars addressed to them', async () => {
    const admin = await p.as('admin')
    // Section 2-A: the parent's second child is there, so it reaches him; the third student of the school is not his.
    const twoA = await send(admin, {
      title: '2-A only',
      audience: { kind: 'section', className: '2', sectionName: 'A' },
    })
    const toOthers = await send(admin, {
      title: 'Another number',
      audience: { kind: 'custom', phones: ['9845000002'] },
    })
    const ids = (await inbox(await p.asParent())).entries.map((e) => e.id)
    expect(ids).toContain(twoA.id)
    expect(ids).not.toContain(toOthers.id)
  })
})

describe('attachments: signed links, for allowed readers only', () => {
  it('uploads through a signed link, and only the console and recipients can download it', async () => {
    const admin = await p.as('admin')
    const pdf = Buffer.from('%PDF-1.4 circular attachment')
    const ticket = await admin.post<AttachmentUploadTicket>(
      '/api/v1/circulars/attachments',
      { fileName: 'PTM-schedule.pdf', contentType: 'application/pdf', sizeBytes: pdf.length },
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
      fileName: 'PTM-schedule.pdf',
      contentType: 'application/pdf',
      sizeBytes: pdf.length,
    }
    // A size that doesn't match the stored file is refused.
    expect(
      (
        await admin.post(
          '/api/v1/circulars',
          {
            title: 'x',
            body: 'x',
            audience: { kind: 'class', className: '1' },
            channels: ['push'],
            attachment: { ...attachment, sizeBytes: 3 },
          },
          key(),
        )
      ).status,
    ).toBe(400)
    const c = await send(admin, { title: 'With a file', audience: { kind: 'class', className: '1' }, attachment })
    expect(c.attachment).toMatchObject({ fileName: 'PTM-schedule.pdf', hasFile: true })
    const link = await (await p.asParent()).get<{ url: string }>(`/api/v1/circulars/${c.id}/attachment`)
    expect(link.status, JSON.stringify(link.body)).toBe(200)
    expect(link.body.url).toContain('/api/dev/files/')
    expect((await admin.get(`/api/v1/circulars/${c.id}/attachment`)).status).toBe(200)
    // A staff member it wasn't sent to, and another school, get the same 404 as a circular that doesn't exist.
    expect((await (await p.as('teacher')).get(`/api/v1/circulars/${c.id}/attachment`)).status).toBe(404)
    expect((await (await p.as('adminB')).get(`/api/v1/circulars/${c.id}/attachment`)).status).toBe(404)
    // A class-2-only circular's file is not the class-1 parents' business: the parent here is in both, so check a
    // number that isn't his.
    const other = await send(admin, {
      title: 'Not yours',
      audience: { kind: 'custom', phones: ['9845000003'] },
      attachment: { ...attachment },
    })
    expect((await (await p.asParent()).get(`/api/v1/circulars/${other.id}/attachment`)).status).toBe(404)
  })
})

describe('templates and Translate', () => {
  it('lists the six templates; the office edits one (audited); a teacher cannot', async () => {
    const admin = await p.as('admin')
    const list = await admin.get<ApiMessageTemplate[]>('/api/v1/templates')
    expect(list.body.map((t) => t.id).sort()).toEqual(DEFAULT_MESSAGE_TEMPLATES.map((t) => t.id).sort())
    const ptm = list.body.find((t) => t.id === 'tpl-ptm-invite')!
    const edit = { title: ptm.title, bodies: { ...ptm.bodies, kn: `${ptm.bodies.kn} ದಯವಿಟ್ಟು ಬನ್ನಿ.` } }
    const saved = await admin.request<ApiMessageTemplate>('PUT', '/api/v1/templates/tpl-ptm-invite', edit, key())
    expect(saved.status, JSON.stringify(saved.body)).toBe(200)
    expect(saved.body.bodies.kn).toContain('ದಯವಿಟ್ಟು ಬನ್ನಿ.')
    const audited = await one<{ action: string }>(
      `SELECT action FROM audit_log WHERE school_id = $1 AND entity_key = 'tpl-ptm-invite'`,
      [p.h.a.id],
    )
    expect(audited.action).toBe('message_template.update')
    const teacher = await p.as('teacher')
    expect((await teacher.request('PUT', '/api/v1/templates/tpl-ptm-invite', edit, key())).status).toBe(403)
    // A translation that drops a variable is refused.
    const broken = { title: ptm.title, bodies: { ...ptm.bodies, hi: 'कोई चर नहीं' } }
    expect((await admin.request('PUT', '/api/v1/templates/tpl-ptm-invite', broken, key())).status).toBe(400)
  })

  it('an app from before Telugu saves en, hi and kn only, and the saved Telugu is kept', async () => {
    const admin = await p.as('admin')
    const before = (await admin.get<ApiMessageTemplate[]>('/api/v1/templates')).body.find((t) => t.id === 'tpl-absent')!
    expect(before.bodies.te).not.toBe('')
    const { en, hi, kn } = before.bodies
    const old = { title: before.title, bodies: { en, hi: `${hi} धन्यवाद।`, kn } }
    const saved = await admin.request<ApiMessageTemplate>('PUT', '/api/v1/templates/tpl-absent', old, key())
    expect(saved.status, JSON.stringify(saved.body)).toBe(200)
    expect(saved.body.bodies.hi).toContain('धन्यवाद।')
    expect(saved.body.bodies.te).toBe(before.bodies.te)
    const stored = await one<{ te: string | null }>(
      `SELECT bodies->>'te' AS te FROM message_templates WHERE school_id = $1 AND key = 'tpl-absent'`,
      [p.h.a.id],
    )
    expect(stored.te).toBe(before.bodies.te)
  })

  it('a circular from a template carries it: the parent gets its Hindi, Kannada and Telugu text', async () => {
    const admin = await p.as('admin')
    const templates = (await admin.get<ApiMessageTemplate[]>('/api/v1/templates')).body
    const ptm = templates.find((t) => t.id === 'tpl-ptm-invite')!
    const c = await send(admin, {
      title: ptm.title,
      body: ptm.bodies.en,
      audience: { kind: 'class', className: '1' },
      templateId: 'tpl-ptm-invite',
      templateVars: { date: '2026-10-10' },
    })
    expect(c).toMatchObject({ templateId: 'tpl-ptm-invite', templateVars: { date: '2026-10-10' } })
    const entry = (await inbox(await p.asParent())).entries.find((e) => e.id === c.id)!
    expect(entry.templateId).toBe('tpl-ptm-invite')
    expect(entry.translations).toEqual({ hi: ptm.bodies.hi, kn: ptm.bodies.kn, te: ptm.bodies.te })
    expect(entry.translations!.te).toContain('{date}')
    expect(entry.translations!.kn).toContain('ದಯವಿಟ್ಟು ಬನ್ನಿ.')
    // A circular written freely has none.
    const free = await send(admin, { title: 'Free text', audience: { kind: 'class', className: '1' } })
    expect((await inbox(await p.asParent())).entries.find((e) => e.id === free.id)!.translations).toBeNull()
    // An unknown template is refused.
    expect(
      (
        await admin.post(
          '/api/v1/circulars',
          {
            title: 'x',
            body: 'x',
            audience: { kind: 'class', className: '1' },
            channels: ['push'],
            templateId: 'tpl-nope',
          },
          key(),
        )
      ).status,
    ).toBe(400)
  })
})

/** A provider that "sends" at a fixed price, recording what it was handed. */
function pricedTransport(costPaise: number, sent: string[]): Transport {
  return {
    live: false,
    quotePaise: () => costPaise,
    transmit: async (m): Promise<TransmitReceipt> => {
      sent.push(`${m.channel}:${m.to}`)
      return { provider: 'fake', providerMessageId: randomUUID(), costPaise }
    },
  }
}

describe('the cost estimate is what the send bills (Prompt 21’s billing)', () => {
  it('estimates exactly the billed amount the dispatch logs, per channel', async () => {
    await setMessaging(['sms', 'whatsapp'], 1_000_000, 20)
    const sent: string[] = []
    const gateway = new MessageGateway({
      db: p.h.appDb,
      transport: pricedTransport(0, sent),
      channelTransports: { sms: pricedTransport(13, sent), whatsapp: pricedTransport(25, sent) },
      log: p.h.runtime.deps.log,
      now: () => p.h.runtime.clock.now(),
      recipientKey: p.h.runtime.deps.messaging.recipientKey,
    })
    const deps: CircularDeps = { ...circularDepsOf(), gateway }
    const input = {
      audience: { kind: 'class', className: '1' } as const,
      channels: ['push', 'whatsapp', 'sms'] as const,
    }
    const reach = await estimateReach(deps, p.h.a.id, { ...input, channels: [...input.channels], title: 'Fees due' })
    // Class 1: two fathers on WhatsApp (25 → 30 billed), two mothers by SMS (13 → 16 billed).
    expect(reach).toMatchObject({ recipients: 4, whatsapp: 2, sms: 2, notReached: 0 })
    expect(reach.perMessagePaise).toEqual({ whatsapp: billedPaise(25, 20), sms: billedPaise(13, 20) })
    expect(reach.estimatedPaise).toBe(2 * billedPaise(25, 20) + 2 * billedPaise(13, 20))

    const { row } = await withSchool(p.h.appDb, p.h.a.id, (scope) =>
      createCircular(
        scope,
        { ...writeDepsOf(), enqueue: recordingEnqueue([]) },
        { title: 'Fees due', body: 'Pay by Friday.', audience: input.audience, channels: [...input.channels] },
        { userId: parentUserId, name: 'Office' },
      ),
    )
    const result = await dispatchCircular(deps, p.h.a.id, row.id)
    expect(result).toMatchObject({ messages: 4, delivered: 4, billedPaise: reach.estimatedPaise })
    const billed = await one<{ total: string }>(
      `SELECT sum(m.billed_paise)::text AS total FROM message_log m JOIN circulars c ON m.batch_id = ANY(c.batch_ids)
        WHERE c.id = $1`,
      [row.id],
    )
    expect(Number(billed.total)).toBe(reach.estimatedPaise)
    expect(await stats(row.id)).toMatchObject({ whatsapp: 2, sms: 2, billedPaise: reach.estimatedPaise, delivered: 4 })
    // Dispatched once: a second run sends nothing.
    expect(await dispatchCircular(deps, p.h.a.id, row.id)).toEqual({ skipped: 'already_dispatched' })
    await setMessaging([], 0)
  })

  it('a school with paid channels off: nothing billed, the paid messages not reached', async () => {
    const reach = await (
      await p.as('admin')
    ).post<CircularReach>('/api/v1/circulars/estimate', {
      audience: { kind: 'class', className: '1' },
      channels: ['push', 'whatsapp', 'sms'],
    })
    expect(reach.body).toMatchObject({ estimatedPaise: 0, whatsapp: 0, sms: 0 })
    expect(reach.body.perMessagePaise).toEqual({ whatsapp: null, sms: null })
  })
})

function circularDepsOf(): CircularDeps {
  const { db, clock, log, messaging, config } = p.h.runtime.deps
  return { db, clock, log, gateway: messaging.gateway, config, recipientKey: messaging.recipientKey }
}

function writeDepsOf() {
  const { clock, files, messaging } = p.h.runtime.deps
  return { clock, files, recipientKey: messaging.recipientKey }
}

function recordingEnqueue(calls: { queue: string; payload: unknown; startAfter?: unknown }[]): SchoolEnqueue {
  return (async (_scope: unknown, queue: string, payload: unknown, options: { startAfter?: unknown } = {}) => {
    calls.push({ queue, payload, startAfter: options.startAfter })
    return uuidv7()
  }) as unknown as SchoolEnqueue
}

describe('delivered, failed and resend to failed', () => {
  it('with no app and WhatsApp and SMS off nobody can reach them: not reachable, not failed, never resent', async () => {
    await setMessaging([], 0)
    const admin = await p.as('admin')
    const c = await send(admin, {
      title: 'Bus timings',
      audience: { kind: 'class', className: '1' },
      channels: ['push', 'whatsapp', 'sms'],
    })
    // Only the parent has an account; the school has no paid channels, so nothing could reach the other three.
    expect(await stats(c.id)).toMatchObject({ recipients: 4, delivered: 1, failed: 0, unreachable: 3, failedAtSend: 0 })
    const people = await admin.get<ApiCircularRecipient[]>(`/api/v1/circulars/${c.id}/recipients`)
    expect(people.body.map((r) => r.status).sort()).toEqual(['delivered', 'unreachable', 'unreachable', 'unreachable'])
    // Resend is for real failures: there are none.
    expect((await admin.post(`/api/v1/circulars/${c.id}/resend`, {}, key())).status).toBe(409)
  })

  it('a paid message that failed is a real failure: resend by SMS reaches them, once', async () => {
    await setMessaging(['sms'], 1_000_000)
    const admin = await p.as('admin')
    const c = await send(admin, {
      title: 'Bus timings 2',
      audience: { kind: 'class', className: '1' },
      channels: ['push', 'sms'],
    })
    // The provider reports every SMS failed: the three without the app are real failures.
    await pool().query(
      `UPDATE message_log SET delivery_status = 'failed', delivery_updated_at = now()
        WHERE batch_id IN (SELECT unnest(batch_ids) FROM circulars WHERE id = $1) AND channel = 'sms'`,
      [c.id],
    )
    let s = await stats(c.id)
    expect(s).toMatchObject({ recipients: 4, delivered: 1, failed: 3, unreachable: 0, resent: false })
    const r = await admin.post<{ resent: number }>(`/api/v1/circulars/${c.id}/resend`, {}, key())
    expect(r.status, JSON.stringify(r.body)).toBe(200)
    expect(r.body.resent).toBe(3)
    s = await stats(c.id)
    expect(s).toMatchObject({ delivered: 4, failed: 0, resent: true })
    const after = await admin.get<ApiCircularRecipient[]>(`/api/v1/circulars/${c.id}/recipients`)
    expect(after.body.map((x) => x.status).sort()).toEqual(['delivered', 'resent', 'resent', 'resent'])
    // Nothing left to resend.
    expect((await admin.post(`/api/v1/circulars/${c.id}/resend`, {}, key())).status).toBe(409)
    const audited = await one<{ n: number }>(
      `SELECT count(*)::int AS n FROM audit_log WHERE entity_id = $1 AND action = 'circular.resent'`,
      [c.id],
    )
    expect(audited.n).toBe(1)
    await setMessaging([], 0)
  })

  it('tells Compose which paid channels the school has, before any audience', async () => {
    await setMessaging(['sms'], 1_000_000)
    const admin = await p.as('admin')
    expect((await admin.get('/api/v1/circulars/channels')).body).toEqual({
      whatsapp: false,
      sms: true,
      writer: null,
      writerLanguages: ['en'],
    })
    await setMessaging([], 0)
    expect((await admin.get('/api/v1/circulars/channels')).body).toEqual({
      whatsapp: false,
      sms: false,
      writer: null,
      writerLanguages: ['en'],
    })
    expect((await (await p.as('teacher')).get('/api/v1/circulars/channels')).status).toBe(403)
  })

  it('writes a draft: the demo school from the sample, a real school only with a provider; nothing is saved', async () => {
    const admin = await p.as('admin')
    const draft = (b: Browser, body: Record<string, unknown>) =>
      b.post<{ title: string; body: string; source: string }>('/api/v1/circulars/draft', body)
    const ask = { prompt: 'write a holiday today because of rain', audience: 'All parents' }
    const count = () => one<{ n: string }>('SELECT count(*) AS n FROM circulars WHERE school_id = $1', [p.h.a.id])
    const before = await count()
    expect((await draft(admin, ask)).status).toBe(503)

    await pool().query('UPDATE schools SET is_demo = true WHERE id = $1', [p.h.a.id])
    try {
      const r = await draft(admin, ask)
      expect(r.status).toBe(200)
      expect(r.body).toMatchObject({ title: 'Holiday today due to rain', source: 'sample' })
      expect((await admin.get('/api/v1/circulars/channels')).body).toMatchObject({ writer: 'sample' })
      expect((await draft(admin, { prompt: 'x' })).status).toBe(400)
      expect((await draft(admin, { prompt: 'y'.repeat(501) })).status).toBe(400)
      expect((await draft(admin, { ...ask, schoolId: p.h.b.id })).status).toBe(400)
      expect((await draft(await p.as('teacher'), ask)).status).toBe(403)
    } finally {
      await pool().query('UPDATE schools SET is_demo = false WHERE id = $1', [p.h.a.id])
    }
    expect(await count()).toEqual(before)
  })

  it('a delivery the provider later reports failed counts as failed', async () => {
    await setMessaging(['sms'], 1_000_000)
    const admin = await p.as('admin')
    const c = await send(admin, {
      title: 'Report failed',
      audience: { kind: 'class', className: '2' },
      channels: ['push', 'sms'],
    })
    const before = await stats(c.id)
    await pool().query(
      `UPDATE message_log SET delivery_status = 'failed', delivery_updated_at = now()
        WHERE batch_id IN (SELECT unnest(batch_ids) FROM circulars WHERE id = $1) AND channel = 'sms'`,
      [c.id],
    )
    const after = await stats(c.id)
    expect(after.delivered).toBeLessThan(before.delivered)
    expect(after.failed).toBeGreaterThan(before.failed)
    await setMessaging([], 0)
  })
})

describe('scheduling', () => {
  it('a scheduled circular gets a job at its time and is sent then, to the audience as it is then', async () => {
    const calls: { queue: string; payload: unknown; startAfter?: unknown }[] = []
    const now = p.h.runtime.clock.now()
    const at = new Date(now.getTime() + 2 * 3600_000)
    const { row, next } = await withSchool(p.h.appDb, p.h.a.id, (scope) =>
      createCircular(
        scope,
        { ...writeDepsOf(), enqueue: recordingEnqueue(calls) },
        {
          title: 'Tomorrow’s assembly',
          body: 'x',
          audience: { kind: 'class', className: '1' },
          channels: ['push'],
          scheduledFor: at.toISOString(),
        },
        { userId: parentUserId, name: 'Office' },
      ),
    )
    expect(next).toBe('scheduled')
    expect(row.status).toBe('scheduled')
    expect(calls).toEqual([{ queue: 'circular-send', payload: { circularId: row.id }, startAfter: at }])
    expect(
      (await one<{ n: number }>('SELECT count(*)::int AS n FROM circular_recipients WHERE circular_id = $1', [row.id]))
        .n,
    ).toBe(0)
    // Not in anyone's inbox yet.
    expect((await inbox(await p.asParent())).entries.map((e) => e.id)).not.toContain(row.id)

    // A job that wakes early puts itself back for the right time.
    const deps = { ...circularDepsOf(), files: p.h.runtime.deps.files, enqueue: recordingEnqueue(calls) }
    expect(await runCircularJob(deps, p.h.a.id, row.id)).toEqual({ skipped: 'early' })
    expect(calls.at(-1)).toMatchObject({ queue: 'circular-send', startAfter: at })

    // At its time it is sent and dispatched.
    p.h.runtime.clock.set(at)
    try {
      const done = await runCircularJob(deps, p.h.a.id, row.id)
      expect(done).toMatchObject({ messages: 0 })
      expect((await inbox(await p.asParent())).entries.find((e) => e.id === row.id)).toMatchObject({ unread: true })
      expect(await stats(row.id)).toMatchObject({ recipients: 4 })
      // A retried job sends nothing again.
      expect(await runCircularJob(deps, p.h.a.id, row.id)).toEqual({ skipped: 'already_dispatched' })
    } finally {
      p.h.runtime.clock.set(now)
    }
  })

  it('send now and cancel a scheduled one (audited); the API refuses a past time and a missing queue', async () => {
    const calls: { queue: string; payload: unknown }[] = []
    const later = new Date(p.h.runtime.clock.now().getTime() + 3600_000).toISOString()
    const make = (title: string) =>
      withSchool(p.h.appDb, p.h.a.id, (scope) =>
        createCircular(
          scope,
          { ...writeDepsOf(), enqueue: recordingEnqueue(calls) },
          { title, body: 'x', audience: { kind: 'class', className: '2' }, channels: ['push'], scheduledFor: later },
          { userId: parentUserId, name: 'Office' },
        ),
      )
    const a = (await make('Send me now')).row
    const b = (await make('Cancel me')).row
    const admin = await p.as('admin')
    const sent = await admin.post<ApiCircular>(`/api/v1/circulars/${a.id}/send-now`, {}, key())
    expect(sent.status, JSON.stringify(sent.body)).toBe(200)
    expect(sent.body).toMatchObject({ status: 'sent', stats: { recipients: 5 } })
    expect((await admin.post(`/api/v1/circulars/${a.id}/send-now`, {}, key())).status).toBe(409)
    const cancelled = await admin.post(`/api/v1/circulars/${b.id}/cancel`, {}, key())
    expect(cancelled.status).toBe(200)
    expect((await admin.get<ApiCircular[]>('/api/v1/circulars')).body.map((c) => c.id)).not.toContain(b.id)
    const actions = await pool().query<{ action: string }>(
      `SELECT action FROM audit_log WHERE entity_id = ANY($1) ORDER BY action`,
      [[a.id, b.id]],
    )
    expect(actions.rows.map((r) => r.action)).toEqual(['circular.cancelled', 'circular.sent_now'])

    const body = { title: 'Later', body: 'x', audience: { kind: 'all_parents' }, channels: ['push'] }
    const past = new Date(p.h.runtime.clock.now().getTime() - 3600_000).toISOString()
    expect((await admin.post('/api/v1/circulars', { ...body, scheduledFor: past }, key())).status).toBe(400)
    // This suite runs without the job queue: a real school's schedule would never fire, so it is refused.
    expect((await admin.post('/api/v1/circulars', { ...body, scheduledFor: later }, key())).status).toBe(503)
  })
})

describe('the calendar on the one holiday list (COM-7)', () => {
  it('lists events and the school’s holidays; a holiday added here joins the holiday list', async () => {
    const yearId = (
      await one<{ id: string }>('SELECT id FROM academic_years WHERE school_id = $1 AND is_current', [p.h.a.id])
    ).id
    await pool().query(
      `INSERT INTO holidays (id, school_id, academic_year_id, starts_on, ends_on, name, kind)
       VALUES ($1, $2, $3, '2026-10-19', '2026-10-24', 'Dussehra holidays', 'school')`,
      [uuidv7(), p.h.a.id, yearId],
    )
    const admin = await p.as('admin')
    const added = await admin.post<{ entry: ApiCalendarEntry; circularId: string | null }>(
      '/api/v1/calendar/events',
      { title: 'Sports day', type: 'event', date: '2026-10-21', audience: 'Class 1 parents', notify: true },
      key(),
    )
    expect(added.status, JSON.stringify(added.body)).toBe(201)
    expect(added.body.circularId).not.toBeNull()
    // The parents it is for got a circular about it.
    expect((await inbox(await p.asParent())).entries.map((e) => e.id)).toContain(added.body.circularId)
    const holiday = await admin.post<{ entry: ApiCalendarEntry }>(
      '/api/v1/calendar/events',
      { title: 'Kannada Rajyotsava', type: 'holiday', date: '2026-11-01', audience: 'Whole school', notify: false },
      key(),
    )
    expect(holiday.status, JSON.stringify(holiday.body)).toBe(201)
    // One source: it is in the holidays table attendance and HR read, not a calendar copy.
    const inList = await one<{ n: number }>(
      `SELECT count(*)::int AS n FROM holidays WHERE school_id = $1 AND name = 'Kannada Rajyotsava'`,
      [p.h.a.id],
    )
    expect(inList.n).toBe(1)
    const events = await one<{ n: number }>(
      `SELECT count(*)::int AS n FROM calendar_events WHERE school_id = $1 AND title = 'Kannada Rajyotsava'`,
      [p.h.a.id],
    )
    expect(events.n).toBe(0)
    // Everyone at the school reads the calendar, parents included.
    const r = await (await p.asParent()).get<ApiCalendarEntry[]>('/api/v1/calendar?from=2026-10-01&to=2026-11-30')
    expect(r.status).toBe(200)
    expect(r.body.map((e) => [e.title, e.type, e.date, e.endDate])).toEqual([
      ['Dussehra holidays', 'holiday', '2026-10-19', '2026-10-24'],
      ['Sports day', 'event', '2026-10-21', null],
      ['Kannada Rajyotsava', 'holiday', '2026-11-01', null],
    ])
    // Only the office and the principal add to it.
    const body = { title: 'x', type: 'event', date: '2026-10-22', audience: 'Whole school', notify: false }
    expect((await (await p.as('teacher')).post('/api/v1/calendar/events', body, key())).status).toBe(403)
    expect((await (await p.asParent()).post('/api/v1/calendar/events', body, key())).status).toBe(403)
  })
})

describe('review fixes: sending twice, channels the school has, partial dispatches, lost audiences', () => {
  /** A circular written in the API's transaction but not yet dispatched (the job hasn't run). */
  const written = (
    title: string,
    channels: ('push' | 'whatsapp' | 'sms')[],
    audience = { kind: 'class', className: '1' } as const,
  ) =>
    withSchool(p.h.appDb, p.h.a.id, (scope) =>
      createCircular(
        scope,
        { ...writeDepsOf(), enqueue: recordingEnqueue([]) },
        { title, body: 'x', audience, channels },
        { userId: parentUserId, name: 'Office' },
      ),
    )

  it('refuses "Resend to failed" while the circular is still being sent, so nobody is texted twice', async () => {
    await setMessaging(['sms'], 1_000_000)
    const { row } = await written('Not yet sent', ['push', 'sms'])
    const admin = await p.as('admin')
    expect((await stats(row.id)).settled).toBe(false)
    const early = await admin.post(`/api/v1/circulars/${row.id}/resend`, {}, key())
    expect(early.status).toBe(409)
    // Once it has gone, the SMS reached them: nothing is left to resend, and each was texted once.
    p.h.runtime.deps.messaging.outbox!.clear()
    await dispatchCircular(circularDepsOf(), p.h.a.id, row.id)
    expect((await stats(row.id)).settled).toBe(true)
    expect((await admin.post(`/api/v1/circulars/${row.id}/resend`, {}, key())).status).toBe(409)
    const texts = p.h.runtime.deps.messaging
      .outbox!.list()
      .filter((m) => m.channel === 'sms')
      .map((m) => m.to)
    expect(new Set(texts).size).toBe(texts.length)
    await setMessaging([], 0)
  })

  it('does not settle while another run still has a batch at the gateway; a send stopped for good settles after an hour', async () => {
    await setMessaging(['sms'], 1_000_000)
    const { row } = await written('Overlap', ['push', 'sms'])
    // Another run claimed one recipient's message and is still sending it.
    await pool().query(
      `UPDATE circular_recipients SET paid_dispatched_at = now()
        WHERE id = (SELECT id FROM circular_recipients WHERE circular_id = $1 AND channel <> 'app' ORDER BY id LIMIT 1)`,
      [row.id],
    )
    const result = await dispatchCircular(circularDepsOf(), p.h.a.id, row.id)
    expect(result).toMatchObject({ messages: 3 })
    expect((await stats(row.id)).settled).toBe(false)
    expect((await (await p.as('admin')).post(`/api/v1/circulars/${row.id}/resend`, {}, key())).status).toBe(409)
    // That run comes back: the next run settles.
    await pool().query(`UPDATE circular_recipients SET paid_handed_at = now() WHERE circular_id = $1`, [row.id])
    await dispatchCircular(circularDepsOf(), p.h.a.id, row.id)
    expect((await stats(row.id)).settled).toBe(true)

    // A send whose run died and was never retried is taken as stopped an hour on.
    const stuck = (await written('Stuck', ['push', 'sms'])).row
    await pool().query(`UPDATE circulars SET dispatched_at = $2 WHERE id = $1`, [stuck.id, p.h.runtime.clock.now()])
    expect((await stats(stuck.id)).settled).toBe(false)
    const now = p.h.runtime.clock.now()
    p.h.runtime.clock.set(new Date(now.getTime() + 2 * 3600_000))
    try {
      expect((await stats(stuck.id)).settled).toBe(true)
    } finally {
      p.h.runtime.clock.set(now)
    }
    await setMessaging([], 0)
  })

  it('a school with WhatsApp off sends its WhatsApp parents the SMS fallback', async () => {
    await setMessaging(['sms'], 1_000_000)
    const reach = await (
      await p.as('admin')
    ).post<CircularReach>('/api/v1/circulars/estimate', {
      audience: { kind: 'class', className: '1' },
      channels: ['push', 'whatsapp', 'sms'],
    })
    // Class 1: two fathers on WhatsApp and two mothers without: all four by SMS, none on WhatsApp.
    expect(reach.body).toMatchObject({ whatsapp: 0, sms: 4, notReached: 0 })
    await setMessaging([], 0)
  })

  it('a dispatch that fails part-way finishes the rest on retry, sending nobody twice', async () => {
    await setMessaging(['sms'], 1_000_000)
    const { row } = await written('Retry me', ['push', 'sms'])
    let calls = 0
    const sent: string[] = []
    const flaky = new MessageGateway({
      db: p.h.appDb,
      transport: pricedTransport(0, sent),
      channelTransports: { sms: pricedTransport(0, sent) },
      log: p.h.runtime.deps.log,
      now: () => p.h.runtime.clock.now(),
      recipientKey: p.h.runtime.deps.messaging.recipientKey,
    })
    const realDispatch = flaky.dispatch.bind(flaky)
    flaky.dispatch = (async (messages, options) => {
      calls++
      if (calls === 1) throw new Error('gateway down')
      return realDispatch(messages, options)
    }) as MessageGateway['dispatch']
    const deps: CircularDeps = { ...circularDepsOf(), gateway: flaky }
    await expect(dispatchCircular(deps, p.h.a.id, row.id)).rejects.toThrow('gateway down')
    expect((await stats(row.id)).settled).toBe(false)
    // The gateway refused before sending: the batch was given back, and the retry sends it, once each.
    const retry = await dispatchCircular(deps, p.h.a.id, row.id)
    expect(retry).toMatchObject({ messages: 4, delivered: 4 })
    // Four SMS, one each (the parent's device also got its push).
    const texts = sent.filter((m) => m.startsWith('sms:'))
    expect(texts).toHaveLength(4)
    expect(new Set(texts).size).toBe(4)
    expect((await stats(row.id)).settled).toBe(true)
    expect(await dispatchCircular(deps, p.h.a.id, row.id)).toEqual({ skipped: 'already_dispatched' })
    await setMessaging([], 0)
  })

  it('a scheduled circular whose section is gone by its time is cancelled, not retried for ever', async () => {
    const yearId = (
      await one<{ id: string }>('SELECT id FROM academic_years WHERE school_id = $1 AND is_current', [p.h.a.id])
    ).id
    const classId = uuidv7()
    const sectionId = uuidv7()
    await pool().query(`INSERT INTO classes (id, school_id, name, sort_order) VALUES ($1, $2, 'LKG', 0)`, [
      classId,
      p.h.a.id,
    ])
    await pool().query(
      `INSERT INTO sections (id, school_id, academic_year_id, class_id, name) VALUES ($1, $2, $3, $4, 'Z')`,
      [sectionId, p.h.a.id, yearId, classId],
    )
    const now = p.h.runtime.clock.now()
    const at = new Date(now.getTime() + 3600_000)
    const { row } = await withSchool(p.h.appDb, p.h.a.id, (scope) =>
      createCircular(
        scope,
        { ...writeDepsOf(), enqueue: recordingEnqueue([]) },
        {
          title: 'LKG-Z',
          body: 'x',
          audience: { kind: 'section', className: 'LKG', sectionName: 'Z' },
          channels: ['push'],
          scheduledFor: at.toISOString(),
        },
        { userId: parentUserId, name: 'Office' },
      ),
    )
    // A class range still works with a class that isn't a number in the school.
    const range = await (
      await p.as('admin')
    ).post<CircularReach>('/api/v1/circulars/estimate', {
      audience: { kind: 'class_range', from: '1', to: '2' },
      channels: ['push'],
    })
    expect(range.status, JSON.stringify(range.body)).toBe(200)
    await pool().query('DELETE FROM sections WHERE id = $1', [sectionId])
    p.h.runtime.clock.set(at)
    try {
      const deps = { ...circularDepsOf(), files: p.h.runtime.deps.files, enqueue: recordingEnqueue([]) }
      expect(await runCircularJob(deps, p.h.a.id, row.id)).toEqual({ skipped: 'unsendable' })
      expect((await one<{ status: string }>('SELECT status FROM circulars WHERE id = $1', [row.id])).status).toBe(
        'cancelled',
      )
    } finally {
      p.h.runtime.clock.set(now)
    }
  })
})

describe('school B never reaches school A’s circulars', () => {
  it('reads, recipients, sends, cancels, resends and read receipts all answer 404 for another school’s circular', async () => {
    const c = await send(await p.as('admin'), { title: 'School A only', audience: { kind: 'all_parents' } })
    const adminB = await p.as('adminB')
    expect((await adminB.get(`/api/v1/circulars/${c.id}`)).status).toBe(404)
    expect((await adminB.get(`/api/v1/circulars/${c.id}/recipients`)).status).toBe(404)
    expect((await adminB.post(`/api/v1/circulars/${c.id}/send-now`, {}, key())).status).toBe(404)
    expect((await adminB.post(`/api/v1/circulars/${c.id}/cancel`, {}, key())).status).toBe(404)
    expect((await adminB.post(`/api/v1/circulars/${c.id}/resend`, {}, key())).status).toBe(404)
    expect((await adminB.get<ApiCircular[]>('/api/v1/circulars')).body.map((x) => x.id)).not.toContain(c.id)
    expect((await adminB.get<ApiCalendarEntry[]>('/api/v1/calendar?from=2026-10-01&to=2026-11-30')).body).toEqual([])
    expect((await adminB.get<ApiMessageTemplate[]>('/api/v1/templates')).body).toEqual([])
  })
})
