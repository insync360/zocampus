// Admissions field visits (native app Phase 4), lane W: the website's data layer for real leads. The calls (paths,
// bodies, an Idempotency-Key on every write), paging through the leads with the cursor, a lead in the app's Enquiry
// shape, the filters, who gets which tab (front office: no Visits), Admit hidden for a real school, what each flag
// says, the map link, and the scoreboard's totals. The API client is a stub.
import { describe, expect, it } from 'vitest'
import type { QueryClient } from '@tanstack/react-query'
import type { ApiLead, ApiVisit, LeadPage, ScoreRow } from '@shared/admissions-field'
import { VISIT_FLAGS } from '@shared/admissions-field'
import type { ApiClient } from '@/lib/api'
import { createAdmissionsApi } from '@/data/admissions/api'
import { admissionsActions, admissionsKeys, fetchAllLeads } from '@/data/admissions/hooks'
import { ApiError } from '@shared/api/client'
import { can, DEFAULT_PERMISSIONS, type Principal } from '@shared/permissions'
import type { SchoolRole } from '@shared/auth'
import {
  admissionsErrorText,
  admissionsTabs,
  admitCreditText,
  admitAvailable,
  assigneeOptions,
  coordsText,
  displayPhone,
  filterEnquiries,
  FLAG_META,
  flagMeta,
  followUpOverdue,
  istLocal,
  leadAreas,
  leadPatchOf,
  leadToEnquiry,
  mapsLink,
  monthToDate,
  scoreTotals,
  sourceToApi,
  splitForAssign,
  stageMove,
  visitPeople,
  visitsInTimeOrder,
  visitsNewestFirst,
} from '@/data/admissions/view'

interface Call {
  method: string
  path: string
  body?: unknown
  query?: unknown
  key?: string
}

function stub(answer: (path: string, query?: unknown) => unknown = () => ({})) {
  const calls: Call[] = []
  const client = {
    get: (path: string, options?: { query?: unknown }) => (calls.push({ method: 'GET', path, query: options?.query }), Promise.resolve(answer(path, options?.query))),
    post: (path: string, body?: unknown, options?: { idempotencyKey?: string }) => (calls.push({ method: 'POST', path, body, key: options?.idempotencyKey }), Promise.resolve(answer(path))),
    put: (path: string, body?: unknown, options?: { idempotencyKey?: string }) => (calls.push({ method: 'PUT', path, body, key: options?.idempotencyKey }), Promise.resolve(answer(path))),
    patch: (path: string, body?: unknown, options?: { idempotencyKey?: string }) => (calls.push({ method: 'PATCH', path, body, key: options?.idempotencyKey }), Promise.resolve(answer(path))),
    delete: (path: string) => (calls.push({ method: 'DELETE', path }), Promise.resolve(answer(path))),
  } as unknown as ApiClient
  return { client, calls }
}

function queryClient() {
  const invalidated: unknown[] = []
  const client = { invalidateQueries: (q: { queryKey: unknown }) => (invalidated.push(q.queryKey), Promise.resolve()) } as unknown as QueryClient
  return { client, invalidated }
}

const LEAD: ApiLead = {
  id: '0193a000-0000-7000-8000-000000000001',
  childName: 'Aarav Rao',
  classApplying: '3',
  parentName: 'Kiran Rao',
  phone: '+919876543210',
  area: 'Jayanagar',
  pinCode: '560041',
  source: 'field',
  stage: 'contacted',
  ownerId: '0193a000-0000-7000-8000-00000000aa01',
  ownerName: 'Ravi Kumar',
  createdBy: 'user-1',
  createdByName: 'Ravi Kumar',
  admissionYear: '2027-28',
  nextFollowUp: '2026-12-10',
  followUpTime: '16:30',
  admittedOwnerId: null,
  admittedStudentId: null,
  reopened: false,
  visitedByOthers: true,
  notes: [{ at: '2026-12-08T05:00:00.000Z', by: 'Ravi Kumar', text: 'Wants the bus.' }],
  createdAt: '2026-12-07T19:00:00.000Z',
  updatedAt: '2026-12-08T05:00:00.000Z',
}

const visit = (id: string, capturedAt: string, extra: Partial<ApiVisit> = {}): ApiVisit => ({
  id,
  leadId: LEAD.id,
  visitedBy: 'stf-1',
  visitedByName: 'Ravi Kumar',
  hasPhoto: true,
  consent: { given: true, parentName: 'Kiran Rao', version: 'v1', lang: 'en' },
  lat: 12.9254,
  lng: 77.5936,
  accuracyM: 18.4,
  locationAt: capturedAt,
  capturedAt,
  receivedAt: capturedAt,
  mockLocation: false,
  outcome: 'interested',
  flags: [],
  ...extra,
})

