// Marking a register on the phone (lane T1): prefill, tap and press-and-hold, submitting through the offline outbox,
// someone else's register winning (409 already_submitted), and corrections with a reason.
import AsyncStorage from '@react-native-async-storage/async-storage'
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react-native'
import MarkAttendanceScreen from '../app/(staff)/attendance/mark'
import { flushOutbox, OUTBOX_STORAGE_KEY, resetOutboxForTests, useOutboxState } from '../src/data/staff/outbox'
import { openRegister, renderStaff, signedInStaff, submittedRegister } from './helpers/staffFixtures'

jest.setTimeout(40_000)

const mockBack = jest.fn()
let mockParams: Record<string, string> = { sectionId: 'sec-10a', period: '2' }
jest.mock('expo-router', () => ({
  useRouter: () => ({ push: jest.fn(), back: mockBack }),
  useLocalSearchParams: () => mockParams,
}))

beforeEach(() => {
  mockBack.mockClear()
  mockParams = { sectionId: 'sec-10a', period: '2' }
})
afterEach(() => resetOutboxForTests())

const row = (name: string) => screen.findByRole('button', { name: new RegExp(`^Attendance for ${name}:`) })
const signedIn = () => waitFor(() => expect(useOutboxState.getState().identity).toMatchObject({ userId: 'u-priya' }))

