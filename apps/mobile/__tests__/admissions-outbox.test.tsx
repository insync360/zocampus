// Admissions visits in the staff outbox (src/data/staff/visitOutbox.ts): the photo goes first under its own key, then
// the visit under the item's key; a visit never expires (attendance still does at 7 days); one stuck for 3 days, or
// refused (403 field_access_removed), is kept with Try again and a Discard that first says the proof will be lost; a
// visit added to someone else's family says so.
import AsyncStorage from '@react-native-async-storage/async-storage'
import { act, fireEvent, screen, waitFor } from '@testing-library/react-native'
import { AppState } from 'react-native'
import { OUTBOX_TTL_MS } from '@shared/outbox'
import { VISIT_STUCK_AFTER_MS } from '@shared/admissions-field'
import { ApiError } from '@shared/api/client'
import { queryClient } from '../src/api/queryClient'
import { WaitingVisits } from '../src/components/admissions/bits'
import { describeOutcome } from '../src/components/staff/outboxReports'
import {
  CAMERA_FILES_KEY,
  discardVisit,
  rememberCameraFile,
  retryVisit,
  saveVisit,
  sweepVisitPhotos,
  useWaitingVisits,
  VisitInvalidError,
  type VisitDraft,
} from '../src/data/staff/admissions'
import {
  enqueueOutbox,
  flushOutbox,
  OUTBOX_STORAGE_KEY,
  resetOutboxForTests,
  setOutboxIdentity,
} from '../src/data/staff/outbox'
import {
  addRefusedVisit,
  loadRefusedVisits,
  takeRefusedVisit,
  UPLOAD_REFUSED,
  useRefusedVisits,
  VISIT_REFUSED_KEY,
} from '../src/data/staff/visitOutbox'
import { refusedText } from '../src/components/admissions/visitText'
import { t, type TFunction } from '../src/i18n'
import { device, goodDevice, visitResult } from './helpers/admissionsFixtures'
import { fail, type fakeServer } from './helpers/fakeServer'
import { renderStaff, signedInStaff } from './helpers/staffFixtures'

jest.mock('../src/data/staff/visitDevice', () => ({
  askLocationPermission: jest.fn(),
  askCameraPermission: jest.fn(),
  openCamera: jest.fn(),
  readFix: jest.fn(),
  preparePhoto: jest.fn(),
  deletePhoto: jest.fn(),
  photoExists: jest.fn(),
  keptPhotos: jest.fn(() => []),
  cameraLeftovers: jest.fn(async () => []),
  readPhotoBody: jest.fn(),
  openAppSettings: jest.fn(),
}))

jest.setTimeout(60_000)

const UPLOAD_URL = 'https://uploads.example.test/visits/u-1.jpg'
const DAY = 24 * 60 * 60 * 1000

let server: ReturnType<typeof fakeServer>
let online: boolean
let puts: { url: string; headers: Record<string, string>; body: unknown }[]
let clock: number

function draft(over: Partial<VisitDraft> = {}): VisitDraft {
  return {
    clientId: '7d1e0d0a-0000-4000-8000-000000000001',
    lead: { childName: 'Aarohi Rao', classApplying: 'Class 1', parentName: 'Kiran Rao', phone: '+919876543210' },
    consent: { given: true, parentName: 'Kiran Rao', lang: 'en' },
    photo: { uri: 'file:///docs/visit-photos/p1.jpg', sizeBytes: 420_000 },
    fix: { lat: 12.93, lng: 77.58, accuracyM: 12, locationAt: clock, mocked: false },
    capturedAt: clock,
    outcome: 'interested',
    note: '',
    ...over,
  }
}

const saved = async () =>
  JSON.parse((await AsyncStorage.getItem(OUTBOX_STORAGE_KEY)) ?? '[]') as { id: string; kind: string }[]