describe('admissions API calls', () => {
  it('pages through every lead with the cursor, the most at a time', async () => {
    const pages: Record<string, LeadPage> = {
      '': { items: [LEAD], total: 2, nextCursor: 'c1' },
      c1: { items: [{ ...LEAD, id: 'second' }], total: 2, nextCursor: null },
    }
    const { client, calls } = stub((_path, query) => pages[String((query as { cursor?: string }).cursor ?? '')])
    const leads = await fetchAllLeads(createAdmissionsApi(client))
    expect(leads.map((l) => l.id)).toEqual([LEAD.id, 'second'])
    expect(calls.map((c) => [c.path, c.query])).toEqual([
      ['/v1/admissions/leads', { limit: 500 }],
      ['/v1/admissions/leads', { limit: 500, cursor: 'c1' }],
    ])
  })

  it('bulk assign sends the selected ids and the owner, with a key, and refreshes admissions', async () => {
    const { client, calls } = stub(() => ({ leads: [] }))
    const q = queryClient()
    await admissionsActions(createAdmissionsApi(client), q.client).assign(['a', 'b', 'c'], 'owner-1')
    expect(calls).toHaveLength(1)
    expect(calls[0]).toMatchObject({ method: 'POST', path: '/v1/admissions/leads/assign', body: { leadIds: ['a', 'b', 'c'], ownerId: 'owner-1' } })
    expect(calls[0]!.key).toBeTruthy()
    // Narrow refresh (review M2): the leads and the scoreboard, never the visits or the photo links.
    expect(q.invalidated).toEqual([admissionsKeys.leads, admissionsKeys.scoreboardAll])
  })

  it('unassigns with ownerId null', async () => {
    const { client, calls } = stub(() => ({ leads: [] }))
    await admissionsActions(createAdmissionsApi(client), queryClient().client).assign(['a'], null)
    expect(calls[0]!.body).toEqual({ leadIds: ['a'], ownerId: null })
  })

  it('stage, notes, a new lead and the staff switch go to their paths, each with a fresh key', async () => {
    const { client, calls } = stub(() => LEAD)
    const actions = admissionsActions(createAdmissionsApi(client), queryClient().client)
    await actions.updateLead('L1', { stage: 'lost', lostReason: 'Fees' })
    await actions.addNote('L1', 'Called back')
    await actions.createLead({ childName: 'A', classApplying: '1', parentName: 'P', phone: '+919876543210' }, 'form-key')
    await actions.setStaffField('S1', false)
    expect(calls.map((c) => [c.method, c.path, c.body])).toEqual([
      ['PATCH', '/v1/admissions/leads/L1', { stage: 'lost', lostReason: 'Fees' }],
      ['POST', '/v1/admissions/leads/L1/notes', { text: 'Called back' }],
      ['POST', '/v1/admissions/leads', { childName: 'A', classApplying: '1', parentName: 'P', phone: '+919876543210' }],
      ['PUT', '/v1/admissions/staff/S1/field', { on: false }],
    ])
    expect(calls[2]!.key).toBe('form-key')
    const keys = calls.map((c) => c.key)
    expect(new Set(keys).size).toBe(4)
  })
})

describe('a real lead in the Enquiry shape', () => {
  it('maps the fields the screens read', () => {
    const e = leadToEnquiry(LEAD)
    expect(e).toMatchObject({
      id: LEAD.id,
      guardianName: 'Kiran Rao',
      phone: '+91 98765 43210',
      source: 'field',
      stage: 'contacted',
      counsellorId: LEAD.ownerId,
      nextFollowUp: '2026-12-10',
      followUpTime: '16:30',
      documents: [],
    })
    // Notes in IST wall time; the lead came in on 8 Dec in India (19:00 UTC on the 7th).
    expect(e.notes).toEqual([{ at: '2026-12-08T10:30', text: 'Wants the bus.', by: 'Ravi Kumar' }])
    expect(e.lead).toMatchObject({ ownerName: 'Ravi Kumar', area: 'Jayanagar', pinCode: '560041', receivedOn: '2026-12-08', visitedByOthers: true })
  })

  it('an unassigned lead with no follow-up is never overdue', () => {
    const e = leadToEnquiry({ ...LEAD, ownerId: null, ownerName: null, nextFollowUp: null })
    expect(e.counsellorId).toBe('')
    expect(followUpOverdue(e, '2026-12-08')).toBe(false)
    expect(followUpOverdue(leadToEnquiry({ ...LEAD, nextFollowUp: '2026-12-07' }), '2026-12-08')).toBe(true)
    expect(followUpOverdue(leadToEnquiry({ ...LEAD, nextFollowUp: '2026-12-07', stage: 'lost' }), '2026-12-08')).toBe(false)
  })

  it('walk-in and the other sources map both ways', () => {
    expect(leadToEnquiry({ ...LEAD, source: 'walk_in' }).source).toBe('walk-in')
    expect(sourceToApi('walk-in')).toBe('walk_in')
    expect(sourceToApi('whatsapp')).toBeUndefined()
    expect(displayPhone('+911234')).toBe('+911234')
    expect(istLocal('2026-09-30T18:29:00.000Z')).toBe('2026-09-30T23:59')
  })
})

