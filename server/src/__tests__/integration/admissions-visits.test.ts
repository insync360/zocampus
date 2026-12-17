// Admissions visits (native app Phase 4, lane A2), end to end against Postgres: recording a visit from the app's outbox
// (a new family, the same family from two phones at once, a Lost family reopened, a replay), the switch-off rule, the
// flags, the photo (consent, upload, who may open it), what front office and a field person see, the read-only view of
// a lead someone else owns, the assign push, the scoreboard, school isolation, and the retention job with a fixed clock.
//
// School A (people harness). Two sales executives get staff records of their own here. The clock is fixed at
// Friday 2 October 2026, 10:00 IST, so a visit captured now is for admission year 2027-28.
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type {
  ApiLead,
  ApiLeadReadOnly,
  ApiVisit,
  LeadPage,
  ScoreRow,
  VisitPhotoLink,
  VisitResult,
  VisitUploadTicket,
} from '@shared/admissions-field'
import { runAdmissionsRetention } from '../../admissions/retention'
import { seedSchoolUsers } from '../../db/seed/users'
import { fixedClock, istDateOf } from '../../lib/clock'
import { uuidv7 } from '../../lib/uuid'
import { TEST_NOW } from '../helpers'
import { Browser } from './auth-harness'
import { createPeopleHarness, PASSWORD, type PeopleHarness, type Person } from './people-harness'

let p: PeopleHarness
const se: Record<'one' | 'two', { staffId: string; email: string; name: string }> = {
  one: { staffId: '', email: 'se.one@visits.example', name: 'Sales One' },
  two: { staffId: '', email: 'se.two@visits.example', name: 'Sales Two' },
}

const API = '/api/v1/admissions'
const NOW = Date.parse(TEST_NOW)
const MIN = 60_000
type Refusal = { error: { code: string; message: string; details?: unknown } }
/** A visit answer as tests read it: the whole lead's fields, or the read-only view's. */
type Answer = Omit<VisitResult, 'lead'> & { lead: ApiLead & Partial<ApiLeadReadOnly> } & Refusal
type Who = Person | 'se1' | 'se2'

beforeAll(async () => {
  p = await createPeopleHarness()
  const { h } = p
  for (const [n, who] of Object.entries(se) as ['one' | 'two', (typeof se)['one']][]) {
    who.staffId = uuidv7()
    await h.db.pool.query(
      `INSERT INTO staff (id, school_id, employee_id, name, staff_type, joining_date)
       VALUES ($1, $2, $3, $4, 'non_teaching', '2026-06-01')`,
      [who.staffId, h.a.id, `SV-00${n === 'one' ? 1 : 2}`, who.name],
    )
    await seedSchoolUsers(
      h.appDb,
      h.a.id,
      [{ name: who.name, email: who.email, roles: ['sales_executive'], staffId: who.staffId, password: PASSWORD }],
      { hasher: h.runtime.deps.auth.hasher },
    )
  }
  await h.db.pool.query(
    `UPDATE schools SET settings = settings || jsonb_build_object('modules',
       coalesce(settings -> 'modules', '{}'::jsonb) || '{"adm": true}'::jsonb) WHERE id = $1`,
    [h.a.id],
  )
}, 120_000)

afterAll(async () => {
  await p?.close()
}, 30_000)

const jars = new Map<string, Map<string, string>>()
async function as(who: Who): Promise<Browser> {
  if (who !== 'se1' && who !== 'se2') return p.as(who)
  const s = se[who === 'se1' ? 'one' : 'two']
  const browser = new Browser(p.h.app, p.h.a.subdomain)
  const jar = jars.get(who)
  if (jar) {
    for (const [k, v] of jar) browser.cookies.set(k, v)
    return browser
  }
  await browser.open()
  const r = await browser.post('/api/v1/auth/password/sign-in', { identifier: s.email, password: PASSWORD })
  expect(r.status, JSON.stringify(r.body)).toBe(200)
  jars.set(who, new Map(browser.cookies))
  return browser
}
const key = () => ({ headers: { 'idempotency-key': p.key() } })

let phones = 0
const newPhone = () => `91234 ${String(++phones).padStart(5, '0')}`
const e164 = (spaced: string) => `+91${spaced.replace(/\D/g, '')}`

function body(
  lead: Record<string, unknown> = {},
  visit: Record<string, unknown> = {},
): { lead: Record<string, unknown>; visit: Record<string, unknown> } {
  const capturedAt = (visit.capturedAt as string | undefined) ?? new Date(NOW - 10 * MIN).toISOString()
  return {
    lead: { childName: 'Ishaan Verma', classApplying: 'Class 2', parentName: 'Neha Verma', phone: newPhone(), ...lead },
    visit: {
      clientId: uuidv7(),
      photoUploadId: null,
      consent: { given: false, parentName: null, version: 'v1', lang: 'en' },
      lat: 12.9716,
      lng: 77.5946,
      accuracyM: 12,
      locationAt: capturedAt,
      capturedAt,
      mockLocation: false,
      outcome: 'interested',
      ...visit,
    },
  }
}

async function record(who: Who, b: ReturnType<typeof body>, expected = 201, k = p.key()) {
  const r = await (await as(who)).post<Answer>(`${API}/visits`, b, { headers: { 'idempotency-key': k } })
  expect(r.status, `${who} ${JSON.stringify(r.body)}`).toBe(expected)
  return r.body
}

const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(400, 7)])

/** Asks for a ticket and PUTs the photo; returns the upload id. */
async function uploadPhoto(who: Who, bytes: Buffer = JPEG) {
  const t = await (
    await as(who)
  ).post<VisitUploadTicket>(`${API}/visits/upload`, {
    contentType: 'image/jpeg',
    sizeBytes: bytes.length,
  })
  expect(t.status, JSON.stringify(t.body)).toBe(201)
  const put = await p.h.app.request(t.body.url, { method: 'PUT', headers: t.body.headers, body: new Uint8Array(bytes) })
  expect(put.status).toBe(200)
  return t.body
}

const withConsent = (uploadId: string) => ({
  photoUploadId: uploadId,
  consent: { given: true, parentName: 'Neha Verma', version: 'v1', lang: 'hi' },
})

