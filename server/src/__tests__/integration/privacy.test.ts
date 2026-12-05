// Privacy (Prompt 35; PRD CMP-1..CMP-3): consent and what it stops, rights requests, the family export, the school's
// settings and export, and the retention schedule with its nightly job. Erasure and offboarding have their own files.
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type {
  ConsentOverview,
  MyPrivacy,
  PrivacyRequest,
  RetentionRunResult,
  RetentionSchedule,
  SchoolExport,
} from '@shared/privacy'
import { PHOTOGRAPH_WITHHELD } from '@shared/privacy'
import { CURRENT_NOTICE_VERSION } from '@shared/privacy-notice'
import { runRetentionJob } from '../../privacy/retention'
import { uuidv7 } from '../../lib/uuid'
import { readCsv, readZip } from '../zip-reader'
import { createPrivacyHarness, type PrivacyHarness } from './privacy-harness'

let p: PrivacyHarness
const A = () => p.h.a.id
const gateway = () => p.h.runtime.deps.messaging.gateway

const answers = (list: { purpose: string; studentId?: string; granted: boolean }[]) => ({
  noticeVersion: CURRENT_NOTICE_VERSION,
  language: 'en',
  answers: list,
})

const paid = (channel: 'sms' | 'whatsapp', phone: string, purpose = 'circular') => ({
  channel,
  to: phone,
  recipient: { phone, email: null },
  purpose: purpose as 'circular',
  text: 'School reopens on Monday.',
})

const statuses = async () =>
  (
    await p.one<{ status: string }>('SELECT status FROM message_log WHERE school_id = $1 ORDER BY created_at, id', [
      A(),
    ])
  ).map((r) => r.status)

beforeAll(async () => {
  p = await createPrivacyHarness()
  // School A sends on both paid channels (so both are asked about), with room under its cap.
  await p.h.db.pool.query(
    `UPDATE schools SET messaging_channels = '{sms,whatsapp}', messaging_cap_paise = 10000000 WHERE id = $1`,
    [A()],
  )
  // The Kumar father starts with nothing answered (the seed gave every synthetic guardian a yes): a first sign-in.
  await p.h.db.pool.query('DELETE FROM consent_events WHERE school_id = $1 AND guardian_id = $2', [
    A(),
    p.kumar.father.id,
  ])
}, 120_000)

afterAll(async () => {
  await p?.close()
}, 30_000)

describe('consent: asked at the first sign-in, recorded, and changed', { timeout: 30_000 }, () => {
  it('a parent who has answered nothing is asked: the purposes the school uses, per child and for themselves', async () => {
    const parent = await p.asParent()
    const r = await parent.get<MyPrivacy>('/api/v1/privacy/me')
    expect(r.status).toBe(200)
    expect(r.body.notice).toEqual({ version: CURRENT_NOTICE_VERSION, status: 'draft' })
    // Not the demo school: no transport, so location is not asked.
    expect(r.body.purposes).toEqual(['photographs', 'sms', 'whatsapp'])
    expect(r.body.pending).toBe(true)
    expect(r.body.children).toEqual([
      {
        studentId: p.kumar.studentId,
        name: p.kumar.studentName,
        consents: { photographs: { decision: null, decidedAt: null, method: null, noticeVersion: null } },
        // The mother agreed already: photographs are on for the child although this parent hasn't answered.
        effect: {
          photographs: { allowed: true, othersAgreed: ['Mother Kumar'], othersRefused: [], othersNotAnswered: [] },
        },
      },
    ])
    expect(r.body.mine.sms?.decision).toBeNull()
    expect(r.body.responseTargetDays).toBe(30)
    // One parent agreed (the mother) and this one hasn't answered: on, and the office's "in effect" says the same,
    // from the one rule (shared/privacy.ts childConsentEffect).
    const office = await (
      await p.as('admin')
    ).get<ConsentOverview>(`/api/v1/privacy/consents?q=${encodeURIComponent(p.kumar.admissionNo)}`)
    expect(office.body.rows[0]!.allowed.photographs).toBe(true)
    expect(
      office.body.rows[0]!.guardians.find((g) => g.guardianId === p.kumar.father.id)!.consents.photographs?.decision ??
        null,
    ).toBeNull()
  })

  it('records each answer with who, when, the notice version, the method and a hash of the address, never the address', async () => {
    const parent = await p.asParent()
    const r = await p.write<MyPrivacy>(
      parent,
      'PUT',
      '/api/v1/privacy/me/consents',
      answers([
        { purpose: 'photographs', studentId: p.kumar.studentId, granted: true },
        { purpose: 'sms', granted: true },
        { purpose: 'whatsapp', granted: false },
      ]),
    )
    expect(r.status, JSON.stringify(r.body)).toBe(200)
    expect(r.body.pending).toBe(false)
    expect(r.body.mine.sms?.decision).toBe('granted')
    expect(r.body.mine.whatsapp?.decision).toBe('declined')
    expect(r.body.children[0]!.consents.photographs).toMatchObject({
      decision: 'granted',
      method: 'app',
      noticeVersion: CURRENT_NOTICE_VERSION,
    })
    const rows = await p.one<Record<string, string | null>>(
      `SELECT purpose, student_id, decision, method, notice_version, language, recorded_by_name, ip_hash, form_key
         FROM consent_events WHERE school_id = $1 AND guardian_id = $2 ORDER BY purpose`,
      [A(), p.kumar.father.id],
    )
    expect(rows.map((x) => [x.purpose, x.decision, x.student_id])).toEqual([
      ['photographs', 'granted', p.kumar.studentId],
      ['sms', 'granted', null],
      ['whatsapp', 'declined', null],
    ])
    for (const row of rows) {
      expect(row).toMatchObject({
        method: 'app',
        notice_version: CURRENT_NOTICE_VERSION,
        language: 'en',
        form_key: null,
      })
      expect(row.ip_hash).toMatch(/^[0-9a-f]{64}$/)
    }
    const [entry] = await p.one<{ action: string; after: { answers: unknown[] } }>(
      `SELECT action, after FROM audit_log WHERE school_id = $1 AND action = 'consent.recorded'`,
      [A()],
    )
    expect(entry!.after.answers).toHaveLength(3)
    // Answering the same again writes nothing new.
    const again = await p.write(
      parent,
      'PUT',
      '/api/v1/privacy/me/consents',
      answers([{ purpose: 'sms', granted: true }]),
    )
    expect(again.status).toBe(200)
    expect(
      await p.one('SELECT 1 FROM consent_events WHERE school_id = $1 AND guardian_id = $2', [A(), p.kumar.father.id]),
    ).toHaveLength(3)
  })

  it('refuses an old notice, a purpose the school does not ask about, and anyone else’s child', async () => {
    const parent = await p.asParent()
    const old = await p.write(parent, 'PUT', '/api/v1/privacy/me/consents', {
      ...answers([{ purpose: 'sms', granted: true }]),
      noticeVersion: 'draft-0',
    })
    expect(old.status).toBe(409)
    const location = await p.write(
      parent,
      'PUT',
      '/api/v1/privacy/me/consents',
      answers([{ purpose: 'location', studentId: p.kumar.studentId, granted: true }]),
    )
    expect(location.status).toBe(400)
    const other = await p.write(
      parent,
      'PUT',
      '/api/v1/privacy/me/consents',
      answers([{ purpose: 'photographs', studentId: p.lal.studentId, granted: true }]),
    )
    expect(other.status).toBe(403)
    // No staff role answers for a parent, and nobody answers signed out.
    for (const person of ['admin', 'teacher', 'principal'] as const) {
      expect((await (await p.as(person)).get('/api/v1/privacy/me')).status, person).toBe(403)
    }
  })

  it('consent is the school’s own: nothing of school A’s is visible from school B', async () => {
    const adminB = await p.as('adminB')
    const overview = await adminB.get<ConsentOverview>('/api/v1/privacy/consents')
    expect(overview.status).toBe(200)
    // (The synthetic schools share their students' names, so the check is on ids.)
    expect(overview.body.rows.map((r) => r.studentId)).not.toContain(p.kumar.studentId)
    expect(overview.body.rows).toHaveLength(4)
    expect(JSON.stringify(overview.body)).not.toContain(p.kumar.father.id)
  })
})

