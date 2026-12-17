// The warden's night roll call on the phone (app/(staff)/hostel/rollcall/[buildingId].tsx): marks taken offline wait
// on the phone as "Not sent yet" and go later in one PUT with the same Idempotency-Key and clientId; a refusal (409
// rollcall_closed) is shown on the boarder and never as saved; a mark the office had corrected shows the office's
// mark; a boarder on leave can't be marked; "Away with permission" needs a note.
import AsyncStorage from '@react-native-async-storage/async-storage'
import { act, fireEvent, screen, waitFor } from '@testing-library/react-native'
import RollcallScreen from '../app/(staff)/hostel/rollcall/[buildingId]'
import { flushOutbox, OUTBOX_STORAGE_KEY, resetOutboxForTests } from '../src/data/staff/outbox'
import { fail } from './helpers/fakeServer'
import {
  label,
  NOW,
  renderScreen,
  rollcall,
  row,
  signedIn,
  signedInWarden,
  submitAll,
  type SavedItem,
} from './helpers/hostelFixtures'

jest.setTimeout(40_000)

jest.mock('expo-router', () => ({
  useRouter: () => ({ push: jest.fn(), back: jest.fn() }),
  useLocalSearchParams: () => ({ buildingId: 'b1', night: '2026-12-07' }),
  useFocusEffect: () => undefined,
}))

afterEach(() => resetOutboxForTests())

