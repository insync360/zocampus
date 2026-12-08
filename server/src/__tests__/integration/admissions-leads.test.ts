// Admissions leads on real data (native app Phase 4, lane A1), end to end against Postgres: the module switch, who sees
// which leads (a sales executive only their own), the duplicate family check (same phone, same admission year; a Lost
// one reopens), assigning (only to someone who can hold leads; never an Admitted lead), the Admitted credit, the
// "Admissions visits" switch (off: their open leads go back to Unassigned, audited), the role and switch on /me, and
// school B never reaching school A's leads.
//
// School A (people harness): N-001 (admin), P-001 (principal), T-001 (teacher), T-002 (the other teacher); counsellor
// and front office are people without a staff link. Two sales executives get staff records of their own here.
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type {
  ApiLead,
  ApiVisit,
  Assignee,
  AssignResult,
  LeadPage,
  StaffFieldResult,
  VisitResult,
} from '@shared/admissions-field'
import type { MeResponse } from '@shared/auth'
import { seedSchoolUsers } from '../../db/seed/users'
import { uuidv7 } from '../../lib/uuid'
import { TEST_NOW } from '../helpers'
import { Browser } from './auth-harness'
import { createPeopleHarness, PASSWORD, type PeopleHarness, type Person } from './people-harness'

let p: PeopleHarness
/** The two sales executives' staff ids and signed-in browsers. */
const se: Record<'one' | 'two', { staffId: string; email: string }> = {
  one: { staffId: '', email: 'se.one@people.example' },
  two: { staffId: '', email: 'se.two@people.example' },
}

const LEADS = '/api/v1/admissions/leads'
type Refusal = { error: { code: string; message: string; details?: Record<string, unknown> } }

beforeAll(async () => {
  p = await createPeopleHarness()
  const { h } = p
  for (const [n, who] of Object.entries(se) as ['one' | 'two', (typeof se)['one']][]) {
    who.staffId = uuidv7()
    await h.db.pool.query(
      `INSERT INTO staff (id, school_id, employee_id, name, staff_type, joining_date)
       VALUES ($1, $2, $3, $4, 'non_teaching', '2026-06-01')`,
      [who.staffId, h.a.id, `SE-00${n === 'one' ? 1 : 2}`, `Sales ${n}`],
    )
    await seedSchoolUsers(
      h.appDb,
      h.a.id,
      [{ name: `Sales ${n}`, email: who.email, roles: ['sales_executive'], staffId: who.staffId, password: PASSWORD }],
      { hasher: h.runtime.deps.auth.hasher },
    )
  }
  await setAdmissions(true)
}, 120_000)

afterAll(async () => {
  await p?.close()
}, 30_000)

/** Switches Admissions on or off for a school (as its admin would; the settings may have no modules yet). */
async function setAdmissions(on: boolean, schoolId = p.h.a.id) {
  await p.h.db.pool.query(
    `UPDATE schools
        SET settings = settings || jsonb_build_object('modules',
                         coalesce(settings -> 'modules', '{}'::jsonb) || jsonb_build_object('adm', $2::boolean))
      WHERE id = $1`,
    [schoolId, on],
  )
}

const signedIn = new Map<string, Map<string, string>>()
async function asSales(who: 'one' | 'two'): Promise<Browser> {
  const browser = new Browser(p.h.app, p.h.a.subdomain)
  const jar = signedIn.get(who)
  if (jar) {
    for (const [k, v] of jar) browser.cookies.set(k, v)
    return browser
  }
  await browser.open()
  const r = await browser.post('/api/v1/auth/password/sign-in', { identifier: se[who].email, password: PASSWORD })
  expect(r.status, JSON.stringify(r.body)).toBe(200)
  signedIn.set(who, new Map(browser.cookies))
  return browser
}

const as = (who: Person | 'se1' | 'se2') =>
  who === 'se1' ? asSales('one') : who === 'se2' ? asSales('two') : p.as(who)
const key = () => ({ headers: { 'idempotency-key': p.key() } })

let phones = 0
/** A fresh valid mobile number, in a spelling the API normalises. */
const newPhone = () => `98765 ${String(++phones).padStart(5, '0')}`
const family = (overrides: Record<string, unknown> = {}) => ({
  childName: 'Aarav Rao',
  classApplying: 'Class 1',
  parentName: 'Kiran Rao',
  phone: newPhone(),
  admissionYear: '2027-28',
  ...overrides,
})

