// A roll-call draft is dropped only once its night is confirmed closed (fix round 2): never while the app is still
// loading who this is and the server's time (canEdit is false then too), and old drafts are swept when the store is
// read back.
import AsyncStorage from '@react-native-async-storage/async-storage'
import { act, screen, waitFor } from '@testing-library/react-native'
import { nightOf } from '@shared/hostel-rollcall'
import RollcallScreen from '../app/(staff)/hostel/rollcall/[buildingId]'
import { resetOutboxForTests } from '../src/data/staff/outbox'
import { ROLLCALL_DRAFTS_KEY, useRollcallDrafts } from '../src/data/staff/rollcallDrafts'
import { label, renderScreen, rollcall, signedInWarden } from './helpers/hostelFixtures'

jest.setTimeout(40_000)

jest.mock('expo-router', () => ({
  useRouter: () => ({ push: jest.fn(), back: jest.fn() }),
  useLocalSearchParams: () => ({ buildingId: 'b1', night: '2026-12-07' }),
  useFocusEffect: () => undefined,
}))

const KEY = 'aarambh|b1:2026-12-07'
const draft = () => useRollcallDrafts.getState().drafts[KEY]
/** 6:30 AM IST on 8 December: the night of the 7th has closed. */
const NEXT_MORNING = '2026-12-08T01:00:00.000Z'

function gate() {
  let open!: () => void
  const promise = new Promise<void>((resolve) => (open = resolve))
  return { promise, open }
}

const seed = () => useRollcallDrafts.getState().set(KEY, { 'stu-1': { mark: 'present' } })

afterEach(() => resetOutboxForTests())

describe('roll call drafts while loading', () => {
  it('survive while /v1/me is loading (shown read-only), and stay once it says the night is open', async () => {
    const me = gate()
    await signedInWarden(undefined, { gate: me.promise })
    seed()
    await renderScreen(<RollcallScreen />)
    // The list is on screen, /v1/me is not: canEdit is false, but the draft is kept and shown.
    expect(await label('Aarav K')).toBe('Roll call for Aarav K: Present')
    await act(async () => new Promise((r) => setTimeout(r, 300)))
    expect(draft()).toEqual({ 'stu-1': { mark: 'present' } })

    await act(async () => me.open())
    await waitFor(() => expect(screen.getByRole('button', { name: /^Roll call for Aarav K/ })).toBeEnabled())
    expect(draft()).toEqual({ 'stu-1': { mark: 'present' } })
  })

  it('is cleared only after /v1/me confirms the night has closed', async () => {
    const me = gate()
    // The list read is from before 06:00 (still open by its own word); the server's clock says 06:30.
    await signedInWarden(undefined, { gate: me.promise, now: NEXT_MORNING })
    seed()
    await renderScreen(<RollcallScreen />)
    expect(await label('Aarav K')).toBe('Roll call for Aarav K: Present')
    await act(async () => new Promise((r) => setTimeout(r, 300)))
    expect(draft()).toBeDefined()

    await act(async () => me.open())
    await waitFor(() => expect(draft()).toBeUndefined())
    expect(await label('Aarav K')).toBe('Roll call for Aarav K: Not marked')
  })

  it("is cleared when the server's read says the night has closed", async () => {
    const me = gate()
    await signedInWarden(() => rollcall({ wardenCanEdit: false }), { gate: me.promise })
    seed()
    await renderScreen(<RollcallScreen />)
    await waitFor(() => expect(draft()).toBeUndefined())
    me.open()
  })
})

describe('sweeping old drafts', () => {
  it('drops drafts for nights before yesterday', () => {
    const store = useRollcallDrafts.getState()
    store.clearAll()
    for (const night of ['2026-12-05', '2026-12-06', '2026-12-07']) {
      store.set(`aarambh|b1:${night}`, { 'stu-1': { mark: 'present' } })
    }
    // 9:30 PM IST on 7 December: yesterday's night is the 6th.
    useRollcallDrafts.getState().sweep(Date.parse('2026-12-07T16:00:00.000Z'))
    expect(Object.keys(useRollcallDrafts.getState().drafts).sort()).toEqual([
      'aarambh|b1:2026-12-06',
      'aarambh|b1:2026-12-07',
    ])
  })

  it('runs when the app reads the drafts back', async () => {
    const tonight = nightOf(new Date())
    const old = 'aarambh|b1:2026-01-01'
    const fresh = `aarambh|b1:${tonight}`
    const marks = { 'stu-1': { mark: 'present' } }
    await AsyncStorage.setItem(
      ROLLCALL_DRAFTS_KEY,
      JSON.stringify({ state: { drafts: { [old]: marks, [fresh]: marks } }, version: 1 }),
    )
    await useRollcallDrafts.persist.rehydrate()
    expect(Object.keys(useRollcallDrafts.getState().drafts)).toEqual([fresh])
  })
})