describe('consent stops the processing that depends on it, and nothing else', { timeout: 30_000 }, () => {
  it('a paid message goes only on a channel the guardian agreed to; sign-in codes and strangers are not held', async () => {
    await p.h.db.pool.query('DELETE FROM message_log WHERE school_id = $1', [A()])
    const scope = { scope: { schools: [A()] as [string] } }
    // SMS: agreed. WhatsApp: declined.
    const sent = await gateway().dispatch(
      [paid('sms', p.kumar.father.phone), paid('whatsapp', p.kumar.father.phone)],
      scope,
    )
    expect(sent.byStatus).toMatchObject({ delivered: 1, suppressed_consent: 1 })
    expect(sent.billedPaise).toBe(0) // the log transport is free; the held message reserved nothing
    expect((await statuses()).sort()).toEqual(['delivered', 'suppressed_consent'])
    // A sign-in code on WhatsApp is needed to sign in at all: never held.
    const code = await gateway().dispatch(
      [{ ...paid('whatsapp', p.kumar.father.phone, 'sign_in_code'), code: '123456' }],
      scope,
    )
    expect(code.delivered).toBe(1)
    // A number that is no guardian's (a staff phone typed into a circular): the consent asked for is a guardian's.
    expect((await gateway().dispatch([paid('whatsapp', '+919900000001')], scope)).delivered).toBe(1)
    // The composer's estimate says the same before anything is sent.
    const estimate = await gateway().estimate([paid('whatsapp', p.kumar.father.phone)], A())
    expect(estimate.held).toEqual({ suppressed_consent: 1 })
    expect(estimate.sending.whatsapp).toBe(0)
  })

  it('withdrawing stops the channel from the next message on, and agreeing again starts it', async () => {
    const parent = await p.asParent()
    const scope = { scope: { schools: [A()] as [string] } }
    const off = await p.write<MyPrivacy>(
      parent,
      'PUT',
      '/api/v1/privacy/me/consents',
      answers([{ purpose: 'sms', granted: false }]),
    )
    expect(off.body.mine.sms?.decision).toBe('withdrawn')
    expect((await gateway().dispatch([paid('sms', p.kumar.father.phone)], scope)).byStatus.suppressed_consent).toBe(1)
    // A guardian who never answered is not sent paid messages either: no answer is not a yes.
    await p.h.db.pool.query(
      'DELETE FROM consent_events WHERE school_id = $1 AND guardian_id = $2 AND student_id IS NULL',
      [A(), p.lal.mother.id],
    )
    expect((await gateway().dispatch([paid('sms', p.lal.mother.phone)], scope)).byStatus.suppressed_consent).toBe(1)
    // The other family's father, who agreed (the seed), still gets his.
    expect((await gateway().dispatch([paid('sms', p.lal.father.phone)], scope)).delivered).toBe(1)
    const on = await p.write<MyPrivacy>(
      parent,
      'PUT',
      '/api/v1/privacy/me/consents',
      answers([{ purpose: 'sms', granted: true }]),
    )
    expect(on.body.mine.sms?.decision).toBe('granted')
    expect((await gateway().dispatch([paid('sms', p.kumar.father.phone)], scope)).delivered).toBe(1)
  })

  it('a photograph of the child is shown to nobody once a parent says no; other documents are untouched', async () => {
    const admin = await p.as('admin')
    // A PNG's signature and then the test's own bytes (uploads are checked by their bytes: Prompt 36).
    const png = (...tail: number[]) => new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...tail])
    const upload = async (docType: string, bytes: Uint8Array) => {
      const file = { docType, fileName: `${docType}.png`, contentType: 'image/png', sizeBytes: bytes.byteLength }
      const ticket = await p.write<{
        document: { id: string }
        upload: { url: string; headers: Record<string, string>; uploadId: string }
      }>(admin, 'POST', `/api/v1/students/${p.kumar.studentId}/documents`, file)
      expect(ticket.status, JSON.stringify(ticket.body)).toBe(201)
      expect(await p.put(ticket.body.upload.url, ticket.body.upload.headers, bytes)).toBe(200)
      const done = await p.write(
        admin,
        'POST',
        `/api/v1/students/${p.kumar.studentId}/documents/${ticket.body.document.id}/complete`,
        {
          ...file,
          uploadId: ticket.body.upload.uploadId,
        },
      )
      expect(done.status, JSON.stringify(done.body)).toBe(200)
      return ticket.body.document.id
    }
    const photo = await upload('Photo', png(1, 2, 3, 4))
    const certificate = await upload('Birth certificate', png(5, 6, 7))
    const link = (who: Awaited<ReturnType<typeof p.as>>, doc: string) =>
      who.get<{ url?: string; error?: { message: string } }>(
        `/api/v1/students/${p.kumar.studentId}/documents/${doc}/download`,
      )
    const parent = await p.asParent()
    // The father agreed, the mother agreed (the seed): shown.
    expect((await link(admin, photo)).status).toBe(200)
    expect((await link(parent, photo)).status).toBe(200)
    // The father withdraws: one parent's no is enough.
    const off = await p.write<MyPrivacy>(
      parent,
      'PUT',
      '/api/v1/privacy/me/consents',
      answers([{ purpose: 'photographs', studentId: p.kumar.studentId, granted: false }]),
    )
    expect(off.body.children[0]!.consents.photographs?.decision).toBe('withdrawn')
    const refused = await link(admin, photo)
    expect(refused.status).toBe(403)
    expect(refused.body.error?.message).toBe(PHOTOGRAPH_WITHHELD)
    expect((await link(parent, photo)).status).toBe(403)
    expect((await link(await p.as('principal'), photo)).status).toBe(403)
    // The document is still on file, and every other document still opens.
    const list = await admin.get<{ docType: string }[]>(`/api/v1/students/${p.kumar.studentId}/documents`)
    expect(list.body.map((d) => d.docType).sort()).toEqual(expect.arrayContaining(['Birth certificate', 'Photo']))
    expect((await link(admin, certificate)).status).toBe(200)
    // Attendance, fees, marks and everything else the school must do never asks about consent: the parent still
    // reads their child's record.
    expect((await parent.get(`/api/v1/students/${p.kumar.studentId}`)).status).toBe(200)
  })

  it('the school sees who answered what; a teacher and the accountant do not', async () => {
    const admin = await p.as('admin')
    const r = await admin.get<ConsentOverview>(`/api/v1/privacy/consents?q=${encodeURIComponent(p.kumar.admissionNo)}`)
    expect(r.status).toBe(200)
    expect(r.body.purposes).toEqual(['photographs', 'sms', 'whatsapp'])
    const row = r.body.rows[0]!
    expect(row.name).toBe(p.kumar.studentName)
    expect(row.allowed).toEqual({ photographs: false })
    const father = row.guardians.find((g) => g.guardianId === p.kumar.father.id)!
    expect(father.consents.photographs?.decision).toBe('withdrawn')
    expect(father.consents.sms?.decision).toBe('granted')
    expect(father.consents.whatsapp?.decision).toBe('declined')
    expect(row.guardians.find((g) => g.guardianId === p.kumar.mother.id)!.consents.photographs?.decision).toBe(
      'granted',
    )
    expect(r.body.summary.students).toBe(4)
    expect(r.body.summary.withdrawn).toBeGreaterThanOrEqual(1)
    const refused = await admin.get<ConsentOverview>('/api/v1/privacy/consents?filter=refused')
    expect(refused.body.rows.map((x) => x.studentId)).toContain(p.kumar.studentId)
    for (const person of ['teacher', 'accountant', 'counsellor', 'frontOffice'] as const) {
      expect((await (await p.as(person)).get('/api/v1/privacy/consents')).status, person).toBe(403)
    }
    expect((await (await p.asParent()).get('/api/v1/privacy/consents')).status).toBe(403)
  })

  it('a paper form is recorded only with the signed form uploaded, by the school’s leaders', async () => {
    const admin = await p.as('admin')
    const form = { fileName: 'Consent form.pdf', contentType: 'application/pdf', sizeBytes: 5 }
    const body = (uploadId: string, extra: Record<string, unknown> = {}) => ({
      guardianId: p.lal.mother.id,
      signedOn: '2026-10-01',
      answers: [
        { purpose: 'photographs', studentId: p.lal.studentId, granted: false },
        { purpose: 'sms', granted: true },
      ],
      form: { uploadId, ...form },
      ...extra,
    })
    // No upload: refused.
    const none = await p.write(admin, 'POST', '/api/v1/privacy/consents/paper', body(uuidv7()))
    expect(none.status).toBe(409)
    const ticket = await p.write<{ uploadId: string; url: string; headers: Record<string, string> }>(
      admin,
      'POST',
      '/api/v1/privacy/paper-forms',
      form,
    )
    expect(ticket.status).toBe(201)
    // Five bytes that are no PDF: refused on their bytes (Prompt 36); then a real PDF's first bytes go up instead.
    expect(await p.put(ticket.body.url, ticket.body.headers, new Uint8Array([9, 9, 9, 9, 9]))).toBe(200)
    const junk = await p.write(admin, 'POST', '/api/v1/privacy/consents/paper', body(ticket.body.uploadId))
    expect(junk.status).toBe(400)
    expect(await p.put(ticket.body.url, ticket.body.headers, new TextEncoder().encode('%PDF-'))).toBe(200)
    const future = await p.write(
      admin,
      'POST',
      '/api/v1/privacy/consents/paper',
      body(ticket.body.uploadId, { signedOn: '2026-10-09' }),
    )
    expect(future.status).toBe(400)
    // A form signed before the answer already on record can't replace it (an old form found in a drawer does not
    // undo what the parent has said since).
    const [latest] = await p.one<{ day: string }>(
      `SELECT max((decided_at AT TIME ZONE 'Asia/Kolkata')::date)::text AS day FROM consent_events
        WHERE school_id = $1 AND guardian_id = $2`,
      [A(), p.lal.mother.id],
    )
    const stale = await p.write<{ error: { message: string } }>(
      admin,
      'POST',
      '/api/v1/privacy/consents/paper',
      body(ticket.body.uploadId, { signedOn: '2020-06-01' }),
    )
    expect(stale.status, `latest answer ${latest!.day}`).toBe(409)
    expect(stale.body.error.message).toContain('newer answer')
    const notTheirs = await p.write(admin, 'POST', '/api/v1/privacy/consents/paper', {
      ...body(ticket.body.uploadId),
      answers: [{ purpose: 'photographs', studentId: p.kumar.studentId, granted: true }],
    })
    expect(notTheirs.status).toBe(403)
    const ok = await p.write<{ recorded: number }>(
      admin,
      'POST',
      '/api/v1/privacy/consents/paper',
      body(ticket.body.uploadId),
    )
    expect(ok.status, JSON.stringify(ok.body)).toBe(201)
    expect(ok.body.recorded).toBe(2)
    const rows = await p.one<Record<string, unknown>>(
      `SELECT purpose, decision, method, signed_on::text AS signed_on, form_name, ip_hash, recorded_by_name FROM consent_events
        WHERE school_id = $1 AND guardian_id = $2 AND method = 'paper' ORDER BY purpose`,
      [A(), p.lal.mother.id],
    )
    expect(rows).toMatchObject([
      // She had agreed before (the seed): a no on paper is a withdrawal.
      {
        purpose: 'photographs',
        decision: 'withdrawn',
        signed_on: '2026-10-01',
        form_name: 'Consent form.pdf',
        ip_hash: null,
      },
      { purpose: 'sms', decision: 'granted', signed_on: '2026-10-01', ip_hash: null },
    ])
    expect(String(rows[0]!.recorded_by_name)).toContain('admin')
    expect(
      (await p.write(await p.as('teacher'), 'POST', '/api/v1/privacy/consents/paper', body(ticket.body.uploadId)))
        .status,
    ).toBe(403)
    // An answer is evidence: no role, not even the table's owner, can change one.
    await expect(
      p.h.db.pool.query(`UPDATE consent_events SET decision = 'granted' WHERE school_id = $1`, [A()]),
    ).rejects.toThrow(/append-only/)
  })
})