beforeEach(async () => {
  clock = Date.parse('2026-12-07T04:41:00.000Z')
  jest.spyOn(Date, 'now').mockImplementation(() => clock)
  jest
    .mocked(AppState.addEventListener)
    .mockImplementation((() => ({ remove: () => undefined })) as unknown as typeof AppState.addEventListener)
  jest.clearAllMocks()
  server = await signedInStaff()
  online = true
  puts = []
  const api = server.fetch
  // The signed PUT goes to storage, not the API.
  globalThis.fetch = (async (
    url: string,
    init: { method: string; headers: Record<string, string>; body?: unknown },
  ) => {
    if (!online) throw new TypeError('Network request failed')
    if (url === UPLOAD_URL) {
      puts.push({ url, headers: init.headers, body: init.body })
      return { status: 200, ok: true, headers: { get: () => null }, json: async () => ({}), text: async () => '' }
    }
    return api(url, init as never)
  }) as unknown as typeof fetch
  server.on('POST', '/v1/admissions/visits/upload', () => ({
    status: 201,
    body: {
      uploadId: 'up-1',
      method: 'PUT',
      url: UPLOAD_URL,
      headers: { 'content-type': 'image/jpeg' },
      key: 'k',
      expiresAt: '2026-12-07T05:00:00Z',
    },
  }))
  server.on('POST', '/v1/admissions/visits', () => ({ status: 201, body: visitResult() }))
  goodDevice()
  setOutboxIdentity({ userId: 'u-priya', schoolId: 'aarambh', role: 'teacher' })
  await act(async () => void (await flushOutbox()))
})

afterEach(async () => {
  resetOutboxForTests()
  queryClient.clear()
  jest.restoreAllMocks()
  await AsyncStorage.clear()
})

describe('sending a visit', () => {
  it('uploads the photo under its own key, then posts the visit under the item key, then deletes the photo', async () => {
    await act(() => saveVisit(draft()))
    await waitFor(async () => expect(await saved()).toEqual([]))
    const [ticket] = server.callsTo('POST', '/v1/admissions/visits/upload')
    const [visit] = server.callsTo('POST', '/v1/admissions/visits')
    expect(ticket!.body).toEqual({ contentType: 'image/jpeg', sizeBytes: 420_000 })
    expect(ticket!.headers['idempotency-key']).toBeTruthy()
    expect(ticket!.headers['idempotency-key']).not.toBe(draft().clientId)
    expect(puts).toEqual([{ url: UPLOAD_URL, headers: { 'content-type': 'image/jpeg' }, body: 'JPEG-BYTES' }])
    expect(visit!.headers['idempotency-key']).toBe(draft().clientId)
    expect(visit!.body).toMatchObject({
      visit: { clientId: draft().clientId, photoUploadId: 'up-1', consent: { given: true, version: 'v1' } },
    })
    expect(device().deletePhoto).toHaveBeenCalledWith('file:///docs/visit-photos/p1.jpg')
  })

  it('a visit without a photo posts the visit only', async () => {
    await act(() => saveVisit(draft({ consent: { given: false, parentName: null, lang: 'en' }, photo: null })))
    await waitFor(async () => expect(await saved()).toEqual([]))
    expect(server.callsTo('POST', '/v1/admissions/visits/upload')).toHaveLength(0)
    expect(server.callsTo('POST', '/v1/admissions/visits')[0]!.body).toMatchObject({
      visit: { photoUploadId: null, consent: { given: false } },
    })
  })

  it('a photo uploaded before the connection dropped is not uploaded again', async () => {
    server.on('POST', '/v1/admissions/visits', () => fail(503, 'service_unavailable'))
    await act(() => saveVisit(draft()))
    await waitFor(() => expect(server.callsTo('POST', '/v1/admissions/visits')).toHaveLength(1))
    server.on('POST', '/v1/admissions/visits', () => ({ status: 201, body: visitResult() }))
    await act(async () => void (await flushOutbox()))
    expect(server.callsTo('POST', '/v1/admissions/visits/upload')).toHaveLength(1)
    expect(server.callsTo('POST', '/v1/admissions/visits')[1]!.body).toMatchObject({ visit: { photoUploadId: 'up-1' } })
    expect(await saved()).toEqual([])
  })

  it('409 photo_missing (the server dropped an upload older than 7 days): a new ticket, the photo again from the phone, the same key', async () => {
    let answers = [
      () => fail(503, 'service_unavailable'),
      () => ({ status: 409, body: { error: { code: 'photo_missing', message: 'gone' } } }),
    ]
    server.on('POST', '/v1/admissions/visits', () =>
      (answers.shift() ?? (() => ({ status: 201, body: visitResult() })))(),
    )
    let tickets = 0
    server.on('POST', '/v1/admissions/visits/upload', () => ({
      status: 201,
      body: {
        uploadId: `up-${++tickets}`,
        method: 'PUT',
        url: UPLOAD_URL,
        headers: { 'content-type': 'image/jpeg' },
        key: 'k',
        expiresAt: '2026-12-07T05:00:00Z',
      },
    }))
    await act(() => saveVisit(draft()))
    await waitFor(() => expect(server.callsTo('POST', '/v1/admissions/visits')).toHaveLength(1))
    // Kept, with its photo, until it is accepted.
    expect(device().deletePhoto).not.toHaveBeenCalled()

    clock += 8 * DAY
    await act(async () => void (await flushOutbox()))
    const posts = server.callsTo('POST', '/v1/admissions/visits')
    expect(posts.map((c) => (c.body as { visit: { photoUploadId: string } }).visit.photoUploadId)).toEqual([
      'up-1',
      'up-1',
      'up-2',
    ])
    expect(new Set(posts.map((c) => c.headers['idempotency-key']))).toEqual(new Set([draft().clientId]))
    expect(puts).toHaveLength(2)
    expect(await saved()).toEqual([])
    expect(useRefusedVisits.getState().list).toEqual([])
    expect(device().deletePhoto).toHaveBeenCalledWith('file:///docs/visit-photos/p1.jpg')
    answers = []
  })

  it.each([
    [422, 'consent_required', "The parent's agreement is missing from this visit, so the school could not take it."],
    [422, 'bad_fix', "The school did not accept this visit's location. Ask the office."],
    [422, 'lead_phone_mismatch', 'This phone number belongs to a different family at the school. Ask the office.'],
    [403, 'field_access_removed', 'You can no longer record visits. Ask the office.'],
    [403, 'forbidden', 'The school could not take this visit. Try again, or ask the office.'],
  ])('%i %s is permanent: sent once, kept as stuck with its message', async (status, code, text) => {
    server.on('POST', '/v1/admissions/visits', () => fail(status, code))
    await act(() => saveVisit(draft()))
    await waitFor(() => expect(useRefusedVisits.getState().list).toHaveLength(1))
    await act(async () => void (await flushOutbox()))
    expect(server.callsTo('POST', '/v1/admissions/visits')).toHaveLength(1)
    await renderStaff(<Waiting />)
    expect(await screen.findByText(text)).toBeTruthy()
  })
})