async function create(who: Person | 'se1' | 'se2', body: Record<string, unknown>, expected = 201) {
  const r = await (await as(who)).post<ApiLead & Refusal>(LEADS, body, key())
  expect(r.status, `${who} ${JSON.stringify(r.body)}`).toBe(expected)
  return r.body
}

async function patch(who: Person | 'se1' | 'se2', id: string, body: Record<string, unknown>, expected = 200) {
  const r = await (await as(who)).request<ApiLead & Refusal>('PATCH', `${LEADS}/${id}`, body, key())
  expect(r.status, `${who} ${JSON.stringify(r.body)}`).toBe(expected)
  return r.body
}

async function assign(leadIds: string[], ownerId: string | null, expected = 200, who: Person = 'admin') {
  const r = await (await as(who)).post<AssignResult & Refusal>(`${LEADS}/assign`, { leadIds, ownerId }, key())
  expect(r.status, JSON.stringify(r.body)).toBe(expected)
  return r.body
}

async function auditOf(action: string, entityId: string) {
  const { rows } = await p.h.db.pool.query<{ before: unknown; after: unknown }>(
    `SELECT before, after FROM audit_log WHERE school_id = $1 AND action = $2 AND entity_id = $3 ORDER BY occurred_at, id`,
    [p.h.a.id, action, entityId],
  )
  return rows
}

describe('the module and who may call', () => {
  it('is 409 module_unavailable while the school has Admissions off', async () => {
    await setAdmissions(false)
    try {
      const r = await (await as('admin')).get<Refusal>(LEADS)
      expect(r.status).toBe(409)
      expect(r.body.error.code).toBe('module_unavailable')
      const me = await (await as('se1')).get<MeResponse>('/api/v1/me')
      expect(me.body.admissionsField).toBe(false)
    } finally {
      await setAdmissions(true)
    }
  })

  it('/me: a sales executive has field visits (activeRole sales_executive), a teacher does not', async () => {
    const me = await (await as('se1')).get<MeResponse>('/api/v1/me')
    expect(me.status).toBe(200)
    expect(me.body.activeRole).toBe('sales_executive')
    expect(me.body.admissionsField).toBe(true)
    expect(me.body.permissions.actions).toContain('admissions.field.visit')
    expect(me.body.permissions.modules).toEqual({})
    const teacher = await (await as('teacher')).get<MeResponse>('/api/v1/me')
    expect(teacher.body.admissionsField).toBe(false)
  })

  it('a teacher (neither office nor field) is refused; nobody without assign may assign', async () => {
    expect((await (await as('teacher')).get(LEADS)).status).toBe(403)
    expect((await (await as('teacher')).post(LEADS, family(), key())).status).toBe(403)
    expect(
      (await (await as('se1')).post(`${LEADS}/assign`, { leadIds: [uuidv7()], ownerId: null }, key())).status,
    ).toBe(403)
    expect((await (await as('accountant')).get('/api/v1/admissions/assignees')).status).toBe(403)
  })
})