describe('night roll call', () => {
  it('two marked absent offline show "Not sent yet", then go in one PUT with the same key', async () => {
    let online = false
    const server = await signedInWarden()
    server.on('PUT', '/v1/hostel/rollcalls/b1/2026-12-07', () => {
      if (!online) throw new TypeError('Network request failed')
      return { status: 200, body: { ...rollcall({ status: 'submitted' }), replayed: false, stale: [] } }
    })
    await renderScreen(<RollcallScreen />)
    await signedIn()
    // A tap: present; another: absent.
    await fireEvent.press(await row('Aarav K'))
    expect(await label('Aarav K')).toBe('Roll call for Aarav K: Present')
    await fireEvent.press(await row('Aarav K'))
    await fireEvent.press(await row('Dev K'))
    await fireEvent.press(await row('Dev K'))
    expect(await label('Dev K')).toBe('Roll call for Dev K: Absent')

    await fireEvent.press((await screen.findAllByRole('button', { name: 'Submit roll call' }))[0]!)
    expect(await screen.findByText('Absent (2) · their parents will be told')).toBeTruthy()
    const buttons = screen.getAllByRole('button', { name: 'Submit roll call' })
    await act(async () => fireEvent.press(buttons[buttons.length - 1]!))

    // Waiting on the phone: the banner and each boarder say so, and the marks still show.
    expect((await screen.findAllByText('Not sent yet')).length).toBeGreaterThanOrEqual(3)
    expect(await label('Aarav K')).toBe('Roll call for Aarav K: Absent')
    const saved = JSON.parse((await AsyncStorage.getItem(OUTBOX_STORAGE_KEY)) ?? '[]') as SavedItem[]
    expect(saved).toHaveLength(1)
    expect(saved[0]).toMatchObject({
      kind: 'rollcall',
      target: 'b1:2026-12-07',
      ttlMs: null,
      body: {
        marks: [
          { studentId: 'stu-1', mark: 'absent' },
          { studentId: 'stu-3', mark: 'absent' },
        ],
        submit: true,
      },
    })
    expect(saved[0]!.body.clientId).toMatch(/^[0-9a-f-]{36}$/)
    // Recorded on the server's clock as the phone knows it (within a minute of NOW), not the phone's own.
    expect(Math.abs(Date.parse(saved[0]!.body.recordedAt) - Date.parse(NOW))).toBeLessThan(60_000)

    // Back online: sent again with the same key and the same clientId, then gone from the phone.
    online = true
    await act(async () => void (await flushOutbox()))
    const puts = server.callsTo('PUT', '/v1/hostel/rollcalls/b1/2026-12-07')
    expect(puts.map((c) => c.headers['idempotency-key'])).toEqual([saved[0]!.idempotencyKey, saved[0]!.idempotencyKey])
    expect(puts.map((c) => (c.body as SavedItem['body']).clientId)).toEqual([
      saved[0]!.body.clientId,
      saved[0]!.body.clientId,
    ])
    expect(await AsyncStorage.getItem(OUTBOX_STORAGE_KEY)).toBeNull()
    await act(async () => void (await flushOutbox()))
    expect(server.callsTo('PUT', '/v1/hostel/rollcalls/b1/2026-12-07')).toHaveLength(2)
  })

  it('409 rollcall_closed: the boarder shows the reason and the server mark, never as saved', async () => {
    const server = await signedInWarden()
    server.on('PUT', '/v1/hostel/rollcalls/b1/2026-12-07', () => fail(409, 'rollcall_closed'))
    await renderScreen(<RollcallScreen />)
    await signedIn()
    await fireEvent.press(await row('Aarav K'))
    await submitAll()

    expect(await screen.findByText('Not saved: the roll call had closed')).toBeTruthy()
    expect(await screen.findByText(/Roll call not saved: .*It closed at 6 am\. Ask the admin\./)).toBeTruthy()
    expect(await label('Aarav K')).toBe('Roll call for Aarav K: Not marked')
    expect(screen.queryByText('Saved')).toBeNull()
    // Failed for good: nothing waits to be resent.
    expect(await AsyncStorage.getItem(OUTBOX_STORAGE_KEY)).toBeNull()
    await act(async () => void (await flushOutbox()))
    expect(server.callsTo('PUT', '/v1/hostel/rollcalls/b1/2026-12-07')).toHaveLength(1)
  })

  it("a mark the office had corrected shows the office's mark", async () => {
    let corrected = false
    const server = await signedInWarden(() =>
      corrected
        ? rollcall({ status: 'submitted', corrected: true }, { 'stu-1': 'away_permitted', 'stu-3': 'present' })
        : rollcall(),
    )
    server.on('PUT', '/v1/hostel/rollcalls/b1/2026-12-07', () => {
      corrected = true
      return { status: 200, body: { ...rollcall(), replayed: false, stale: ['stu-1'] } }
    })
    await renderScreen(<RollcallScreen />)
    await signedIn()
    await fireEvent.press(await row('Aarav K'))
    await fireEvent.press(await row('Dev K'))
    await submitAll()

    expect(await screen.findByText('Changed by the office: Away with permission')).toBeTruthy()
    expect(await label('Aarav K')).toBe('Roll call for Aarav K: Away with permission')
    expect(await screen.findByText('Saved')).toBeTruthy()
    expect(await screen.findByText("The office has corrected this night's roll call.")).toBeTruthy()
  })

  it("a boarder on leave shows On leave and can't be tapped", async () => {
    await signedInWarden()
    await renderScreen(<RollcallScreen />)
    await signedIn()
    const kiara = await row('Kiara K')
    expect(kiara.props.accessibilityLabel).toBe('Roll call for Kiara K: On leave')
    expect(kiara.props.accessibilityState.disabled).toBe(true)
    await fireEvent.press(kiara)
    expect(await label('Kiara K')).toBe('Roll call for Kiara K: On leave')
    // "Mark the rest present" skips them too.
    await fireEvent.press(screen.getAllByRole('button', { name: 'Mark the rest present' })[0]!)
    expect(await label('Aarav K')).toBe('Roll call for Aarav K: Present')
    expect(await label('Kiara K')).toBe('Roll call for Kiara K: On leave')
    expect(await label('Dev K')).toBe('Roll call for Dev K: Not marked')
    // The guardian is a tap away.
    expect(screen.getByRole('button', { name: 'Call the guardian, Suresh K' })).toBeTruthy()
  })

  it('Away with permission needs a note, and sends it', async () => {
    const server = await signedInWarden()
    server.on('PUT', '/v1/hostel/rollcalls/b1/2026-12-07', () => ({
      status: 200,
      body: { ...rollcall(), replayed: false, stale: [] },
    }))
    await renderScreen(<RollcallScreen />)
    await signedIn()
    await fireEvent(await row('Dev K'), 'longPress')
    await fireEvent.press(await screen.findByRole('button', { name: 'Mark away' }))
    expect(await screen.findByText('Write why the boarder is away.')).toBeTruthy()
    await fireEvent.changeText(screen.getByLabelText('Why is the boarder away?'), 'Home for a wedding')
    await fireEvent.press(screen.getByRole('button', { name: 'Mark away' }))
    expect(await label('Dev K')).toBe('Roll call for Dev K: Away with permission')
    expect(screen.getByText('Away: Home for a wedding')).toBeTruthy()
    await submitAll()
    await waitFor(() => expect(server.callsTo('PUT', '/v1/hostel/rollcalls/b1/2026-12-07')).toHaveLength(1))
    expect((server.calls.find((c) => c.method === 'PUT')!.body as SavedItem['body']).marks).toEqual([
      { studentId: 'stu-3', mark: 'away_permitted', note: 'Home for a wedding' },
    ])
  })
})