async function count(table: string, where: string, args: unknown[]) {
  const { rows } = await p.h.db.pool.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM ${table} WHERE school_id = $1 AND ${where}`,
    [p.h.a.id, ...args],
  )
  return rows[0]!.n
}

describe('recording a visit', () => {
  it('a new family: a lead of source field owned by the visitor, moved to Contacted, audited', async () => {
    const b = body()
    const r = await record('se1', b)
    expect(r.lead).toMatchObject({
      phone: e164(b.lead.phone as string),
      source: 'field',
      stage: 'contacted',
      ownerId: se.one.staffId,
      admissionYear: '2027-28',
      reopened: false,
    })
    expect(r.duplicateOwnerName).toBeNull()
    expect(r.reopened).toBe(false)
    expect(r.visit).toMatchObject({
      leadId: r.lead.id,
      visitedBy: se.one.staffId,
      visitedByName: se.one.name,
      hasPhoto: false,
      consent: { given: false, parentName: null, version: 'v1', lang: 'en' },
      lat: 12.9716,
      lng: 77.5946,
      outcome: 'interested',
      flags: [],
    })
    const { rows } = await p.h.db.pool.query<{ action: string; after: Record<string, unknown> }>(
      `SELECT action, after FROM audit_log WHERE school_id = $1 AND entity_id IN ($2, $3) ORDER BY action`,
      [p.h.a.id, r.lead.id, r.visit.id],
    )
    expect(rows.map((x) => x.action)).toEqual(['admission_lead.create', 'admission_visit.create'])
    // The audit never holds the family's phone, names or place.
    const text = JSON.stringify(rows)
    expect(text).not.toContain('12.97')
    expect(text).not.toContain('Verma')
    expect(text).not.toContain((b.lead.phone as string).replace(/\D/g, '').slice(-5))
  })

  it('a replay is the first visit: the same key is replayed, the same clientId under a new key answers 200', async () => {
    const b = body()
    const k = p.key()
    const first = await record('se1', b, 201, k)
    const again = await (await as('se1')).post<VisitResult>(`${API}/visits`, b, { headers: { 'idempotency-key': k } })
    expect(again.status).toBe(201)
    expect(again.headers.get('idempotent-replayed')).toBe('true')
    expect(again.body.visit.id).toBe(first.visit.id)
    const other = await record('se1', b, 200)
    expect(other.visit.id).toBe(first.visit.id)
    expect(other.lead.id).toBe(first.lead.id)
    expect(await count('admission_visits', 'client_id = $2', [b.visit.clientId])).toBe(1)
    // Someone else sending that clientId gets nothing of it.
    const theirs = await record('se2', { ...body(), visit: { ...body().visit, clientId: b.visit.clientId } }, 409)
    expect(theirs.error.code).toBe('conflict')
  })

  it('Review Focus 1: two people add the same family at once: one lead, both visits, the second told who has it', async () => {
    const phone = newPhone()
    const [a, b] = await Promise.all([
      record('se1', body({ phone }, {})),
      record('se2', body({ phone: `0${phone}` }, {})),
    ])
    expect(a.lead.id).toBe(b.lead.id)
    expect(await count('admission_leads', 'phone_e164 = $2', [e164(phone)])).toBe(1)
    expect(await count('admission_visits', 'lead_id = $2', [a.lead.id])).toBe(2)
    const told = [a, b].filter((r) => r.duplicateOwnerName !== null)
    expect(told).toHaveLength(1)
    const owner = told[0] === a ? 'two' : 'one'
    expect(told[0]!.duplicateOwnerName).toBe(se[owner].name)
    // The one told sees the lead read-only: who it is, whose it is, and their own visit; nothing else (review I3).
    const view = told[0]!.lead
    expect(Object.keys(view).sort()).toEqual(['childName', 'classApplying', 'id', 'ownerName', 'readOnly', 'visits'])
    expect(view).toMatchObject({ readOnly: true, ownerName: se[owner].name })
    expect(view.visits!.map((v) => v.id)).toEqual([told[0]!.visit.id])
    // The office sees "visited by another person".
    const office = await (await as('counsellor')).get<ApiLead>(`${API}/leads/${a.lead.id}`)
    expect(office.body.visitedByOthers).toBe(true)
  })

  it('a Lost family visited again is reopened: New then Contacted, the visitor its owner', async () => {
    const phone = newPhone()
    const made = await (
      await as('counsellor')
    ).post<ApiLead>(
      `${API}/leads`,
      { childName: 'Old Lead', classApplying: 'Class 3', parentName: 'Old Parent', phone, admissionYear: '2027-28' },
      key(),
    )
    expect(made.status).toBe(201)
    const lost = await (
      await as('counsellor')
    ).request('PATCH', `${API}/leads/${made.body.id}`, { stage: 'lost', lostReason: 'Moved away' }, key())
    expect(lost.status).toBe(200)
    const r = await record('se2', body({ phone }))
    expect(r.reopened).toBe(true)
    expect(r.lead).toMatchObject({ id: made.body.id, stage: 'contacted', reopened: true, ownerId: se.two.staffId })
    expect(r.lead.lostReason).toBeUndefined()
    expect(r.duplicateOwnerName).toBeNull()
  })

  it('an unassigned family found by phone is taken by the visitor (audited as an assign); their lead by id gets the visit', async () => {
    const made = await (
      await as('counsellor')
    ).post<ApiLead>(
      `${API}/leads`,
      { childName: 'Pool Lead', classApplying: 'Class 1', parentName: 'Pool Parent', phone: newPhone() },
      key(),
    )
    const r = await record('se1', body({ phone: made.body.phone }))
    expect(r.lead).toMatchObject({ id: made.body.id, ownerId: se.one.staffId, stage: 'contacted' })
    const { rows } = await p.h.db.pool.query(
      `SELECT after FROM audit_log WHERE school_id = $1 AND action = 'admission_lead.assign' AND entity_id = $2`,
      [p.h.a.id, made.body.id],
    )
    expect(rows).toEqual([{ after: { ownerId: se.one.staffId, reason: 'field_visit' } }])
    // The visit's follow-up becomes the lead's.
    const again = await record(
      'se1',
      body({ id: made.body.id, phone: made.body.phone }, { nextFollowUp: '2026-10-09' }),
    )
    expect(again.lead.nextFollowUp).toBe('2026-10-09')
    expect(again.visit.nextFollowUp).toBe('2026-10-09')
  })

  it('refuses a body that is not a visit: bad phone, a consent without the parent’s name, no Idempotency-Key', async () => {
    const b = await as('se1')
    expect((await b.post<Refusal>(`${API}/visits`, body({ phone: '080 234' }), key())).status).toBe(400)
    const noName = body({}, { consent: { given: true, parentName: null, version: 'v1', lang: 'en' } })
    expect((await b.post<Refusal>(`${API}/visits`, noName, key())).status).toBe(400)
    expect((await b.post<Refusal>(`${API}/visits`, body())).body.error.code).toBe('idempotency_key_required')
  })

  it('who may record: a teacher who never had the switch (forbidden, review m9), a parent and an accountant are refused', async () => {
    const teacher = await (await as('otherTeacher')).post<Refusal>(`${API}/visits`, body(), key())
    expect(teacher.status).toBe(403)
    expect(teacher.body.error.code).toBe('forbidden')
    expect((await (await p.asParent()).post<Refusal>(`${API}/visits`, body(), key())).status).toBe(403)
    expect((await (await as('accountant')).post<Refusal>(`${API}/visits`, body(), key())).status).toBe(403)
  })
})

describe('Review Focus 2: the switch turned off with visits queued', () => {
  it('a visit captured before the switch went off is accepted (unassigned); one after is 403 field_access_removed', async () => {
    const teacherStaff = p.staffIds.teacher
    const on = await (await as('admin')).request('PUT', `${API}/staff/${teacherStaff}/field`, { on: true }, key())
    expect(on.status, JSON.stringify(on.body)).toBe(200)
    // While on: a teacher records like a sales executive.
    const mine = await record('teacher', body())
    expect(mine.lead.ownerId).toBe(teacherStaff)
    // A photo uploaded while on, for a visit still queued.
    const queued = await uploadPhoto('teacher')

    const off = await (await as('admin')).request('PUT', `${API}/staff/${teacherStaff}/field`, { on: false }, key())
    expect(off.status).toBe(200) // offAt = the fixed clock: TEST_NOW
    const before = await record(
      'teacher',
      body({}, { capturedAt: new Date(NOW - MIN).toISOString(), ...withConsent(queued.uploadId) }),
    )
    expect(before.visit.hasPhoto).toBe(true)
    // Left unassigned (they no longer hold leads), so they see it read-only.
    expect(before.lead).toMatchObject({ readOnly: true, ownerName: null })
    const audit = await p.h.db.pool.query(
      `SELECT after FROM audit_log WHERE school_id = $1 AND action = 'admission_visit.create' AND entity_id = $2`,
      [p.h.a.id, before.visit.id],
    )
    expect(audit.rows[0].after.acceptedAfterSwitchOff).toBe(true)
    // Review m4: the office sees it on the visit as a flag, not only in the audit; a visit while on has none.
    expect(before.visit.flags).toEqual(['after_switch_off'])
    expect(mine.visit.flags).toEqual([])
    const officeView = await (await as('principal')).get<ApiVisit[]>(`${API}/leads/${before.lead.id}/visits`)
    expect(officeView.body[0]!.flags).toEqual(['after_switch_off'])
    // Bounded by the usual late-upload rule: captured 8 days before it reached the server (by the phone's clock, before
    // the switch-off) is still accepted, never dropped, and flagged both late and after the switch-off.
    const eightDays = await record(
      'teacher',
      body({}, { capturedAt: new Date(NOW - 8 * 24 * 3600_000).toISOString(), lat: 12.5, lng: 77.1 }),
    )
    expect(eightDays.visit.flags).toEqual(['late_upload', 'after_switch_off'])
    // Re-review R1: a visit captured before the switch-off whose photo reaches the server only after it: a ticket is
    // still given; the visit first finds the photo missing (409), then, once it is uploaded, is recorded (201).
    const late = await (
      await as('teacher')
    ).post<VisitUploadTicket>(`${API}/visits/upload`, {
      contentType: 'image/jpeg',
      sizeBytes: JPEG.length,
    })
    expect(late.status).toBe(201)
    const queuedBody = body(
      {},
      { capturedAt: new Date(NOW - 2 * MIN).toISOString(), ...withConsent(late.body.uploadId) },
    )
    const k = p.key()
    const missing = await record('teacher', queuedBody, 409, k)
    expect(missing.error).toMatchObject({ code: 'conflict', details: { reason: 'photo_missing' } })
    const put = await p.h.app.request(late.body.url, {
      method: 'PUT',
      headers: late.body.headers,
      body: new Uint8Array(JPEG),
    })
    expect(put.status).toBe(200)
    const sent = await record('teacher', queuedBody, 201, k)
    expect(sent.visit.hasPhoto).toBe(true)
    // Their own past visits stay readable, read-only (review m8); nothing of others'.
    const ownDay = await (await as('teacher')).get<ApiVisit[]>(`${API}/visits?date=2026-10-02`)
    expect(ownDay.status).toBe(200)
    expect(ownDay.body.map((v) => v.id).sort()).toEqual([mine.visit.id, before.visit.id, sent.visit.id].sort())
    const ownLead = await (await as('teacher')).get<ApiVisit[]>(`${API}/leads/${mine.lead.id}/visits`)
    expect(ownLead.body.map((v) => v.id)).toEqual([mine.visit.id])
    expect((await (await as('teacher')).get(`${API}/visits?personId=${se.one.staffId}`)).status).toBe(403)

    const after = await record('teacher', body({}, { capturedAt: new Date(NOW + MIN).toISOString() }), 403)
    expect(after.error.code).toBe('field_access_removed')
    const exact = await record('teacher', body({}, { capturedAt: new Date(NOW).toISOString() }), 403)
    expect(exact.error.code).toBe('field_access_removed')
  })
})

describe('flags (never a refusal)', () => {
  it('late upload, clock ahead and mock location', async () => {
    const late = await record('se2', body({}, { capturedAt: new Date(NOW - 24 * 3600_000 - MIN).toISOString() }))
    expect(late.visit.flags).toEqual(['late_upload'])
    const ahead = await record('se2', body({}, { capturedAt: new Date(NOW + 11 * MIN).toISOString() }))
    expect(ahead.visit.flags).toEqual(['clock_ahead'])
    const mock = await record('se2', body({}, { mockLocation: true, lat: 14.5, lng: 75.5 }))
    expect(mock.visit.flags).toEqual(['mock_location'])
  })

  it('duplicate place: two families within 30 m and 5 minutes; both visits flagged, the same family is not', async () => {
    const t0 = NOW - 3 * 3600_000
    const first = await record('se2', body({}, { lat: 13.0, lng: 77.6, capturedAt: new Date(t0).toISOString() }))
    expect(first.visit.flags).toEqual([])
    // ~11 m north, 4 minutes later, another family.
    const second = await record(
      'se2',
      body({}, { lat: 13.0001, lng: 77.6, capturedAt: new Date(t0 + 4 * MIN).toISOString() }),
    )
    expect(second.visit.flags).toEqual(['duplicate_place'])
    const visits = await (await as('principal')).get<ApiVisit[]>(`${API}/leads/${first.lead.id}/visits`)
    expect(visits.body[0]!.flags).toEqual(['duplicate_place'])
    // The same family again, same spot, 9 minutes after the first family (outside its 5 minutes): no flag.
    const same = await record(
      'se2',
      body(
        { id: second.lead.id, phone: second.lead.phone },
        { lat: 13.0001, lng: 77.6, capturedAt: new Date(t0 + 9 * MIN).toISOString() },
      ),
    )
    expect(same.visit.flags).toEqual([])
  })
})

describe('the photo', () => {
  it('uploaded through a signed link, named in the visit with consent; opened by the office with visits.view, audited', async () => {
    const t = await uploadPhoto('se1')
    expect(t.key).toBe(`schools/${p.h.a.id}/admissions/${se.one.staffId}/${t.uploadId}.jpg`)
    const r = await record('se1', body({}, withConsent(t.uploadId)))
    expect(r.visit).toMatchObject({ hasPhoto: true, consent: { given: true, parentName: 'Neha Verma', lang: 'hi' } })

    const link = await (await as('principal')).get<VisitPhotoLink>(`${API}/visits/${r.visit.id}/photo`)
    expect(link.status).toBe(200)
    expect(link.body.url).toContain('/api/dev/files/')
    const got = await p.h.app.request(link.body.url)
    expect(got.status).toBe(200)
    expect(await count('audit_log', "action = 'admission_visit.photo_viewed' AND entity_id = $2", [r.visit.id])).toBe(1)
    // Front office, the visitor themselves and a teacher may not open it.
    for (const who of ['frontOffice', 'se1', 'teacher'] as const) {
      expect((await (await as(who)).get(`${API}/visits/${r.visit.id}/photo`)).status, who).toBe(403)
    }
    // A visit without a photo: 404.
    const plain = await record('se1', body())
    expect((await (await as('admin')).get(`${API}/visits/${plain.visit.id}/photo`)).status).toBe(404)
  })

  it('a photo without consent is 422 consent_required; consent without a photo is fine', async () => {
    const t = await uploadPhoto('se1')
    const refused = await record('se1', body({}, { photoUploadId: t.uploadId }), 422)
    expect(refused.error.code).toBe('consent_required')
    const fine = await record(
      'se1',
      body({}, { consent: { given: true, parentName: 'X Y', version: 'v1', lang: 'kn' } }),
    )
    expect(fine.visit).toMatchObject({ hasPhoto: false, consent: { given: true } })
    // Telugu consent (migration 0049 widened consent_lang).
    const te = await record('se1', body({}, { consent: { given: true, parentName: 'X Y', version: 'v1', lang: 'te' } }))
    expect(te.visit).toMatchObject({ hasPhoto: false, consent: { given: true } })
  })

  it('refuses a photo that has not arrived, someone else’s upload, a second use, and an oversized or non-JPEG ticket', async () => {
    const missing = await record('se1', body({}, withConsent(uuidv7())), 409)
    expect(missing.error.code).toBe('conflict')
    const theirs = await uploadPhoto('se2')
    expect((await record('se1', body({}, withConsent(theirs.uploadId)), 409)).error.code).toBe('conflict')
    await record('se2', body({}, withConsent(theirs.uploadId)))
    expect((await record('se2', body({}, withConsent(theirs.uploadId)), 409)).error.code).toBe('conflict')
    const b = await as('se1')
    expect((await b.post(`${API}/visits/upload`, { contentType: 'image/jpeg', sizeBytes: 1_000_001 })).status).toBe(400)
    expect((await b.post(`${API}/visits/upload`, { contentType: 'image/png', sizeBytes: 10 })).status).toBe(400)
    // Not a JPEG by its bytes.
    const fake = await uploadPhoto('se1', Buffer.from('%PDF-1.4 not a photo'))
    expect((await record('se1', body({}, withConsent(fake.uploadId)), 400)).error.code).toBeDefined()
    const never = await (
      await as('otherTeacher')
    ).post<Refusal>(`${API}/visits/upload`, {
      contentType: 'image/jpeg',
      sizeBytes: 10,
    })
    expect(never.status).toBe(403)
    expect(never.body.error.code).toBe('forbidden')
  })

  it('review m3: two visits naming one upload at once: one is recorded, the other is 409', async () => {
    const t = await uploadPhoto('se1')
    const [a, b] = await Promise.all([
      (await as('se1')).post<Answer>(`${API}/visits`, body({}, withConsent(t.uploadId)), key()),
      (await as('se1')).post<Answer>(`${API}/visits`, body({}, withConsent(t.uploadId)), key()),
    ])
    expect([a.status, b.status].sort()).toEqual([201, 409])
    expect([a, b].find((r) => r.status === 409)!.body.error.code).toBe('conflict')
    expect(await count('admission_visits', 'photo_key = $2', [t.key])).toBe(1)
  })
})

describe('the proof itself', () => {
  it('review m1: a fix too inaccurate, or too far in time from the photo, is 422 bad_fix', async () => {
    const vague = await record('se1', body({}, { accuracyM: 150 }), 422)
    expect(vague.error).toMatchObject({ code: 'bad_fix', details: { problem: 'inaccurate' } })
    const at = NOW - 10 * MIN
    const stale = await record(
      'se1',
      body({}, { capturedAt: new Date(at).toISOString(), locationAt: new Date(at - 3 * MIN).toISOString() }),
      422,
    )
    expect(stale.error).toMatchObject({ code: 'bad_fix', details: { problem: 'stale' } })
  })

  it('review m2: consent to a text the school never showed is refused', async () => {
    const r = await record(
      'se1',
      body({}, { consent: { given: true, parentName: 'A B', version: 'v2', lang: 'en' } }),
      400,
    )
    expect(r.error.code).toBe('validation_failed')
  })

  it('review m10: by id, the phone must be the lead’s, and only the visitor’s own lead is reopened or taken', async () => {
    const counsellor = await as('counsellor')
    const made = await counsellor.post<ApiLead>(
      `${API}/leads`,
      { childName: 'Id Lead', classApplying: 'Class 2', parentName: 'Id Parent', phone: newPhone() },
      key(),
    )
    const wrong = await record('se1', body({ id: made.body.id, phone: newPhone() }), 422)
    expect(wrong.error.code).toBe('lead_phone_mismatch')
    // Unassigned, named by id: the visit is added, nobody takes the lead.
    const pool = await record('se1', body({ id: made.body.id, phone: made.body.phone }))
    expect(pool.lead).toMatchObject({ readOnly: true, id: made.body.id, ownerName: null })
    // Lost, named by id by someone who doesn't own it: not reopened.
    await counsellor.request('PATCH', `${API}/leads/${made.body.id}`, { stage: 'lost', lostReason: 'No reply' }, key())
    const lost = await record('se2', body({ id: made.body.id, phone: made.body.phone }))
    expect(lost.reopened).toBe(false)
    const { rows } = await p.h.db.pool.query('SELECT stage, owner_id FROM admission_leads WHERE id = $1', [
      made.body.id,
    ])
    expect(rows[0]).toEqual({ stage: 'lost', owner_id: null })
  })

  it('re-review R2: the office corrects the phone of an executive’s lead; their queued visit by id is still recorded', async () => {
    const own = await record('se1', body())
    const fixed = await (
      await as('counsellor')
    ).request<ApiLead>('PATCH', `${API}/leads/${own.lead.id}`, { phone: newPhone() }, key())
    expect(fixed.status, JSON.stringify(fixed.body)).toBe(200)
    expect(fixed.body.phone).not.toBe(own.lead.phone)
    // The outbox still holds the old phone.
    const queued = await record('se1', body({ id: own.lead.id, phone: own.lead.phone }))
    expect(queued.lead.id).toBe(own.lead.id)
    // Someone who never visited it still needs the right phone.
    expect((await record('se2', body({ id: own.lead.id, phone: own.lead.phone }), 422)).error.code).toBe(
      'lead_phone_mismatch',
    )
  })
})

describe('a family named by id alone (lane M re-review: no phone asked on someone else’s family)', () => {
  /** A visit naming the lead by id only: no child, class, parent or phone. */
  const byIdOnly = (id: string) => {
    const b = body()
    return { ...b, lead: { id } }
  }

  it('someone else’s lead the visitor has visited before: recorded, read-only answer, the lead unchanged', async () => {
    const owned = await record('se1', body())
    // se2 visits it first with its phone (the proof of finding the family).
    await record('se2', body({ id: owned.lead.id, phone: owned.lead.phone }))
    const again = await record('se2', byIdOnly(owned.lead.id))
    expect(again.lead).toMatchObject({ readOnly: true, id: owned.lead.id, ownerName: se.one.name })
    expect(again.duplicateOwnerName).toBe(se.one.name)
    const { rows } = await p.h.db.pool.query(
      'SELECT child_name, parent_name, phone_e164, owner_id FROM admission_leads WHERE id = $1',
      [owned.lead.id],
    )
    expect(rows[0]).toEqual({
      child_name: 'Ishaan Verma',
      parent_name: 'Neha Verma',
      phone_e164: owned.lead.phone,
      owner_id: se.one.staffId,
    })
    expect(await count('admission_visits', 'lead_id = $2 AND visited_by = $3', [owned.lead.id, se.two.staffId])).toBe(2)
  })

  it('the visitor’s own lead by id alone: recorded (and a Lost one reopens with its details kept)', async () => {
    const own = await record('se1', body())
    expect((await record('se1', byIdOnly(own.lead.id))).lead.id).toBe(own.lead.id)
    await (
      await as('counsellor')
    ).request('PATCH', `${API}/leads/${own.lead.id}`, { stage: 'lost', lostReason: 'No reply' }, key())
    const back = await record('se1', byIdOnly(own.lead.id))
    expect(back.reopened).toBe(true)
    expect(back.lead).toMatchObject({
      stage: 'contacted',
      childName: 'Ishaan Verma',
      parentName: 'Neha Verma',
      phone: own.lead.phone,
    })
  })

  it('a lead they never visited and don’t own, by id alone: refused (an id is no proof of finding the family)', async () => {
    const owned = await record('se1', body())
    const refused = await record('se2', byIdOnly(owned.lead.id), 422)
    expect(refused.error.code).toBe('lead_phone_mismatch')
    expect(await count('admission_visits', 'lead_id = $2 AND visited_by = $3', [owned.lead.id, se.two.staffId])).toBe(0)
  })

  it('an id that names no lead, alone: refused, nothing made', async () => {
    const r = await record('se1', byIdOnly(uuidv7()), 404)
    expect(r.error.code).toBe('not_found')
  })
})

describe('who sees which visits', () => {
  it('front office gets visits without coordinates; the principal with them', async () => {
    const r = await record('se1', body())
    const fo = await (await as('frontOffice')).get<ApiVisit[]>(`${API}/leads/${r.lead.id}/visits`)
    expect(fo.status).toBe(200)
    expect(fo.body).toHaveLength(1)
    expect(fo.body[0]).toMatchObject({ id: r.visit.id, lat: null, lng: null })
    const day = await (await as('frontOffice')).get<ApiVisit[]>(`${API}/visits?date=2026-10-02`)
    expect(day.body.length).toBeGreaterThan(0)
    expect(day.body.every((v) => v.lat === null && v.lng === null)).toBe(true)
    const pr = await (await as('principal')).get<ApiVisit[]>(`${API}/leads/${r.lead.id}/visits`)
    expect(pr.body[0]).toMatchObject({ lat: 12.9716, lng: 77.5946 })
  })

  it('GET /visits: the office any person’s day in time order; a field person only their own', async () => {
    const day = await (await as('admin')).get<ApiVisit[]>(`${API}/visits?personId=${se.two.staffId}&date=2026-10-02`)
    expect(day.status).toBe(200)
    expect(day.body.every((v) => v.visitedBy === se.two.staffId)).toBe(true)
    const times = day.body.map((v) => v.capturedAt)
    expect([...times].sort()).toEqual(times)
    const own = await (await as('se1')).get<ApiVisit[]>(`${API}/visits`)
    expect(own.body.length).toBeGreaterThan(0)
    expect(own.body.every((v) => v.visitedBy === se.one.staffId && v.lat !== null)).toBe(true)
    expect((await (await as('se1')).get(`${API}/visits?personId=${se.two.staffId}`)).status).toBe(403)
    expect((await (await as('accountant')).get(`${API}/visits`)).status).toBe(403)
  })

  it('review M6: a visitor reads, read-only, a lead they visited but don’t own; nothing else of others’ leads', async () => {
    const own = await record('se1', body())
    // se2 visits se1's family.
    const dup = await record('se2', body({ phone: own.lead.phone }))
    expect(dup.duplicateOwnerName).toBe(se.one.name)
    await (await as('se1')).post(`${API}/leads/${own.lead.id}/notes`, { text: 'Prefers evening calls' }, key())

    const seen = await (await as('se2')).get<ApiLeadReadOnly>(`${API}/leads/${own.lead.id}`)
    expect(seen.status).toBe(200)
    // Exactly the read-only view (review I3): no phone, parent, area, PIN, address, stage, notes, creator or owner id.
    expect(seen.body).toEqual({
      id: own.lead.id,
      childName: own.lead.childName,
      classApplying: own.lead.classApplying,
      ownerName: se.one.name,
      readOnly: true,
      visits: [expect.objectContaining({ id: dup.visit.id, lat: dup.visit.lat })],
    })
    const text = JSON.stringify([seen.body, dup.lead])
    for (const leaked of [own.lead.phone, own.lead.parentName, 'Prefers evening calls', se.one.staffId, '"stage"']) {
      expect(text).not.toContain(leaked)
    }
    expect(dup.lead).toMatchObject({ readOnly: true, id: own.lead.id, ownerName: se.one.name })
    const theirVisits = await (await as('se2')).get<ApiVisit[]>(`${API}/leads/${own.lead.id}/visits`)
    expect(theirVisits.body.map((v) => v.id)).toEqual([dup.visit.id])
    // The owner sees both visits, the other person's without coordinates.
    const ownerView = await (await as('se1')).get<ApiVisit[]>(`${API}/leads/${own.lead.id}/visits`)
    expect(ownerView.body).toHaveLength(2)
    expect(ownerView.body.find((v) => v.id === dup.visit.id)).toMatchObject({ lat: null, lng: null })
    expect(ownerView.body.find((v) => v.id === own.visit.id)!.lat).not.toBeNull()
    // Still not theirs: not listed, not editable, no notes.
    const list = await (await as('se2')).get<LeadPage>(`${API}/leads?limit=500`)
    expect(list.body.items.map((l) => l.id)).not.toContain(own.lead.id)
    expect(
      (
        await (
          await as('se2')
        ).request('PATCH', `${API}/leads/${own.lead.id}`, { stage: 'lost', lostReason: 'x' }, key())
      ).status,
    ).toBe(404)
    expect((await (await as('se2')).post(`${API}/leads/${own.lead.id}/notes`, { text: 'x' }, key())).status).toBe(404)
    // A lead they never visited: 404 for the lead and its visits.
    const other = await record('se1', body())
    expect((await (await as('se2')).get(`${API}/leads/${other.lead.id}`)).status).toBe(404)
    expect((await (await as('se2')).get(`${API}/leads/${other.lead.id}/visits`)).status).toBe(404)
  })

  it('logs never carry the family’s phone, names or the coordinates', async () => {
    const phone = '99887 76655'
    await record(
      'se1',
      body({ phone, childName: 'Zubin Loggable', parentName: 'Parent Loggable' }, { lat: 11.1234567, lng: 76.7654321 }),
    )
    const logs = JSON.stringify(p.h.runtime.logs)
    expect(logs).not.toContain('9988776655')
    expect(logs).not.toContain('Loggable')
    expect(logs).not.toContain('11.1234567')
    expect(logs).not.toContain('76.7654321')
  })
})

describe('assigning tells the field person once', () => {
  it('one bell item per person per assign call, with only the count; office owners get none', async () => {
    const make = async () =>
      (
        await (
          await as('counsellor')
        ).post<ApiLead>(
          `${API}/leads`,
          { childName: 'Push Child', classApplying: 'Class 4', parentName: 'Push Parent', phone: newPhone() },
          key(),
        )
      ).body.id
    const ids = [await make(), await make(), await make()]
    const k = p.key()
    const assign = (leadIds: string[], ownerId: string, kk = p.key()) =>
      as('admin').then((b) =>
        b.post(`${API}/leads/assign`, { leadIds, ownerId }, { headers: { 'idempotency-key': kk } }),
      )
    expect((await assign(ids.slice(0, 2), se.two.staffId, k)).status).toBe(200)
    // The same call replayed adds nothing.
    expect((await assign(ids.slice(0, 2), se.two.staffId, k)).status).toBe(200)
    const { rows } = await p.h.db.pool.query<{ title_vars: unknown; params: unknown; link: string; module: string }>(
      `SELECT n.title_vars, n.params, n.link, n.module FROM notifications n JOIN users u ON u.id = n.user_id
        WHERE n.school_id = $1 AND n.title_key = 'notice.admissionsAssigned' AND u.email = $2`,
      [p.h.a.id, se.two.email],
    )
    expect(rows).toEqual([{ title_vars: { count: '2' }, params: {}, link: '/staff/admissions', module: 'adm' }])
    // Another call is another item; an office owner (the principal) gets none.
    expect((await assign([ids[2]!], se.two.staffId)).status).toBe(200)
    expect(await count('notifications', "title_key = 'notice.admissionsAssigned'", [])).toBe(2)
    expect((await assign([ids[2]!], p.staffIds.principal)).status).toBe(200)
    expect(await count('notifications', "title_key = 'notice.admissionsAssigned'", [])).toBe(2)
  })
})

describe('the scoreboard', () => {
  it('rows per person for a range; only admin, counsellor and principal; a bad range is 400', async () => {
    const r = await (await as('counsellor')).get<ScoreRow[]>(`${API}/scoreboard?from=2026-10-01&to=2026-10-02`)
    expect(r.status, JSON.stringify(r.body)).toBe(200)
    const one = r.body.find((x) => x.personId === se.one.staffId)!
    const two = r.body.find((x) => x.personId === se.two.staffId)!
    const visits = async (staffId: string) =>
      count(
        'admission_visits',
        "visited_by = $2 AND (captured_at AT TIME ZONE 'Asia/Kolkata')::date BETWEEN '2026-10-01' AND '2026-10-02'",
        [staffId],
      )
    expect(one.visits).toBe(await visits(se.one.staffId))
    expect(two.visits).toBe(await visits(se.two.staffId))
    expect(two.flaggedVisits).toBeGreaterThanOrEqual(3)
    expect(one.leadsCreated).toBeGreaterThan(0)
    // Assignments are counted by the audit log's own (real) time, on its IST day (not UTC's: 00:00 to 05:30 IST differ).
    const today = istDateOf(new Date())
    const real = await (await as('principal')).get<ScoreRow[]>(`${API}/scoreboard?from=${today}&to=${today}`)
    expect(real.body.find((x) => x.personId === se.two.staffId)!.leadsAssigned).toBeGreaterThanOrEqual(3)
    // Review m5: only the office's assignments count, not a family taken by visiting it (reason field_visit).
    const assigns = async (staffId: string, field: boolean) => {
      const { rows } = await p.h.db.pool.query<{ n: number }>(
        `SELECT count(DISTINCT entity_id)::int AS n FROM audit_log
          WHERE school_id = $1 AND action = 'admission_lead.assign' AND after ->> 'ownerId' = $2
            AND ((after ->> 'reason') IS NOT DISTINCT FROM 'field_visit') = $3`,
        [p.h.a.id, staffId, field],
      )
      return rows[0]!.n
    }
    expect(await assigns(se.one.staffId, true)).toBeGreaterThan(0)
    expect(real.body.find((x) => x.personId === se.one.staffId)!.leadsAssigned).toBe(
      await assigns(se.one.staffId, false),
    )
    // Everyone who can own leads has a row.
    expect(r.body.map((x) => x.personId)).toContain(p.staffIds.principal)

    expect((await (await as('frontOffice')).get(`${API}/scoreboard?from=2026-10-01&to=2026-10-02`)).status).toBe(403)
    expect((await (await as('se1')).get(`${API}/scoreboard?from=2026-10-01&to=2026-10-02`)).status).toBe(403)
    expect((await (await as('admin')).get(`${API}/scoreboard?from=2026-10-03&to=2026-10-02`)).status).toBe(400)
    expect((await (await as('admin')).get(`${API}/scoreboard?from=2025-01-01&to=2026-10-02`)).status).toBe(400)
  })
})

describe('school isolation', () => {
  it("school B's admin reaches none of A's visits, photos or scoreboard", async () => {
    const t = await uploadPhoto('se1')
    const r = await record('se1', body({}, withConsent(t.uploadId)))
    const b = await as('adminB')
    // B has Admissions on too, so the answers are about A's rows, not the module.
    await p.h.db.pool.query(
      `UPDATE schools SET settings = settings || jsonb_build_object('modules',
         coalesce(settings -> 'modules', '{}'::jsonb) || '{"adm": true}'::jsonb) WHERE id = $1`,
      [p.h.b.id],
    )
    expect((await b.get(`${API}/leads/${r.lead.id}/visits`)).status).toBe(404)
    expect((await b.get(`${API}/visits/${r.visit.id}/photo`)).status).toBe(404)
    const day = await b.get<ApiVisit[]>(`${API}/visits?date=2026-10-02&personId=${se.one.staffId}`)
    expect(day.status).toBe(200)
    expect(day.body).toEqual([])
    const score = await b.get<ScoreRow[]>(`${API}/scoreboard?from=2026-10-01&to=2026-10-02`)
    expect(score.body.map((x) => x.personId)).not.toContain(se.one.staffId)
  })
})

describe('the module', () => {
  it('every visit route is 409 module_unavailable while Admissions is off', async () => {
    await p.h.db.pool.query(
      `UPDATE schools SET settings = jsonb_set(settings, '{modules,adm}', 'false'::jsonb) WHERE id = $1`,
      [p.h.a.id],
    )
    try {
      const r = await (await as('se1')).post<Refusal>(`${API}/visits`, body(), key())
      expect(r.status).toBe(409)
      expect(r.body.error.code).toBe('module_unavailable')
      expect((await (await as('admin')).get(`${API}/visits`)).status).toBe(409)
    } finally {
      await p.h.db.pool.query(
        `UPDATE schools SET settings = jsonb_set(settings, '{modules,adm}', 'true'::jsonb) WHERE id = $1`,
        [p.h.a.id],
      )
    }
  })
})

// Last: it anonymises school A's 2027-28 families.
describe('retention (injected clock)', () => {
  const runAt = (instant: string | number) =>
    runAdmissionsRetention(
      {
        db: p.h.appDb,
        files: p.h.runtime.deps.files,
        clock: fixedClock(new Date(instant).toISOString()),
        log: p.h.runtime.deps.log,
      },
      p.h.a.id,
    )
  const DAY = 86_400_000

  it('review I2: an upload no visit names is deleted once it is 7 days old (audited as a count); named ones stay', async () => {
    const files = p.h.runtime.deps.files
    const orphan = await uploadPhoto('se1')
    const t = await uploadPhoto('se1')
    await record('se1', body({}, withConsent(t.uploadId)))
    expect((await runAt(NOW + 6 * DAY)).orphansDeleted).toBe(0)
    expect(await files.head(orphan.key)).not.toBeNull()
    const swept = await runAt(NOW + 8 * DAY)
    expect(swept.failed).toBe(0)
    expect(swept.orphansDeleted).toBeGreaterThanOrEqual(1)
    expect(await files.head(orphan.key)).toBeNull()
    expect(await files.head(t.key)).not.toBeNull()
    const { rows } = await p.h.db.pool.query<{ after: { count: number } }>(
      `SELECT after FROM audit_log WHERE school_id = $1 AND action = 'admission_visit.orphan_photos_deleted'`,
      [p.h.a.id],
    )
    expect(rows).toHaveLength(1)
    expect(rows[0]!.after.count).toBe(swept.orphansDeleted)
    expect(JSON.stringify(rows)).not.toContain(orphan.uploadId)
  })

  it('re-review m14: the sweep waits for a visit saving the photo, and then keeps it', async () => {
    const files = p.h.runtime.deps.files
    const t = await uploadPhoto('se1')
    const plain = await record('se1', body())
    const client = await p.h.db.pool.connect()
    try {
      // Stand in for a visit transaction naming the photo: hold its lock.
      await client.query('BEGIN')
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
        `admission_photo:${p.h.a.id}:${t.key}`,
      ])
      let done = false
      const sweep = runAt(NOW + 8 * DAY).then((r) => {
        done = true
        return r
      })
      await new Promise((resolve) => setTimeout(resolve, 400))
      expect(done).toBe(false)
      expect(await files.head(t.key)).not.toBeNull()
      await client.query(
        'UPDATE admission_visits SET photo_key = $1, consent_given = true, consent_parent_name = $2 WHERE id = $3',
        [t.key, 'X Y', plain.visit.id],
      )
      await client.query('COMMIT')
      expect((await sweep).failed).toBe(0)
      expect(await files.head(t.key)).not.toBeNull()
    } finally {
      await client.query('ROLLBACK').catch(() => undefined)
      client.release()
    }
  })

  it('re-review R3: the sweep narrows to unnamed uploads first and locks only those', async () => {
    const files = p.h.runtime.deps.files
    // Clear anything earlier tests left, so this run's candidates are exactly the uploads below.
    await runAt(NOW + 8 * DAY)
    const named: string[] = []
    for (let i = 0; i < 3; i++) {
      const t = await uploadPhoto('se1')
      await record('se1', body({}, { ...withConsent(t.uploadId), lat: 15 + i * 0.01, lng: 74 }))
      named.push(t.key)
    }
    const orphans = [await uploadPhoto('se1'), await uploadPhoto('se2')].map((t) => t.key)
    const locks: string[] = []
    const client = await p.h.db.pool.connect()
    try {
      // Count the photo locks the sweep takes, from pg_locks, while it holds them: block it on the last orphan's lock.
      await client.query('BEGIN')
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
        `admission_photo:${p.h.a.id}:${orphans[1]}`,
      ])
      const sweep = runAt(NOW + 8 * DAY)
      await new Promise((resolve) => setTimeout(resolve, 400))
      // Only this sweep's photo locks: other test files running in parallel take advisory locks of their own.
      const lockKeys = [...named, ...orphans].map((key) => `admission_photo:${p.h.a.id}:${key}`)
      const { rows } = await client.query<{ n: number }>(
        `SELECT count(*)::int AS n
           FROM pg_locks l
           JOIN (SELECT hashtextextended(k, 0) AS h FROM unnest($1::text[]) AS k) x
             ON l.classid = ((x.h >> 32) & 4294967295)::oid AND l.objid = (x.h & 4294967295)::oid AND l.objsubid = 1
          WHERE l.locktype = 'advisory' AND l.granted AND l.pid <> pg_backend_pid()`,
        [lockKeys],
      )
      locks.push(String(rows[0]!.n))
      await client.query('COMMIT')
      const result = await sweep
      expect(result.failed).toBe(0)
      expect(result.orphansChecked).toBe(2)
      expect(result.orphansDeleted).toBe(2)
    } finally {
      await client.query('ROLLBACK').catch(() => undefined)
      client.release()
    }
    // While blocked, the sweep held exactly one lock (the first orphan's); the named photos were never locked.
    expect(locks).toEqual(['1'])
    for (const key of orphans) expect(await files.head(key)).toBeNull()
    for (const key of named) expect(await files.head(key)).not.toBeNull()
  })

  it('review I1: a photo waits for its own visit’s season end, even on a lead whose season already ended', async () => {
    const files = p.h.runtime.deps.files
    // 15 August 2026: admission year 2026-27, whose season ended on 31 July 2026.
    const aug = '2026-08-15T05:00:00.000Z'
    const t1 = await uploadPhoto('se1')
    const augVisit = await record('se1', body({}, { capturedAt: aug, locationAt: aug, ...withConsent(t1.uploadId) }))
    expect(augVisit.lead.admissionYear).toBe('2026-27')
    // The same (older-year) lead visited again now, named by id, with a photo.
    const t2 = await uploadPhoto('se1')
    await record('se1', body({ id: augVisit.lead.id, phone: augVisit.lead.phone }, withConsent(t2.uploadId)))

    // The night after: both photos kept (they belong to the season ending 31 July 2027).
    expect((await runAt(NOW + DAY)).failed).toBe(0)
    expect(await files.head(t1.key)).not.toBeNull()
    expect(await files.head(t2.key)).not.toBeNull()
    // 31 July 2027, 23:00 IST: still kept.
    await runAt('2027-07-31T17:30:00.000Z')
    expect(await files.head(t1.key)).not.toBeNull()
    // 1 August 2027: both gone.
    expect((await runAt('2027-07-31T18:30:00.000Z')).failed).toBe(0)
    expect(await files.head(t1.key)).toBeNull()
    expect(await files.head(t2.key)).toBeNull()
  })

  it('photos go the day after the season ends, families 12 months later; Admitted ones are kept', async () => {
    const { h } = p
    const files = h.runtime.deps.files
    const withPhoto = async () => {
      const t = await uploadPhoto('se1')
      return { ...(await record('se1', body({}, withConsent(t.uploadId)))), key: t.key }
    }
    const plain = await withPhoto()
    await (await as('se1')).post(`${API}/leads/${plain.lead.id}/notes`, { text: 'Lives near the park' }, key())
    const linked = await withPhoto()
    const unlinked = await withPhoto()
    const { rows: students } = await h.db.pool.query<{ id: string }>(
      'SELECT id FROM students WHERE school_id = $1 LIMIT 1',
      [h.a.id],
    )
    const admit = async (id: string, studentId?: string) => {
      const r = await (
        await as('counsellor')
      ).request(
        'PATCH',
        `${API}/leads/${id}`,
        { stage: 'admitted', ...(studentId ? { admittedStudentId: studentId } : {}) },
        key(),
      )
      expect(r.status, JSON.stringify(r.body)).toBe(200)
    }
    await admit(linked.lead.id, students[0]!.id)
    await admit(unlinked.lead.id)

    const at = (instant: string) =>
      runAdmissionsRetention({ db: h.appDb, files, clock: fixedClock(instant), log: h.runtime.deps.log }, h.a.id)
    const visit = async (id: string) =>
      (
        await h.db.pool.query<{ photo_key: string | null; lat: number | null; consent_parent_name: string | null }>(
          'SELECT photo_key, lat, consent_parent_name FROM admission_visits WHERE id = $1',
          [id],
        )
      ).rows[0]!
    const lead = async (id: string) =>
      (
        await h.db.pool.query<{ child_name: string | null; phone_e164: string | null; anonymised_at: Date | null }>(
          'SELECT child_name, phone_e164, anonymised_at FROM admission_leads WHERE id = $1',
          [id],
        )
      ).rows[0]!

    // 31 July 2027, 23:00 IST: the season is still on.
    expect((await at('2027-07-31T17:30:00.000Z')).photosDeleted).toBe(0)
    expect(await files.head(plain.key)).not.toBeNull()

    // 1 August 2027: the photo of the family not admitted goes; the Admitted ones stay.
    const aug = await at('2027-07-31T18:30:00.000Z')
    expect(aug.failed).toBe(0)
    expect(aug.photosDeleted).toBeGreaterThan(0)
    expect(await files.head(plain.key)).toBeNull()
    expect((await visit(plain.visit.id)).photo_key).toBeNull()
    expect((await visit(plain.visit.id)).lat).not.toBeNull()
    expect(await files.head(linked.key)).not.toBeNull()
    expect(await files.head(unlinked.key)).not.toBeNull()
    expect(
      await count('audit_log', "action = 'admission_lead.photos_deleted' AND entity_id = $2", [plain.lead.id]),
    ).toBe(1)
    expect((await lead(plain.lead.id)).anonymised_at).toBeNull()

    // 31 July 2028: not yet anonymised.
    expect((await at('2028-07-31T12:00:00.000Z')).leadsAnonymised).toBe(0)

    // Free text about the family (fix round 1, I1): a lost reason and the current school, both cleared below.
    await h.db.pool.query(
      `UPDATE admission_leads SET stage = 'lost', lost_reason = 'Father transferred to Pune',
              current_school = 'St Joseph''s, Jayanagar' WHERE id = $1`,
      [plain.lead.id],
    )
    // 1 August 2028: the family not admitted is anonymised; the unlinked Admitted lead loses its photo, keeps its data.
    const next = await at('2028-07-31T18:30:00.000Z')
    expect(next.failed).toBe(0)
    expect(next.leadsAnonymised).toBeGreaterThan(0)
    expect(await lead(plain.lead.id)).toMatchObject({ child_name: null, phone_e164: null })
    expect((await lead(plain.lead.id)).anonymised_at).not.toBeNull()
    expect(await visit(plain.visit.id)).toMatchObject({ lat: null, consent_parent_name: null })
    // Review m7 and fix round 1 (I1): the note row stays (counts stay right), its text cleared; free text is cleared.
    const notes = await h.db.pool.query<{ body: string | null }>(
      'SELECT body FROM admission_lead_notes WHERE lead_id = $1',
      [plain.lead.id],
    )
    expect(notes.rows).toEqual([{ body: null }])
    const kept = await h.db.pool.query(
      `SELECT stage, source, owner_id, admission_year, class_applying, lost_reason, current_school
         FROM admission_leads WHERE id = $1`,
      [plain.lead.id],
    )
    expect(kept.rows[0]).toMatchObject({
      stage: 'lost',
      source: 'field',
      owner_id: se.one.staffId,
      class_applying: 'Class 2',
      lost_reason: null,
      current_school: null,
    })
    expect(await count('audit_log', "action = 'admission_lead.anonymised' AND entity_id = $2", [plain.lead.id])).toBe(1)
    expect(await files.head(unlinked.key)).toBeNull()
    expect((await lead(unlinked.lead.id)).child_name).not.toBeNull()
    expect(await files.head(linked.key)).not.toBeNull()
    expect((await lead(linked.lead.id)).anonymised_at).toBeNull()
    // Anonymised leads are gone from the API; their visits still count.
    expect((await (await as('admin')).get(`${API}/leads/${plain.lead.id}`)).status).toBe(404)
    // A second run finds nothing more to do.
    const again = await at('2028-07-31T18:30:00.000Z')
    expect(again).toEqual({ photosDeleted: 0, leadsAnonymised: 0, orphansDeleted: 0, orphansChecked: 0, failed: 0 })
  })

  /** The test's file store, whose deletes throw from the `failAt`th call on (1-based); null: never. */
  function flakyFiles(failAt: number | null) {
    const real = p.h.runtime.deps.files
    let calls = 0
    const flakyDelete = async (key: string) => {
      calls++
      if (failAt !== null && calls >= failAt) throw new Error('S3 is down')
      return real.delete(key)
    }
    return new Proxy(real, {
      get(target, prop) {
        if (prop === 'delete') return flakyDelete
        const value: unknown = Reflect.get(target, prop, target)
        return typeof value === 'function' ? value.bind(target) : value
      },
    })
  }
  const runWith = (files: ReturnType<typeof flakyFiles>, instant: string) =>
    runAdmissionsRetention({ db: p.h.appDb, files, clock: fixedClock(instant), log: p.h.runtime.deps.log }, p.h.a.id)

  it('review m13: a photo delete that throws partway: counted as failed, the visits untouched, the next night succeeds', async () => {
    const t1 = await uploadPhoto('se1')
    const first = await record('se1', body({}, withConsent(t1.uploadId)))
    const t2 = await uploadPhoto('se1')
    await record('se1', body({ id: first.lead.id, phone: first.lead.phone }, { ...withConsent(t2.uploadId), lat: 16 }))
    const photoKeys = async () =>
      (
        await p.h.db.pool.query<{ photo_key: string | null }>(
          'SELECT photo_key FROM admission_visits WHERE lead_id = $1 ORDER BY photo_key',
          [first.lead.id],
        )
      ).rows.map((r) => r.photo_key)
    const before = await photoKeys()
    expect(before.every((k) => k !== null)).toBe(true)

    // 1 August 2027: the first delete works, the second throws.
    const broken = await runWith(flakyFiles(2), '2027-07-31T18:30:00.000Z')
    expect(broken.failed).toBe(1)
    expect(broken.photosDeleted).toBe(0)
    expect(await photoKeys()).toEqual(before)
    expect(
      await count('audit_log', "action = 'admission_lead.photos_deleted' AND entity_id = $2", [first.lead.id]),
    ).toBe(0)

    const next = await runWith(flakyFiles(null), '2027-08-01T18:30:00.000Z')
    expect(next.failed).toBe(0)
    expect(next.photosDeleted).toBe(2)
    expect(await photoKeys()).toEqual([null, null])
    for (const key of [t1.key, t2.key]) expect(await p.h.runtime.deps.files.head(key)).toBeNull()
    expect(
      await count('audit_log', "action = 'admission_lead.photos_deleted' AND entity_id = $2", [first.lead.id]),
    ).toBe(1)
  })

  it('review m15: an orphan delete that throws partway: the files already gone are audited, the rest go next night', async () => {
    const orphans = [await uploadPhoto('se1'), await uploadPhoto('se2')]
    const audits = async () =>
      (
        await p.h.db.pool.query<{ after: { count: number } }>(
          `SELECT after FROM audit_log WHERE school_id = $1 AND action = 'admission_visit.orphan_photos_deleted'
            ORDER BY occurred_at, id`,
          [p.h.a.id],
        )
      ).rows.map((r) => r.after.count)
    const earlier = await audits()

    const broken = await runWith(flakyFiles(2), '2027-08-02T18:30:00.000Z')
    expect(broken.failed).toBe(1)
    expect(broken.orphansDeleted).toBe(1)
    const gone = await Promise.all(orphans.map(async (o) => (await p.h.runtime.deps.files.head(o.key)) === null))
    expect(gone.filter(Boolean)).toHaveLength(1)
    expect(await audits()).toEqual([...earlier, 1])

    const next = await runWith(flakyFiles(null), '2027-08-03T18:30:00.000Z')
    expect(next.failed).toBe(0)
    expect(next.orphansDeleted).toBe(1)
    for (const o of orphans) expect(await p.h.runtime.deps.files.head(o.key)).toBeNull()
    expect(await audits()).toEqual([...earlier, 1, 1])
  })
})