const REGISTER = { sectionId: 'sec-10a', date: '2026-12-07', period: null, marks: [] }

describe('a visit never holds attendance (review I2)', () => {
  it('a visit failing with 5xx at the head: the register queued behind it is still sent', async () => {
    server.on('POST', '/v1/admissions/visits', () => fail(500, 'internal_error'))
    server.on('POST', '/v1/attendance/registers', () => ({ status: 201, body: { id: 'reg-1' } }))
    online = false
    await act(() => saveVisit(draft()))
    clock += 1000
    await enqueueOutbox({ kind: 'register', idempotencyKey: 'k-reg', body: REGISTER, target: 't' })
    online = true
    await act(async () => void (await flushOutbox()))
    expect(server.callsTo('POST', '/v1/attendance/registers')).toHaveLength(1)
    expect((await saved()).map((i) => i.kind)).toEqual(['visit'])
  })

  it('the storage refusing the photo (403) twice: the register behind it is sent and the visit is kept as stuck', async () => {
    server.on('POST', '/v1/attendance/registers', () => ({ status: 201, body: { id: 'reg-1' } }))
    const api = globalThis.fetch
    globalThis.fetch = (async (url: string, init: never) => {
      if (url === UPLOAD_URL)
        return { status: 403, ok: false, headers: { get: () => null }, json: async () => ({}), text: async () => '' }
      return api(url, init)
    }) as unknown as typeof fetch
    online = false
    await act(() => saveVisit(draft()))
    clock += 1000
    await enqueueOutbox({ kind: 'register', idempotencyKey: 'k-reg', body: REGISTER, target: 't' })
    online = true
    await act(async () => void (await flushOutbox()))
    expect(server.callsTo('POST', '/v1/attendance/registers')).toHaveLength(1)
    // One fresh ticket was tried before giving up.
    expect(server.callsTo('POST', '/v1/admissions/visits/upload')).toHaveLength(2)
    expect(server.callsTo('POST', '/v1/admissions/visits')).toHaveLength(0)
    expect(await saved()).toEqual([])
    expect(useRefusedVisits.getState().list).toHaveLength(1)
    expect(device().deletePhoto).not.toHaveBeenCalled()
  })

  it('a visit the server keeps failing backs off: not resent on every flush', async () => {
    server.on('POST', '/v1/admissions/visits', () => fail(503, 'service_unavailable'))
    await act(() => saveVisit(draft()))
    await waitFor(() => expect(server.callsTo('POST', '/v1/admissions/visits')).toHaveLength(1))
    await act(async () => void (await flushOutbox()))
    expect(server.callsTo('POST', '/v1/admissions/visits')).toHaveLength(2)
    // Two failures in a row: it waits before the next try.
    await act(async () => void (await flushOutbox()))
    expect(server.callsTo('POST', '/v1/admissions/visits')).toHaveLength(2)
    clock += 10 * 60_000
    await act(async () => void (await flushOutbox()))
    expect(server.callsTo('POST', '/v1/admissions/visits')).toHaveLength(3)
  })
})

