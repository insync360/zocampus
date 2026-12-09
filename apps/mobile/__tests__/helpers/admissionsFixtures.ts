// Admissions field visits (Phase 4, lane M): a signed-in field person against the fake API, their leads and visits,
// and the phone's camera and location (src/data/staff/visitDevice.ts) as a test controls them.
import { waitFor } from 'expo-router/testing-library'
import type { ApiLead, ApiVisit, LeadPage, VisitResult } from '@shared/admissions-field'
import type * as Device from '../../src/data/staff/visitDevice'
import { queryClient } from '../../src/api/queryClient'
import { ME_QUERY_KEY } from '../../src/data/me'
import { setOutboxIdentity } from '../../src/data/staff/outbox'
import { usePrefs } from '../../src/store/prefs'
import { AARAMBH, signedInStaff, staffMe, TODAY } from './staffFixtures'

export const LEAD_ID = '0f9d6a7e-1111-4a5b-8c9d-000000000001'
export const ME_STAFF = 'st-priya'

export function lead(over: Partial<ApiLead> = {}): ApiLead {
  return {
    id: LEAD_ID,
    childName: 'Aarohi Rao',
    classApplying: 'Class 1',
    parentName: 'Kiran Rao',
    phone: '+919876543210',
    area: 'Jayanagar',
    source: 'field',
    stage: 'new',
    ownerId: ME_STAFF,
    ownerName: 'Priya Sharma',
    createdBy: 'u-office',
    createdByName: 'Divya Shetty',
    admissionYear: '2027-28',
    nextFollowUp: null,
    admittedOwnerId: null,
    admittedStudentId: null,
    reopened: false,
    visitedByOthers: false,
    notes: [],
    createdAt: '2026-12-01T04:00:00.000Z',
    updatedAt: '2026-12-01T04:00:00.000Z',
    ...over,
  }
}

export function visit(over: Partial<ApiVisit> = {}): ApiVisit {
  return {
    id: 'v-1',
    leadId: LEAD_ID,
    visitedBy: ME_STAFF,
    visitedByName: 'Priya Sharma',
    hasPhoto: true,
    consent: { given: true, parentName: 'Kiran Rao', version: 'v1', lang: 'en' },
    lat: 12.93,
    lng: 77.58,
    accuracyM: 12,
    locationAt: '2026-12-07T04:30:00.000Z',
    capturedAt: '2026-12-07T04:30:00.000Z',
    receivedAt: '2026-12-07T04:30:05.000Z',
    mockLocation: false,
    outcome: 'interested',
    flags: [],
    ...over,
  }
}

export const page = (items: ApiLead[]): LeadPage => ({ items, total: items.length, nextCursor: null })

export function visitResult(over: Partial<VisitResult> = {}): VisitResult {
  return { lead: lead({ stage: 'contacted' }), visit: visit(), duplicateOwnerName: null, reopened: false, ...over }
}

/** A field person (a teacher with the switch on, by default) signed in, with the outbox's identity set. */
export async function signedInField(
  opts: { leads?: ApiLead[]; visits?: ApiVisit[]; role?: 'teacher' | 'staff'; admissionsField?: boolean } = {},
) {
  const server = await signedInStaff({ role: opts.role ?? 'teacher' })
  const me = { ...staffMe(opts.role ?? 'teacher'), admissionsField: opts.admissionsField ?? true }
  server.on('GET', '/v1/me', () => ({ status: 200, body: me }))
  // Known before the first render, as after any earlier screen: a hidden tab can't be the one a deep link opens.
  queryClient.setQueryData(ME_QUERY_KEY, me)
  server.on('GET', '/v1/admissions/leads', () => ({ status: 200, body: page(opts.leads ?? []) }))
  server.on('GET', `/v1/admissions/leads/${LEAD_ID}`, () => ({ status: 200, body: (opts.leads ?? [lead()])[0] }))
  server.on('GET', `/v1/admissions/leads/${LEAD_ID}/visits`, () => ({ status: 200, body: opts.visits ?? [] }))
  server.on('GET', '/v1/admissions/visits', () => ({ status: 200, body: opts.visits ?? [] }))
  usePrefs.setState({ school: AARAMBH })
  setOutboxIdentity({ userId: 'u-priya', schoolId: AARAMBH.subdomain, role: opts.role ?? 'teacher' })
  return server
}

export { TODAY }

/** The device module's mock, typed. */
export const device = () => jest.requireMock<jest.Mocked<typeof Device>>('../../src/data/staff/visitDevice')

/** A good shutter: permissions granted, a photo, a fresh 12 m fix, and a resized photo. */
export function goodDevice(over: { accuracyM?: number; ageMs?: number; mocked?: boolean } = {}) {
  const d = device()
  d.askLocationPermission.mockResolvedValue('granted')
  d.askCameraPermission.mockResolvedValue('granted')
  d.openCamera.mockResolvedValue({ uri: 'file:///cache/camera-1.jpg', width: 4000, height: 3000 })
  d.readFix.mockImplementation(async () => ({
    lat: 12.9301,
    lng: 77.5802,
    accuracyM: over.accuracyM ?? 12,
    locationAt: Date.now() - (over.ageMs ?? 0),
    mocked: over.mocked ?? false,
  }))
  d.preparePhoto.mockResolvedValue({ uri: 'file:///docs/visit-photos/p1.jpg', sizeBytes: 420_000 })
  d.photoExists.mockReturnValue(true)
  d.keptPhotos.mockReturnValue([])
  d.cameraLeftovers.mockResolvedValue([])
  d.readPhotoBody.mockResolvedValue('JPEG-BYTES' as unknown as Blob)
  return d
}

/** Waits until the screen stops asking the server for things (every query answered, nothing loading). */
export async function settle(server: { calls: unknown[] }) {
  let seen = -1
  let quiet = 0
  await waitFor(() => {
    if (server.calls.length !== seen) {
      seen = server.calls.length
      quiet = 0
      throw new Error('still fetching')
    }
    quiet += 1
    if (quiet < 4) throw new Error('settling')
  })
}