describe('Enquiries filters', () => {
  const all = [
    leadToEnquiry(LEAD),
    leadToEnquiry({ ...LEAD, id: 'u', ownerId: null, ownerName: null, area: 'jayanagar', pinCode: '560070' }),
    leadToEnquiry({ ...LEAD, id: 'b', area: 'BTM Layout', pinCode: '560076' }),
  ]
  const never = () => false
  it('Unassigned, area (any case) and a PIN code prefix', () => {
    expect(filterEnquiries(all, { unassigned: true }, never).map((e) => e.id)).toEqual(['u'])
    expect(filterEnquiries(all, { area: 'Jayanagar' }, never).map((e) => e.id)).toEqual([LEAD.id, 'u'])
    expect(filterEnquiries(all, { pin: '56007' }, never).map((e) => e.id)).toEqual(['u', 'b'])
    expect(filterEnquiries(all, { pin: '560041' }, never).map((e) => e.id)).toEqual([LEAD.id])
  })
  it('the area list is distinct, sorted, first spelling kept', () => {
    expect(leadAreas(all)).toEqual(['BTM Layout', 'Jayanagar'])
  })
})

describe('who sees what', () => {
  it('front office (no visits.view, no scoreboard.view) gets no Visits or Scoreboard tab', () => {
    expect(admissionsTabs({ real: true, canVisits: false, canScoreboard: false })).toEqual(['pipeline', 'enquiries', 'seats', 'analytics'])
  })
  it('admin, counsellor and principal at a real school get both', () => {
    expect(admissionsTabs({ real: true, canVisits: true, canScoreboard: true })).toEqual(['pipeline', 'enquiries', 'visits', 'scoreboard', 'seats', 'analytics'])
  })
  it('the demo school (mock) has no visits to show', () => {
    expect(admissionsTabs({ real: false, canVisits: true, canScoreboard: true })).toEqual(['pipeline', 'enquiries', 'seats', 'analytics'])
  })
  it('Admit is hidden for a real school', () => {
    expect(admitAvailable(true)).toBe(false)
    expect(admitAvailable(false)).toBe(true)
  })
  it('field people come first in "Assign to", marked', () => {
    expect(
      assigneeOptions([
        { id: '1', name: 'Divya', field: false },
        { id: '2', name: 'Ravi', field: true },
        { id: '3', name: 'Anil', field: true },
      ]).map((o) => o.label),
    ).toEqual(['Anil · field visits', 'Ravi · field visits', 'Divya'])
  })
})

describe('visits', () => {
  it('every flag has a label and a one-line explanation', () => {
    for (const f of VISIT_FLAGS) {
      expect(FLAG_META[f].label).toBeTruthy()
      expect(FLAG_META[f].explain.split('\n')).toHaveLength(1)
    }
  })
  it('a flag this build does not know gets a generic label from its code, so a newer server never breaks the page', () => {
    expect(flagMeta('late_upload')).toBe(FLAG_META.late_upload)
    expect(flagMeta('something_new')).toEqual({ label: 'Something new', explain: 'A check the office should look at.' })
    expect(flagMeta('')).toEqual({ label: 'Flag', explain: 'A check the office should look at.' })
  })
  it('the map is a plain Google Maps link, with the accuracy in metres', () => {
    const v = visit('v1', '2026-12-08T05:00:00.000Z')
    expect(mapsLink(12.9254, 77.5936)).toBe('https://www.google.com/maps?q=12.9254,77.5936')
    expect(coordsText(v)).toBe('12.92540, 77.59360 · ±18 m')
    expect(coordsText({ ...v, lat: null, lng: null })).toBeNull()
  })
  it('the panel lists newest first, the day oldest first', () => {
    const list = [visit('a', '2026-12-08T05:00:00Z'), visit('b', '2026-12-08T07:00:00Z'), visit('c', '2026-12-08T03:00:00Z')]
    expect(visitsNewestFirst(list).map((v) => v.id)).toEqual(['b', 'a', 'c'])
    expect(visitsInTimeOrder(list).map((v) => v.id)).toEqual(['c', 'a', 'b'])
  })
})