describe('requests: raised by a parent or logged by the school, tracked, and audited', { timeout: 30_000 }, () => {
  let correction: PrivacyRequest

  it('a parent raises a correction; the school sees it in its queue with its due date', async () => {
    const parent = await p.asParent()
    const empty = await p.write(parent, 'POST', '/api/v1/privacy/me/requests', {
      kind: 'correction',
      studentId: p.kumar.studentId,
    })
    expect(empty.status).toBe(400)
    const text = 'The date of birth is wrong: it should be 12 January 2019. SECRET-WORDS-OF-THE-PARENT'
    const raised = await p.write<PrivacyRequest>(parent, 'POST', '/api/v1/privacy/me/requests', {
      kind: 'correction',
      studentId: p.kumar.studentId,
      details: text,
    })
    expect(raised.status, JSON.stringify(raised.body)).toBe(201)
    correction = raised.body
    expect(correction).toMatchObject({
      ref: 'DR-1',
      kind: 'correction',
      status: 'open',
      raisedVia: 'app',
      // TEST_NOW is 2 October 2026 in India; the school's target is 30 days.
      dueOn: '2026-11-01',
      overdue: false,
      details: text,
      student: { id: p.kumar.studentId, name: p.kumar.studentName },
    })
    // The same thing can't be raised twice while it is open.
    const twice = await p.write(parent, 'POST', '/api/v1/privacy/me/requests', {
      kind: 'correction',
      studentId: p.kumar.studentId,
      details: 'again',
    })
    expect(twice.status).toBe(409)
    const queue = await (
      await p.as('admin')
    ).get<{ requests: PrivacyRequest[] }>('/api/v1/privacy/requests?status=open')
    expect(queue.body.requests.map((r) => r.ref)).toEqual(['DR-1'])
    expect(queue.body.requests[0]!.guardian).toEqual({ id: p.kumar.father.id, name: p.kumar.father.name })
    // The parent's own words are in the request, never in the audit log.
    const audit = await p.one<{ after: Record<string, unknown> }>(
      `SELECT after FROM audit_log WHERE school_id = $1 AND action = 'privacy.request_raised'`,
      [A()],
    )
    expect(audit[0]!.after).toMatchObject({ ref: 'DR-1', kind: 'correction', via: 'app', length: text.length })
    expect(JSON.stringify(audit)).not.toContain('SECRET-WORDS')
  })

  it('only the guardian who raised it, and the school’s leaders, reach a request', async () => {
    const other = await p.parent(p.lal.father.phone)
    expect((await other.get<{ requests: PrivacyRequest[] }>('/api/v1/privacy/me/requests')).body.requests).toEqual([])
    expect((await p.write(other, 'POST', `/api/v1/privacy/me/requests/${correction.id}/withdraw`)).status).toBe(404)
    expect((await other.post(`/api/v1/privacy/me/requests/${correction.id}/export-link`, {})).status).toBe(404)
    // About someone else's child: refused, whether or not the id exists.
    const notMine = await p.write(other, 'POST', '/api/v1/privacy/me/requests', {
      kind: 'erasure',
      studentId: p.kumar.studentId,
    })
    expect(notMine.status).toBe(403)
    for (const person of ['teacher', 'accountant', 'counsellor', 'frontOffice'] as const) {
      const who = await p.as(person)
      expect((await who.get('/api/v1/privacy/requests')).status, person).toBe(403)
      expect(
        (await p.write(who, 'PATCH', `/api/v1/privacy/requests/${correction.id}`, { status: 'in_progress' })).status,
        person,
      ).toBe(403)
    }
    // Another school's admin: its own queue is empty, and school A's request does not exist there.
    const adminB = await p.as('adminB')
    expect((await adminB.get<{ requests: PrivacyRequest[] }>('/api/v1/privacy/requests')).body.requests).toEqual([])
    expect(
      (await p.write(adminB, 'PATCH', `/api/v1/privacy/requests/${correction.id}`, { status: 'in_progress' })).status,
    ).toBe(404)
    expect((await adminB.get(`/api/v1/privacy/requests/${correction.id}/erasure`)).status).toBe(404)
  })

  it('the admin handles the correction: in progress, then completed with the answer the parent reads', async () => {
    const admin = await p.as('admin')
    const started = await p.write<PrivacyRequest>(admin, 'PATCH', `/api/v1/privacy/requests/${correction.id}`, {
      status: 'in_progress',
    })
    expect(started.body.status).toBe('in_progress')
    const noAnswer = await p.write(admin, 'PATCH', `/api/v1/privacy/requests/${correction.id}`, { status: 'completed' })
    expect(noAnswer.status).toBe(400)
    const done = await p.write<PrivacyRequest>(admin, 'PATCH', `/api/v1/privacy/requests/${correction.id}`, {
      status: 'completed',
      response: 'Corrected: the date of birth now reads 12 January 2019.',
    })
    expect(done.status, JSON.stringify(done.body)).toBe(200)
    expect(done.body).toMatchObject({
      status: 'completed',
      response: 'Corrected: the date of birth now reads 12 January 2019.',
    })
    expect(done.body.closedAt).not.toBeNull()
    // A closed request does not move again.
    expect(
      (await p.write(admin, 'PATCH', `/api/v1/privacy/requests/${correction.id}`, { status: 'in_progress' })).status,
    ).toBe(409)
    const mine = await (await p.asParent()).get<{ requests: PrivacyRequest[] }>('/api/v1/privacy/me/requests')
    expect(mine.body.requests[0]).toMatchObject({ ref: 'DR-1', status: 'completed', handledByName: null })
    expect(mine.body.requests[0]!.response).toContain('12 January 2019')
    const audit = await p.one<{ action: string }>(
      `SELECT action FROM audit_log WHERE school_id = $1 AND action LIKE 'privacy.request%' ORDER BY occurred_at, id`,
      [A()],
    )
    expect(audit.map((a) => a.action)).toEqual([
      'privacy.request_raised',
      'privacy.request_updated',
      'privacy.request_updated',
    ])
  })

  it('the school logs a complaint a guardian made at the office, only about that guardian’s own child', async () => {
    const admin = await p.as('admin')
    const wrong = await p.write(admin, 'POST', '/api/v1/privacy/requests', {
      guardianId: p.lal.father.id,
      kind: 'grievance',
      studentId: p.kumar.studentId,
      details: 'x',
    })
    expect(wrong.status).toBe(400)
    const logged = await p.write<PrivacyRequest>(admin, 'POST', '/api/v1/privacy/requests', {
      guardianId: p.lal.father.id,
      kind: 'grievance',
      studentId: p.lal.studentId,
      details: 'Said at the office that a circular reached the wrong number.',
    })
    expect(logged.status, JSON.stringify(logged.body)).toBe(201)
    expect(logged.body).toMatchObject({ ref: 'DR-2', raisedVia: 'school', status: 'open' })
    // The guardian sees it in the app, and may take it back.
    const other = await p.parent(p.lal.father.phone)
    expect(
      (await other.get<{ requests: PrivacyRequest[] }>('/api/v1/privacy/me/requests')).body.requests.map((r) => r.ref),
    ).toEqual(['DR-2'])
    const withdrawn = await p.write<PrivacyRequest>(
      other,
      'POST',
      `/api/v1/privacy/me/requests/${logged.body.id}/withdraw`,
    )
    expect(withdrawn.body.status).toBe('withdrawn')
  })
})