describe('mark attendance', () => {
  it('prefill carries leave as LV', async () => {
    await signedInStaff()
    await renderStaff(<MarkAttendanceScreen />)
    const kiara = await row('Kiara K')
    expect(kiara.props.accessibilityLabel).toBe('Attendance for Kiara K: Approved leave')
    expect(within(kiara).getByText('LV')).toBeTruthy()
    expect(within(kiara).getByText('Approved leave · Approved leave: Family function')).toBeTruthy()
    expect((await row('Aarav K')).props.accessibilityLabel).toBe('Attendance for Aarav K: Present')
    expect(screen.getByText('10-A · Maths · Period 2')).toBeTruthy()
  })

  it('tap cycles P A L, long press HD LV', async () => {
    await signedInStaff()
    await renderStaff(<MarkAttendanceScreen />)
    const label = async () => (await row('Aarav K')).props.accessibilityLabel as string
    await fireEvent.press(await row('Aarav K'))
    expect(await label()).toBe('Attendance for Aarav K: Absent')
    await fireEvent.press(await row('Aarav K'))
    expect(await label()).toBe('Attendance for Aarav K: Late')
    await fireEvent.press(await row('Aarav K'))
    expect(await label()).toBe('Attendance for Aarav K: Present')

    // Press and hold: every status, for the two a tap doesn't reach.
    await fireEvent(await row('Aarav K'), 'longPress')
    await fireEvent.press(await screen.findByRole('radio', { name: 'Half day' }))
    expect(await label()).toBe('Attendance for Aarav K: Half day')
    await fireEvent(await row('Aarav K'), 'longPress')
    await fireEvent.press(await screen.findByRole('radio', { name: 'Approved leave' }))
    expect(await label()).toBe('Attendance for Aarav K: Approved leave')
    // A tap from leave goes back to present.
    await fireEvent.press(await row('Aarav K'))
    expect(await label()).toBe('Attendance for Aarav K: Present')

    // "Mark all present" keeps approved leave.
    await fireEvent.press(await row('Bhavya K'))
    await fireEvent.press(screen.getByRole('button', { name: 'Mark all present' }))
    expect((await row('Bhavya K')).props.accessibilityLabel).toBe('Attendance for Bhavya K: Present')
    expect((await row('Kiara K')).props.accessibilityLabel).toBe('Attendance for Kiara K: Approved leave')
  })

  it('submit offline queues register', async () => {
    let online = false
    const server = await signedInStaff()
    server.on('POST', '/v1/attendance/registers', () => {
      if (!online) throw new TypeError('Network request failed')
      return {
        status: 201,
        body: submittedRegister({ markedBy: { staffId: 'st-priya', employeeId: 'T1', name: 'Priya Sharma' } }),
      }
    })
    await renderStaff(<MarkAttendanceScreen />)
    await signedIn()
    await fireEvent.press(await row('Aarav K'))
    await fireEvent.press(screen.getByRole('button', { name: 'Submit attendance (3)' }))
    // The confirm lists the absentee.
    expect(await screen.findByText('Absent (1) · their parents will be notified')).toBeTruthy()
    expect(screen.getByText('Aarav K · Roll 1')).toBeTruthy()
    await act(async () => fireEvent.press(screen.getByRole('button', { name: 'Submit' })))

    expect(await screen.findByText('Saved on this phone, will send when online')).toBeTruthy()
    expect(mockBack).toHaveBeenCalled()
    const saved = JSON.parse((await AsyncStorage.getItem(OUTBOX_STORAGE_KEY)) ?? '[]') as {
      kind: string
      target: string
      idempotencyKey: string
      body: unknown
    }[]
    expect(saved).toHaveLength(1)
    expect(saved[0]).toMatchObject({
      kind: 'register',
      target: 'sec-10a:2026-12-07:2',
      body: {
        sectionId: 'sec-10a',
        date: '2026-12-07',
        period: 2,
        marks: [
          { studentId: 'stu-1', status: 'absent' },
          { studentId: 'stu-2', status: 'present' },
          { studentId: 'stu-3', status: 'leave' },
        ],
      },
    })

    // Back online: sent once more, with the same key, and then gone from the phone.
    online = true
    await act(async () => void (await flushOutbox()))
    const keys = server.callsTo('POST', '/v1/attendance/registers').map((c) => c.headers['idempotency-key'])
    expect(keys).toEqual([saved[0]!.idempotencyKey, saved[0]!.idempotencyKey])
    expect(await AsyncStorage.getItem(OUTBOX_STORAGE_KEY)).toBeNull()
    await act(async () => void (await flushOutbox()))
    expect(server.callsTo('POST', '/v1/attendance/registers')).toHaveLength(2)
  })

  it('already submitted shows marked by', async () => {
    let theirs = false
    const server = await signedInStaff({
      open: () => (theirs ? openRegister({ register: submittedRegister() }) : openRegister()),
    })
    server.on('POST', '/v1/attendance/registers', () => {
      theirs = true
      return {
        status: 409,
        body: {
          error: {
            code: 'conflict',
            message: 'This register was already submitted.',
            details: { reason: 'already_submitted', registerId: 'reg-1', markedBy: 'Ravi Kumar', markedAt: '09:20' },
          },
        },
      }
    })
    await renderStaff(<MarkAttendanceScreen />)
    await signedIn()
    await fireEvent.press(await screen.findByRole('button', { name: 'Submit attendance (3)' }))
    await act(async () => fireEvent.press(await screen.findByRole('button', { name: 'Submit' })))

    expect(await screen.findByText('Already submitted by Ravi Kumar at 9:20 AM')).toBeTruthy()
    // Theirs stands: the register reopens read-only with their name, and nothing waits to be resent.
    expect(await screen.findByText(/Submitted by Ravi Kumar at 9:20 AM/)).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Submit attendance (3)' })).toBeNull()
    expect(await AsyncStorage.getItem(OUTBOX_STORAGE_KEY)).toBeNull()
    await act(async () => void (await flushOutbox()))
    expect(server.callsTo('POST', '/v1/attendance/registers')).toHaveLength(1)
    expect(mockBack).not.toHaveBeenCalled()
  })

  it('correction requires reason', async () => {
    const server = await signedInStaff({ open: () => openRegister({ register: submittedRegister() }) })
    server.on('POST', '/v1/attendance/registers/reg-1/corrections', () => ({
      status: 200,
      body: submittedRegister({ corrections: 1 }),
    }))
    await renderStaff(<MarkAttendanceScreen />)
    await signedIn()
    expect(await screen.findByText('This register is submitted and read-only. Use Edit to correct it.')).toBeTruthy()
    // Read-only: a tap changes nothing.
    await fireEvent.press(await row('Aarav K'))
    expect((await row('Aarav K')).props.accessibilityLabel).toBe('Attendance for Aarav K: Present')

    await fireEvent.press(screen.getByRole('button', { name: 'Edit' }))
    const start = await screen.findByRole('button', { name: 'Start editing' })
    expect(start.props.accessibilityState.disabled).toBe(true)
    await fireEvent.press(start)
    expect(screen.queryByRole('button', { name: 'Save changes' })).toBeNull()

    await fireEvent.press(screen.getByRole('radio', { name: 'Marked wrongly' }))
    await fireEvent.press(screen.getByRole('button', { name: 'Start editing' }))
    await fireEvent.press(await row('Aarav K'))
    await act(async () => fireEvent.press(screen.getByRole('button', { name: 'Save changes' })))

    expect(await screen.findByText('Changes saved · 1 change')).toBeTruthy()
    const sent = server.callsTo('POST', '/v1/attendance/registers/reg-1/corrections')
    expect(sent).toHaveLength(1)
    expect(sent[0]!.body).toEqual({ reason: 'Marked wrongly', marks: [{ studentId: 'stu-1', status: 'absent' }] })
    expect(sent[0]!.headers['idempotency-key']).toBeTruthy()
  })

  it('two unmarked registers opened in turn get their own marks and their own keys', async () => {
    const nineB = openRegister({
      section: { id: 'sec-9b', className: '9', sectionName: 'B', label: '9-B' },
      period: 3,
      roster: [{ id: 'stu-9', admissionNo: 'A9', firstName: 'Dev', lastName: 'K', rollNo: 1 }],
      leave: [],
      morning: { id: 'reg-m', marks: [{ studentId: 'stu-9', status: 'absent' }] },
      prefill: [{ studentId: 'stu-9', status: 'absent', source: 'morning' }],
    })
    const server = await signedInStaff({ open: () => (mockParams.sectionId === 'sec-9b' ? nineB : openRegister()) })
    server.on('POST', '/v1/attendance/registers', () => {
      throw new TypeError('Network request failed')
    })
    // 10-A period 2 first, left without submitting (both registers' answers are then cached).
    const view = await renderStaff(<MarkAttendanceScreen />)
    await signedIn()
    await row('Aarav K')

    // The same screen, now for 9-B period 3 (a screen can stay mounted between registers): its own prefill.
    mockParams = { sectionId: 'sec-9b', period: '3' }
    await view.again(<MarkAttendanceScreen />)
    expect((await row('Dev K')).props.accessibilityLabel).toBe('Attendance for Dev K: Absent')
    await fireEvent.press(await screen.findByRole('button', { name: 'Submit attendance (1)' }))
    await act(async () => fireEvent.press(await screen.findByRole('button', { name: 'Submit' })))
    await screen.findByText('Saved on this phone, will send when online')

    // Back to 10-A, answered at once from the cache: 10-A's prefill (Kiara on leave), not 9-B's marks or key.
    mockParams = { sectionId: 'sec-10a', period: '2' }
    await view.again(<MarkAttendanceScreen />)
    expect((await row('Kiara K')).props.accessibilityLabel).toBe('Attendance for Kiara K: Approved leave')
    await fireEvent.press(await row('Aarav K'))
    await fireEvent.press(screen.getByRole('button', { name: 'Submit attendance (3)' }))
    await act(async () => fireEvent.press(await screen.findByRole('button', { name: 'Submit' })))
    await waitFor(async () =>
      expect(JSON.parse((await AsyncStorage.getItem(OUTBOX_STORAGE_KEY)) ?? '[]')).toHaveLength(2),
    )

    const saved = JSON.parse((await AsyncStorage.getItem(OUTBOX_STORAGE_KEY)) ?? '[]') as {
      target: string
      idempotencyKey: string
      label: string
    }[]
    expect(saved.map((i) => [i.target, i.label])).toEqual([
      ['sec-9b:2026-12-07:3', '9-B · Period 3'],
      ['sec-10a:2026-12-07:2', '10-A · Period 2'],
    ])
    expect(saved[0]!.idempotencyKey).not.toBe(saved[1]!.idempotencyKey)
  })
})
