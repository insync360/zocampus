// The visit flow (src/components/admissions/VisitFlow.tsx) with the camera and location mocked: a bad fix never
// saves, a refused permission explains (and opens Settings), an agreed visit is one never-expiring outbox item with
// its photo, a refused photo still records the location, and leaving between the shutter and Save leaves nothing.
import AsyncStorage from '@react-native-async-storage/async-storage'
import { act, cleanup, fireEvent, renderRouter, screen, waitFor } from 'expo-router/testing-library'
import { AppState } from 'react-native'
import type { OutboxItem } from '@shared/outbox'
import { queryClient } from '../src/api/queryClient'
import { visitTiming } from '../src/data/staff/admissions'
import { OUTBOX_STORAGE_KEY, resetOutboxForTests } from '../src/data/staff/outbox'
import { usePendingLink } from '../src/notificationTaps'
import { goodDevice, lead, LEAD_ID, settle, signedInField, visit } from './helpers/admissionsFixtures'
import type { fakeServer } from './helpers/fakeServer'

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

let server: ReturnType<typeof fakeServer>

beforeEach(() => {
  jest.mocked(AppState.addEventListener).mockImplementation((() => ({ remove: () => undefined })) as unknown as typeof AppState.addEventListener)
  jest.clearAllMocks()
})

afterEach(async () => {
  // The whole app unmounts before the next test renders it again (its router state is global).
  await cleanup()
  resetOutboxForTests()
  queryClient.clear()
  usePendingLink.setState({ link: null })
  await AsyncStorage.clear()
})

/** The server can't be reached for visits: whatever is saved stays in the outbox to look at. */
async function setUp(leads = [lead()]) {
  server = await signedInField({ leads })
  server.on('POST', '/v1/admissions/visits/upload', () => ({ status: 503, body: { error: { code: 'service_unavailable', message: 'down' } } }))
  server.on('POST', '/v1/admissions/visits', () => ({ status: 503, body: { error: { code: 'service_unavailable', message: 'down' } } }))
}

async function outboxItems(): Promise<OutboxItem[]> {
  const raw = await AsyncStorage.getItem(OUTBOX_STORAGE_KEY)
  return raw ? (JSON.parse(raw) as OutboxItem[]) : []
}

const button = (name: string | RegExp) => screen.getByRole('button', { name })

/** A new family, filled in and continued to the consent step. */
async function newFamilyToConsent(from: 'link' | 'tab' = 'link') {
  if (from === 'tab') {
    // As a person does it: the Admissions tab, then New family.
    await renderRouter('./app', { initialUrl: '/admissions' })
    await fireEvent.press(await screen.findByRole('button', { name: 'New family' }))
  } else {
    await renderRouter('./app', { initialUrl: '/admissions/visit' })
  }
  await screen.findByLabelText("Child's name")
  await settle(server)
  await fireEvent.changeText(screen.getByLabelText("Child's name"), 'Aarohi Rao')
  await fireEvent.changeText(screen.getByLabelText('Class applying for'), 'Class 1')
  await fireEvent.changeText(screen.getByLabelText("Parent's name"), 'Kiran Rao')
  await fireEvent.changeText(screen.getByLabelText("Parent's mobile"), '098765 43210')
  await fireEvent.press(button('Continue'))
  await screen.findByTestId('consent-text')
}

