// The Admissions tab (app/(staff)/admissions): Today groups new families, follow-ups due and my visits today; My
// leads lists only GET /leads?mine=1 (with search); a family opens to its details; someone else's family is read-only.
import AsyncStorage from '@react-native-async-storage/async-storage'
import { cleanup, fireEvent, renderRouter, screen, waitFor } from 'expo-router/testing-library'
import { AppState } from 'react-native'
import { queryClient } from '../src/api/queryClient'
import { resetOutboxForTests } from '../src/data/staff/outbox'
import { usePendingLink } from '../src/notificationTaps'
import { lead, LEAD_ID, settle, signedInField, visit } from './helpers/admissionsFixtures'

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

const LEADS = [
  lead(),
  lead({ id: 'l-due', childName: 'Ishaan Patel', stage: 'contacted', nextFollowUp: '2026-12-05' }),
  lead({ id: 'l-later', childName: 'Meher Khan', stage: 'contacted', nextFollowUp: '2026-12-20' }),
  lead({ id: 'l-lost', childName: 'Rohan Das', stage: 'lost', nextFollowUp: '2026-12-01' }),
]

describe('Admissions tab', () => {
  it('Today groups new families, follow-ups due and my visits today', async () => {
    const server = await signedInField({
      leads: LEADS,
      visits: [visit({ leadId: 'l-due', capturedAt: '2026-12-07T04:30:00.000Z' })],
    })
    await renderRouter('./app', { initialUrl: '/admissions' })
    await screen.findByText('New families to visit')
    await settle(server)
    expect(screen.getByText('Aarohi Rao')).toBeTruthy()
    expect(screen.getByText('Follow-ups due')).toBeTruthy()
    // Due: an open family with a follow-up today or earlier. Not a later one, not a lost one.
    expect(screen.getAllByText('Ishaan Patel')).toHaveLength(2) // due, and in my visits today
    expect(screen.queryByText('Meher Khan')).toBeNull()
    expect(screen.queryByText('Rohan Das')).toBeNull()
    expect(screen.getByText('My visits today')).toBeTruthy()
    // My visits today: GET /visits?personId=me&date=today.
    expect(server.callsTo('GET', '/v1/admissions/visits')[0]!.query).toContain('date=2026-12-07')
  })

  it('My leads lists only /leads?mine=1, with search', async () => {
    const server = await signedInField({ leads: LEADS })
    await renderRouter('./app', { initialUrl: '/admissions' })
    await fireEvent.press(await screen.findByRole('tab', { name: /^My leads/ }))
    expect(await screen.findByText('Meher Khan')).toBeTruthy()
    const queries = server.callsTo('GET', '/v1/admissions/leads').map((c) => c.query)
    expect(queries.length).toBeGreaterThan(0)
    for (const q of queries) expect(q).toContain('mine=1')
    await fireEvent.changeText(screen.getByLabelText('Search families'), 'meher')
    await waitFor(() => expect(screen.queryByText('Ishaan Patel')).toBeNull())
    expect(screen.getByText('Meher Khan')).toBeTruthy()
    await fireEvent.changeText(screen.getByLabelText('Search families'), 'zzz')
    expect(await screen.findByText('No family matches "zzz".')).toBeTruthy()
  })

  it('a family opens to its details, with Call, WhatsApp, Record visit and the stage moves', async () => {
    const server = await signedInField({ leads: [lead()], visits: [visit()] })
    await renderRouter('./app', { initialUrl: '/admissions' })
    await settle(server)
    await fireEvent.press((await screen.findAllByRole('button', { name: /^Aarohi Rao, Class 1/ }))[0]!)
    expect(await screen.findByRole('button', { name: 'Call' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'WhatsApp' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Mark contacted' })).toBeTruthy()
    expect(await screen.findByText('With photo')).toBeTruthy()
  })

  it('a note shows its day as well as its time (m8)', async () => {
    const server = await signedInField({
      leads: [lead({ notes: [{ at: '2026-12-03T05:00:00.000Z', by: 'Divya Shetty', text: 'Call after 6' }] })],
    })
    await renderRouter('./app', { initialUrl: `/admissions/${LEAD_ID}` })
    await settle(server)
    expect(await screen.findByText('Divya Shetty · Thu, 3 Dec, 10:30 AM')).toBeTruthy()
  })

  it("someone else's family (read-only view) shows only the child, the class, its owner and Record visit", async () => {
    const server = await signedInField({ leads: [lead()] })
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
    await renderRouter('./app', { initialUrl: `/admissions/${LEAD_ID}` })
    expect(await screen.findByText('This family is with Ravi Kumar. Only your own visits show here.')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Record visit' })).toBeTruthy()
    for (const name of ['Call', 'WhatsApp', 'Mark contacted', 'Mark lost', 'Add note'])
      expect(screen.queryByRole('button', { name })).toBeNull()
    expect(screen.queryByText(/\+91/)).toBeNull()
    expect(await screen.findByText('With photo')).toBeTruthy()
  })
})