describe('leads', () => {
  it('a sales executive owns what they add (source field) and sees only their own', async () => {
    const mine = await create('se1', family({ source: 'walk_in' }))
    expect(mine).toMatchObject({ ownerId: se.one.staffId, ownerName: 'Sales one', source: 'field', stage: 'new' })
    expect(mine.phone).toMatch(/^\+919876500\d{3}$/)
    const theirs = await create('se2', family())
    const office = await create('counsellor', family())
    expect(office).toMatchObject({ ownerId: null, source: 'walk_in' })

    const list = await (await as('se1')).get<LeadPage>(LEADS)
    expect(list.status).toBe(200)
    expect(list.body.items.map((l) => l.id)).toContain(mine.id)
    expect(list.body.items.every((l) => l.ownerId === se.one.staffId)).toBe(true)
    // Someone else's lead: as if it didn't exist.
    expect((await (await as('se1')).get(`${LEADS}/${theirs.id}`)).status).toBe(404)
    await patch('se1', theirs.id, { stage: 'contacted' }, 404)
    expect((await (await as('se1')).post(`${LEADS}/${office.id}/notes`, { text: 'x' }, key())).status).toBe(404)
    // Nor may they ask for others' leads.
    expect((await (await as('se1')).get(`${LEADS}?unassigned=1`)).status).toBe(403)
    expect((await (await as('se1')).get(`${LEADS}?ownerId=${se.two.staffId}`)).status).toBe(403)

    // The office sees everyone's, and can filter.
    const all = await (await as('counsellor')).get<LeadPage>(`${LEADS}?limit=500`)
    const ids = all.body.items.map((l) => l.id)
    expect(ids).toEqual(expect.arrayContaining([mine.id, theirs.id, office.id]))
    const unassigned = await (await as('frontOffice')).get<LeadPage>(`${LEADS}?unassigned=1&limit=500`)
    expect(unassigned.body.items.every((l) => l.ownerId === null)).toBe(true)
    expect(unassigned.body.items.map((l) => l.id)).toContain(office.id)
  })

  it('pages newest first with a cursor', async () => {
    for (let i = 0; i < 3; i++) await create('se2', family())
    const first = await (await as('se2')).get<LeadPage>(`${LEADS}?limit=2`)
    expect(first.body.items).toHaveLength(2)
    expect(first.body.total).toBeGreaterThanOrEqual(4)
    expect(first.body.nextCursor).not.toBeNull()
    const second = await (
      await as('se2')
    ).get<LeadPage>(`${LEADS}?limit=2&cursor=${encodeURIComponent(first.body.nextCursor!)}`)
    expect(second.body.items).toHaveLength(2)
    const seen = [...first.body.items, ...second.body.items].map((l) => l.id)
    expect(new Set(seen).size).toBe(4)
  })

  it('the field moves stages only to Contacted (from New) or Lost; the office moves them freely', async () => {
    const lead = await create('se1', family())
    await patch('se1', lead.id, { stage: 'offered' }, 403)
    await patch('se1', lead.id, { stage: 'contacted' })
    await patch('se1', lead.id, { source: 'fair' }, 403)
    await patch('se1', lead.id, { stage: 'lost' }, 400) // a reason is needed
    const lost = await patch('se1', lead.id, { stage: 'lost', lostReason: 'Moved away' })
    expect(lost).toMatchObject({ stage: 'lost', lostReason: 'Moved away' })
    await patch('se1', lead.id, { stage: 'new' }, 403)
    const back = await patch('counsellor', lead.id, { stage: 'applied' })
    expect(back.stage).toBe('applied')
    expect(back.lostReason).toBeUndefined()
    expect((await auditOf('admission_lead.stage', lead.id)).length).toBe(3)
  })

  it('notes: added and shown oldest first with their author', async () => {
    const lead = await create('counsellor', family({ note: 'Walked in with grandmother' }))
    const r = await (await as('counsellor')).post<ApiLead>(`${LEADS}/${lead.id}/notes`, { text: 'Called back' }, key())
    expect(r.status).toBe(201)
    expect(r.body.notes.map((n) => n.text)).toEqual(['Walked in with grandmother', 'Called back'])
    expect(r.body.notes[0]!.by).toContain('counsellor')
  })
})

describe('blank optional text (review I1)', () => {
  const stored = async (id: string) =>
    (
      await p.h.db.pool.query<{ area: string | null; address: string | null; current_school: string | null }>(
        'SELECT area, address, current_school FROM admission_leads WHERE id = $1',
        [id],
      )
    ).rows[0]

  it('POST and PATCH with "" or spaces store nothing (null), not a 500', async () => {
    const lead = await create('counsellor', family({ area: '', address: '   ', currentSchool: ' ', note: ' ' }))
    expect(await stored(lead.id)).toEqual({ area: null, address: null, current_school: null })
    expect(lead.notes).toEqual([])

    await patch('counsellor', lead.id, { area: 'Jayanagar', address: '12 MG Road', currentSchool: 'DPS' })
    await patch('counsellor', lead.id, { area: '', address: ' ', currentSchool: '' })
    expect(await stored(lead.id)).toEqual({ area: null, address: null, current_school: null })
  })

  it('a Lost lead reopened with blank fields keeps what it had', async () => {
    const phone = newPhone()
    const lead = await create('counsellor', family({ phone, area: 'Jayanagar' }))
    await patch('counsellor', lead.id, { stage: 'lost', lostReason: 'Fees' })
    const again = await create('counsellor', family({ phone, area: '' }))
    expect(again).toMatchObject({ id: lead.id, reopened: true })
    expect((await stored(lead.id))!.area).toBe('Jayanagar')
  })
})

