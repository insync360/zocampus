// Saving visits end to end, as a person does it from the Admissions tab: an agreed visit with its photo, then a visit to
// an existing family where the parent said no to the photo. Each is one outbox item that never expires (ttlMs null).
// (Its own file: after a save, a second app rendered in the same file does not open on its initial URL.)
import AsyncStorage from '@react-native-async-storage/async-storage'
import { cleanup, fireEvent, renderRouter, screen, waitFor } from 'expo-router/testing-library'
import { AppState } from 'react-native'
import type { OutboxItem } from '@shared/outbox'
import { OUTBOX_STORAGE_KEY } from '../src/data/staff/outbox'
import type { VisitOutboxBody } from '../src/data/staff/visitOutbox'
import { goodDevice, lead, LEAD_ID, settle, signedInField } from './helpers/admissionsFixtures'
import { fail } from './helpers/fakeServer'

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

afterEach(async () => {
  await cleanup()
  await AsyncStorage.clear()
})

async function outboxItems(): Promise<OutboxItem[]> {
  const raw = await AsyncStorage.getItem(OUTBOX_STORAGE_KEY)
  return raw ? (JSON.parse(raw) as OutboxItem[]) : []
}

const button = (name: string | RegExp) => screen.getByRole('button', { name })

it('agreed, photo and fix: one outbox item with ttlMs null; then a refused photo: an item with no photo and the location', async () => {
  jest
    .mocked(AppState.addEventListener)
    .mockImplementation((() => ({ remove: () => undefined })) as unknown as typeof AppState.addEventListener)
  const server = await signedInField({ leads: [lead()] })
  server.on('POST', '/v1/admissions/visits/upload', () => fail(503, 'service_unavailable'))
  server.on('POST', '/v1/admissions/visits', () => fail(503, 'service_unavailable'))
  const d = goodDevice({ mocked: true })
  // As a person does it: the Admissions tab, then New family.
  await renderRouter('./app', { initialUrl: '/admissions' })
  await settle(server)
  await fireEvent.press(await screen.findByRole('button', { name: 'New family' }))
  await fireEvent.changeText(await screen.findByLabelText("Child's name"), 'Aarohi Rao')
  await fireEvent.changeText(screen.getByLabelText('Class applying for'), 'Class 1')
  await fireEvent.changeText(screen.getByLabelText("Parent's name"), 'Kiran Rao')
  await fireEvent.changeText(screen.getByLabelText("Parent's mobile"), '098765 43210')
  await fireEvent.press(button('Continue'))
  await screen.findByTestId('consent-text')
  await fireEvent.press(button('Parent agreed'))
  await screen.findByText('How did the visit go?')
  expect(screen.getByText('Location recorded (within 12 m)')).toBeTruthy()
  // An outcome is required.
  await fireEvent.press(button('Save visit'))
  expect(await screen.findByText('Fill this in.')).toBeTruthy()
  await fireEvent.press(button('Interested'))
  await fireEvent.press(button('Save visit'))
  await waitFor(async () => expect(await outboxItems()).toHaveLength(1))
  // Saved: the flow closes, back to where it was opened from, with the toast.
  expect(await screen.findByText('Visit saved')).toBeTruthy()
  await waitFor(() => expect(screen.queryByText('How did the visit go?')).toBeNull())
  await settle(server)
  const [item] = await outboxItems()
  const body = item!.body as VisitOutboxBody
  expect(item).toMatchObject({ kind: 'visit', ttlMs: null, target: 'new', userId: 'u-priya', schoolId: 'aarambh' })
  expect(item!.idempotencyKey).toBe(item!.id)
  expect(body.photo).toEqual({ uri: 'file:///docs/visit-photos/p1.jpg', sizeBytes: 420_000 })
  expect(body.input.lead).toEqual({
    childName: 'Aarohi Rao',
    classApplying: 'Class 1',
    parentName: 'Kiran Rao',
    phone: '+919876543210',
  })
  expect(body.input.visit).toMatchObject({
    clientId: item!.id,
    photoUploadId: null,
    consent: { given: true, parentName: 'Kiran Rao', version: 'v1', lang: 'en' },
    lat: 12.9301,
    lng: 77.5802,
    accuracyM: 12,
    mockLocation: true,
    outcome: 'interested',
  })
  // The camera's own file was resized away; the saved photo is not deleted.
  expect(d.preparePhoto).toHaveBeenCalledWith({ uri: 'file:///cache/camera-1.jpg', width: 4000, height: 3000 })
  expect(d.deletePhoto).not.toHaveBeenCalledWith('file:///docs/visit-photos/p1.jpg')
  d.openCamera.mockClear()
  d.askCameraPermission.mockClear()
  // Back on the Admissions tab: open the family, then Record visit.
  await fireEvent.press(await screen.findByRole('button', { name: /^Aarohi Rao, Class 1/ }))
  await settle(server)
  await screen.findByRole('button', { name: 'Call' })
  await fireEvent.press(screen.getByRole('button', { name: 'Record visit' }))
  // An existing family of mine is shown, not edited (the server keeps its details: review m5).
  expect(await screen.findByText('Class 1 · Kiran Rao · +919876543210')).toBeTruthy()
  expect(screen.queryByLabelText("Child's name")).toBeNull()
  expect(screen.queryByLabelText("Parent's mobile")).toBeNull()
  await fireEvent.press(button('Continue'))
  await screen.findByTestId('consent-text')
  await fireEvent.press(button('Parent said no to the photo'))
  await screen.findByText('How did the visit go?')
  expect(screen.getByText('No photo: the parent said no')).toBeTruthy()
  await fireEvent.press(button('Not at home'))
  await fireEvent.press(button('Save visit'))
  await waitFor(async () => expect(await outboxItems()).toHaveLength(2))
  // Saved: the flow closes, back to where it was opened from, with the toast.
  expect(await screen.findByText('Visit saved')).toBeTruthy()
  await waitFor(() => expect(screen.queryByText('How did the visit go?')).toBeNull())
  await settle(server)
  const second = (await outboxItems())[1]
  const secondBody = second!.body as VisitOutboxBody
  expect(d.openCamera).not.toHaveBeenCalled()
  expect(d.askCameraPermission).not.toHaveBeenCalled()
  expect(second!.target).toBe(LEAD_ID)
  expect(secondBody.photo).toBeNull()
  expect(secondBody.input.lead).toEqual({
    id: LEAD_ID,
    childName: 'Aarohi Rao',
    classApplying: 'Class 1',
    parentName: 'Kiran Rao',
    phone: '+919876543210',
    area: 'Jayanagar',
  })
  expect(secondBody.input.visit).toMatchObject({
    photoUploadId: null,
    consent: { given: false, parentName: null },
    lat: 12.9301,
    lng: 77.5802,
    outcome: 'not_home',
  })
})