describe('scoreboard', () => {
  it('the totals row adds up every column', () => {
    const rows: ScoreRow[] = [
      { personId: '1', name: 'Ravi', visits: 12, leadsCreated: 7, leadsAssigned: 9, followUpsOverdue: 2, admitted: 1, flaggedVisits: 1 },
      { personId: '2', name: 'Anil', visits: 5, leadsCreated: 3, leadsAssigned: 4, followUpsOverdue: 0, admitted: 2, flaggedVisits: 0 },
      { personId: '3', name: 'Divya', visits: 0, leadsCreated: 1, leadsAssigned: 6, followUpsOverdue: 3, admitted: 0, flaggedVisits: 0 },
    ]
    expect(scoreTotals(rows)).toEqual({ visits: 17, leadsCreated: 11, leadsAssigned: 19, followUpsOverdue: 5, admitted: 3, flaggedVisits: 1 })
    expect(scoreTotals([])).toEqual({ visits: 0, leadsCreated: 0, leadsAssigned: 0, followUpsOverdue: 0, admitted: 0, flaggedVisits: 0 })
  })
  it('defaults to the month so far', () => {
    expect(monthToDate('2026-12-08')).toEqual({ from: '2026-12-01', to: '2026-12-08' })
  })
})

// Fix round 1 (lane W review).
describe('each write refreshes only what it changes (review M2)', () => {
  it('notes refresh the leads; the switch refreshes the leads, who can own them and the scoreboard; nothing refreshes photos', async () => {
    const { client } = stub(() => LEAD)
    const run = async (f: (a: ReturnType<typeof admissionsActions>) => Promise<unknown>) => {
      const q = queryClient()
      await f(admissionsActions(createAdmissionsApi(client), q.client))
      return q.invalidated
    }
    expect(await run((a) => a.addNote('L1', 'x'))).toEqual([admissionsKeys.leads])
    expect(await run((a) => a.updateLead('L1', { stage: 'offered' }))).toEqual([admissionsKeys.leads, admissionsKeys.scoreboardAll])
    expect(await run((a) => a.createLead({ childName: 'A', classApplying: '1', parentName: 'P', phone: '+919876543210' }))).toEqual([
      admissionsKeys.leads,
      admissionsKeys.scoreboardAll,
    ])
    // Phase 5a, review N2: off sends leads back to Unassigned, so the scoreboard (follow-ups overdue) changes too.
    expect(await run((a) => a.setStaffField('S1', true))).toEqual([
      admissionsKeys.leads,
      admissionsKeys.assignees,
      admissionsKeys.scoreboardAll,
    ])
  })
})

describe("the provider's patch for a real lead (review M7)", () => {
  it('reopening clears the lost reason; a cleared follow-up and time are sent as null', () => {
    expect(leadPatchOf({ stage: 'contacted', lostReason: undefined })).toEqual({ stage: 'contacted', lostReason: null })
    expect(leadPatchOf({ nextFollowUp: '', followUpTime: undefined })).toEqual({ nextFollowUp: null, followUpTime: null })
    expect(leadPatchOf({ nextFollowUp: '2026-12-10', followUpTime: '16:30' })).toEqual({ nextFollowUp: '2026-12-10', followUpTime: '16:30' })
    expect(leadPatchOf({ stage: 'lost', lostReason: 'Fees' })).toEqual({ stage: 'lost', lostReason: 'Fees' })
    // Mock-only fields never reach the API.
    expect(leadPatchOf({ documents: [], counsellorId: 'x' })).toEqual({})
  })
})