describe('the same family this admission year', () => {
  it('a second lead is 409 duplicate_lead with the existing lead and its owner; another year is a new lead', async () => {
    const phone = newPhone()
    const first = await create('se1', family({ phone }))
    const again = await create('counsellor', family({ phone: `+91${phone.replace(/\s/g, '')}` }), 409)
    expect(again.error).toMatchObject({ code: 'duplicate_lead', details: { leadId: first.id, ownerName: 'Sales one' } })
    // From the field too.
    expect((await create('se2', family({ phone }), 409)).error.code).toBe('duplicate_lead')
    const nextYear = await create('counsellor', family({ phone, admissionYear: '2028-29' }))
    expect(nextYear.id).not.toBe(first.id)
    // Changing a lead's phone onto a family that has one this year is refused too.
    const other = await create('counsellor', family())
    const moved = await patch('counsellor', other.id, { phone }, 409)
    expect(moved.error.code).toBe('duplicate_lead')
  })

  it('a Lost lead is reopened instead: New again, "Reopened", the new owner', async () => {
    const phone = newPhone()
    const lead = await create('counsellor', family({ phone }))
    await patch('counsellor', lead.id, { stage: 'lost', lostReason: 'Fees' })
    const again = await create('admin', family({ phone, ownerId: se.two.staffId }))
    expect(again).toMatchObject({ id: lead.id, stage: 'new', reopened: true, ownerId: se.two.staffId })
    expect(again.lostReason).toBeUndefined()
    expect(await auditOf('admission_lead.reopen', lead.id)).toHaveLength(1)
  })
})

describe('assigning', () => {
  it('lists who can own leads, field people marked', async () => {
    const r = await (await as('admin')).get<Assignee[]>('/api/v1/admissions/assignees')
    expect(r.status).toBe(200)
    const byId = new Map(r.body.map((a) => [a.id, a]))
    // A sales executive does field visits by role, with their own switch off (review I2: the web shows the switch).
    expect(byId.get(se.one.staffId)).toMatchObject({ field: true, fieldSwitch: false })
    expect(byId.get(p.staffIds.admin)).toMatchObject({ field: false, fieldSwitch: false })
    expect(byId.has(p.staffIds.teacher)).toBe(false)
  })

  it('only to someone who can hold leads: a teacher without the switch is 422 not_assignable', async () => {
    const lead = await create('counsellor', family())
    const refused = await assign([lead.id], p.staffIds.teacher, 422)
    expect(refused.error.code).toBe('not_assignable')
    expect((await create('admin', family({ ownerId: p.staffIds.teacher }), 422)).error.code).toBe('not_assignable')
    const done = await assign([lead.id], se.one.staffId)
    expect(done.leads[0]).toMatchObject({ id: lead.id, ownerId: se.one.staffId })
    expect(await auditOf('admission_lead.assign', lead.id)).toEqual([
      { before: { ownerId: null }, after: { ownerId: se.one.staffId } },
    ])
    // An unknown lead: nothing changes.
    await assign([lead.id, uuidv7()], null, 404)
  })

  it('assigning a lead to its current owner changes nothing and audits nothing (review M2)', async () => {
    const lead = await create('counsellor', family())
    const other = await create('counsellor', family())
    await assign([lead.id], se.one.staffId)
    const again = await assign([lead.id, other.id], se.one.staffId)
    expect(again.leads.map((l) => l.ownerId)).toEqual([se.one.staffId, se.one.staffId])
    expect(await auditOf('admission_lead.assign', lead.id)).toHaveLength(1)
    expect(await auditOf('admission_lead.assign', other.id)).toHaveLength(1)
  })

  it('Admitted fixes the credit to the owner; reassigning it is 409 admitted_locked', async () => {
    const lead = await create('counsellor', family({ ownerId: undefined }))
    await assign([lead.id], se.two.staffId)
    const admitted = await patch('counsellor', lead.id, { stage: 'admitted' })
    expect(admitted).toMatchObject({ stage: 'admitted', admittedOwnerId: se.two.staffId })
    const locked = await assign([lead.id], se.one.staffId, 409)
    expect(locked.error).toMatchObject({ code: 'admitted_locked', details: { leadIds: [lead.id] } })
    expect((await (await as('counsellor')).get<ApiLead>(`${LEADS}/${lead.id}`)).body.ownerId).toBe(se.two.staffId)
    // Leaving Admitted clears the credit.
    const back = await patch('counsellor', lead.id, { stage: 'offered' })
    expect(back.admittedOwnerId).toBeNull()
  })
})

