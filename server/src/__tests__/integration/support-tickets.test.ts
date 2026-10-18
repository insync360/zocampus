// Support tickets (Prompt 33, BILL-6), end to end, written as the list of things someone would try. A ticket must be:
// visible to its own school only (and, inside it, to its raiser and the school's leaders), free of the platform
// team's internal notes whatever the school asks for, unchangeable by the school beyond replying and closing, and
// answered through the bell, a push and the message gateway only.
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type {
  PlatformTicketDto,
  PlatformTicketList,
  SupportEnterTicket,
  SupportGrantDto,
  TicketAttachmentTicket,
  TicketDto,
  TicketList,
} from '@shared/support'
import { Browser } from './auth-harness'
import { pgCode } from './leak/leak-checks'
import { createPeopleHarness, type PeopleHarness, type Person } from './people-harness'
import { messageLog, messageLogIds, platformPeople, type PlatformPeople } from './platform-harness'

let p: PeopleHarness
let pp: PlatformPeople
let supportUserId: string

const TICKETS = '/api/v1/support/tickets'
const QUEUE = '/api/platform/support/tickets'
const PDF = Buffer.from('%PDF-1.4 a screenshot of the receipt')
const SECRET_NOTE = 'INTERNAL-ONLY: their plan lapsed, check billing before answering'
const BODY = 'The receipt for admission 1042 prints a total of zero.'

type Refusal = { error: { code: string; message: string; details?: { reason?: string } & Record<string, unknown> } }

beforeAll(async () => {
  p = await createPeopleHarness()
  pp = await platformPeople(p.h)
  supportUserId = (await p.h.db.pool.query(`SELECT id FROM platform_users WHERE email = 'help@schoolos.test'`)).rows[0]
    .id
}, 180_000)

afterAll(async () => {
  await p?.close()
}, 30_000)

const key = () => ({ headers: { 'idempotency-key': p.key() } })

const file = (overrides: Record<string, unknown> = {}) => ({
  fileName: 'receipt.pdf',
  contentType: 'application/pdf',
  sizeBytes: PDF.length,
  ...overrides,
})

/** Asks for an upload link and uploads the file; returns what a message names. */
async function upload(b: Browser, name = 'receipt.pdf', bytes: Buffer = PDF) {
  const ticket = await b.post<TicketAttachmentTicket>(
    `${TICKETS}/attachments`,
    file({ fileName: name, sizeBytes: bytes.length }),
  )
  expect(ticket.status, JSON.stringify(ticket.body)).toBe(201)
  const put = await p.h.app.request(ticket.body.url, {
    method: 'PUT',
    headers: ticket.body.headers,
    body: new Uint8Array(bytes),
  })
  expect(put.status).toBe(200)
  return { uploadId: ticket.body.uploadId, ...file({ fileName: name, sizeBytes: bytes.length }) }
}

async function raise(who: Person, body: Record<string, unknown> = {}, expected = 201) {
  const b = await p.as(who)
  const r = await b.post<TicketDto & Refusal>(
    TICKETS,
    { category: 'fees', subject: 'Receipt total is wrong', body: BODY, ...body },
    key(),
  )
  expect(r.status, JSON.stringify(r.body)).toBe(expected)
  return r.body
}

const reply = (who: Browser, id: string, body: Record<string, unknown>) =>
  who.post<PlatformTicketDto & Refusal>(`${QUEUE}/${id}/messages`, body, key())

const patch = (who: Browser, id: string, body: Record<string, unknown>) =>
  who.request<PlatformTicketDto & Refusal>('PATCH', `${QUEUE}/${id}`, body, key())

async function notices(who: string, ticketId: string) {
  const { rows } = await p.h.db.pool.query<{ title_key: string; title_vars: Record<string, string>; link: string }>(
    `SELECT n.title_key, n.title_vars, n.link FROM notifications n JOIN users u ON u.id = n.user_id
      WHERE u.email = $1 AND n.school_id = $2 AND n.params ->> 'ticketId' = $3 ORDER BY n.created_at, n.id`,
    [`${who}@people.example`, p.h.a.id, ticketId],
  )
  return rows
}

async function audits(entityId: string) {
  const { rows } = await p.h.db.pool.query<{ action: string; actor_type: string; after: Record<string, unknown> }>(
    `SELECT action, actor_type, after FROM audit_log WHERE entity_id = $1 ORDER BY occurred_at, id`,
    [entityId],
  )
  return rows
}

async function platformAudits(entityId: string) {
  const { rows } = await p.h.db.pool.query<{
    action: string
    actor_id: string
    school_id: string
    before: Record<string, unknown> | null
    after: Record<string, unknown>
  }>(
    `SELECT action, actor_id, school_id, before, after FROM platform_audit
      WHERE entity_type = 'support_ticket' AND entity_id = $1 ORDER BY occurred_at, id`,
    [entityId],
  )
  return rows
}

/** One statement as a school's own database connection (app_user, that school), rolled back. */
async function asSchool<T = Record<string, unknown>>(
  schoolId: string,
  statement: string,
  values: unknown[] = [],
): Promise<{ rows: T[]; rowCount: number }> {
  const client = await p.h.db.appPool.connect()
  try {
    await client.query('BEGIN')
    await client.query(`SELECT set_config('app.school_id', $1, true)`, [schoolId])
    const result = await client.query(statement, values).catch((e: unknown) => e)
    await client.query('ROLLBACK')
    // A pg result, or the error the statement threw (pgCode reads its code); each caller knows which it expects.
    return result as unknown as { rows: T[]; rowCount: number }
  } finally {
    client.release()
  }
}

