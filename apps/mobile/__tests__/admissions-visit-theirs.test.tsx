// A visit to someone else's family (the read-only view): the app asks nothing about the family. The visit names the
// lead by id alone (shared visitBody allows it when the visitor has visited before), and the parent's name is asked only
// when they agree to a photo. Its own file: it saves, and a second app rendered in a file after a save doesn't open on
// its initial URL.
import AsyncStorage from '@react-native-async-storage/async-storage'
import { cleanup, fireEvent, renderRouter, screen, waitFor } from 'expo-router/testing-library'
import { AppState } from 'react-native'
import type { OutboxItem } from '@shared/outbox'
import { OUTBOX_STORAGE_KEY } from '../src/data/staff/outbox'
import type { VisitOutboxBody } from '../src/data/staff/visitOutbox'
import { goodDevice, LEAD_ID, settle, signedInField, visit } from './helpers/admissionsFixtures'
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

const button = (name: string | RegExp) => screen.getByRole('button', { name })

it("someone else's family: no family questions, the parent said no, saved as the lead's id alone", async () => {
  jest
    .mocked(AppState.addEventListener)
    .mockImplementation((() => ({ remove: () => undefined })) as unknown as typeof AppState.addEventListener)
  const server = await signedInField()
  server.on('GET', `/v1/admissions/leads/${LEAD_ID}`, () => ({
    status: 200,
    body: {
      id: LEAD_ID,
      childName: 'Aarohi Rao',
      classApplying: 'Class 1',
      ownerName: 'Ravi Kumar',
      readOnly: true,
      visits: [visit()],
    },
  }))
  server.on('POST', '/v1/admissions/visits', () => fail(503, 'service_unavailable'))
  goodDevice()
  await renderRouter('./app', { initialUrl: `/admissions/visit?leadId=${LEAD_ID}` })
  expect(
    await screen.findByText(
      'This family is with someone else at the school. Your visit is added to it; its details stay as they are.',
    ),
  ).toBeTruthy()
  await settle(server)
  for (const label of ["Child's name", "Parent's name", "Parent's mobile"])
    expect(screen.queryByLabelText(label)).toBeNull()
  await fireEvent.press(button('Continue'))
  await screen.findByTestId('consent-text')
  await fireEvent.press(button('Parent said no to the photo'))
  await screen.findByText('How did the visit go?')
  await fireEvent.press(button('Not at home'))
  await fireEvent.press(button('Save visit'))
  await waitFor(async () =>
    expect(JSON.parse((await AsyncStorage.getItem(OUTBOX_STORAGE_KEY)) ?? '[]')).toHaveLength(1),
  )
  const [item] = JSON.parse((await AsyncStorage.getItem(OUTBOX_STORAGE_KEY))!) as OutboxItem[]
  expect((item!.body as VisitOutboxBody).input.lead).toEqual({ id: LEAD_ID })
  expect(item!.label).toBe('Aarohi Rao · Class 1')
})