describe('the family export: everything about the family, and nothing about anyone else', { timeout: 60_000 }, () => {
  let request: PrivacyRequest

  beforeAll(async () => {
    const [staff] = await p.one<{ id: string }>(`SELECT id FROM staff WHERE school_id = $1 AND employee_id = 'T-001'`, [
      A(),
    ])
    // Things an export must carry (the family's own) and things it must not (internal, or someone else's).
    await p.h.db.pool.query(
      `INSERT INTO student_notes (id, school_id, student_id, note_date, kind, category, body, by_name)
       VALUES ($1, $2, $3, '2026-09-20', 'incident', 'Behaviour', 'INTERNAL-OFFICE-NOTE about the family', 'Office')`,
      [uuidv7(), A(), p.kumar.studentId],
    )
    // One conversation per child and teacher, which both parents write in.
    const thread = uuidv7()
    await p.h.db.pool.query(
      `INSERT INTO message_threads (id, school_id, student_id, staff_id, guardian_id, last_message_at, last_from)
       VALUES ($1, $2, $3, $4, $5, now(), 'parent')`,
      [thread, A(), p.kumar.studentId, staff!.id, p.kumar.father.id],
    )
    for (const [guardian, body] of [
      [p.kumar.father, 'FATHER-OWN-MESSAGE to the teacher'],
      [p.kumar.mother, 'MOTHER-OWN-MESSAGE to the teacher'],
    ] as const) {
      await p.h.db.pool.query(
        `INSERT INTO thread_messages (id, school_id, thread_id, sender, guardian_id, body, sent_at)
         VALUES ($1, $2, $3, 'parent', $4, $5, now())`,
        [uuidv7(), A(), thread, guardian.id, body],
      )
    }
    await p.h.db.pool.query(
      `INSERT INTO thread_messages (id, school_id, thread_id, sender, staff_id, body, sent_at)
       VALUES ($1, $2, $3, 'staff', $4, 'TEACHER-REPLY to the family', now())`,
      [uuidv7(), A(), thread, staff!.id],
    )
    await p.h.db.pool.query(
      `INSERT INTO student_health (school_id, student_id, blood_group, allergies) VALUES ($1, $2, 'B+', 'KUMAR-ALLERGY')
       ON CONFLICT (school_id, student_id) DO UPDATE SET allergies = excluded.allergies`,
      [A(), p.kumar.studentId],
    )
    await p.h.db.pool.query(
      `INSERT INTO student_health (school_id, student_id, blood_group, allergies) VALUES ($1, $2, 'O+', 'LAL-ALLERGY')
       ON CONFLICT (school_id, student_id) DO UPDATE SET allergies = excluded.allergies`,
      [A(), p.lal.studentId],
    )
  })

  it('a request to see data prepares the family’s export, and the parent downloads it through a short link', async () => {
    const parent = await p.asParent()
    const raised = await p.write<PrivacyRequest>(parent, 'POST', '/api/v1/privacy/me/requests', { kind: 'access' })
    expect(raised.status, JSON.stringify(raised.body)).toBe(201)
    // The queue isn't running in tests, so the export ran inline: by now it is ready and the request is answered.
    const [mine] = (
      await parent.get<{ requests: PrivacyRequest[] }>('/api/v1/privacy/me/requests')
    ).body.requests.filter((r) => r.kind === 'access')
    request = mine!
    expect(request.status).toBe('completed')
    expect(request.export).toMatchObject({ status: 'ready', problem: null })
    expect(request.export!.parts).toHaveLength(1)
    expect(request.export!.parts[0]!.name).toMatch(/^my-data-\d{4}-\d{2}-\d{2}\.zip$/)
    // The link is to the file store, lasts five minutes, and each one is audited.
    const link = await parent.post<{ url: string; expiresAt: string }>(
      `/api/v1/privacy/me/requests/${request.id}/export-link`,
      {},
    )
    expect(link.status, JSON.stringify(link.body)).toBe(200)
    expect(link.body.url).toMatch(/^\/api\/dev\/files\//)
    expect(new Date(link.body.expiresAt).getTime() - p.h.runtime.clock.now().getTime()).toBe(5 * 60_000)
    const zip = readZip(await p.download(link.body.url))
    const text = [...zip.entries()].map(([name, data]) => `${name}\n${data.toString('utf8')}`).join('\n')

    // Their own: the child, the father's own record, the child's health, the father's own messages, documents.
    const students = readCsv(zip.get('students.csv')!)
    expect(students.map((s) => s.admission_no)).toEqual([p.kumar.admissionNo])
    const guardians = readCsv(zip.get('guardians.csv')!)
    expect(guardians.find((g) => g.this_is_you === 'true')).toMatchObject({
      name: p.kumar.father.name,
      phone: `'${p.kumar.father.phone}`,
    })
    expect(text).toContain('KUMAR-ALLERGY')
    expect(text).toContain('FATHER-OWN-MESSAGE')
    expect(text).toContain('TEACHER-REPLY')
    expect(readCsv(zip.get('consents.csv')!).length).toBeGreaterThan(0)
    expect(readCsv(zip.get('privacy-requests.csv')!).map((r) => r.request_no)).toContain('DR-1')
    expect([...zip.keys()]).toEqual(expect.arrayContaining([`documents/${p.kumar.admissionNo}/Photo-Photo.png`]))
    expect(request.export!.contents).toMatchObject({ 'students.csv': 1, documents: 2 })

    // The other parent of the same child: by name only. Her phone and her own messages are hers.
    const mother = guardians.find((g) => g.this_is_you === 'false')!
    expect(mother).toMatchObject({ name: p.kumar.mother.name, phone: '', email: '' })
    expect(text).not.toContain(p.kumar.mother.phone)
    expect(text).not.toContain('MOTHER-OWN-MESSAGE')

    // Nobody else's: no other student, guardian or phone of the school, no staff contact, no internal note.
    for (const forbidden of [
      p.lal.studentName,
      p.lal.admissionNo,
      p.lal.father.name,
      p.lal.father.phone,
      p.lal.mother.phone,
      'LAL-ALLERGY',
      'INTERNAL-OFFICE-NOTE',
    ]) {
      expect(text, forbidden).not.toContain(forbidden)
    }
    const staff = await p.one<{ phone: string | null; email: string | null }>(
      'SELECT phone, email FROM staff WHERE school_id = $1',
      [A()],
    )
    for (const s of staff) {
      if (s.phone) expect(text).not.toContain(s.phone)
      if (s.email) expect(text).not.toContain(s.email)
    }
    const others = await p.one<{ phone: string }>('SELECT phone FROM guardians WHERE school_id = $1 AND id <> $2', [
      A(),
      p.kumar.father.id,
    ])
    for (const g of others) expect(text, g.phone).not.toContain(g.phone)
    // No storage paths, token hashes or ids of the store leak into the listing.
    expect(text).not.toContain('schools/')
  })

  it('nobody else gets a link to it; the school’s leaders can (audited); and it expires', async () => {
    const other = await p.parent(p.lal.father.phone)
    expect((await other.post(`/api/v1/privacy/me/requests/${request.id}/export-link`, {})).status).toBe(404)
    expect((await (await p.as('teacher')).post(`/api/v1/privacy/requests/${request.id}/export-link`, {})).status).toBe(
      403,
    )
    expect((await (await p.as('adminB')).post(`/api/v1/privacy/requests/${request.id}/export-link`, {})).status).toBe(
      404,
    )
    const admin = await p.as('admin')
    expect((await admin.post(`/api/v1/privacy/requests/${request.id}/export-link`, {})).status).toBe(200)
    const audit = await p.one<{ after: { by: string } }>(
      `SELECT after FROM audit_log WHERE school_id = $1 AND action = 'privacy.export_link' ORDER BY occurred_at, id`,
      [A()],
    )
    expect(audit.map((a) => a.after.by)).toEqual(['guardian', 'school'])
    // A link that was given out stops working after five minutes.
    const parent = await p.asParent()
    const link = await parent.post<{ url: string }>(`/api/v1/privacy/me/requests/${request.id}/export-link`, {})
    p.h.runtime.clock.advance(5 * 60_000 + 1_000)
    expect((await p.h.app.request(link.body.url)).status).not.toBe(200)
    // Seven days on the nightly job removes the files; the export is then expired and no link is given.
    p.h.runtime.clock.advance(7 * 24 * 3600_000)
    const { db, files, clock } = p.h.runtime.deps
    const run = await runRetentionJob({ db, files, clock, log: p.h.runtime.deps.log })
    expect(run.records).toBeGreaterThanOrEqual(1)
    const [row] = await p.one<{ status: string; parts: unknown[] }>(
      'SELECT status, parts FROM privacy_exports WHERE id = $1',
      [request.export!.id],
    )
    expect(row).toEqual({ status: 'expired', parts: [] })
    const listed: string[] = []
    for await (const object of files.list(`schools/${A()}/exports/${request.export!.id}/`)) listed.push(object.key)
    expect(listed).toEqual([])
    expect((await parent.post(`/api/v1/privacy/me/requests/${request.id}/export-link`, {})).status).toBe(409)
    p.h.runtime.clock.advance(-(7 * 24 * 3600_000 + 5 * 60_000 + 1_000))
  })
})

describe('the school’s settings, its own export and the retention schedule', { timeout: 60_000 }, () => {
  it('the grievance officer is set by the school’s leaders and shown to everyone in Help', async () => {
    const admin = await p.as('admin')
    expect((await (await p.asParent()).get<{ officer: unknown }>('/api/v1/privacy/contact')).body.officer).toBeNull()
    const bad = await p.write(admin, 'PUT', '/api/v1/privacy/settings', {
      officer: { name: 'Meera Nair', email: null, phone: null },
      responseTargetDays: 30,
    })
    expect(bad.status).toBe(400)
    const saved = await p.write(admin, 'PUT', '/api/v1/privacy/settings', {
      officer: { name: 'Meera Nair', email: 'Grievance@School.example', phone: '+919876500000' },
      responseTargetDays: 21,
    })
    expect(saved.status, JSON.stringify(saved.body)).toBe(200)
    for (const who of [await p.asParent(), await p.as('teacher'), await p.as('accountant')]) {
      expect((await who.get('/api/v1/privacy/contact')).body).toEqual({
        officer: { name: 'Meera Nair', email: 'grievance@school.example', phone: '+919876500000' },
      })
    }
    expect(
      (
        await p.write(await p.as('teacher'), 'PUT', '/api/v1/privacy/settings', {
          officer: null,
          responseTargetDays: 30,
        })
      ).status,
    ).toBe(403)
    // The audit masks the officer's contact details, as it does everyone's.
    const [entry] = await p.one<{ after: { officer: { email: string; phone: string } } }>(
      `SELECT after FROM audit_log WHERE school_id = $1 AND action = 'privacy.settings_changed'`,
      [A()],
    )
    expect(JSON.stringify(entry)).not.toContain('9876500000')
    // The next request is due by the new target.
    const raised = await p.write<PrivacyRequest>(await p.asParent(), 'POST', '/api/v1/privacy/me/requests', {
      kind: 'grievance',
      details: 'A complaint to test the target.',
    })
    expect(raised.body.dueOn).toBe('2026-10-23')
  })

  it('the retention schedule keeps everything until the school sets a period, and only where a period can be set', async () => {
    const admin = await p.as('admin')
    const schedule = await admin.get<RetentionSchedule>('/api/v1/privacy/retention')
    expect(schedule.status).toBe(200)
    expect(schedule.body.rules.every((r) => r.months === null)).toBe(true)
    expect(schedule.body.rules.filter((r) => r.auto).map((r) => r.category)).toEqual([
      'former_students',
      'notifications',
      'import_files',
    ])
    const locked = await p.write(admin, 'PUT', '/api/v1/privacy/retention', {
      rules: [{ category: 'fees', months: 12 }],
    })
    expect(locked.status).toBe(400)
    const saved = await p.write<RetentionSchedule>(admin, 'PUT', '/api/v1/privacy/retention', {
      rules: [{ category: 'notifications', months: 6, note: 'Agreed by the management committee.' }],
    })
    expect(saved.status, JSON.stringify(saved.body)).toBe(200)
    expect(saved.body.rules.find((r) => r.category === 'notifications')).toMatchObject({
      months: 6,
      schoolNote: 'Agreed by the management committee.',
    })
    expect((await (await p.as('teacher')).get('/api/v1/privacy/retention')).status).toBe(403)
    expect(
      (
        await p.write(await p.as('accountant'), 'PUT', '/api/v1/privacy/retention', {
          rules: [{ category: 'notifications', months: 1 }],
        })
      ).status,
    ).toBe(403)
  })

  it('a dry run counts what the job would delete and changes nothing; the job then deletes exactly that', async () => {
    const [user] = await p.one<{ user_id: string }>(
      `SELECT user_id FROM user_roles WHERE school_id = $1 AND role = 'admin' LIMIT 1`,
      [A()],
    )
    const notice = (createdAt: string, dedupe: string) =>
      p.h.db.pool.query(
        `INSERT INTO notifications (id, school_id, user_id, title_key, link, module, dedupe_key, created_at)
         VALUES ($1, $2, $3, 'notice.absent', '/staff', 'att', $4, $5)`,
        [uuidv7(), A(), user!.user_id, dedupe, createdAt],
      )
    await notice('2026-03-31T10:00:00+05:30', 'old-1') // older than 6 months before 2 Oct 2026 (the cutoff is 2 April)
    await notice('2026-04-01T10:00:00+05:30', 'old-2')
    await notice('2026-04-02T10:00:00+05:30', 'on-the-cutoff') // not before the cutoff: kept
    await notice('2026-09-30T10:00:00+05:30', 'recent')
    // The same rows in school B, which set no period: never touched.
    const [userB] = await p.one<{ user_id: string }>(`SELECT user_id FROM user_roles WHERE school_id = $1 LIMIT 1`, [
      p.h.b.id,
    ])
    await p.h.db.pool.query(
      `INSERT INTO notifications (id, school_id, user_id, title_key, link, module, created_at)
       VALUES ($1, $2, $3, 'notice.absent', '/staff', 'att', '2020-01-01T10:00:00+05:30')`,
      [uuidv7(), p.h.b.id, userB!.user_id],
    )
    const count = async (school: string) =>
      (await p.one<{ n: number }>('SELECT count(*)::int AS n FROM notifications WHERE school_id = $1', [school]))[0]!.n
    const before = await count(A())
    const runsBefore = (await p.one('SELECT 1 FROM retention_runs WHERE school_id = $1', [A()])).length

    const admin = await p.as('admin')
    const preview = await admin.get<RetentionRunResult>('/api/v1/privacy/retention/preview')
    expect(preview.status, JSON.stringify(preview.body)).toBe(200)
    expect(preview.body.dryRun).toBe(true)
    expect(preview.body.categories).toEqual([
      { category: 'notifications', months: 6, cutoff: '2026-04-02', items: 2, records: 2 },
    ])
    expect(await count(A())).toBe(before)
    // A dry run records nothing (the one run on record is the earlier test's).
    expect(await p.one('SELECT 1 FROM retention_runs WHERE school_id = $1', [A()])).toHaveLength(runsBefore)

    const { db, files, clock, log } = p.h.runtime.deps
    const run = await runRetentionJob({ db, files, clock, log })
    expect(run.schools).toBe(3)
    expect(await count(A())).toBe(before - 2)
    expect(await count(p.h.b.id)).toBe(1)
    const kept = await p.one<{ dedupe_key: string }>(
      'SELECT dedupe_key FROM notifications WHERE school_id = $1 AND dedupe_key IS NOT NULL ORDER BY dedupe_key',
      [A()],
    )
    expect(kept.map((k) => k.dedupe_key)).toEqual(['on-the-cutoff', 'recent'])
    const [stored] = await p.one<{ result: RetentionRunResult }>(
      // (Not "the latest": an earlier test ran the job with the clock a week ahead.)
      `SELECT result FROM retention_runs WHERE school_id = $1 AND result -> 'categories' <> '[]'::jsonb`,
      [A()],
    )
    expect(stored!.result.categories).toEqual([
      { category: 'notifications', months: 6, cutoff: '2026-04-02', items: 2, records: 2 },
    ])
    const [audit] = await p.one<{ actor_type: string; after: Record<string, unknown> }>(
      `SELECT actor_type, after FROM audit_log WHERE school_id = $1 AND action = 'privacy.retention_run'`,
      [A()],
    )
    expect(audit).toMatchObject({ actor_type: 'system', after: { notifications: { items: 2, records: 2 } } })
    // The schedule page shows the last run; running again finds nothing more.
    const schedule = await admin.get<RetentionSchedule>('/api/v1/privacy/retention')
    expect(schedule.body.lastRun).toMatchObject({ dryRun: false, by: 'job' })
    await runRetentionJob({ db, files, clock, log })
    expect(await count(A())).toBe(before - 2)
    // The job never touched a fee, exam or payroll record (it names none of those tables: a source check).
  })

  it('a suspended or offboarded school is skipped by the job', async () => {
    await p.h.db.pool.query(`UPDATE schools SET lifecycle_state = 'suspended' WHERE id = $1`, [p.h.c.id])
    const { db, files, clock, log } = p.h.runtime.deps
    expect((await runRetentionJob({ db, files, clock, log })).schools).toBe(2)
    await p.h.db.pool.query(`UPDATE schools SET lifecycle_state = 'live' WHERE id = $1`, [p.h.c.id])
  })

  it('the whole school’s export opens, holds every table and file, and leaves secrets out', async () => {
    const admin = await p.as('admin')
    // A whole-school export includes pay: someone who may not see salaries can't take it.
    await p.h.db.pool.query(
      `UPDATE field_permissions SET allowed = false WHERE school_id = $1 AND field = 'salaries' AND role = 'admin'`,
      [A()],
    )
    expect((await p.write(admin, 'POST', '/api/v1/privacy/exports', { scope: 'school' })).status).toBe(403)
    await p.h.db.pool.query(
      `UPDATE field_permissions SET allowed = true WHERE school_id = $1 AND field = 'salaries' AND role = 'admin'`,
      [A()],
    )
    expect((await p.write(await p.as('teacher'), 'POST', '/api/v1/privacy/exports', { scope: 'school' })).status).toBe(
      403,
    )
    expect(
      (await p.write(await p.as('accountant'), 'POST', '/api/v1/privacy/exports', { scope: 'school' })).status,
    ).toBe(403)

    const started = await p.write<{ id: string }>(admin, 'POST', '/api/v1/privacy/exports', { scope: 'school' })
    expect(started.status, JSON.stringify(started.body)).toBe(201)
    const list = await admin.get<{ exports: SchoolExport[] }>('/api/v1/privacy/exports')
    const exported = list.body.exports.find((e) => e.id === started.body.id)!
    expect(exported).toMatchObject({ scope: 'school', status: 'ready', student: null })
    const link = await admin.post<{ url: string }>(`/api/v1/privacy/exports/${started.body.id}/link`, {})
    expect(link.status).toBe(200)
    const zip = readZip(await p.download(link.body.url))
    expect(zip.get('README.txt')!.toString()).toContain('ZoCampus: school data export')
    // Every school table is there (the catalogue decides, not a list someone must remember to extend).
    const students = readCsv(zip.get('data/students.csv')!)
    expect(students).toHaveLength(4)
    expect(students.map((s) => s.school_id)).toEqual(Array(4).fill(A()))
    for (const table of [
      'guardians',
      'staff',
      'enrolments',
      'consent_events',
      'data_requests',
      'audit_log',
      'user_roles',
    ]) {
      expect(zip.has(`data/${table}.csv`), table).toBe(true)
    }
    expect(exported.contents).toMatchObject({ students: 4, guardians: 8, school: 1 })
    // The files the school stored (the Kumar documents), not earlier exports.
    const files = [...zip.keys()].filter((k) => k.startsWith('files/'))
    expect(files.some((f) => f.includes(`students/${p.kumar.studentId}/`))).toBe(true)
    expect(files.some((f) => f.includes('exports/'))).toBe(false)
    // Only this school.
    const all = [...zip.values()].map((v) => v.toString('utf8')).join('\n')
    expect(all).not.toContain(p.h.b.id)
    expect(all).not.toContain(p.h.c.id)
    // No sign-in plumbing, and no secret or hash column anywhere.
    for (const table of [
      'sessions',
      'otp_challenges',
      'idempotency_keys',
      'push_subscriptions',
      'push_devices',
      'privacy_exports',
    ]) {
      expect(zip.has(`data/${table}.csv`), table).toBe(false)
    }
    for (const [name, data] of zip) {
      if (!name.startsWith('data/')) continue
      const header = data.toString('utf8').split('\r\n')[0]!
      expect(header, name).not.toMatch(/(^|,)[a-z_]*(hash|sealed|secret|token)[a-z_]*(,|$)/)
    }
    // Another school's admin can't reach it.
    expect((await (await p.as('adminB')).post(`/api/v1/privacy/exports/${started.body.id}/link`, {})).status).toBe(404)
    const audit = await p.one<{ action: string }>(
      `SELECT action FROM audit_log WHERE school_id = $1 AND entity_id = $2 ORDER BY occurred_at, id`,
      [A(), started.body.id],
    )
    expect(audit.map((a) => a.action)).toEqual(['privacy.export_requested', 'privacy.export_link'])
  })

  it('one student’s export is built like a family’s, so it is safe to hand over', async () => {
    const admin = await p.as('admin')
    const started = await p.write<{ id: string }>(admin, 'POST', '/api/v1/privacy/exports', {
      scope: 'student',
      studentId: p.lal.studentId,
    })
    expect(started.status, JSON.stringify(started.body)).toBe(201)
    const link = await admin.post<{ url: string }>(`/api/v1/privacy/exports/${started.body.id}/link`, {})
    const zip = readZip(await p.download(link.body.url))
    const text = [...zip.values()].map((v) => v.toString('utf8')).join('\n')
    expect(readCsv(zip.get('students.csv')!).map((s) => s.admission_no)).toEqual([p.lal.admissionNo])
    expect(text).toContain('LAL-ALLERGY')
    expect(text).not.toContain('KUMAR-ALLERGY')
    expect(text).not.toContain(p.kumar.studentName)
    // Guardians by name only: no phone belongs in a file that may be handed to one of them.
    expect(text).not.toContain(p.lal.father.phone)
    expect(text).not.toContain(p.lal.mother.phone)
    expect(
      (await p.write(admin, 'POST', '/api/v1/privacy/exports', { scope: 'student', studentId: uuidv7() })).status,
    ).toBe(404)
  })
})