describe('raising a ticket', { timeout: 120_000 }, () => {
  it('anyone on the staff raises one, with where they were; a parent can’t; nothing free-text is in the audit log', async () => {
    const teacher = await p.as('teacher')
    const r = await teacher.post<TicketDto>(
      TICKETS,
      {
        category: 'attendance',
        subject: 'Register will not save',
        body: 'Period 3 shows a spinner forever.',
        urgent: true,
        context: {
          page: '/staff/attendance/mark/sec-1?period=3&name=Asha#code=abc',
          viewport: '1280x720',
          language: 'en-IN',
          release: 'abc1234',
        },
      },
      { headers: { 'idempotency-key': p.key(), 'user-agent': 'Mozilla/5.0 (test browser)' } },
    )
    expect(r.status, JSON.stringify(r.body)).toBe(201)
    expect(r.body).toMatchObject({
      category: 'attendance',
      subject: 'Register will not save',
      status: 'open',
      priority: 'urgent',
      awaitingMe: false,
    })
    expect(r.body.number).toMatch(/^T-\d{4,}$/)
    expect(r.body.raisedBy.role).toBe('teacher')
    expect(r.body.messages).toHaveLength(1)
    expect(r.body.messages[0]).toMatchObject({
      author: { type: 'school' },
      body: 'Period 3 shows a spinner forever.',
      internal: false,
      attachment: null,
    })
    // What the school gets back has no page, browser, assignee or targets: those are the platform team's.
    expect(Object.keys(r.body).sort()).toEqual(
      [
        'awaitingMe',
        'category',
        'createdAt',
        'id',
        'lastMessageAt',
        'messages',
        'number',
        'priority',
        'raisedBy',
        'status',
        'subject',
      ].sort(),
    )

    // The platform team sees the page (its query string and fragment dropped) and the browser.
    const seen = await pp.support.get<PlatformTicketDto>(`${QUEUE}/${r.body.id}`)
    expect(seen.status).toBe(200)
    expect(seen.body.context).toEqual({
      page: '/staff/attendance/mark/sec-1',
      userAgent: 'Mozilla/5.0 (test browser)',
      viewport: '1280x720',
      language: 'en-IN',
      release: 'abc1234',
    })
    expect(seen.body.school).toMatchObject({ id: p.h.a.id, subdomain: p.h.a.subdomain })
    // Urgent: answer within 2 hours, resolve within 8.
    expect(Date.parse(seen.body.firstResponseDueAt) - Date.parse(seen.body.createdAt)).toBe(2 * 3_600_000)
    expect(Date.parse(seen.body.resolveDueAt) - Date.parse(seen.body.createdAt)).toBe(8 * 3_600_000)

    const logged = await audits(r.body.id)
    expect(logged.map((a) => a.action)).toEqual(['support_ticket.raise'])
    expect(logged[0]!.after).toEqual({
      number: r.body.number,
      category: 'attendance',
      priority: 'urgent',
      status: 'open',
      attachment: false,
    })
    expect(JSON.stringify(logged)).not.toContain('spinner')
    expect(JSON.stringify(logged)).not.toContain('Register will not save')

    // A parent asks the school, not the platform.
    const parent = await p.asParent()
    expect((await parent.post(TICKETS, { category: 'fees', subject: 'Help me', body: 'Please' }, key())).status).toBe(
      403,
    )
    expect((await parent.get(TICKETS)).status).toBe(403)
    expect((await parent.post(`${TICKETS}/attachments`, file())).status).toBe(403)
    // And nobody without a session.
    expect((await new Browser(p.h.app, p.h.a.subdomain).get(TICKETS)).status).toBe(401)
  })

  it('refuses a malformed ticket, and a context that is not what the app sends', async () => {
    const admin = await p.as('admin')
    const bad = (body: Record<string, unknown>) =>
      admin.post<Refusal>(TICKETS, { category: 'fees', subject: 'A subject', body: 'Some text', ...body }, key())
    expect((await bad({ category: 'billing' })).status).toBe(400)
    expect((await bad({ subject: '' })).status).toBe(400)
    expect((await bad({ body: ' ' })).status).toBe(400)
    expect((await bad({ body: 'x'.repeat(5001) })).status).toBe(400)
    expect((await bad({ priority: 'urgent' })).status).toBe(400) // not a field: only `urgent`
    expect((await bad({ assigneeId: supportUserId })).status).toBe(400)
    expect((await bad({ context: { cookies: 'sos_session=abc' } })).status).toBe(400)
    // A page that is not an app path is dropped, not stored.
    const odd = await raise('admin', { context: { page: 'https://evil.example/x', viewport: 'huge', language: '<b>' } })
    const seen = await pp.owner.get<PlatformTicketDto>(`${QUEUE}/${odd.id}`)
    expect(seen.body.context).toMatchObject({ page: null, viewport: null, language: null, release: null })
  })
})