describe('round 2 (n1, n3, n4)', () => {
  it('taking a refused visit by the entry read: a newer refusal of it is left (n1)', async () => {
    online = false
    await act(() => saveVisit(draft()))
    const item = (await saved())[0] as never
    await addRefusedVisit({ item, reason: 'validation_failed', at: 1 })
    await addRefusedVisit({ item, reason: 'bad_fix', at: 2 })
    expect(await takeRefusedVisit(draft().clientId, 1)).toBeNull()
    expect(useRefusedVisits.getState().list).toMatchObject([{ reason: 'bad_fix', at: 2 }])
    expect(await takeRefusedVisit(draft().clientId, 2)).toMatchObject({ at: 2 })
    expect(useRefusedVisits.getState().list).toEqual([])
  })

  it('409 idempotency_in_progress does not count toward backoff: tried on every flush (n3)', async () => {
    server.on('POST', '/v1/admissions/visits', () => fail(409, 'idempotency_in_progress'))
    await act(() => saveVisit(draft()))
    await waitFor(() => expect(server.callsTo('POST', '/v1/admissions/visits')).toHaveLength(1))
    await act(async () => void (await flushOutbox()))
    await act(async () => void (await flushOutbox()))
    await act(async () => void (await flushOutbox()))
    expect(server.callsTo('POST', '/v1/admissions/visits')).toHaveLength(4)
  })

  it('a photo storage refused has its own message (n4)', () => {
    const n = (key: string) => t('native', key)
    expect(refusedText(UPLOAD_REFUSED, n)).toBe(
      "The photo couldn't be uploaded. Try again; if it keeps failing, ask the office.",
    )
  })
})

describe('a crash between keeping a refusal and leaving the outbox (Phase 4 review m9)', () => {
  it('on the next start, the visit the server accepts from the outbox drops its stuck card', async () => {
    // The app died after the refusal was kept but before the outbox removed the item: it is in both lists.
    online = false
    await act(() => saveVisit(draft()))
    const item = (await saved())[0] as never
    await addRefusedVisit({ item, reason: 'validation_failed', at: clock })
    expect(JSON.parse((await AsyncStorage.getItem(VISIT_REFUSED_KEY)) ?? '[]')).toHaveLength(1)

    // Next start: nothing in memory, both lists on the phone; the outbox sends it and the server takes it.
    resetOutboxForTests()
    setOutboxIdentity({ userId: 'u-priya', schoolId: 'aarambh', role: 'teacher' })
    await loadRefusedVisits()
    expect(useRefusedVisits.getState().list).toHaveLength(1)
    online = true
    await act(async () => void (await flushOutbox()))
    await waitFor(async () => expect(await saved()).toEqual([]))
    expect(server.callsTo('POST', '/v1/admissions/visits')).toHaveLength(1)
    expect(useRefusedVisits.getState().list).toEqual([])
    expect(await AsyncStorage.getItem(VISIT_REFUSED_KEY)).toBeNull()
  })
})

