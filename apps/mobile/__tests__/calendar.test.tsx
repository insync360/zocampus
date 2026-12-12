import { router } from 'expo-router'
import { act, fireEvent, renderRouter, screen, waitFor, within } from 'expo-router/testing-library'
import { validDate } from '../src/components/inbox/calendarView'
import { usePrefs } from '../src/store/prefs'
import { agendaByDay, yearRange } from '../src/data/inboxThreads'
import { CALENDAR, gate, PTM, setUpFamily, tearDown, type Server } from './helpers/inbox'

// Each test renders the whole app (expo-router), which is slow when the suite runs in parallel.
jest.setTimeout(90_000)

let server: Server

const bookedPtm = (time: string) => ({
  ...PTM,
  bookings: [{ staffId: 's1', studentId: 'c1', time, bookedAt: '2026-09-10T07:40:00.000Z' }],
})

async function openBooking() {
  await renderRouter('./app', { initialUrl: '/inbox?tab=calendar' })
  await fireEvent.press(await screen.findByRole('button', { name: 'Book a slot' }))
  await screen.findByText('Book a PTM slot')
}

beforeEach(async () => {
  server = await setUpFamily()
})
afterEach(tearDown)

describe('calendar and PTM booking', () => {
  it('loads the academic year, 1 April to 31 March', async () => {
    expect(yearRange('2026-09-10')).toEqual({ from: '2026-04-01', to: '2027-03-31' })
    expect(yearRange('2027-02-01')).toEqual({ from: '2026-04-01', to: '2027-03-31' })
    await renderRouter('./app', { initialUrl: '/inbox?tab=calendar' })
    await screen.findByText('Ganesh Chaturthi')
    expect(server.callsTo('GET', '/v1/calendar')[0]?.query).toBe('from=2026-04-01&to=2027-03-31')
  })

  it('agenda shows events by day', async () => {
    // A multi-day event shows once, on its first day in the month.
    expect(agendaByDay(CALENDAR, '2026-10').map((d) => [d.day, d.events.map((e) => e.id)])).toEqual([
      ['2026-10-19', ['hol-2']],
    ])
    expect(agendaByDay(CALENDAR, '2026-09').map((d) => d.day)).toEqual(['2026-09-12', '2026-09-14', '2026-09-15'])

    await renderRouter('./app', { initialUrl: '/inbox?tab=calendar' })
    const day15 = await screen.findByTestId('agenda-day-2026-09-15')
    expect(within(day15).getByText('Unit Test 2')).toBeTruthy()
    expect(within(day15).getByText('Term 3 fee due')).toBeTruthy()
    expect(within(day15).getByText('Exam')).toBeTruthy()
    expect(within(day15).getByText('Fee due')).toBeTruthy()
    expect(within(screen.getByTestId('agenda-day-2026-09-14')).getByText('Ganesh Chaturthi')).toBeTruthy()

    await fireEvent.press(screen.getByRole('button', { name: 'Next month' }))
    expect(await screen.findByText('Dussehra holidays')).toBeTruthy()
    expect(screen.queryByText('Unit Test 2')).toBeNull()
  })

  it('booking a free slot shows booked', async () => {
    server.on('POST', '/v1/ptm/ev-ptm/bookings', () => {
      server.state.ptms = [bookedPtm('09:30')]
      return { status: 201, body: bookedPtm('09:30') }
    })
    await openBooking()
    // 9:15 was taken by another family.
    expect(screen.getByRole('radio', { name: '9:15 AM, Taken' }).props.accessibilityState).toMatchObject({
      disabled: true,
    })
    await fireEvent.press(screen.getByRole('radio', { name: '9:30 AM, Free' }))
    await fireEvent.press(screen.getByRole('button', { name: 'Book 9:30 AM' }))
    expect(await screen.findByText('Booked: 9:30 AM with Priya Sharma')).toBeTruthy()
    const [call] = server.callsTo('POST', '/v1/ptm/ev-ptm/bookings')
    expect(call?.body).toEqual({ studentId: 'c1', staffId: 's1', time: '09:30' })
    expect(call?.headers['idempotency-key']).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Book a slot' })).toBeNull()
  })

  it('409 shows taken and refreshes', async () => {
    let ptm = PTM
    server.on('GET', '/v1/ptm/family', () => ({ status: 200, body: [ptm] }))
    server.on('POST', '/v1/ptm/ev-ptm/bookings', () => {
      // Another family took 9:30 a moment ago.
      ptm = { ...PTM, taken: { s1: ['09:15', '09:30'] } }
      return { status: 409, body: { error: { code: 'slot_taken', message: 'That slot was just taken.' } } }
    })
    await openBooking()
    const fetchesBefore = server.callsTo('GET', '/v1/ptm/family').length
    await fireEvent.press(screen.getByRole('radio', { name: '9:30 AM, Free' }))
    await fireEvent.press(screen.getByRole('button', { name: 'Book 9:30 AM' }))
    expect(await screen.findByText('That slot is no longer free\nPick another time.')).toBeTruthy()
    await waitFor(() => expect(server.callsTo('GET', '/v1/ptm/family').length).toBeGreaterThan(fetchesBefore))
    expect(await screen.findByRole('radio', { name: '9:30 AM, Taken' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Pick a slot' })).toBeTruthy()
  })

  it('double tap sends one request', async () => {
    const answer = gate()
    server.on('POST', '/v1/ptm/ev-ptm/bookings', async () => {
      await answer.wait
      server.state.ptms = [bookedPtm('09:00')]
      return { status: 201, body: bookedPtm('09:00') }
    })
    await openBooking()
    await fireEvent.press(screen.getByRole('radio', { name: '9:00 AM, Free' }))
    const book = screen.getByRole('button', { name: 'Book 9:00 AM' })
    // The second tap lands while the first is still on its way.
    await fireEvent.press(book)
    await fireEvent.press(book)
    await waitFor(() => expect(server.callsTo('POST', '/v1/ptm/ev-ptm/bookings')).toHaveLength(1))
    answer.open()
    expect(await screen.findByText('Booked: 9:00 AM with Priya Sharma')).toBeTruthy()
    expect(server.callsTo('POST', '/v1/ptm/ev-ptm/bookings')).toHaveLength(1)
  })

  it('a child in a section without the PTM gets no booking', async () => {
    usePrefs.setState({ selectedChildId: 'c2' })
    await renderRouter('./app', { initialUrl: '/inbox?tab=calendar' })
    expect(await screen.findByText('Parent-teacher meeting')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Book a slot' })).toBeNull()
  })

  it('a date link opens the calendar on that day: its month, the day first, its agenda card marked', async () => {
    await renderRouter('./app', { initialUrl: '/inbox?tab=calendar&date=2026-09-15' })
    const sel = await screen.findByTestId('calendar-selected-day')
    expect(within(sel).getByText('Tuesday, 15 September')).toBeTruthy()
    expect(within(sel).getByText('Unit Test 2')).toBeTruthy()
    expect(within(sel).getByText('Term 3 fee due')).toBeTruthy()
    expect(screen.getByTestId('agenda-day-2026-09-15')).toBeTruthy()
  })

  it('a date in another month opens on that month, with multi-day events on the day', async () => {
    await renderRouter('./app', { initialUrl: '/inbox?tab=calendar&date=2026-10-21' })
    const sel = await screen.findByTestId('calendar-selected-day')
    expect(screen.getByText('October 2026')).toBeTruthy()
    expect(within(sel).getByText('Dussehra holidays')).toBeTruthy()
    expect(screen.queryByText('Unit Test 2')).toBeNull()
    expect(screen.getByRole('button', { name: 'This month' })).toBeTruthy()
  })

  it('a day with nothing says so', async () => {
    await renderRouter('./app', { initialUrl: '/inbox?tab=calendar&date=2026-09-11&at=101' })
    const sel = await screen.findByTestId('calendar-selected-day')
    expect(within(sel).getByText('Nothing scheduled on Friday, 11 September.')).toBeTruthy()
  })

  it('an impossible date is ignored: this month, no day, no note', async () => {
    expect(validDate('2026-02-31')).toBeNull()
    expect(validDate('2026-02-28')).toBe('2026-02-28')
    expect(validDate('2026-9-1')).toBeNull()
    await renderRouter('./app', { initialUrl: '/inbox?tab=calendar&date=2027-02-31&at=102' })
    expect(await screen.findByText('Ganesh Chaturthi')).toBeTruthy()
    expect(screen.getByText('September 2026')).toBeTruthy()
    expect(screen.queryByTestId('calendar-selected-day')).toBeNull()
    expect(screen.queryByTestId('calendar-outside-year')).toBeNull()
  })

  it('a date outside the school year says so and opens this month', async () => {
    await renderRouter('./app', { initialUrl: '/inbox?tab=calendar&date=2030-01-01&at=103' })
    expect(
      await screen.findByText("Tue, 1 Jan 2030 is outside this school year's calendar. Showing this month."),
    ).toBeTruthy()
    expect(screen.getByText('September 2026')).toBeTruthy()
    expect(screen.queryByTestId('calendar-selected-day')).toBeNull()
    // Moving the month drops the note.
    await fireEvent.press(screen.getByRole('button', { name: 'Next month' }))
    expect(screen.queryByTestId('calendar-outside-year')).toBeNull()
  })

  it('the same day linked again (a new `at`) reopens it after the parent moved on', async () => {
    await renderRouter('./app', { initialUrl: '/inbox?tab=calendar&date=2026-09-15&at=201' })
    await screen.findByTestId('calendar-selected-day')
    await fireEvent.press(screen.getByRole('button', { name: 'Next month' }))
    expect(await screen.findByText('October 2026')).toBeTruthy()
    // Home's same day tapped again (a new `at`): back on 15 September with the day shown.
    await act(async () => {
      router.push('/inbox?tab=calendar&date=2026-09-15&at=202')
    })
    expect(await screen.findByText('September 2026')).toBeTruthy()
    expect(within(screen.getByTestId('calendar-selected-day')).getByText('Unit Test 2')).toBeTruthy()
  })

  it('Calendar -> Circulars -> Calendar keeps the month the parent moved to', async () => {
    await renderRouter('./app', { initialUrl: '/inbox?tab=calendar&date=2026-09-15&at=301' })
    await screen.findByTestId('calendar-selected-day')
    await fireEvent.press(screen.getByRole('button', { name: 'Next month' }))
    expect(await screen.findByText('October 2026')).toBeTruthy()
    await fireEvent.press(screen.getByRole('tab', { name: /^Circulars/ }))
    await fireEvent.press(screen.getByRole('tab', { name: 'Calendar' }))
    expect(await screen.findByText('October 2026')).toBeTruthy()
    expect(screen.queryByText('September 2026')).toBeNull()
  })

  it('opening the Inbox from the tab bar later does not re-apply an old date link', async () => {
    const r = await renderRouter('./app', { initialUrl: '/inbox?tab=calendar&date=2026-10-21&at=401' })
    await screen.findByTestId('calendar-selected-day')
    await fireEvent.press(screen.getByRole('button', { name: 'Next month' }))
    expect(await screen.findByText('November 2026')).toBeTruthy()
    const bar = () => within(screen.getByTestId('floating-tab-bar'))
    await fireEvent.press(bar().getByRole('button', { name: 'Home' }))
    await waitFor(() => expect(r.getPathname()).toBe('/'))
    await fireEvent.press(bar().getByRole('button', { name: /^Inbox/ }))
    await waitFor(() => expect(r.getPathname()).toBe('/inbox'))
    // Still on the calendar where the parent left it (or this month after a remount), never back on the old link's day.
    expect(await screen.findByText(/^(November|September) 2026$/)).toBeTruthy()
    expect(screen.queryByText('October 2026')).toBeNull()
    expect(screen.queryByTestId('calendar-selected-day')).toBeNull()
  })
})
