// Visits that can't be sent stay reachable when the Admissions tab can't be (review I1): the person's switch turned off
// (the tab is hidden) shows them on Me; the school's Admissions module off shows them above the "switched off" card.
import AsyncStorage from '@react-native-async-storage/async-storage'
import { cleanup, fireEvent, renderRouter, screen, waitFor } from 'expo-router/testing-library'
import { AppState } from 'react-native'
import type { OutboxItem } from '@shared/outbox'
import { queryClient } from '../src/api/queryClient'
import { resetOutboxForTests } from '../src/data/staff/outbox'
import { useRefusedVisits, VISIT_REFUSED_KEY, type RefusedVisit } from '../src/data/staff/visitOutbox'
import { usePendingLink } from '../src/notificationTaps'
import { goodDevice, settle, signedInField, visitResult } from './helpers/admissionsFixtures'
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

beforeEach(() => {
  jest
    .mocked(AppState.addEventListener)
    .mockImplementation((() => ({ remove: () => undefined })) as unknown as typeof AppState.addEventListener)
})

afterEach(async () => {
  await cleanup()
  resetOutboxForTests()
  queryClient.clear()
  usePendingLink.setState({ link: null })
  await AsyncStorage.clear()
})

const CLIENT_ID = '7d1e0d0a-0000-4000-8000-000000000001'

function refused(reason: string): RefusedVisit {
  const item: OutboxItem = {
    id: CLIENT_ID,
    kind: 'visit',
    userId: 'u-priya',
    schoolId: 'aarambh',
    role: 'teacher',
    idempotencyKey: CLIENT_ID,
    body: {
      input: {
        lead: { childName: 'Aarohi Rao', classApplying: 'Class 1', parentName: 'Kiran Rao', phone: '+919876543210' },
        visit: {
          clientId: CLIENT_ID,
          photoUploadId: null,
          consent: { given: false, parentName: null, version: 'v1', lang: 'en' },
          lat: 12.93,
          lng: 77.58,
          accuracyM: 12,
          locationAt: '2026-12-07T04:30:00.000Z',
          capturedAt: '2026-12-07T04:30:00.000Z',
          mockLocation: false,
          outcome: 'interested',
        },
      },
      photo: null,
    },
    target: 'new',
    createdAt: Date.parse('2026-12-07T04:30:00.000Z'),
    attempts: 1,
    label: 'Aarohi Rao · Class 1',
    ttlMs: null,
  }
  return { item, reason, at: Date.parse('2026-12-07T04:31:00.000Z') }
}

const tabButton = (name: string) => screen.queryByRole('button', { name: new RegExp(`^${name}`) })

it('switch off (no Admissions tab): the stuck visit is on Me, with Try again and Discard', async () => {
  const server = await signedInField({ admissionsField: false })
  goodDevice()
  await AsyncStorage.setItem(VISIT_REFUSED_KEY, JSON.stringify([refused('field_access_removed')]))
  await renderRouter('./app', { initialUrl: '/me' })
  expect(await screen.findByText('Aarohi Rao · Class 1')).toBeTruthy()
  expect(screen.getByText('You can no longer record visits. Ask the office.')).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Discard' })).toBeTruthy()
  await settle(server)
  expect(tabButton('Admissions')).toBeNull()
  server.on('POST', '/v1/admissions/visits', () => ({ status: 201, body: visitResult() }))
  await fireEvent.press(screen.getByRole('button', { name: 'Try again' }))
  await waitFor(() => expect(screen.queryByText('Aarohi Rao · Class 1')).toBeNull())
  expect(useRefusedVisits.getState().list).toEqual([])
  expect(server.callsTo('POST', '/v1/admissions/visits')).toHaveLength(1)
})

it('Admissions module off: the stuck visit shows above the "switched off" card', async () => {
  const server = await signedInField()
  server.on('GET', '/v1/admissions/leads', () => fail(409, 'module_unavailable'))
  server.on('GET', '/v1/admissions/visits', () => fail(409, 'module_unavailable'))
  await AsyncStorage.setItem(VISIT_REFUSED_KEY, JSON.stringify([refused('module_unavailable')]))
  await renderRouter('./app', { initialUrl: '/admissions' })
  expect(await screen.findByText('Admissions is switched off at your school.')).toBeTruthy()
  expect(await screen.findByText('Aarohi Rao · Class 1')).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Discard' })).toBeTruthy()
})