describe('a school sees only its own tickets', { timeout: 120_000 }, () => {
  it('another school gets nothing: not the list, not the ticket, not a reply, not a close; the platform sees both', async () => {
    const mine = await raise('admin')
    const theirs = await (
      await p.as('adminB')
    ).post<TicketDto>(
      TICKETS,
      { category: 'other', subject: 'School B question', body: 'Only school B should read this.' },
      key(),
    )
    expect(theirs.status).toBe(201)

    const b = await p.as('adminB')
    const listB = await b.get<TicketList>(TICKETS)
    expect(listB.body.tickets.map((t) => t.id)).toEqual([theirs.body.id])
    expect((await b.get(`${TICKETS}/${mine.id}`)).status).toBe(404)
    expect((await b.post(`${TICKETS}/${mine.id}/messages`, { body: 'let me in' }, key())).status).toBe(404)
    expect((await b.post(`${TICKETS}/${mine.id}/close`, undefined, key())).status).toBe(404)
    const listA = await (await p.as('admin')).get<TicketList>(TICKETS)
    expect(listA.body.tickets.map((t) => t.id)).toContain(mine.id)
    expect(listA.body.tickets.map((t) => t.id)).not.toContain(theirs.body.id)
    expect(JSON.stringify(listA.body)).not.toContain('School B question')

    const queue = await pp.support.get<PlatformTicketList>(QUEUE)
    expect(queue.status).toBe(200)
    const ids = queue.body.tickets.map((t) => t.id)
    expect(ids).toEqual(expect.arrayContaining([mine.id, theirs.body.id]))
    expect(queue.body.tickets.find((t) => t.id === theirs.body.id)!.school.id).toBe(p.h.b.id)
    const onlyB = await pp.support.get<PlatformTicketList>(`${QUEUE}?school=${p.h.b.id}`)
    expect(onlyB.body.tickets.map((t) => t.id)).toEqual([theirs.body.id])
    expect(queue.body.team.map((m) => m.role).sort()).toEqual(['owner', 'support'])

    // The database agrees, whatever the API does.
    const seen = await asSchool(p.h.b.id, 'SELECT id FROM support_tickets WHERE id = $1', [mine.id])
    expect(seen.rowCount).toBe(0)
    const messages = await asSchool(p.h.b.id, 'SELECT id FROM support_ticket_messages WHERE ticket_id = $1', [mine.id])
    expect(messages.rowCount).toBe(0)
  })

  it('inside a school: a teacher sees her own; the admin and the principal see every ticket', async () => {
    const hers = await raise('teacher', { subject: 'Teacher ticket' })
    const office = await raise('admin', { subject: 'Office ticket' })
    const other = await raise('otherTeacher', { subject: 'Other teacher ticket' })

    const teacher = await p.as('teacher')
    const list = await teacher.get<TicketList>(TICKETS)
    expect(list.status).toBe(200)
    expect(list.body.tickets.every((t) => t.raisedBy.role === 'teacher')).toBe(true)
    expect(list.body.tickets.map((t) => t.id)).toContain(hers.id)
    expect(list.body.tickets.map((t) => t.id)).not.toContain(office.id)
    expect(list.body.tickets.map((t) => t.id)).not.toContain(other.id)
    for (const id of [office.id, other.id]) {
      expect((await teacher.get(`${TICKETS}/${id}`)).status).toBe(404)
      expect((await teacher.post(`${TICKETS}/${id}/messages`, { body: 'me too' }, key())).status).toBe(404)
      expect((await teacher.post(`${TICKETS}/${id}/close`, undefined, key())).status).toBe(404)
    }
    expect((await teacher.get(`${TICKETS}/${hers.id}`)).status).toBe(200)

    for (const leader of ['admin', 'principal'] as const) {
      const b = await p.as(leader)
      const all = (await b.get<TicketList>(TICKETS)).body.tickets.map((t) => t.id)
      expect(all, leader).toEqual(expect.arrayContaining([hers.id, office.id, other.id]))
      expect((await b.get(`${TICKETS}/${hers.id}`)).status, leader).toBe(200)
    }
    // The accountant raises and follows their own, like anyone on the staff.
    const accountant = await p.as('accountant')
    const own = await raise('accountant', { subject: 'Accountant ticket' })
    const seen = (await accountant.get<TicketList>(TICKETS)).body.tickets.map((t) => t.id)
    expect(seen).toEqual([own.id])
  })

  it('the two sign-ins never cross: a school session is nobody on the platform routes, and the reverse', async () => {
    const ticket = await raise('admin')
    const admin = await p.as('admin')
    expect((await admin.get(QUEUE)).status).toBe(401)
    expect((await admin.get(`${QUEUE}/${ticket.id}`)).status).toBe(401)
    expect((await admin.post(`${QUEUE}/${ticket.id}/messages`, { body: 'as the platform' }, key())).status).toBe(401)
    expect((await admin.request('PATCH', `${QUEUE}/${ticket.id}`, { status: 'resolved' }, key())).status).toBe(401)
    for (const who of [pp.owner, pp.support]) {
      expect((await who.get(TICKETS)).status).toBe(401)
      expect((await who.get(`${TICKETS}/${ticket.id}`)).status).toBe(401)
      expect((await who.post(`${TICKETS}/${ticket.id}/messages`, { body: 'as the school' }, key())).status).toBe(401)
    }
  })

  it('a support view reads no tickets and raises none', async () => {
    const asked = await pp.support.post<SupportGrantDto>(
      '/api/platform/support/grants',
      { schoolId: p.h.a.id, reason: 'Looking into the receipt ticket for the office', minutes: 15 },
      key(),
    )
    expect(asked.status, JSON.stringify(asked.body)).toBe(201)
    const granted = await (
      await p.as('admin')
    ).post('/api/v1/support/access/grant', { id: asked.body.id, minutes: 15 }, key())
    expect(granted.status).toBe(200)
    const link = await pp.support.post<SupportEnterTicket>(`/api/platform/support/grants/${asked.body.id}/enter`)
    const view = new Browser(p.h.app, p.h.a.subdomain)
    await view.open()
    const entered = await view.post('/api/v1/auth/support/enter', { code: link.body.url.split('#code=')[1]! })
    expect(entered.status, JSON.stringify(entered.body)).toBe(200)

    const ticket = await raise('admin')
    for (const path of [TICKETS, `${TICKETS}/${ticket.id}`]) {
      const r = await view.get<Refusal>(path)
      expect(r.status, path).toBe(403)
      expect(r.body.error.code, path).toBe('support_not_allowed')
    }
    const before = (await p.h.db.pool.query('SELECT count(*)::int AS n FROM support_tickets')).rows[0].n
    for (const [path, body] of [
      [TICKETS, { category: 'fees', subject: 'From a view', body: 'text' }],
      [`${TICKETS}/${ticket.id}/messages`, { body: 'from a view' }],
      [`${TICKETS}/${ticket.id}/close`, undefined],
      [`${TICKETS}/attachments`, file()],
    ] as const) {
      const r = await view.post<Refusal>(path, body, key())
      expect(r.status, path).toBe(403)
      expect(r.body.error.code, path).toBe('support_read_only')
    }
    expect((await p.h.db.pool.query('SELECT count(*)::int AS n FROM support_tickets')).rows[0].n).toBe(before)
    await pp.support.post(`/api/platform/support/grants/${asked.body.id}/end`, undefined, key())
  })
})

