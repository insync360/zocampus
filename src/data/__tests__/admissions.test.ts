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
import {
  admissionsTabs,
  admitAvailable,
  assigneeOptions,
  coordsText,
  displayPhone,
  filterEnquiries,
  FLAG_META,
  followUpOverdue,
  istLocal,
  leadAreas,
  leadToEnquiry,
  mapsLink,
  monthToDate,
  scoreTotals,
  sourceToApi,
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
    expect(q.invalidated).toEqual([admissionsKeys.all])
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
