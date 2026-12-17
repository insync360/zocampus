// The warden's marks are safe until sent (fix round 1): marks not yet submitted are kept on the phone across leaving
// the screen and the app restarting, leaving with some asks first, a fixable refusal (a boarder no longer on the list,
// a missing note) puts the other marks back to resend, and a replayed answer says "Sent" rather than "Saved".
import AsyncStorage from '@react-native-async-storage/async-storage'
import { act, fireEvent, screen, waitFor } from '@testing-library/react-native'
import RollcallScreen from '../app/(staff)/hostel/rollcall/[buildingId]'
import { flushOutbox, resetOutboxForTests } from '../src/data/staff/outbox'
import {
  restoreRefusedMarks,
  ROLLCALL_DRAFTS_KEY,
  rollcallDraftKey,
  useRollcallDrafts,
} from '../src/data/staff/rollcallDrafts'
import { usePrefs } from '../src/store/prefs'
import { fail } from './helpers/fakeServer'
import { label, NOW, renderScreen, rollcall, row, signedIn, signedInWarden, submitAll } from './helpers/hostelFixtures'

jest.setTimeout(40_000)

const mockBack = jest.fn()
jest.mock('expo-router', () => ({
  useRouter: () => ({ push: jest.fn(), back: mockBack }),
  useLocalSearchParams: () => ({ buildingId: 'b1', night: '2026-12-07' }),
  useFocusEffect: () => undefined,
}))

const KEY = 'aarambh|b1:2026-12-07'
const PUT = '/v1/hostel/rollcalls/b1/2026-12-07'
const draft = () => useRollcallDrafts.getState().drafts[KEY]

beforeEach(() => mockBack.mockClear())
afterEach(() => resetOutboxForTests())

