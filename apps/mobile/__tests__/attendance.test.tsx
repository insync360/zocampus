import { fireEvent, screen, waitFor, within } from '@testing-library/react-native'
import ParentAttendance from '../app/(parent)/attendance/index'
import { isIsoDate, monthCells, monthsOfYear, shiftMonth } from '../src/data/attendance'
import { usePrefs } from '../src/store/prefs'
import { colors, modules } from '../src/theme'
import { fail, fakeServer } from './helpers/fakeServer'
import { day, leaveRequest, serveParent, TODAY } from './helpers/laneAFixtures'
import { expectNoTruncation, newClient, pickDate, renderScreen, signedInParent } from './helpers/laneAScreen'

jest.setTimeout(40_000)

let server: ReturnType<typeof fakeServer>

const DAYS = {
  c1: [
    day('2026-12-01', 'present'),
    day('2026-12-02', 'absent'),
    day('2026-12-03', 'absent'),
    day('2026-12-04', 'late'),
  ],
}

let client = newClient()

beforeEach(async () => {
  client = newClient()
  server = await signedInParent()
})

async function openAttendance() {
  await renderScreen(<ParentAttendance />, client)
  return screen.findByTestId('day-2026-12-02')
}

const openSheet = async () => {
  await fireEvent.press(screen.getAllByRole('button', { name: 'Apply leave' })[0]!)
  return screen.findByRole('button', { name: /^First day:/ })
}

describe('pure calendar rules', () => {
  it('the grid starts on Monday', () => {
    // 1 December 2026 is a Tuesday: one blank cell before it.
    const cells = monthCells('2026-12')
    expect(cells[0]).toBeNull()
    expect(cells[1]).toBe('2026-12-01')
    expect(cells.filter(Boolean)).toHaveLength(31)
    // 1 June 2026 is a Monday: no blank.
    expect(monthCells('2026-06')[0]).toBe('2026-06-01')
  })

  it('the month picker covers April to the current month', () => {
    expect(monthsOfYear('2026-12-05')).toEqual([
      '2026-04',
      '2026-05',
      '2026-06',
      '2026-07',
      '2026-08',
      '2026-09',
      '2026-10',
      '2026-11',
      '2026-12',
    ])
    expect(monthsOfYear('2027-02-10')[0]).toBe('2026-04')
    expect(shiftMonth('2026-12', 1)).toBe('2027-01')
  })
})