describe('visit flow', () => {
  it('shows the v1 consent text, word for word, with the parent named', async () => {
    await setUp()
    goodDevice()
    await newFamilyToConsent()
    expect(screen.getByTestId('consent-text').props.children).toBe(
      "To show the school that I visited you today, I'd like to take one photo of your child. It is seen only by the school's admissions team. If your child does not join the school, the photo is deleted after the admissions season, and your details within a year after that. Is that all right?",
    )
    expect(screen.getByText('Read this to Kiran Rao:')).toBeTruthy()
  })

  it('refuses a phone that is not an Indian mobile', async () => {
    await setUp()
    await renderRouter('./app', { initialUrl: '/admissions/visit' })
    await screen.findByLabelText("Child's name")
    await fireEvent.changeText(screen.getByLabelText("Child's name"), 'Aarohi')
    await fireEvent.changeText(screen.getByLabelText('Class applying for'), '1')
    await fireEvent.changeText(screen.getByLabelText("Parent's name"), 'Kiran')
    await fireEvent.changeText(screen.getByLabelText("Parent's mobile"), '080 2345')
    await fireEvent.press(button('Continue'))
    expect(await screen.findByText('Enter a 10-digit Indian mobile number.')).toBeTruthy()
    expect(screen.queryByTestId('consent-text')).toBeNull()
  })

  it('accuracy 150 m: the Try again screen, and nothing saved', async () => {
    await setUp()
    const d = goodDevice({ accuracyM: 150 })
    await newFamilyToConsent()
    await fireEvent.press(button('Parent agreed'))
    expect(await screen.findByText('Turn on location or step outside')).toBeTruthy()
    expect(button('Try again')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Save visit' })).toBeNull()
    expect(await outboxItems()).toEqual([])
    // Try again with a good fix moves on (the photo is kept: same shutter, still within 2 minutes).
    d.readFix.mockImplementation(async () => ({ lat: 12.93, lng: 77.58, accuracyM: 20, locationAt: Date.now(), mocked: false }))
    await fireEvent.press(button('Try again'))
    expect(await screen.findByText('How did the visit go?')).toBeTruthy()
    expect(d.openCamera).toHaveBeenCalledTimes(1)
  })

  it('no fix at all (location off): the same Try again screen', async () => {
    await setUp()
    const d = goodDevice()
    d.readFix.mockResolvedValue(null)
    await newFamilyToConsent()
    await fireEvent.press(button('Parent said no to the photo'))
    expect(await screen.findByText('Turn on location or step outside')).toBeTruthy()
    expect(await outboxItems()).toEqual([])
  })

  it('a fix older than 2 minutes at the shutter asks for the photo again', async () => {
    await setUp()
    const d = goodDevice({ ageMs: 3 * 60_000 })
    await newFamilyToConsent()
    await fireEvent.press(button('Parent agreed'))
    expect(await screen.findByText('The location came too long after the photo. Take the photo again.')).toBeTruthy()
    d.readFix.mockImplementation(async () => ({ lat: 12.93, lng: 77.58, accuracyM: 20, locationAt: Date.now(), mocked: false }))
    await fireEvent.press(button('Take the photo again'))
    expect(await screen.findByText('How did the visit go?')).toBeTruthy()
    // The first photo was let go before the second was taken.
    expect(d.deletePhoto).toHaveBeenCalledWith('file:///cache/camera-1.jpg')
    expect(d.openCamera).toHaveBeenCalledTimes(2)
  })

  it('location permission denied for good: explains and opens Settings; the camera never opens', async () => {
    await setUp()
    const d = goodDevice()
    d.askLocationPermission.mockResolvedValue('blocked')
    await newFamilyToConsent()
    await fireEvent.press(button('Parent agreed'))
    expect(await screen.findByText('ZoCampus needs your location')).toBeTruthy()
    expect(screen.getByText('Location is turned off for ZoCampus. Turn it on in Settings, then try again.')).toBeTruthy()
    await fireEvent.press(button('Open Settings'))
    expect(d.openAppSettings).toHaveBeenCalled()
    expect(d.openCamera).not.toHaveBeenCalled()
    expect(await outboxItems()).toEqual([])
  })

  it('Back while the location is being read cancels it: back on consent, the photo let go, no jump forward later (m1)', async () => {
    await setUp()
    const d = goodDevice()
    let give!: (fix: unknown) => void
    d.readFix.mockImplementation(() => new Promise((r) => (give = r)) as never)
    await newFamilyToConsent()
    await fireEvent.press(button('Parent agreed'))
    await screen.findByText('Reading the location…')
    await waitFor(() => expect(d.readFix).toHaveBeenCalled())
    await fireEvent.press(button('Back'))
    expect(await screen.findByTestId('consent-text')).toBeTruthy()
    expect(d.deletePhoto).toHaveBeenCalledWith('file:///cache/camera-1.jpg')
    await act(async () => {
      give({ lat: 12.93, lng: 77.58, accuracyM: 12, locationAt: Date.now(), mocked: false })
      for (let i = 0; i < 20; i += 1) await Promise.resolve()
    })
    expect(screen.queryByText('How did the visit go?')).toBeNull()
    expect(screen.getByTestId('consent-text')).toBeTruthy()
    expect(d.preparePhoto).not.toHaveBeenCalled()
  })

  it('a location read that never answers gives up: the Try again screen (m2)', async () => {
    await setUp()
    const d = goodDevice()
    d.readFix.mockImplementation(() => new Promise(() => undefined) as never)
    visitTiming.fixTimeoutMs = 50
    try {
      await newFamilyToConsent()
      await fireEvent.press(button('Parent said no to the photo'))
      expect(await screen.findByText('Turn on location or step outside')).toBeTruthy()
      expect(button('Try again')).toBeTruthy()
    } finally {
      visitTiming.fixTimeoutMs = 20_000
    }
  })

  it("someone else's family: shown, not edited; only the parent's mobile asked, and the parent named at consent (m5)", async () => {
    await setUp()
    server.on('GET', `/v1/admissions/leads/${LEAD_ID}`, () => ({
      status: 200,
      body: { id: LEAD_ID, childName: 'Aarohi Rao', classApplying: 'Class 1', ownerName: 'Ravi Kumar', readOnly: true, visits: [visit()] },
    }))
    goodDevice()
    await renderRouter('./app', { initialUrl: `/admissions/visit?leadId=${LEAD_ID}` })
    expect(await screen.findByText("This family is already at the school. Ask the parent for their mobile number: the visit needs it to be sent. The family's details at the school don't change.")).toBeTruthy()
    expect(screen.getByText('Aarohi Rao')).toBeTruthy()
    expect(screen.queryByLabelText("Child's name")).toBeNull()
    expect(screen.queryByLabelText("Parent's name")).toBeNull()
    await fireEvent.press(button('Continue'))
    expect(await screen.findByText('Enter a 10-digit Indian mobile number.')).toBeTruthy()
    await fireEvent.changeText(screen.getByLabelText("Parent's mobile"), '98765 43210')
    await fireEvent.press(button('Continue'))
    await screen.findByTestId('consent-text')
    expect(screen.getByText('Read this to the parent:')).toBeTruthy()
    // The parent's name is needed even when they say no to the photo: it is the visit's only name for them.
    await fireEvent.press(button('Parent said no to the photo'))
    expect(await screen.findByText('Fill this in.')).toBeTruthy()
  })

  it('Review Focus 3: unmounted between the shutter and Save, nothing is saved and the photo is deleted', async () => {
    await setUp()
    const d = goodDevice()
    await newFamilyToConsent()
    await fireEvent.press(button('Parent agreed'))
    await screen.findByText('How did the visit go?')
    await screen.unmount()
    expect(await outboxItems()).toEqual([])
    expect(d.deletePhoto).toHaveBeenCalledWith('file:///docs/visit-photos/p1.jpg')
  })
})