describe('the "Admissions visits" switch', () => {
  it('gives a teacher field visits; off sends their open leads back to Unassigned (audited)', async () => {
    const put = async (who: Person, on: boolean, expected = 200) => {
      const r = await (
        await as(who)
      ).request<StaffFieldResult & Refusal>(
        'PUT',
        `/api/v1/admissions/staff/${p.staffIds.otherTeacher}/field`,
        { on },
        key(),
      )
      expect(r.status, JSON.stringify(r.body)).toBe(expected)
      return r.body
    }
    await put('counsellor', true, 403)
    await put('principal', true, 403)
    expect(await put('admin', true)).toMatchObject({ on: true, offAt: null, unassigned: 0 })
    p.signInAgain()
    const me = await (await as('otherTeacher')).get<MeResponse>('/api/v1/me')
    expect(me.body.admissionsField).toBe(true)
    const listed = await (await as('admin')).get<Assignee[]>('/api/v1/admissions/assignees')
    expect(listed.body.find((x) => x.id === p.staffIds.otherTeacher)).toMatchObject({ field: true, fieldSwitch: true })
    const open = await create('otherTeacher', family())
    expect(open).toMatchObject({ ownerId: p.staffIds.otherTeacher, source: 'field' })
    const lost = await create('otherTeacher', family())
    await patch('otherTeacher', lost.id, { stage: 'lost', lostReason: 'Too far' })
    const admitted = await create('counsellor', family())
    await assign([admitted.id], p.staffIds.otherTeacher)
    await patch('counsellor', admitted.id, { stage: 'admitted' })

    const off = await put('admin', false)
    expect(off).toMatchObject({ staffId: p.staffIds.otherTeacher, on: false, unassigned: 1 })
    expect(off.offAt).not.toBeNull()
    const read = async (id: string) => (await (await as('counsellor')).get<ApiLead>(`${LEADS}/${id}`)).body
    expect((await read(open.id)).ownerId).toBeNull()
    expect((await read(lost.id)).ownerId).toBe(p.staffIds.otherTeacher)
    expect((await read(admitted.id)).ownerId).toBe(p.staffIds.otherTeacher)
    expect(await auditOf('staff.admissions_field', p.staffIds.otherTeacher)).toEqual([
      { before: { on: false }, after: { on: true, unassigned: 0 } },
      { before: { on: true }, after: { on: false, unassigned: 1 } },
    ])
    // Each lead sent back to Unassigned says so in its own history (review I3); the closed ones are untouched.
    expect(await auditOf('admission_lead.assign', open.id)).toEqual([
      { before: { ownerId: p.staffIds.otherTeacher }, after: { ownerId: null, reason: 'field_switch_off' } },
    ])
    expect(await auditOf('admission_lead.assign', lost.id)).toEqual([])
    // Their field access is gone.
    p.signInAgain()
    expect((await (await as('otherTeacher')).get(LEADS)).status).toBe(403)
  })
})

describe('the switch is only for people who use the app (review M4)', () => {
  const put = async (staffId: string, on: boolean, expected: number) => {
    const r = await (
      await as('admin')
    ).request<StaffFieldResult & Refusal>('PUT', `/api/v1/admissions/staff/${staffId}/field`, { on }, key())
    expect(r.status, JSON.stringify(r.body)).toBe(expected)
    return r.body
  }

  it('turning it on for someone with only desk roles is 422 not_app_user; off is always allowed', async () => {
    const refused = await put(p.staffIds.admin, true, 422)
    expect(refused.error.code).toBe('not_app_user')
    const { rows } = await p.h.db.pool.query<{ admissions_field: boolean }>(
      'SELECT admissions_field FROM staff WHERE id = $1',
      [p.staffIds.admin],
    )
    expect(rows[0]!.admissions_field).toBe(false)
    expect(await auditOf('staff.admissions_field', p.staffIds.admin)).toEqual([])
    expect(await put(p.staffIds.admin, false, 200)).toMatchObject({ on: false, unassigned: 0 })
  })

  it('a member of staff with no account is 422 not_app_user too', async () => {
    const id = uuidv7()
    await p.h.db.pool.query(
      `INSERT INTO staff (id, school_id, employee_id, name, staff_type, joining_date)
       VALUES ($1, $2, 'NA-001', 'No account', 'non_teaching', '2026-06-01')`,
      [id, p.h.a.id],
    )
    expect((await put(id, true, 422)).error.code).toBe('not_app_user')
  })
})