describe('internal notes never reach the school', { timeout: 120_000 }, () => {
  it('not in the list, the ticket, a reply’s answer or a close’s; and the school is told nothing about one', async () => {
    const ticket = await raise('teacher')
    p.h.runtime.deps.messaging.outbox?.clear()
    const logBefore = (await messageLog(p.h, p.h.a.id)).length
    const note = await reply(pp.support, ticket.id, { body: SECRET_NOTE, internal: true })
    expect(note.status, JSON.stringify(note.body)).toBe(201)
    expect(note.body.messages.map((m) => [m.internal, m.author.type])).toEqual([
      [false, 'school'],
      [true, 'platform'],
    ])
    // Nothing the school can see moved: still open, still "nobody answered", the school is not being waited on.
    expect(note.body).toMatchObject({ status: 'open', firstRespondedAt: null })
    expect(note.body.lastMessageAt).toBe(ticket.lastMessageAt)
    expect(await notices('teacher', ticket.id)).toEqual([])
    expect((await messageLog(p.h, p.h.a.id)).length).toBe(logBefore)

    const answer = await reply(pp.support, ticket.id, { body: 'We are looking into it.' })
    expect(answer.status).toBe(201)
    const second = await reply(pp.owner, ticket.id, { body: `${SECRET_NOTE} (second)`, internal: true })
    expect(second.status).toBe(201)

    const teacher = await p.as('teacher')
    const admin = await p.as('admin')
    const responses = [
      await teacher.get(TICKETS),
      await teacher.get(`${TICKETS}/${ticket.id}`),
      await admin.get(TICKETS),
      await admin.get(`${TICKETS}/${ticket.id}`),
      await teacher.post(
        `${TICKETS}/${ticket.id}/messages`,
        { body: 'Thank you, it happens on every receipt.' },
        key(),
      ),
      await teacher.post(`${TICKETS}/${ticket.id}/close`, undefined, key()),
      await (await p.as('principal')).get(`${TICKETS}/${ticket.id}`),
    ]
    for (const r of responses) {
      expect(r.status).toBeLessThan(300)
      const text = JSON.stringify(r.body)
      expect(text).not.toContain('INTERNAL-ONLY')
      expect(text).not.toContain('"internal":true')
    }
    const detail = await admin.get<TicketDto>(`${TICKETS}/${ticket.id}`)
    expect(detail.body.messages.map((m) => m.body)).toEqual([
      BODY,
      'We are looking into it.',
      'Thank you, it happens on every receipt.',
    ])
    // The platform still has all five, in order.
    const full = await pp.owner.get<PlatformTicketDto>(`${QUEUE}/${ticket.id}`)
    expect(full.body.messages.map((m) => m.internal)).toEqual([false, true, false, true, false])
    // No internal note is in any audit row, bell item or message either.
    const everywhere = JSON.stringify([
      await audits(ticket.id),
      await platformAudits(ticket.id),
      await notices('teacher', ticket.id),
      p.h.runtime.deps.messaging.outbox?.list() ?? [],
    ])
    expect(everywhere).not.toContain('INTERNAL-ONLY')
    expect(everywhere).not.toContain('We are looking into it.')
  })

  it('the database keeps them from a school’s connection: not readable, not writable, and no posing as the platform', async () => {
    const ticket = await raise('admin')
    await reply(pp.support, ticket.id, { body: SECRET_NOTE, internal: true })
    await reply(pp.support, ticket.id, { body: 'A public answer.' })
    const truth = await p.h.db.pool.query('SELECT internal FROM support_ticket_messages WHERE ticket_id = $1', [
      ticket.id,
    ])
    expect(truth.rows.filter((r) => r.internal).length).toBe(1)

    const seen = await asSchool<{ body: string; internal: boolean }>(
      p.h.a.id,
      'SELECT body, internal FROM support_ticket_messages WHERE ticket_id = $1 ORDER BY created_at, id',
      [ticket.id],
    )
    expect(seen.rows.map((r) => r.internal)).toEqual([false, false])
    const asked = await asSchool<{ n: number }>(
      p.h.a.id,
      'SELECT count(*)::int AS n FROM support_ticket_messages WHERE internal OR body LIKE $1',
      ['%INTERNAL-ONLY%'],
    )
    expect(asked.rows[0]!.n).toBe(0)

    const insert = (authorType: string, internal: boolean) =>
      asSchool(
        p.h.a.id,
        `INSERT INTO support_ticket_messages (id, school_id, ticket_id, author_type, author_id, author_name, body,
                                              internal, created_at)
         VALUES (gen_random_uuid(), $1, $2, $3, gen_random_uuid(), 'School OS support', 'forged', $4, now())`,
        [p.h.a.id, ticket.id, authorType, internal],
      )
    expect(pgCode(await insert('platform', false))).toBe('42501')
    expect(pgCode(await insert('platform', true))).toBe('42501')
    expect(pgCode(await insert('school', true))).toMatch(/^(42501|23514)$/)
    expect(await insert('school', false)).toMatchObject({ rowCount: 1 })
    // Messages are permanent: nobody edits or removes one.
    expect(pgCode(await asSchool(p.h.a.id, `UPDATE support_ticket_messages SET body = 'edited'`))).toBe('42501')
    expect(pgCode(await asSchool(p.h.a.id, 'DELETE FROM support_ticket_messages'))).toBe('42501')
    const platformEdit = await p.h.db.platformPool
      .query(`UPDATE support_ticket_messages SET internal = false WHERE ticket_id = $1`, [ticket.id])
      .catch((e: unknown) => e)
    expect(pgCode(platformEdit)).toBe('42501')
    // And the platform's connection can only write as the platform.
    const posing = await p.h.db.platformPool
      .query(
        `INSERT INTO support_ticket_messages (id, school_id, ticket_id, author_type, author_id, author_name, body,
                                              internal, created_at)
         VALUES (gen_random_uuid(), $1, $2, 'school', gen_random_uuid(), 'The admin', 'forged', false, now())`,
        [p.h.a.id, ticket.id],
      )
      .catch((e: unknown) => e)
    expect(pgCode(posing)).toBe('42501')
  })

  it('a school changes a ticket only by replying or closing: never its priority, assignee, subject or targets', async () => {
    const ticket = await raise('admin')
    const set = (assignment: string, values: unknown[] = []) =>
      asSchool(p.h.a.id, `UPDATE support_tickets SET ${assignment} WHERE id = '${ticket.id}'`, values)
    expect(pgCode(await set(`priority = 'urgent'`))).toBe('42501')
    expect(pgCode(await set('assignee_id = $1', [supportUserId]))).toBe('42501')
    expect(pgCode(await set(`subject = 'Rewritten'`))).toBe('42501')
    expect(pgCode(await set(`first_response_due_at = now() + interval '1 year'`))).toBe('42501')
    expect(pgCode(await set(`resolve_due_at = now() + interval '1 year'`))).toBe('42501')
    expect(pgCode(await set('first_responded_at = now()'))).toBe('42501')
    expect(pgCode(await set('resolved_at = now()'))).toBe('42501')
    expect(pgCode(await set(`raised_by_name = 'Someone else'`))).toBe('42501')
    expect(pgCode(await set(`context = '{}'::jsonb`))).toBe('42501')
    expect(pgCode(await asSchool(p.h.a.id, 'DELETE FROM support_tickets'))).toBe('42501')
    // What it may: the status (the API only ever closes), and whose turn it is.
    expect(await set(`status = 'closed', closed_at = now()`)).toMatchObject({ rowCount: 1 })
    // The API has no field for any of them either.
    const admin = await p.as('admin')
    expect((await admin.post(`${TICKETS}/${ticket.id}/messages`, { body: 'x', internal: true }, key())).status).toBe(
      400,
    )
    expect(
      (await admin.post(`${TICKETS}/${ticket.id}/messages`, { body: 'x', status: 'resolved' }, key())).status,
    ).toBe(400)
    expect((await admin.request('PATCH', `${TICKETS}/${ticket.id}`, { priority: 'urgent' }, key())).status).toBe(404)
  })
})