describe('roll call drafts', () => {
  it('marks not yet submitted are kept on the phone, and leaving with them asks first', async () => {
    await signedInWarden()
    await renderScreen(<RollcallScreen />)
    await signedIn()
    await fireEvent.press(await row('Aarav K'))
    await fireEvent.press(await row('Dev K'))
    await fireEvent.press(await row('Dev K'))
    expect(draft()).toEqual({ 'stu-1': { mark: 'present' }, 'stu-3': { mark: 'absent' } })
    // Kept on the phone (AsyncStorage), not just in memory.
    await waitFor(async () => expect(await AsyncStorage.getItem(ROLLCALL_DRAFTS_KEY)).toContain('stu-3'))

    // Back with unsent marks asks; "Keep marking" stays, "Leave, keep my marks" goes and keeps them.
    await fireEvent.press(screen.getByRole('button', { name: 'Back to Hostel' }))
    expect(await screen.findByText('Leave without submitting?')).toBeTruthy()
    await fireEvent.press(screen.getByRole('button', { name: 'Keep marking' }))
    expect(mockBack).not.toHaveBeenCalled()
    await fireEvent.press(screen.getByRole('button', { name: 'Back to Hostel' }))
    await fireEvent.press(await screen.findByRole('button', { name: 'Leave, keep my marks' }))
    expect(mockBack).toHaveBeenCalledTimes(1)
    // What an app restart reads back: the marks from AsyncStorage (that evening, so the sweep of old drafts keeps them).
    const now = jest.spyOn(Date, 'now').mockReturnValue(Date.parse(NOW))
    await useRollcallDrafts.persist.rehydrate()
    now.mockRestore()
    expect(draft()).toEqual({ 'stu-1': { mark: 'present' }, 'stu-3': { mark: 'absent' } })
    expect(await label('Dev K')).toBe('Roll call for Dev K: Absent')
  })

  it('a successful Submit clears the draft; Discard clears it too', async () => {
    const server = await signedInWarden()
    server.on('PUT', PUT, () => ({ status: 200, body: { ...rollcall(), replayed: false, stale: [] } }))
    await renderScreen(<RollcallScreen />)
    await signedIn()
    await fireEvent.press(await row('Aarav K'))
    await submitAll()
    await waitFor(() => expect(draft()).toBeUndefined())

    await fireEvent.press(await row('Dev K'))
    expect(draft()).toEqual({ 'stu-3': { mark: 'present' } })
    await fireEvent.press(screen.getByRole('button', { name: 'Back to Hostel' }))
    await fireEvent.press(await screen.findByRole('button', { name: 'Discard my marks' }))
    expect(draft()).toBeUndefined()
    expect(mockBack).toHaveBeenCalledTimes(1)
  })

  it('a 400 naming a boarder no longer listed keeps the other marks to resend', async () => {
    const server = await signedInWarden()
    server.on('PUT', PUT, () => ({
      status: 400,
      body: { error: { code: 'bad_request', message: 'Not on the list', details: { studentIds: ['stu-3'] } } },
    }))
    await renderScreen(<RollcallScreen />)
    await signedIn()
    await fireEvent.press(await row('Aarav K'))
    await fireEvent.press(await row('Dev K'))
    await fireEvent.press(await row('Dev K'))
    await submitAll()

    expect(await screen.findByText(/No longer on this list: Dev K\./)).toBeTruthy()
    // Aarav's mark is back to resend; Dev's is dropped and says why.
    expect(draft()).toEqual({ 'stu-1': { mark: 'present' } })
    expect(await label('Aarav K')).toBe('Roll call for Aarav K: Present')
    expect(await screen.findByText('Not sent: check it and submit again')).toBeTruthy()
    expect(await label('Dev K')).toBe('Roll call for Dev K: Not marked')
    expect(await screen.findByText('Not sent: no longer on this list')).toBeTruthy()

    // Fixed on the server's side: Submit again sends Aarav's mark.
    server.on('PUT', PUT, () => ({ status: 200, body: { ...rollcall(), replayed: false, stale: [] } }))
    await submitAll()
    await waitFor(() => expect(server.callsTo('PUT', PUT)).toHaveLength(2))
    expect((server.callsTo('PUT', PUT)[1]!.body as { marks: unknown[] }).marks).toEqual([
      { studentId: 'stu-1', mark: 'present' },
    ])
    await waitFor(() => expect(draft()).toBeUndefined())
  })

  it('a background 422 note_required puts the marks back to send again', async () => {
    let answer: 'offline' | 'note' = 'offline'
    const server = await signedInWarden()
    server.on('PUT', PUT, () => {
      if (answer === 'offline') throw new TypeError('Network request failed')
      return fail(422, 'note_required')
    })
    await renderScreen(<RollcallScreen />)
    await signedIn()
    await fireEvent.press(await row('Aarav K'))
    await submitAll()
    expect((await screen.findAllByText('Not sent yet')).length).toBeGreaterThan(0)
    expect(draft()).toBeUndefined()

    answer = 'note'
    await act(async () => void (await flushOutbox()))
    // Nothing waits any more, and nothing was lost: Aarav's mark is back in the draft to send again.
    await waitFor(() => expect(draft()).toEqual({ 'stu-1': { mark: 'present' } }))
    expect(await label('Aarav K')).toBe('Roll call for Aarav K: Present')
    expect(await screen.findByText('Not sent: check it and submit again')).toBeTruthy()
    expect(server.callsTo('PUT', PUT)).toHaveLength(2)
  })

  it('closed for good: the draft is not refilled', async () => {
    const server = await signedInWarden()
    server.on('PUT', PUT, () => fail(409, 'rollcall_closed'))
    await renderScreen(<RollcallScreen />)
    await signedIn()
    await fireEvent.press(await row('Aarav K'))
    await submitAll()
    expect(await screen.findByText('Not saved: the roll call had closed')).toBeTruthy()
    expect(draft()).toBeUndefined()
  })

  it('a replayed answer says Sent, not Saved', async () => {
    const server = await signedInWarden()
    server.on('PUT', PUT, () => ({ status: 200, body: { ...rollcall(), replayed: true, stale: [] } }))
    await renderScreen(<RollcallScreen />)
    await signedIn()
    await fireEvent.press(await row('Aarav K'))
    await submitAll()
    expect(await screen.findByText('Sent')).toBeTruthy()
    expect(screen.queryByText('Saved')).toBeNull()
  })

  it('the draft store merges a refused write under later edits and drops the named boarders', () => {
    useRollcallDrafts.getState().clearAll()
    const key = rollcallDraftKey('b1:2026-12-07', 'aarambh')
    expect(key).toBe(KEY)
    useRollcallDrafts.getState().set(key, { 'stu-1': { mark: 'absent' } })
    restoreRefusedMarks(
      key,
      [
        { studentId: 'stu-1', mark: 'present' },
        { studentId: 'stu-2', mark: 'away_permitted', note: 'wedding' },
        { studentId: 'stu-3', mark: 'absent' },
      ],
      ['stu-3'],
    )
    expect(useRollcallDrafts.getState().drafts[key]).toEqual({
      'stu-1': { mark: 'absent' },
      'stu-2': { mark: 'away_permitted', note: 'wedding' },
    })
    useRollcallDrafts.getState().set(key, {})
    expect(useRollcallDrafts.getState().drafts[key]).toBeUndefined()

    // Signing out drops every draft (they are the person's who took them).
    usePrefs.setState({ role: 'warden' })
    useRollcallDrafts.getState().set(key, { 'stu-1': { mark: 'present' } })
    usePrefs.setState({ role: null })
    expect(useRollcallDrafts.getState().drafts).toEqual({})
  })
})
