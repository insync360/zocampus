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
  ApiVisit,
  LeadPage,
  ScoreRow,
  VisitPhotoLink,
  VisitResult,
  VisitUploadTicket,
} from '@shared/admissions-field'
import { runAdmissionsRetention } from '../../admissions/retention'
import { seedSchoolUsers } from '../../db/seed/users'
import { fixedClock } from '../../lib/clock'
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
  const r = await (await as(who)).post<VisitResult & Refusal>(`${API}/visits`, b, { headers: { 'idempotency-key': k } })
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
    // The one told sees the lead read-only: no notes, no follow-up.
    expect(told[0]!.lead.ownerId).toBe(se[owner].staffId)
    expect(told[0]!.lead.notes).toEqual([])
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

  it('an unassigned family is taken by the visitor (audited as an assign); an existing lead by id gets the visit', async () => {
    const made = await (
      await as('counsellor')
    ).post<ApiLead>(
      `${API}/leads`,
      { childName: 'Pool Lead', classApplying: 'Class 1', parentName: 'Pool Parent', phone: newPhone() },
      key(),
    )
    const r = await record('se1', body({ id: made.body.id, phone: made.body.phone }))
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

  it('who may record: a teacher without the switch, a parent and an accountant are refused', async () => {
    const teacher = await (await as('otherTeacher')).post<Refusal>(`${API}/visits`, body(), key())
    expect(teacher.status).toBe(403)
    expect(teacher.body.error.code).toBe('field_access_removed')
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
    expect(before.lead.ownerId).toBeNull()
    const audit = await p.h.db.pool.query(
      `SELECT after FROM audit_log WHERE school_id = $1 AND action = 'admission_visit.create' AND entity_id = $2`,
      [p.h.a.id, before.visit.id],
    )
    expect(audit.rows[0].after.acceptedAfterSwitchOff).toBe(true)
    // An upload ticket is still given (the queue may hold photos from before).
    await uploadPhoto('teacher')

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
    expect(
      (await (await as('otherTeacher')).post(`${API}/visits/upload`, { contentType: 'image/jpeg', sizeBytes: 10 }))
        .status,
    ).toBe(403)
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

    const seen = await (await as('se2')).get<ApiLead>(`${API}/leads/${own.lead.id}`)
    expect(seen.status).toBe(200)
    expect(seen.body).toMatchObject({ id: own.lead.id, ownerId: se.one.staffId, ownerName: se.one.name, notes: [] })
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
    // Assignments are counted by the audit log's own (real) time.
    const today = new Date().toISOString().slice(0, 10)
    const real = await (await as('principal')).get<ScoreRow[]>(`${API}/scoreboard?from=${today}&to=${today}`)
    expect(real.body.find((x) => x.personId === se.two.staffId)!.leadsAssigned).toBeGreaterThanOrEqual(3)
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

    // 1 August 2028: the family not admitted is anonymised; the unlinked Admitted lead loses its photo, keeps its data.
    const next = await at('2028-07-31T18:30:00.000Z')
    expect(next.failed).toBe(0)
    expect(next.leadsAnonymised).toBeGreaterThan(0)
    expect(await lead(plain.lead.id)).toMatchObject({ child_name: null, phone_e164: null })
    expect((await lead(plain.lead.id)).anonymised_at).not.toBeNull()
    expect(await visit(plain.visit.id)).toMatchObject({ lat: null, consent_parent_name: null })
    expect(await count('admission_lead_notes', 'lead_id = $2', [plain.lead.id])).toBe(0)
    expect(await count('audit_log', "action = 'admission_lead.anonymised' AND entity_id = $2", [plain.lead.id])).toBe(1)
    expect(await files.head(unlinked.key)).toBeNull()
    expect((await lead(unlinked.lead.id)).child_name).not.toBeNull()
    expect(await files.head(linked.key)).not.toBeNull()
    expect((await lead(linked.lead.id)).anonymised_at).toBeNull()
    // Anonymised leads are gone from the API; their visits still count.
    expect((await (await as('admin')).get(`${API}/leads/${plain.lead.id}`)).status).toBe(404)
    // A second run finds nothing more to do.
    const again = await at('2028-07-31T18:30:00.000Z')
    expect(again).toEqual({ photosDeleted: 0, leadsAnonymised: 0, failed: 0 })
  })
})