describe('admissions errors in words (review M7)', () => {
  const err = (code: string, status: number, details?: unknown) => new ApiError({ code: code as never, status, message: 'raw', details })
  it('names the owner of a duplicate, and says nothing was assigned when an admitted lead blocks a batch', () => {
    expect(admissionsErrorText(err('duplicate_lead', 409, { leadId: 'L1', ownerName: 'Ravi Kumar' }))).toBe(
      'This phone number already has an enquiry this year, with Ravi Kumar.',
    )
    expect(admissionsErrorText(err('duplicate_lead', 409, { leadId: 'L1', ownerName: null }))).toBe('This phone number already has an enquiry this year.')
    expect(admissionsErrorText(err('admitted_locked', 409))).toMatch(/^Nothing was assigned\./)
    expect(admissionsErrorText(err('not_assignable', 422))).toMatch(/can't own enquiries/)
    expect(admissionsErrorText(err('module_unavailable', 409))).toMatch(/Settings → Modules/)
    expect(admissionsErrorText(err('conflict', 409))).toBe('raw')
    expect(admissionsErrorText('boom')).toBe('Something went wrong. Try again.')
  })
})

describe('moving a lead between stages (review I1)', () => {
  it('a real lead asks before becoming Admitted, and may leave Admitted; the demo keeps its Admit form and lock', () => {
    expect(stageMove({ real: true, from: 'offered', to: 'admitted' })).toBe('confirm-admitted')
    expect(stageMove({ real: false, from: 'offered', to: 'admitted' })).toBe('admit-form')
    expect(stageMove({ real: true, from: 'admitted', to: 'offered' })).toBe('save')
    expect(stageMove({ real: false, from: 'admitted', to: 'offered' })).toBe('locked')
    expect(stageMove({ real: true, from: 'admitted', to: 'lost' })).toBe('lost-reason')
    expect(stageMove({ real: true, from: 'new', to: 'contacted' })).toBe('save')
    expect(stageMove({ real: true, from: 'new', to: 'new' })).toBe('none')
  })

  it('names who gets the credit', () => {
    expect(admitCreditText('Ravi Kumar')).toBe('Ravi Kumar will get the credit for this admission.')
    expect(admitCreditText(null)).toMatch(/^Nobody will get the credit/)
  })
})

describe('bulk assign leaves Admitted leads with their owner (review M1)', () => {
  it('splits the selection', () => {
    const a = leadToEnquiry({ ...LEAD, id: 'a' })
    const b = leadToEnquiry({ ...LEAD, id: 'b', stage: 'admitted' })
    const c = leadToEnquiry({ ...LEAD, id: 'c', stage: 'lost' })
    const out = splitForAssign([a, b, c], ['a', 'b', 'c', 'gone'])
    expect(out.assignable).toEqual(['a', 'c'])
    expect(out.admitted.map((e) => e.id)).toEqual(['b'])
  })
})

describe("the Visits tab's people (review M3)", () => {
  it('everyone who can own leads, plus anyone with visits in the data whose switch is now off', () => {
    const owners = [
      { id: 'f1', name: 'Field One', field: true },
      { id: 'o1', name: 'Office One', field: false },
    ]
    const people = visitPeople(owners, [visit('v1', '2026-12-08T05:00:00Z', { visitedBy: 'gone', visitedByName: 'Gone Person' }), visit('v2', '2026-12-08T06:00:00Z', { visitedBy: 'f1' })])
    expect(people).toEqual([
      { id: 'f1', name: 'Field One' },
      { id: 'o1', name: 'Office One' },
      { id: 'gone', name: 'Gone Person' },
    ])
  })
})

describe('front office and the Visits tab, through the real permissions (review M7)', () => {
  const principal = (role: SchoolRole): Principal => ({
    userId: 'u',
    role,
    scope: 'school',
    staffId: 's',
    sectionIds: [],
    childIds: [],
    modules: (DEFAULT_PERMISSIONS as Record<string, Principal['modules']>)[role] ?? {},
    fields: {},
  })
  const tabsOf = (role: SchoolRole) => {
    const p = principal(role)
    return admissionsTabs({ real: true, canVisits: can(p, 'admissions.visits.view'), canScoreboard: can(p, 'admissions.scoreboard.view') })
  }
  it('front office gets neither Visits nor Scoreboard; admin and counsellor get both', () => {
    expect(can(principal('front_office'), 'admissions.leads.assign')).toBe(true)
    expect(tabsOf('front_office')).not.toContain('visits')
    expect(tabsOf('front_office')).not.toContain('scoreboard')
    expect(tabsOf('admin')).toEqual(expect.arrayContaining(['visits', 'scoreboard']))
    expect(tabsOf('counsellor')).toEqual(expect.arrayContaining(['visits', 'scoreboard']))
  })
})

describe('the staff invite goes through the data layer (review M6)', () => {
  it('posts the staff id, roles and channel with the form key', async () => {
    const { sendStaffInvite } = await import('@/data/people/invites')
    const { client, calls } = stub(() => ({ inviteId: 'i1', expiresAt: '2026-12-15T00:00:00.000Z' }))
    const out = await sendStaffInvite({ staffId: 'S1', roles: ['sales_executive'], channel: 'phone' }, 'form-key', client)
    expect(out.inviteId).toBe('i1')
    expect(calls).toEqual([{ method: 'POST', path: '/v1/auth/invites', body: { staffId: 'S1', roles: ['sales_executive'], channel: 'phone' }, key: 'form-key' }])
  })
})