describe('Try again and Discard keep a visit safe (review I3, m4)', () => {
  it('Try again that cannot re-queue (signed out meanwhile) keeps the visit in the refused list', async () => {
    server.on('POST', '/v1/admissions/visits', () => fail(422, 'validation_failed'))
    await act(() => saveVisit(draft()))
    await waitFor(() => expect(useRefusedVisits.getState().list).toHaveLength(1))
    setOutboxIdentity(null)
    await expect(retryVisit(draft().clientId)).rejects.toThrow()
    expect(useRefusedVisits.getState().list).toHaveLength(1)
    expect(JSON.parse((await AsyncStorage.getItem(VISIT_REFUSED_KEY)) ?? '[]')).toHaveLength(1)
  })

  it('Try again re-queues first, then leaves the refused list', async () => {
    server.on('POST', '/v1/admissions/visits', () => fail(422, 'validation_failed'))
    await act(() => saveVisit(draft()))
    await waitFor(() => expect(useRefusedVisits.getState().list).toHaveLength(1))
    online = false
    await act(() => retryVisit(draft().clientId))
    expect(useRefusedVisits.getState().list).toEqual([])
    expect((await saved()).map((i) => i.id)).toEqual([draft().clientId])
  })

  it('a visit discarded while it is being sent does not come back as stuck', async () => {
    let answer!: (reply: unknown) => void
    server.on('POST', '/v1/admissions/visits', () => new Promise((r) => (answer = r)) as never)
    await act(() => saveVisit(draft()))
    await waitFor(() => expect(server.callsTo('POST', '/v1/admissions/visits')).toHaveLength(1))
    await act(() => discardVisit(draft().clientId))
    await act(async () => {
      answer(fail(422, 'validation_failed'))
      await new Promise((r) => setTimeout(r, 50))
    })
    expect(useRefusedVisits.getState().list).toEqual([])
    expect(await saved()).toEqual([])
  })
})

describe('before and after (review m6, m3)', () => {
  it("a visit the API's schema would refuse is not saved: Save says so, nothing is stranded", async () => {
    online = false
    await expect(
      saveVisit(
        draft({ lead: { childName: 'Aarohi Rao', classApplying: 'Class 1', parentName: 'Kiran Rao', phone: '12345' } }),
      ),
    ).rejects.toBeInstanceOf(VisitInvalidError)
    await expect(
      saveVisit(draft({ fix: { lat: 120, lng: 77.58, accuracyM: 12, locationAt: clock, mocked: false } })),
    ).rejects.toBeInstanceOf(VisitInvalidError)
    expect(await saved()).toEqual([])
    await saveVisit(draft())
    expect((await saved()).map((i) => i.kind)).toEqual(['visit'])
  })

  it('the sweep deletes photos no visit names, the camera files the visit flow recorded, and the pending result; nothing else (n2)', async () => {
    online = false
    await act(() => saveVisit(draft()))
    const d = device()
    d.keptPhotos.mockReturnValue(['file:///docs/visit-photos/p1.jpg', 'file:///docs/visit-photos/orphan.jpg'])
    d.cameraLeftovers.mockResolvedValue(['file:///cache/ImagePicker/pending.jpg'])
    await rememberCameraFile('file:///cache/ImagePicker/raw-1.jpg')
    expect(await sweepVisitPhotos()).toBe(3)
    expect(d.deletePhoto.mock.calls.map(([uri]) => uri).sort()).toEqual([
      'file:///cache/ImagePicker/pending.jpg',
      'file:///cache/ImagePicker/raw-1.jpg',
      'file:///docs/visit-photos/orphan.jpg',
    ])
    // The record is cleared once its files are gone.
    expect(await AsyncStorage.getItem(CAMERA_FILES_KEY)).toBeNull()
  })
})

describe('time to live', () => {
  it('a visit (ttlMs null) survives 30 days offline, while attendance beside it expires at 7 days', async () => {
    online = false
    await act(() => saveVisit(draft()))
    await enqueueOutbox({
      kind: 'register',
      idempotencyKey: 'k-reg',
      body: { sectionId: 'sec-10a', date: '2026-12-07', period: null, marks: [] },
      target: 't',
    })
    expect((await saved()).map((i) => i.kind).sort()).toEqual(['register', 'visit'])

    clock += OUTBOX_TTL_MS + DAY
    await act(async () => void (await flushOutbox()))
    expect((await saved()).map((i) => i.kind)).toEqual(['visit'])

    clock += 30 * DAY
    await act(async () => void (await flushOutbox()))
    expect((await saved()).map((i) => i.kind)).toEqual(['visit'])

    // Online at last: it is sent, 37 days later.
    online = true
    await act(async () => void (await flushOutbox()))
    expect(await saved()).toEqual([])
    expect(server.callsTo('POST', '/v1/admissions/visits')).toHaveLength(1)
  })
})

function Waiting() {
  return <WaitingVisits visits={useWaitingVisits(Date.now())} />
}