describe('attendance tab', () => {
  it('month grid starts Monday and marks absent days red', async () => {
    serveParent(server, { days: DAYS })
    const absent = await openAttendance()
    const names = screen.getAllByText(/^(Mon|Tue|Wed|Thu|Fri|Sat|Sun)$/).map((n) => n.props.children)
    expect(names).toEqual(['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'])
    expect(within(absent).getByText('2')).toBeTruthy()
    expect(screen.getByTestId('day-dot-2026-12-02')).toHaveStyle({ backgroundColor: colors.bad })
    expect(screen.getByTestId('day-dot-2026-12-01')).toHaveStyle({ backgroundColor: colors.good })
    expect(screen.getByTestId('day-dot-2026-12-04')).toHaveStyle({ backgroundColor: colors.warn })
    // The summary: 4 registers, 2 present or late of 4 = 50%.
    expect(await screen.findByText('50%')).toBeTruthy()
    expect(screen.getByText('Below 75%')).toBeTruthy()
  })

  it('approved leave shows as leave, not absent', async () => {
    serveParent(server, { days: DAYS, leave: [leaveRequest({ status: 'approved' })] })
    await openAttendance()
    expect(screen.getByTestId('day-dot-2026-12-03')).toHaveStyle({ backgroundColor: modules.students.color })
    expect(screen.getByTestId('day-2026-12-03').props.accessibilityLabel).toMatch(/Approved leave/)
    expect(screen.getByTestId('day-2026-12-02').props.accessibilityLabel).toMatch(/Absent/)
    // A waiting request does not change the day.
    await fireEvent.press(screen.getByTestId('day-2026-12-03'))
    expect(await screen.findByText('Approved leave: Sick')).toBeTruthy()
  })

  it('a tapped absence with no reason offers to add one', async () => {
    serveParent(server, { days: DAYS })
    await openAttendance()
    await fireEvent.press(screen.getByTestId('day-2026-12-02'))
    expect(await screen.findByText('No reason recorded.')).toBeTruthy()
    await fireEvent.press(screen.getByRole('button', { name: 'Add a reason' }))
    expect(await screen.findByRole('button', { name: /^First day: Wed, 2 Dec/ })).toBeTruthy()
  })

  it('picking dates fills first and last day, shown in the app language', async () => {
    serveParent(server, { days: DAYS })
    await openAttendance()
    await openSheet()
    await pickDate('First day', '2026-12-07')
    await pickDate('Last day', '2026-12-09')
    expect(screen.getByRole('button', { name: /^First day: Mon, 7 Dec/ })).toBeTruthy()
    expect(screen.getByRole('button', { name: /^Last day: Wed, 9 Dec/ })).toBeTruthy()
    expect(screen.getByText(/3 school days/)).toBeTruthy()
  })

  it('the picker stops at 60 days back and 90 days ahead, and a date outside is not taken', async () => {
    serveParent(server, { days: DAYS })
    await openAttendance()
    await openSheet()
    await fireEvent.press(screen.getByRole('button', { name: /^First day:/ }))
    const picker = await screen.findByTestId('picker-First day')
    // 5 Dec 2026 - 60 days = 6 Oct 2026; + 90 days = 5 Mar 2027.
    expect(picker.props.minimumDate.getTime()).toBe(new Date(2026, 9, 6, 12).getTime())
    expect(picker.props.maximumDate.getTime()).toBe(new Date(2027, 2, 5, 12).getTime())
    await fireEvent(picker, 'onChange', { type: 'set' }, new Date(2026, 9, 5, 12))
    await fireEvent(picker, 'onChange', { type: 'set' }, new Date(2027, 2, 6, 12))
    expect(screen.getByRole('button', { name: /^First day: Sat, 5 Dec/ })).toBeTruthy()
    // A dismissed picker changes nothing either.
    await fireEvent(picker, 'onChange', { type: 'dismissed' }, undefined)
    expect(screen.getByRole('button', { name: /^First day: Sat, 5 Dec/ })).toBeTruthy()
  })

  it('apply leave validates the chosen dates', async () => {
    serveParent(server, { days: DAYS })
    await openAttendance()
    await openSheet()
    const submit = () => fireEvent.press(screen.getByRole('button', { name: 'Submit request' }))

    // The last day before the first.
    await pickDate('First day', '2026-12-10')
    await pickDate('Last day', '2026-12-08')
    await fireEvent.press(screen.getByRole('radio', { name: 'Sick' }))
    await submit()
    expect(await screen.findByText('The last day must be on or after the first day.')).toBeTruthy()

    // Too long a stretch.
    await pickDate('First day', '2026-12-05')
    await pickDate('Last day', '2027-02-05')
    await submit()
    expect(await screen.findByText('Apply for at most 32 days at a time.')).toBeTruthy()

    expect(server.callsTo('POST', '/v1/attendance/leave')).toHaveLength(0)
  })

  it('isIsoDate still guards what reaches the form', () => {
    expect(isIsoDate('2026-12-05')).toBe(true)
    expect(isIsoDate('05/12/2026')).toBe(false)
    expect(isIsoDate('2026-02-30')).toBe(false)
  })

  it('apply leave asks for a reason', async () => {
    serveParent(server, { days: DAYS })
    await openAttendance()
    await openSheet()
    await fireEvent.press(screen.getByRole('button', { name: 'Submit request' }))
    expect(await screen.findByText('Choose a reason.')).toBeTruthy()
    expect(server.callsTo('POST', '/v1/attendance/leave')).toHaveLength(0)
  })

  it('double tap sends one request, and a retry reuses the key', async () => {
    serveParent(server, { days: DAYS })
    let attempts = 0
    server.on('POST', '/v1/attendance/leave', async () => {
      attempts += 1
      await new Promise((r) => setTimeout(r, 50))
      return attempts === 1
        ? fail(503, 'unavailable')
        : { status: 201, body: leaveRequest({ id: 'new', status: 'pending', from: TODAY, to: TODAY }) }
    })
    await openAttendance()
    await openSheet()
    await fireEvent.press(screen.getByRole('radio', { name: 'Travel' }))
    const submit = screen.getByRole('button', { name: 'Submit request' })
    await fireEvent.press(submit)
    await fireEvent.press(submit)
    await waitFor(() => expect(server.callsTo('POST', '/v1/attendance/leave').length).toBeGreaterThanOrEqual(1))
    // The first failure (503) is shown, and the second tap did not send another request alongside it.
    expect(await screen.findByText("Leave request wasn't sent")).toBeTruthy()
    expect(server.callsTo('POST', '/v1/attendance/leave')).toHaveLength(1)
    // Trying again sends the same Idempotency-Key.
    await fireEvent.press(screen.getByRole('button', { name: 'Submit request' }))
    await waitFor(() => expect(server.callsTo('POST', '/v1/attendance/leave')).toHaveLength(2))
    const [first, second] = server.callsTo('POST', '/v1/attendance/leave')
    expect(first!.headers['idempotency-key']).toBeTruthy()
    expect(second!.headers['idempotency-key']).toBe(first!.headers['idempotency-key'])
    expect(second!.body).toEqual({ studentId: 'c1', from: TODAY, to: TODAY, reason: 'Travel' })
  })

  it('new leave appears as waiting for class teacher', async () => {
    const created: unknown[] = []
    serveParent(server, { days: DAYS })
    server.on('GET', '/v1/attendance/leave', () => ({
      status: 200,
      body: { items: created, total: created.length, page: 1, limit: 100 },
    }))
    server.on('POST', '/v1/attendance/leave', () => {
      const lv = leaveRequest({
        id: 'new',
        status: 'pending',
        from: '2026-12-07',
        to: '2026-12-08',
        reason: 'Family function',
      })
      created.push(lv)
      return { status: 201, body: lv }
    })
    await openAttendance()
    expect(await screen.findByText('No leave requests yet')).toBeTruthy()
    await openSheet()
    await pickDate('First day', '2026-12-07')
    await pickDate('Last day', '2026-12-08')
    await fireEvent.press(screen.getByRole('radio', { name: 'Family function' }))
    await fireEvent.press(screen.getByRole('button', { name: 'Submit request' }))
    expect(await screen.findByText('Waiting for class teacher')).toBeTruthy()
    expect(screen.getByText(/Leave requested/)).toBeTruthy()
    expect(server.callsTo('POST', '/v1/attendance/leave')[0]!.body).toEqual({
      studentId: 'c1',
      from: '2026-12-07',
      to: '2026-12-08',
      reason: 'Family function',
    })
  })

  it('a changed form after a failure gets a new Idempotency-Key', async () => {
    serveParent(server, { days: DAYS })
    let attempts = 0
    server.on('POST', '/v1/attendance/leave', () => {
      attempts += 1
      return attempts === 1
        ? fail(503, 'unavailable')
        : { status: 201, body: leaveRequest({ id: 'new', status: 'pending', from: '2026-12-07', to: '2026-12-07' }) }
    })
    await openAttendance()
    await openSheet()
    await fireEvent.press(screen.getByRole('radio', { name: 'Sick' }))
    await fireEvent.press(screen.getByRole('button', { name: 'Submit request' }))
    expect(await screen.findByText("Leave request wasn't sent")).toBeTruthy()
    await pickDate('First day', '2026-12-07')
    await pickDate('Last day', '2026-12-07')
    expect(screen.queryByText("Leave request wasn't sent")).toBeNull()
    await fireEvent.press(screen.getByRole('button', { name: 'Submit request' }))
    await waitFor(() => expect(server.callsTo('POST', '/v1/attendance/leave')).toHaveLength(2))
    const [first, second] = server.callsTo('POST', '/v1/attendance/leave')
    expect(second!.headers['idempotency-key']).not.toBe(first!.headers['idempotency-key'])
  })

  it('says which request overlaps (409) and which dates were refused (422)', async () => {
    serveParent(server, { days: DAYS })
    const replies = [fail(409, 'conflict'), fail(422, 'validation_failed')]
    server.on('POST', '/v1/attendance/leave', () => replies.shift()!)
    await openAttendance()
    await openSheet()
    await fireEvent.press(screen.getByRole('radio', { name: 'Sick' }))
    await fireEvent.press(screen.getByRole('button', { name: 'Submit request' }))
    expect(await screen.findByText(/already a leave request for some of those days/)).toBeTruthy()
    await fireEvent.press(screen.getByRole('button', { name: 'Submit request' }))
    expect(await screen.findByText(/could not accept those dates or reason/)).toBeTruthy()
  })

  it('says plainly when the phone is offline', async () => {
    serveParent(server, { days: DAYS })
    await openAttendance()
    await openSheet()
    await fireEvent.press(screen.getByRole('radio', { name: 'Sick' }))
    const online = globalThis.fetch
    globalThis.fetch = (async () => {
      throw new TypeError('Network request failed')
    }) as unknown as typeof fetch
    await fireEvent.press(screen.getByRole('button', { name: 'Submit request' }))
    expect(await screen.findByText(/You are offline/)).toBeTruthy()
    globalThis.fetch = online
  })

  it('follows the selected child: keys carry the child id', async () => {
    serveParent(server, { days: { c1: DAYS.c1, c2: [day('2026-12-02', 'present')] } })
    usePrefs.setState({ selectedChildId: 'c2' })
    await openAttendance()
    expect(screen.getByTestId('day-dot-2026-12-02')).toHaveStyle({ backgroundColor: colors.good })
    const keys = client
      .getQueryCache()
      .getAll()
      .map((q) => q.queryKey)
      .filter((k) => k[0] === 'child')
    expect(keys.length).toBeGreaterThan(0)
    expect(keys.every((k) => k[1] === 'c2')).toBe(true)
    expect(server.callsTo('GET', '/v1/attendance/students/c1/days')).toHaveLength(0)
  })

  it('a Kannada month with the longest reason wraps instead of hiding the action', async () => {
    usePrefs.setState({ language: 'kn' })
    const long = 'ಕುಟುಂಬದ ಕಾರ್ಯಕ್ರಮಕ್ಕಾಗಿ ಊರಿಗೆ ಹೋಗಬೇಕಾಗಿದೆ '.repeat(8).trim()
    serveParent(server, { days: DAYS, leave: [leaveRequest({ status: 'pending', note: long })] })
    await openAttendance()
    // No text on the screen is cut to one line: nothing sets numberOfLines.
    expectNoTruncation()
    expect(screen.getByText(new RegExp(long.slice(0, 20)))).toBeTruthy()
  })
})