describe('attachments', { timeout: 120_000 }, () => {
  it('only a PDF or a picture of at most 10 MB gets an upload link', async () => {
    const teacher = await p.as('teacher')
    const ask = (body: Record<string, unknown>) => teacher.post<Refusal>(`${TICKETS}/attachments`, body)
    expect((await ask(file({ contentType: 'application/zip' }))).status).toBe(400)
    expect((await ask(file({ contentType: 'text/html' }))).status).toBe(400)
    expect((await ask(file({ sizeBytes: 10 * 1024 * 1024 + 1 }))).status).toBe(400)
    expect((await ask(file({ sizeBytes: 0 }))).status).toBe(400)
    expect((await ask(file({ fileName: '../../etc/passwd' }))).status).toBe(400)
    expect((await ask(file({ fileName: 'a\\b.pdf' }))).status).toBe(400)
    expect((await ask(file())).status).toBe(201)
  })

  it('a message can only name a file its own writer uploaded, in its own school, once, as described', async () => {
    const teacher = await p.as('teacher')
    const uploaded = await upload(teacher)

    // Someone else's upload, or another school's: not there for them.
    const stolen = await raise('admin', { attachment: uploaded }, 409)
    expect(stolen.error.message).toMatch(/not arrived/)
    const b = await p.as('adminB')
    const acrossSchools = await b.post<Refusal>(
      TICKETS,
      { category: 'fees', subject: 'With your file', body: 'text', attachment: uploaded },
      key(),
    )
    expect(acrossSchools.status).toBe(409)
    // Described differently from what was uploaded.
    expect(
      (await raise('teacher', { attachment: { ...uploaded, sizeBytes: uploaded.sizeBytes + 1 } }, 400)).error.code,
    ).toBe('bad_request')
    // An upload link that was never used.
    const unused = await teacher.post<TicketAttachmentTicket>(`${TICKETS}/attachments`, file())
    await raise('teacher', { attachment: { uploadId: unused.body.uploadId, ...file() } }, 409)

    const ticket = await raise('teacher', { attachment: uploaded })
    expect(ticket.messages[0]!.attachment).toEqual({
      fileName: 'receipt.pdf',
      contentType: 'application/pdf',
      sizeBytes: PDF.length,
    })
    // No key, link or upload id in what anyone is shown.
    expect(JSON.stringify(ticket)).not.toContain('schools/')
    // Once: the same upload can't back a second message.
    const again = await teacher.post<Refusal>(
      `${TICKETS}/${ticket.id}/messages`,
      { body: 'same file again', attachment: uploaded },
      key(),
    )
    expect(again.status).toBe(409)
    expect(again.body.error.details?.reason).toBe('attachment_reused')

    const { rows } = await p.h.db.pool.query<{ attachment_key: string; author_id: string }>(
      'SELECT attachment_key, author_id FROM support_ticket_messages WHERE ticket_id = $1',
      [ticket.id],
    )
    expect(rows[0]!.attachment_key).toBe(
      `schools/${p.h.a.id}/support/${rows[0]!.author_id}/${uploaded.uploadId}/receipt.pdf`,
    )
    // The database refuses a key outside the school's support prefix.
    const outside = await p.h.db.pool
      .query(
        `INSERT INTO support_ticket_messages (id, school_id, ticket_id, author_type, author_id, author_name, body,
                                              attachment_key, attachment_name, attachment_type, attachment_size, created_at)
         VALUES (gen_random_uuid(), $1, $2, 'school', gen_random_uuid(), 'X', 'x', $3, 'f.pdf', 'application/pdf', 5, now())`,
        [p.h.a.id, ticket.id, `schools/${p.h.b.id}/support/x/y/f.pdf`],
      )
      .catch((e: unknown) => e)
    expect(pgCode(outside)).toBe('23514')
  })

  it('the file opens for its school and for the platform team (audited), never for another school', async () => {
    const teacher = await p.as('teacher')
    const ticket = await raise('teacher', { attachment: await upload(teacher, 'screen.pdf') })
    const messageId = ticket.messages[0]!.id
    const path = `${TICKETS}/${ticket.id}/messages/${messageId}/attachment`

    const mine = await teacher.get<{ url: string; expiresAt: string }>(path)
    expect(mine.status, JSON.stringify(mine.body)).toBe(200)
    const fetched = await p.h.app.request(mine.body.url)
    expect(fetched.status).toBe(200)
    expect(Buffer.from(await fetched.arrayBuffer()).equals(PDF)).toBe(true)
    expect((await (await p.as('admin')).get(path)).status).toBe(200)
    // Not another teacher, not another school, not a parent, not a message without a file.
    expect((await (await p.as('otherTeacher')).get(path)).status).toBe(404)
    expect((await (await p.as('adminB')).get(path)).status).toBe(404)
    expect((await (await p.asParent()).get(path)).status).toBe(403)
    const plain = await raise('teacher')
    expect((await teacher.get(`${TICKETS}/${plain.id}/messages/${plain.messages[0]!.id}/attachment`)).status).toBe(404)
    // A message id from another ticket doesn't open through this one.
    expect((await teacher.get(`${TICKETS}/${plain.id}/messages/${messageId}/attachment`)).status).toBe(404)

    const theirs = await pp.support.get<{ url: string }>(`${QUEUE}/${ticket.id}/messages/${messageId}/attachment`)
    expect(theirs.status, JSON.stringify(theirs.body)).toBe(200)
    expect((await p.h.app.request(theirs.body.url)).status).toBe(200)
    const opened = (await platformAudits(ticket.id)).filter((a) => a.action === 'support_ticket.attachment_opened')
    expect(opened).toHaveLength(1)
    expect(opened[0]).toMatchObject({ actor_id: supportUserId, school_id: p.h.a.id })
    expect(opened[0]!.after).toMatchObject({ number: ticket.number, messageId, fileName: 'screen.pdf' })
    expect((await (await p.as('admin')).get(`${QUEUE}/${ticket.id}/messages/${messageId}/attachment`)).status).toBe(401)
  })
})