describe('visits waiting on the phone', () => {
  it('waiting is said plainly; after 3 days it is stuck, with Try again', async () => {
    online = false
    await act(() => saveVisit(draft()))
    const first = await renderStaff(<Waiting />)
    expect(await screen.findByText('Waiting to send. It goes when the phone is online.')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull()
    await first.unmount()

    clock += VISIT_STUCK_AFTER_MS + 60_000
    await renderStaff(<Waiting />)
    expect(await screen.findByText('Not sent for 3 days. Check the connection and try again.')).toBeTruthy()
    online = true
    await fireEvent.press(screen.getByRole('button', { name: 'Try again' }))
    await waitFor(() => expect(screen.queryByText('Aarohi Rao · Class 1')).toBeNull())
    expect(server.callsTo('POST', '/v1/admissions/visits')).toHaveLength(1)
  })

  it('403 field_access_removed: kept as stuck with its message, never dropped; Discard asks first', async () => {
    server.on('POST', '/v1/admissions/visits', () => ({
      status: 403,
      body: { error: { code: 'forbidden', message: 'no', details: { reason: 'field_access_removed' } } },
    }))
    await act(() => saveVisit(draft()))
    await waitFor(() => expect(useRefusedVisits.getState().list).toHaveLength(1))
    // Out of the outbox, but kept on the phone.
    expect(await saved()).toEqual([])
    expect(JSON.parse((await AsyncStorage.getItem(VISIT_REFUSED_KEY)) ?? '[]')).toHaveLength(1)
    expect(device().deletePhoto).not.toHaveBeenCalled()

    await renderStaff(<Waiting />)
    expect(await screen.findByText('You can no longer record visits. Ask the office.')).toBeTruthy()

    await fireEvent.press(screen.getByRole('button', { name: 'Discard' }))
    expect(
      await screen.findByText(
        'The visit and its photo are deleted from this phone and never reach the school. The proof of this visit will be lost.',
      ),
    ).toBeTruthy()
    await fireEvent.press(screen.getByRole('button', { name: 'Keep it' }))
    expect(useRefusedVisits.getState().list).toHaveLength(1)
    expect(device().deletePhoto).not.toHaveBeenCalled()

    await fireEvent.press(screen.getByRole('button', { name: 'Discard' }))
    await fireEvent.press(await screen.findByRole('button', { name: 'Discard visit' }))
    await waitFor(() => expect(useRefusedVisits.getState().list).toEqual([]))
    expect(device().deletePhoto).toHaveBeenCalledWith('file:///docs/visit-photos/p1.jpg')
  })

  it('Try again on a refused visit sends it again under the same key', async () => {
    server.on('POST', '/v1/admissions/visits', () => fail(422, 'validation_failed'))
    await act(() => saveVisit(draft()))
    await waitFor(() => expect(useRefusedVisits.getState().list).toHaveLength(1))
    await renderStaff(<Waiting />)
    expect(await screen.findByText('The school could not take this visit. Try again, or ask the office.')).toBeTruthy()
    server.on('POST', '/v1/admissions/visits', () => ({ status: 201, body: visitResult() }))
    await fireEvent.press(screen.getByRole('button', { name: 'Try again' }))
    await waitFor(() => expect(useRefusedVisits.getState().list).toEqual([]))
    const keys = server.callsTo('POST', '/v1/admissions/visits').map((c) => c.headers['idempotency-key'])
    expect(keys).toEqual([draft().clientId, draft().clientId])
    // The refused upload's id was not reused: a new ticket.
    expect(server.callsTo('POST', '/v1/admissions/visits/upload')).toHaveLength(2)
  })
})

describe('messages after sending', () => {
  // The visit messages read the native namespace themselves; the reporter passes its own t, unused for visits.
  const n = ((key: string, vars?: Record<string, string>) => t('native', key, vars)) as unknown as TFunction
  const item = { id: 'v1', kind: 'visit', label: 'Aarohi Rao · Class 1' } as never

  it('a visit added to a family already with someone else says so', () => {
    expect(
      describeOutcome({ kind: 'sent', item, result: visitResult({ duplicateOwnerName: 'Ravi Kumar' }) } as never, n),
    ).toBe('This family is already with Ravi Kumar; your visit was added.')
    expect(describeOutcome({ kind: 'sent', item, result: visitResult() } as never, n)).toBeNull()
  })

  it('403 field_access_removed is a stuck message', () => {
    const error = new ApiError({
      code: 'forbidden',
      status: 403,
      message: 'no',
      details: { reason: 'field_access_removed' },
    })
    expect(describeOutcome({ kind: 'refused', item, error } as never, n)).toBe(
      'Visit not sent: Aarohi Rao · Class 1. You can no longer record visits. Ask the office.',
    )
  })
})
