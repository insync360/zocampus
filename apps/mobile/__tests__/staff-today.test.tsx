// Staff Today (lane T1): check-in through the offline outbox, the teacher's periods and "Take attendance", and the
// non-teaching staff's Today.
import { act, fireEvent, screen, waitFor } from '@testing-library/react-native'
import AsyncStorage from '@react-native-async-storage/async-storage'
import StaffToday from '../app/(staff)/index'
import { OUTBOX_STORAGE_KEY, resetOutboxForTests, useOutboxState } from '../src/data/staff/outbox'
import { notice, renderStaff, signedInStaff, TODAY } from './helpers/staffFixtures'

jest.setTimeout(40_000)

const mockPush = jest.fn()
const mockSetParams = jest.fn()
let mockParams: Record<string, string> = {}
jest.mock('expo-router', () => ({
  useRouter: () => ({ push: mockPush, back: jest.fn(), setParams: mockSetParams }),
  useLocalSearchParams: () => mockParams,
  useFocusEffect: () => undefined,
}))

beforeEach(() => {
  mockPush.mockClear()
  mockSetParams.mockClear()
  mockParams = {}
})
afterEach(() => resetOutboxForTests())

describe('staff Today', () => {
  it('check in offline queues and shows checked in pending', async () => {
    const server = await signedInStaff()
    server.on('POST', '/v1/attendance/staff-days/me/check-in', () => {
      throw new TypeError('Network request failed')
    })
    await renderStaff(<StaffToday />)
    const button = await screen.findByRole('button', { name: 'Check in' })
    await waitFor(() =>
      expect(useOutboxState.getState().identity).toMatchObject({ userId: 'u-priya', schoolId: 'aarambh' }),
    )
    await act(async () => fireEvent.press(button))

    // Saved on the phone and shown as checked in, waiting to send. No time or status yet: the server stamps the time
    // when the check-in reaches it (never the phone's clock).
    expect(await screen.findByText('Checked in · waiting to send')).toBeTruthy()
    expect(screen.getByText('The time is recorded when it reaches school.')).toBeTruthy()
    expect(screen.queryByText('Late')).toBeNull()
    expect(screen.queryByText('Present')).toBeNull()
    const saved = JSON.parse((await AsyncStorage.getItem(OUTBOX_STORAGE_KEY)) ?? '[]') as {
      kind: string
      target: string
      idempotencyKey: string
    }[]
    expect(saved).toEqual([expect.objectContaining({ kind: 'checkIn', target: TODAY })])
    // It was tried once, with the key it is saved under.
    const tries = server.callsTo('POST', '/v1/attendance/staff-days/me/check-in')
    expect(tries.map((c) => c.headers['idempotency-key'])).toEqual([saved[0]!.idempotencyKey])
    expect(screen.queryByRole('button', { name: 'Check in' })).toBeNull()
  })

  it("teacher Today lists today's periods and opens the one register due", async () => {
    await signedInStaff()
    await renderStaff(<StaffToday />)
    expect(await screen.findByText('10-A · Maths')).toBeTruthy()
    // 10:11: the morning register and period 2 have both started and neither is marked.
    expect(await screen.findByText('2 registers to mark now')).toBeTruthy()
    expect(screen.getByText('Unit Test 2')).toBeTruthy()
    await fireEvent.press(screen.getByRole('button', { name: /^10-A · Period 2 · Maths/ }))
    expect(mockPush).toHaveBeenCalledWith({
      pathname: '/(staff)/attendance/mark',
      params: { sectionId: 'sec-10a', period: '2' },
    })
  })

  it('non-teaching today has no periods', async () => {
    const server = await signedInStaff({
      role: 'staff',
      staffDays: [
        {
          staffId: 'st-priya',
          employeeId: 'T1',
          date: '2026-12-01',
          status: 'present',
          checkIn: '08:20',
          checkOut: '16:00',
          source: 'app',
          reason: null,
          recordedByName: null,
          recordedAtTime: '16:00',
        },
        {
          staffId: 'st-priya',
          employeeId: 'T1',
          date: '2026-12-02',
          status: 'late',
          checkIn: '08:50',
          checkOut: '16:00',
          source: 'app',
          reason: null,
          recordedByName: null,
          recordedAtTime: '16:00',
        },
      ],
    })
    await renderStaff(<StaffToday />, 'staff')
    expect(await screen.findByText('Good morning, Mary')).toBeTruthy()
    expect(await screen.findByText('My attendance this month')).toBeTruthy()
    expect(await screen.findByLabelText('Present: 1')).toBeTruthy()
    expect(screen.getByLabelText('Late: 1')).toBeTruthy()
    expect(await screen.findByLabelText('Casual leave: 8')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Check in' })).toBeTruthy()
    expect(screen.queryByText("Today's periods")).toBeNull()
    expect(screen.queryByText('Take attendance')).toBeNull()
    // No timetable or register is asked for.
    expect(server.callsTo('GET', '/v1/timetable/me')).toHaveLength(0)
    expect(server.callsTo('GET', '/v1/attendance/registers')).toHaveLength(0)
  })

  it('a circular link opens its notice in a sheet, marks it read and clears the link', async () => {
    const server = await signedInStaff({
      notices: [
        notice(),
        notice({ id: 'c-2', title: 'Sports day duties', unread: false, sentAt: '2026-12-05T05:00:00.000Z' }),
      ],
    })
    server.on('POST', '/v1/circulars/c-1/read', () => ({
      status: 200,
      body: { id: 'c-1', readAt: '2026-12-07T04:41:00.000Z' },
    }))
    mockParams = { circular: 'c-1' }
    await renderStaff(<StaffToday />)
    expect(await screen.findByText('All staff meet in the hall at 3:45 PM.')).toBeTruthy()
    await waitFor(() => expect(server.callsTo('POST', '/v1/circulars/c-1/read')).toHaveLength(1))
    expect(mockSetParams).toHaveBeenCalledWith({ circular: undefined })
    // The Notices card lists the latest ones.
    expect(screen.getAllByText('Notices for staff').length).toBeGreaterThan(0)
    expect(screen.getByText('Sports day duties')).toBeTruthy()
  })

  it('an unknown circular id opens nothing', async () => {
    const server = await signedInStaff({ notices: [notice()] })
    mockParams = { circular: 'not-mine' }
    await renderStaff(<StaffToday />)
    await waitFor(() => expect(mockSetParams).toHaveBeenCalledWith({ circular: undefined }))
    expect(await screen.findByText('Staff meeting on Friday')).toBeTruthy()
    expect(screen.queryByText('All staff meet in the hall at 3:45 PM.')).toBeNull()
    expect(server.calls.filter((c) => c.method === 'POST')).toHaveLength(0)
  })
})