describe('school isolation', () => {
  it("school B's admin never reaches school A's leads", async () => {
    const lead = await create('counsellor', family())
    await setAdmissions(true, p.h.b.id)
    const b = await as('adminB')
    const list = await b.get<LeadPage>(`${LEADS}?limit=500`)
    expect(list.status).toBe(200)
    expect(list.body.items.map((l) => l.id)).not.toContain(lead.id)
    expect((await b.get(`${LEADS}/${lead.id}`)).status).toBe(404)
    expect((await b.request('PATCH', `${LEADS}/${lead.id}`, { stage: 'contacted' }, key())).status).toBe(404)
    expect((await b.post(`${LEADS}/assign`, { leadIds: [lead.id], ownerId: null }, key())).status).toBe(404)
    expect((await b.post(`${LEADS}/${lead.id}/notes`, { text: 'x' }, key())).status).toBe(404)
    // Nor can it hand A's staff its leads.
    const own = await b.post<ApiLead>(LEADS, family(), key())
    expect(own.status).toBe(201)
    expect((await b.post(`${LEADS}/assign`, { leadIds: [own.body.id], ownerId: se.one.staffId }, key())).status).toBe(
      422,
    )
  })

  it("school B can't switch A's staff, sees none of A's people to assign, and A's family is a new lead in B", async () => {
    await setAdmissions(true, p.h.b.id)
    const b = await as('adminB')
    const before = await p.h.db.pool.query<{ admissions_field: boolean; admissions_field_off_at: Date | null }>(
      'SELECT admissions_field, admissions_field_off_at FROM staff WHERE id = $1',
      [p.staffIds.teacher],
    )
    const put = await b.request('PUT', `/api/v1/admissions/staff/${p.staffIds.teacher}/field`, { on: true }, key())
    expect(put.status).toBe(404)
    const after = await p.h.db.pool.query('SELECT admissions_field, admissions_field_off_at FROM staff WHERE id = $1', [
      p.staffIds.teacher,
    ])
    expect(after.rows).toEqual(before.rows)
    expect(await auditOf('staff.admissions_field', p.staffIds.teacher)).toEqual([])

    const people = await b.get<Assignee[]>('/api/v1/admissions/assignees')
    expect(people.status).toBe(200)
    const aStaff = await p.h.db.pool.query<{ id: string }>('SELECT id FROM staff WHERE school_id = $1', [p.h.a.id])
    const ids = new Set(people.body.map((x) => x.id))
    expect(aStaff.rows.length).toBeGreaterThan(0)
    expect(aStaff.rows.filter((r) => ids.has(r.id))).toEqual([])

    const phone = newPhone()
    const inA = await create('counsellor', family({ phone }))
    const inB = await b.post<ApiLead & Refusal>(LEADS, family({ phone }), key())
    expect(inB.status, JSON.stringify(inB.body)).toBe(201)
    expect(inB.body.id).not.toBe(inA.id)
    expect(inB.body.reopened).toBeFalsy()
  })

  // Lane A2 serves the visits; front office (no admissions.visits.view) gets them without coordinates or the photo.
  it('front office sees no visit coordinates (lane A2)', async () => {
    const capturedAt = new Date(Date.parse(TEST_NOW) - 5 * 60_000).toISOString()
    const visit = await (
      await as('se1')
    ).post<VisitResult & Refusal>(
      '/api/v1/admissions/visits',
      {
        lead: { childName: 'Visit Child', classApplying: 'Class 1', parentName: 'Visit Parent', phone: newPhone() },
        visit: {
          clientId: uuidv7(),
          photoUploadId: null,
          consent: { given: false, parentName: null, version: 'v1', lang: 'en' },
          lat: 12.95,
          lng: 77.61,
          accuracyM: 10,
          locationAt: capturedAt,
          capturedAt,
          mockLocation: false,
          outcome: 'interested',
        },
      },
      key(),
    )
    expect(visit.status, JSON.stringify(visit.body)).toBe(201)
    const lead = await (await as('frontOffice')).get<ApiLead>(`${LEADS}/${visit.body.lead.id}`)
    expect(lead.status).toBe(200)
    const visits = await (await as('frontOffice')).get<ApiVisit[]>(`${LEADS}/${visit.body.lead.id}/visits`)
    expect(visits.status).toBe(200)
    expect(visits.body).toHaveLength(1)
    expect(visits.body[0]).toMatchObject({ lat: null, lng: null })
    expect((await (await as('frontOffice')).get(`/api/v1/admissions/visits/${visit.body.visit.id}/photo`)).status).toBe(
      403,
    )
    // The principal (admissions.visits.view) gets the place.
    const pr = await (await as('principal')).get<ApiVisit[]>(`${LEADS}/${visit.body.lead.id}/visits`)
    expect(pr.body[0]).toMatchObject({ lat: 12.95, lng: 77.61 })
  })
})