describe('answering', { timeout: 120_000 }, () => {
  it('a public reply tells the raiser (bell and email, never the text); the ticket moves on; both roles can work it', async () => {
    const ticket = await raise('teacher', { subject: 'Marks page is blank' })
    p.h.runtime.deps.messaging.outbox?.clear()
    const logBefore = await messageLogIds(p.h, p.h.a.id)
    const answer = await reply(pp.support, ticket.id, { body: 'Please reload: we fixed the marks page.' })
    expect(answer.status, JSON.stringify(answer.body)).toBe(201)
    expect(answer.body).toMatchObject({ status: 'in_progress', awaitingMe: false })
    expect(answer.body.firstRespondedAt).toBe(p.h.runtime.clock.now().toISOString())
    expect(answer.body.messages.at(-1)).toMatchObject({
      author: { type: 'platform', name: 'Support' },
      internal: false,
    })

    expect(await notices('teacher', ticket.id)).toEqual([
      {
        title_key: 'notice.ticketReply',
        title_vars: { number: ticket.number },
        link: `/staff/help?ticket=${ticket.id}`,
      },
    ])
    const emails = (await messageLog(p.h, p.h.a.id, logBefore)).filter((m) => m.purpose === 'support_ticket')
    expect(emails.map((m) => [m.channel, m.status])).toEqual([['email', 'delivered']])
    const sent = p.h.runtime.deps.messaging.outbox!.list('teacher@people.example').at(-1)!
    expect(sent.title).toContain(ticket.number)
    expect(sent.text).not.toContain('reload')
    // Nobody else at the school is told.
    expect(await notices('admin', ticket.id)).toEqual([])

    // The teacher sees it is her turn, and answers.
    const teacher = await p.as('teacher')
    const mine = await teacher.get<TicketDto>(`${TICKETS}/${ticket.id}`)
    expect(mine.body).toMatchObject({ status: 'in_progress', awaitingMe: true })
    const back = await teacher.post<TicketDto>(
      `${TICKETS}/${ticket.id}/messages`,
      { body: 'Still blank for 10-A.' },
      key(),
    )
    expect(back.status).toBe(201)
    expect(back.body).toMatchObject({ status: 'in_progress', awaitingMe: false })
    const queued = await pp.owner.get<PlatformTicketList>(`${QUEUE}?school=${p.h.a.id}`)
    expect(queued.body.tickets.find((t) => t.id === ticket.id)).toMatchObject({ awaitingMe: true })

    // The owner takes it over: assigns, raises the priority, asks the school something.
    const worked = await patch(pp.owner, ticket.id, { assigneeId: supportUserId, priority: 'urgent' })
    expect(worked.status, JSON.stringify(worked.body)).toBe(200)
    expect(worked.body).toMatchObject({ priority: 'urgent', assignee: { id: supportUserId, name: 'Support' } })
    const asked = await reply(pp.owner, ticket.id, { body: 'Which exam?', status: 'waiting_school' })
    expect(asked.body.status).toBe('waiting_school')
    expect((await pp.support.get<PlatformTicketList>(`${QUEUE}?mine=1`)).body.tickets.map((t) => t.id)).toContain(
      ticket.id,
    )
    expect((await pp.owner.get<PlatformTicketList>(`${QUEUE}?mine=1`)).body.tickets.map((t) => t.id)).not.toContain(
      ticket.id,
    )
    expect(
      (await pp.owner.get<PlatformTicketList>(`${QUEUE}?status=waiting_school`)).body.tickets.map((t) => t.id),
    ).toContain(ticket.id)

    // Every platform write is in platform_audit with the school and the ticket, and none of the text.
    const logged = await platformAudits(ticket.id)
    expect(logged.map((a) => a.action)).toEqual([
      'support_ticket.replied',
      'support_ticket.updated',
      'support_ticket.replied',
    ])
    expect(logged.every((a) => a.school_id === p.h.a.id)).toBe(true)
    expect(logged[1]).toMatchObject({ actor_id: pp.ownerId, before: { priority: 'normal', assigneeId: null } })
    const text = JSON.stringify([logged, await audits(ticket.id)])
    for (const secret of ['reload', 'Still blank', 'Which exam', 'Marks page is blank'])
      expect(text).not.toContain(secret)
    expect((await audits(ticket.id)).map((a) => a.action)).toEqual(['support_ticket.raise', 'support_ticket.reply'])
  })

  it('status rules: the school only closes; a reply reopens a resolved ticket; a closed one takes no reply', async () => {
    const ticket = await raise('admin')
    const admin = await p.as('admin')
    // Resolved by the team: the raiser is told once.
    const resolved = await patch(pp.support, ticket.id, { status: 'resolved' })
    expect(resolved.status, JSON.stringify(resolved.body)).toBe(200)
    expect(resolved.body.status).toBe('resolved')
    expect(resolved.body.resolvedAt).toBe(p.h.runtime.clock.now().toISOString())
    expect((await notices('admin', ticket.id)).map((n) => [n.title_key, n.link])).toEqual([
      ['notice.ticketResolved', `/admin/help?ticket=${ticket.id}`],
    ])
    // Saying it again changes nothing and writes no second audit row.
    expect((await patch(pp.support, ticket.id, { status: 'resolved' })).status).toBe(200)
    expect((await platformAudits(ticket.id)).map((a) => a.action)).toEqual(['support_ticket.updated'])

    // The school replies: it is back with the team. Nobody there had answered, so it is open again.
    const reopened = await admin.post<TicketDto>(
      `${TICKETS}/${ticket.id}/messages`,
      { body: 'It is not fixed.' },
      key(),
    )
    expect(reopened.body.status).toBe('open')
    // After a public answer a later reopening goes to in progress.
    await reply(pp.support, ticket.id, { body: 'Try now.', status: 'resolved' })
    const again = await admin.post<TicketDto>(`${TICKETS}/${ticket.id}/messages`, { body: 'Still not.' }, key())
    expect(again.body.status).toBe('in_progress')

    // The platform may not put an answered ticket back to "open" (it means nobody answered).
    const toOpen = await patch(pp.support, ticket.id, { status: 'open' })
    expect(toOpen.status).toBe(409)
    expect((await patch(pp.support, ticket.id, { status: 'done' })).status).toBe(400)
    expect((await patch(pp.support, ticket.id, {})).status).toBe(400)
    expect((await patch(pp.support, ticket.id, { assigneeId: '00000000-0000-4000-8000-00000000dead' })).status).toBe(
      400,
    )
    expect((await patch(pp.support, '00000000-0000-4000-8000-00000000dead', { status: 'resolved' })).status).toBe(404)

    // The school closes; closing twice is fine; a closed ticket takes no reply from the school.
    const closed = await admin.post<TicketDto>(`${TICKETS}/${ticket.id}/close`, undefined, key())
    expect(closed.status).toBe(200)
    expect(closed.body).toMatchObject({ status: 'closed', awaitingMe: false })
    expect((await admin.post<TicketDto>(`${TICKETS}/${ticket.id}/close`, undefined, key())).body.status).toBe('closed')
    const late = await admin.post<Refusal>(`${TICKETS}/${ticket.id}/messages`, { body: 'One more thing' }, key())
    expect(late.status).toBe(409)
    expect((await audits(ticket.id)).map((a) => a.action)).toEqual([
      'support_ticket.raise',
      'support_ticket.reply',
      'support_ticket.reply',
      'support_ticket.close',
    ])
    const row = await p.h.db.pool.query('SELECT status, closed_at FROM support_tickets WHERE id = $1', [ticket.id])
    expect(row.rows[0].closed_at).not.toBeNull()
    // The team can reopen a closed ticket (never to "open"), which clears its closing time.
    const back = await patch(pp.owner, ticket.id, { status: 'in_progress' })
    expect(back.body.status).toBe('in_progress')
    const after = await p.h.db.pool.query('SELECT closed_at FROM support_tickets WHERE id = $1', [ticket.id])
    expect(after.rows[0].closed_at).toBeNull()
  })

  it('a replayed reply is answered once: one message, one bell item, one email', async () => {
    const ticket = await raise('teacher')
    const logBefore = (await messageLog(p.h, p.h.a.id)).filter((m) => m.purpose === 'support_ticket').length
    const same = key()
    const first = await pp.support.post<PlatformTicketDto>(`${QUEUE}/${ticket.id}/messages`, { body: 'On it.' }, same)
    const second = await pp.support.post<PlatformTicketDto>(`${QUEUE}/${ticket.id}/messages`, { body: 'On it.' }, same)
    // The write ran once. A platform answer is never kept for replay (it carries internal notes, and the key table
    // is readable by every connection of the app): the retry is told it was already done.
    expect([first.status, second.status]).toEqual([201, 409])
    expect((second.body as unknown as Refusal).error.code).toBe('idempotency_already_processed')
    await pp.support.post(`${QUEUE}/${ticket.id}/messages`, { body: 'SECRET-INTERNAL-REPLAY', internal: true }, key())
    const kept = await p.h.db.appPool.query(
      `SELECT count(*)::int AS n FROM idempotency_keys WHERE response_body LIKE '%SECRET-INTERNAL-REPLAY%' OR response_body LIKE '%On it.%'`,
    )
    expect(kept.rows[0].n).toBe(0)
    const full = await pp.support.get<PlatformTicketDto>(`${QUEUE}/${ticket.id}`)
    expect(full.body.messages).toHaveLength(3)
    expect(await notices('teacher', ticket.id)).toHaveLength(1)
    expect((await messageLog(p.h, p.h.a.id)).filter((m) => m.purpose === 'support_ticket').length).toBe(logBefore + 1)
    // The school's side too.
    const teacher = await p.as('teacher')
    const mineKey = key()
    await teacher.post(`${TICKETS}/${ticket.id}/messages`, { body: 'Thanks.' }, mineKey)
    await teacher.post(`${TICKETS}/${ticket.id}/messages`, { body: 'Thanks.' }, mineKey)
    expect((await pp.support.get<PlatformTicketDto>(`${QUEUE}/${ticket.id}`)).body.messages).toHaveLength(4)
  })

  it('a closed ticket takes no public answer unless it is reopened with it; a reopened ticket is not "resolved"', async () => {
    const ticket = await raise('teacher')
    const teacher = await p.as('teacher')
    await pp.support.request('PATCH', `${QUEUE}/${ticket.id}`, { status: 'resolved' }, key())
    // The school replies: the ticket is open work again, and its resolve timer runs again.
    expect((await teacher.post(`${TICKETS}/${ticket.id}/messages`, { body: 'Still happening.' }, key())).status).toBe(
      201,
    )
    const reopened = await pp.support.get<PlatformTicketDto>(`${QUEUE}/${ticket.id}`)
    expect(reopened.body.status).not.toBe('resolved')
    expect(reopened.body.timers.resolve).toBe('running')
    // Closed by the school: the platform can note, or reopen with its reply, never answer into the void.
    expect((await teacher.post(`${TICKETS}/${ticket.id}/close`, undefined, key())).status).toBe(200)
    const before = (await notices('teacher', ticket.id)).length
    const refused = await pp.support.post<Refusal>(`${QUEUE}/${ticket.id}/messages`, { body: 'Hello?' }, key())
    expect(refused.status).toBe(409)
    expect((await notices('teacher', ticket.id)).length).toBe(before)
    expect(
      (await pp.support.post(`${QUEUE}/${ticket.id}/messages`, { body: 'For the team.', internal: true }, key()))
        .status,
    ).toBe(201)
    const again = await pp.support.post<PlatformTicketDto>(
      `${QUEUE}/${ticket.id}/messages`,
      { body: 'We found it. Reopening.', status: 'in_progress' },
      key(),
    )
    expect(again.status).toBe(201)
    expect(again.body.status).toBe('in_progress')
    expect((await teacher.post(`${TICKETS}/${ticket.id}/messages`, { body: 'Thank you.' }, key())).status).toBe(201)
  })

  it('an answer reaches its raiser at a suspended school too (bell and email)', async () => {
    const ticket = await raise('teacher')
    const logBefore = (await messageLog(p.h, p.h.a.id)).filter((m) => m.purpose === 'support_ticket').length
    await p.h.db.pool.query(`UPDATE schools SET lifecycle_state = 'suspended' WHERE id = $1`, [p.h.a.id])
    try {
      const reply = await pp.support.post(
        `${QUEUE}/${ticket.id}/messages`,
        { body: 'Your account is suspended because…' },
        key(),
      )
      expect(reply.status).toBe(201)
      expect(await notices('teacher', ticket.id)).toHaveLength(1)
      expect((await messageLog(p.h, p.h.a.id)).filter((m) => m.purpose === 'support_ticket').length).toBe(logBefore + 1)
    } finally {
      await p.h.db.pool.query(`UPDATE schools SET lifecycle_state = 'live' WHERE id = $1`, [p.h.a.id])
    }
  })

  it('a school’s connection cannot raise a ticket already assigned, answered or resolved', async () => {
    const admin = (await p.h.db.pool.query(`SELECT id FROM users WHERE email = 'admin@people.example'`)).rows[0].id
    const insert = (extra: string, values: string) =>
      asSchool(
        p.h.a.id,
        `INSERT INTO support_tickets (id, school_id, category, subject, raised_by, raised_by_name, raised_by_role,
                                      created_at, first_response_due_at, resolve_due_at, last_message_at${extra})
         VALUES (gen_random_uuid(), '${p.h.a.id}', 'other', 'Forged', '${admin}', 'Admin', 'admin', now(),
                 now() + interval '1 hour', now() + interval '2 hours', now()${values})`,
      )
    expect(pgCode(await insert(', status', `, 'resolved'`))).toBe('42501')
    expect(pgCode(await insert(', first_responded_at', ', now()'))).toBe('42501')
    expect(pgCode(await insert(', last_message_by', `, 'platform'`))).toBe('42501')
  })
})

