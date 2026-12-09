import { fireEvent, renderRouter, screen, waitFor, within } from 'expo-router/testing-library'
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
})