describe('response targets', { timeout: 120_000 }, () => {
  it('a timer runs until it is met or missed, on the server’s clock; the queue leads with what is waiting longest', async () => {
    const onTime = await raise('admin', { subject: 'Answered in time' })
    const late = await raise('admin', { subject: 'Answered late', urgent: true })
    const find = async (id: string) =>
      (await pp.support.get<PlatformTicketList>(`${QUEUE}?school=${p.h.a.id}`)).body.tickets.find((t) => t.id === id)!
    expect((await find(onTime.id)).timers).toEqual({ firstResponse: 'running', resolve: 'running' })

    await reply(pp.support, onTime.id, { body: 'Answered.' })
    expect((await find(onTime.id)).timers).toEqual({ firstResponse: 'met', resolve: 'running' })

    // The late one's targets have passed (set directly: the sessions here don't outlive hours of waiting).
    await p.h.db.pool.query(
      `UPDATE support_tickets SET first_response_due_at = created_at + interval '10 seconds',
              resolve_due_at = created_at + interval '20 seconds' WHERE id = $1`,
      [late.id],
    )
    p.h.runtime.clock.advance(60_000)
    expect((await find(late.id)).timers).toEqual({ firstResponse: 'overdue', resolve: 'overdue' })
    // Open and waiting longest comes first in the queue.
    const queue = await pp.support.get<PlatformTicketList>(`${QUEUE}?school=${p.h.a.id}`)
    expect(queue.body.tickets[0]!.id).toBe(late.id)
    expect(queue.body.now).toBe(p.h.runtime.clock.now().toISOString())
    // Answered and resolved after the targets: both stay missed.
    await reply(pp.support, late.id, { body: 'Sorry for the wait.', status: 'resolved' })
    expect((await find(late.id)).timers).toEqual({ firstResponse: 'overdue', resolve: 'overdue' })
    // A closed ticket nobody answered has no timer running.
    const dropped = await raise('admin', { subject: 'Never mind' })
    await (await p.as('admin')).post(`${TICKETS}/${dropped.id}/close`, undefined, key())
    expect((await find(dropped.id)).timers).toEqual({ firstResponse: 'none', resolve: 'none' })
    // Finished tickets come after everything still waiting.
    const order = (await pp.support.get<PlatformTicketList>(`${QUEUE}?school=${p.h.a.id}`)).body.tickets
    const firstFinished = order.findIndex((t) => t.status === 'resolved' || t.status === 'closed')
    expect(order.slice(firstFinished).every((t) => t.status === 'resolved' || t.status === 'closed')).toBe(true)
  })
})
