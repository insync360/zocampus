import { QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, renderHook, screen, waitFor, within } from '@testing-library/react-native'
import type { ReactNode } from 'react'
import { StyleSheet, type TextStyle } from 'react-native'
import ParentHome from '../app/(parent)/index'
import { translate } from '@shared/i18n/translate'
import { feeSummary } from '../src/data/home'
import { useSchoolToday } from '../src/data/today'
import { eventColours } from '../src/components/inbox/eventColours'
import { pColors, pTones } from '../src/parentTheme'
import { SCRIPT_OF } from '../src/i18n'
import { usePrefs } from '../src/store/prefs'
import { ScriptContext } from '../src/ui'
import { fail, fakeServer } from './helpers/fakeServer'
import { day, instalment, leaveRequest, me, serveParent, TODAY } from './helpers/laneAFixtures'
import { expectNoTruncation, newClient, renderScreen, signedInParent } from './helpers/laneAScreen'

const mockPush = jest.fn()
jest.mock('expo-router', () => ({ useRouter: () => ({ push: mockPush }) }))

jest.setTimeout(40_000)

let server: ReturnType<typeof fakeServer>

let client = newClient()

beforeEach(async () => {
  client = newClient()
  mockPush.mockClear()
  server = await signedInParent()
})

const renderHome = () => renderScreen(<ParentHome />, client)

const account = (instalments: unknown[]) => ({ id: 'a', studentId: 'c1', instalments })

describe('fee summary', () => {
  it('adds what is left, finds the next open instalment and flags overdue', () => {
    const s = feeSummary({
      instalments: [
        instalment({ seq: 1, name: 'Term 1', status: 'paid', remainingPaise: 0, dueDate: '2026-06-01' }),
        instalment({ seq: 2, name: 'Term 2', status: 'overdue', remainingPaise: 150000, dueDate: '2026-12-01' }),
        instalment({ seq: 3, name: 'Term 3', status: 'due', remainingPaise: 250000, dueDate: '2027-03-01' }),
      ] as never,
    })
    expect(s).toEqual({ duePaise: 400000, nextDue: { dueDate: '2026-12-01', name: 'Term 2' }, overdue: true })
    expect(feeSummary({ instalments: [] })).toEqual({ duePaise: 0, nextDue: null, overdue: false })
  })
})

describe('home tab', () => {
  it('shows today absent with apply leave action', async () => {
    serveParent(server, { days: { c1: [day(TODAY, 'absent')] } })
    await renderHome()
    expect(await screen.findByText('Marked absent')).toBeTruthy()
    expect(await screen.findByRole('button', { name: 'Apply leave' })).toBeTruthy()
    await fireEvent.press(screen.getByRole('button', { name: 'Apply leave' }))
    // A's sheet, for Rahul, starting today.
    expect(await screen.findByRole('button', { name: /^First day: Sat, 5 Dec/ })).toBeTruthy()
    expect(screen.getByText('For Rahul Sharma')).toBeTruthy()
  })

  it('a school holiday with no register reads as a holiday, not "not marked yet"', async () => {
    serveParent(server, {
      calendar: [
        {
          id: 'h1',
          title: 'Founders day',
          date: TODAY,
          endDate: null,
          type: 'holiday',
          audience: 'all',
          source: 'holiday',
          addedHere: true,
          holidayKind: 'school',
        },
      ],
    })
    await renderHome()
    expect(await screen.findByText('School holiday')).toBeTruthy()
    expect(screen.queryByText('Not marked yet today.')).toBeNull()
  })

  it('does not offer apply leave once leave is applied', async () => {
    serveParent(server, {
      days: { c1: [day(TODAY, 'absent')] },
      leave: [leaveRequest({ status: 'pending', from: TODAY, to: TODAY })],
    })
    await renderHome()
    expect(await screen.findByText('Leave applied')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Apply leave' })).toBeNull()
  })

  it('shows fees due with pay button routing to fees', async () => {
    serveParent(server, {
      account: {
        c1: account([instalment({ remainingPaise: 500000, status: 'overdue', dueDate: '2026-12-01' })]),
      },
    })
    await renderHome()
    const pay = await screen.findByRole('button', { name: 'Pay ₹5,000 now, overdue' })
    expect(screen.getByText('Overdue 1 Dec')).toBeTruthy()
    await fireEvent.press(pay)
    expect(mockPush).toHaveBeenCalledWith({ pathname: '/(parent)/fees', params: { child: 'c1' } })
  })

  it('says all fees are paid, and "not set up" with no account', async () => {
    serveParent(server, { account: { c1: account([instalment({ status: 'paid', remainingPaise: 0 })]) } })
    await renderHome()
    expect(await screen.findByText('All fees paid')).toBeTruthy()
    expect(screen.queryByRole('button', { name: /^Pay / })).toBeNull()
  })

  it('shows "not set up yet" for a child with no fee account', async () => {
    serveParent(server)
    await renderHome()
    expect(await screen.findByText('— · Not set up yet')).toBeTruthy()
  })

  it('empty states when no homework or circulars', async () => {
    serveParent(server)
    await renderHome()
    expect(await screen.findByText('No homework yet.')).toBeTruthy()
    expect(await screen.findByText('No unread circulars.')).toBeTruthy()
    expect(await screen.findByText('Nothing scheduled this week.')).toBeTruthy()
    expect(await screen.findByText('No results published yet')).toBeTruthy()
    expect(await screen.findByText('Not marked yet today.')).toBeTruthy()
  })

  it('shows the latest homework, the unread circular for this child, this week and the latest marks', async () => {
    serveParent(server, {
      homework: {
        c1: [
          {
            id: 'hw1',
            sectionId: 'sec-10a',
            subjectId: 'sub-m',
            teacherId: 't1',
            title: 'Exercise 4.2',
            description: '',
            dueDate: '2026-12-07',
            postedAt: '2026-12-04T16:10',
            attachment: null,
          },
        ],
      },
      inbox: [
        {
          id: 'ci1',
          title: 'Annual day',
          body: 'b',
          sentAt: '2026-12-03T09:00:00Z',
          sentBy: 'Principal',
          unread: true,
          studentIds: ['c1'],
          attachment: null,
        },
        {
          id: 'ci2',
          title: 'For the other child',
          body: 'b',
          sentAt: '2026-12-04T09:00:00Z',
          sentBy: 'Principal',
          unread: true,
          studentIds: ['c2'],
          attachment: null,
        },
        {
          id: 'ci3',
          title: 'Already read',
          body: 'b',
          sentAt: '2026-12-05T09:00:00Z',
          sentBy: 'Principal',
          unread: false,
          studentIds: ['c1'],
          attachment: null,
        },
      ],
      calendar: [
        {
          id: 'e1',
          title: 'Science fair',
          date: '2026-12-08',
          endDate: null,
          type: 'event',
          audience: 'all',
          source: 'event',
          addedHere: true,
          holidayKind: null,
        },
      ],
      results: {
        c1: [
          {
            exam: {
              id: 'ex1',
              name: 'Mid-term',
              term: 'T1',
              from: '2026-09-01',
              to: '2026-09-10',
              publishedOn: '2026-09-20',
              papers: [],
            },
            card: {
              subjects: [
                {
                  subjectId: 'sub-m',
                  name: 'Mathematics',
                  code: 'MAT',
                  maxMarks: 100,
                  marks: 88,
                  absent: false,
                  grade: 'A2',
                },
              ],
              total: 88,
              totalMax: 100,
              fullMax: 100,
              pct: 88,
              grade: 'A2',
            },
          },
        ],
      },
    })
    await renderHome()
    expect(await screen.findByText('Maths: Exercise 4.2, due Mon, 7 Dec')).toBeTruthy()
    expect(await screen.findByText('Annual day')).toBeTruthy()
    expect(screen.queryByText('For the other child')).toBeNull()
    expect(screen.queryByText('Already read')).toBeNull()
    // The week's event is a row (a button that opens the calendar on its day): date, title and type.
    expect(await screen.findByRole('button', { name: 'Tue, 8 Dec · Science fair (Event)' })).toBeTruthy()
    expect(screen.getByText('Science fair')).toBeTruthy()
    expect(screen.getByText('Tue, 8 Dec · Event')).toBeTruthy()
    expect(await screen.findByText('Mid-term')).toBeTruthy()
    expect(screen.getByText('88/100')).toBeTruthy()
    expect(screen.getByText('88/100 · 88%')).toBeTruthy()
    // There is no Bus tile in the app yet.
    expect(screen.queryByText('Bus')).toBeNull()
  })

  it('follows selected child: name, requests and query keys switch together', async () => {
    serveParent(server, {
      account: {
        c1: account([instalment({ remainingPaise: 500000, status: 'due', dueDate: '2026-12-20' })]),
        c2: account([instalment({ remainingPaise: 120000, status: 'due', dueDate: '2026-12-21' })]),
      },
    })
    await renderHome()
    expect(await screen.findByText("Rahul's day")).toBeTruthy()
    expect(await screen.findByText('₹5,000')).toBeTruthy()
    expect(server.callsTo('GET', '/v1/fees/accounts/c2')).toHaveLength(0)

    await fireEvent.press(await screen.findByRole('button', { name: 'Viewing Rahul Sharma. Switch child' }))
    await fireEvent.press(await screen.findByRole('button', { name: /Ananya Sharma, 6-B/ }))
    expect(await screen.findByText("Ananya's day")).toBeTruthy()
    expect(await screen.findByText('₹1,200')).toBeTruthy()
    expect(screen.queryByText('₹5,000')).toBeNull()

    const keys = client
      .getQueryCache()
      .getAll()
      .map((q) => q.queryKey)
      .filter((k) => k[0] === 'child')
    expect(keys.some((k) => k[1] === 'c1')).toBe(true)
    expect(keys.some((k) => k[1] === 'c2')).toBe(true)
    // Every child query is under exactly one child, and the home reads exist for both.
    for (const section of ['fees', 'homework', 'circular', 'marks']) {
      expect(
        keys
          .filter((k) => k[2] === 'home' && k[3] === section)
          .map((k) => k[1])
          .sort(),
      ).toEqual(['c1', 'c2'])
    }
  })

  it('a long Hindi circular title and Kannada text wrap rather than truncate', async () => {
    usePrefs.setState({ language: 'kn' })
    const title = 'ವಾರ್ಷಿಕ ಕ್ರೀಡಾ ದಿನಾಚರಣೆಯ ಸಿದ್ಧತೆಗಳ ಕುರಿತು ಪೋಷಕರಿಗೆ ಮುಖ್ಯ ಸೂಚನೆ '.repeat(6).trim()
    serveParent(server, {
      inbox: [
        {
          id: 'ci1',
          title,
          body: 'b',
          sentAt: '2026-12-03T09:00:00Z',
          sentBy: 'Principal',
          unread: true,
          studentIds: ['c1'],
          attachment: null,
        },
      ],
    })
    await renderHome()
    const text = await screen.findByText(title)
    expect(text).toBeTruthy()
    expectNoTruncation()
    // The circular is a button that opens Inbox.
    expect(screen.getByRole('button', { name: title })).toBeTruthy()
  })

  it("shows the child's hostel line for a current boarder, and nothing for a day scholar", async () => {
    serveParent(server)
    server.on('GET', '/v1/hostel/children/c1', () => ({
      status: 200,
      body: { hostel: { buildingName: 'Boys Block A', roomNumber: '104', bedLabel: 'B' } },
    }))
    server.on('GET', '/v1/hostel/children/c2', () => ({ status: 200, body: { hostel: null } }))
    await renderHome()
    expect(await screen.findByText('Hostel: Boys Block A, room 104, bed B')).toBeTruthy()
    await fireEvent.press(await screen.findByRole('button', { name: 'Viewing Rahul Sharma. Switch child' }))
    await fireEvent.press(await screen.findByRole('button', { name: /Ananya Sharma, 6-B/ }))
    expect(await screen.findByText("Ananya's day")).toBeTruthy()
    await waitFor(() => expect(server.callsTo('GET', '/v1/hostel/children/c2')).toHaveLength(1))
    expect(screen.queryByText(/^Hostel:/)).toBeNull()
  })
})

describe('home redesign (home_dashboard)', () => {
  it("the attendance card's See all opens Attendance for this child, and the ring reads the term", async () => {
    serveParent(server, { days: { c1: [day('2026-12-04', 'present'), day(TODAY, 'absent')] } })
    await renderHome()
    // 1 of 2 registers present: 50% this term, below 75%.
    const ring = await screen.findByTestId('attendance-ring')
    expect(ring.props.accessibilityLabel).toBe('Attendance: 50% · This term')
    expect(screen.getByText('Below 75%')).toBeTruthy()
    await fireEvent.press(screen.getByTestId('home-attendance-see-all'))
    expect(mockPush).toHaveBeenCalledWith({ pathname: '/(parent)/attendance', params: { child: 'c1' } })
  })

  it('the greeting carries the date and the school, and the focus cards sit under "Today\'s focus"', async () => {
    serveParent(server)
    await renderHome()
    expect(await screen.findByText('Saturday, 5 December 2026 · Aarambh Public School')).toBeTruthy()
    expect(screen.getByRole('header', { name: "Today's focus" })).toBeTruthy()
  })

  it('homework and circular cards open Learning and the Inbox', async () => {
    serveParent(server, {
      homework: {
        c1: [
          {
            id: 'hw1',
            sectionId: 'sec-10a',
            subjectId: 'sub-m',
            teacherId: 't1',
            title: 'Exercise 4.2',
            description: '',
            dueDate: '2026-12-07',
            postedAt: '2026-12-04T16:10',
            attachment: null,
          },
        ],
      },
      inbox: [
        {
          id: 'ci1',
          title: 'Annual day',
          body: 'b',
          sentAt: '2026-12-03T09:00:00Z',
          sentBy: 'Principal',
          unread: true,
          studentIds: ['c1'],
          attachment: null,
        },
      ],
    })
    await renderHome()
    await fireEvent.press(await screen.findByRole('button', { name: 'Exercise 4.2' }))
    expect(mockPush).toHaveBeenCalledWith({
      pathname: '/(parent)/learning',
      params: { child: 'c1', tab: 'homework', hw: 'hw1' },
    })
    await fireEvent.press(await screen.findByRole('button', { name: 'Annual day' }))
    expect(mockPush).toHaveBeenCalledWith({ pathname: '/(parent)/inbox', params: { tab: 'circulars', id: 'ci1' } })
  })

  it('after a failed refetch the homework card is not a button, so its Retry is', async () => {
    const hw = {
      id: 'hw1',
      sectionId: 'sec-10a',
      subjectId: 'sub-m',
      teacherId: 't1',
      title: 'Exercise 4.2',
      description: '',
      dueDate: '2026-12-07',
      postedAt: '2026-12-04T16:10',
      attachment: null,
    }
    serveParent(server, { homework: { c1: [hw] } })
    await renderHome()
    expect(await screen.findByRole('button', { name: 'Exercise 4.2' })).toBeTruthy()
    // The refetch fails: the stale homework is kept in the cache, and the card shows the error with Retry.
    server.on('GET', '/v1/homework/child/c1', () => fail(500, 'internal_error'))
    await client.refetchQueries({ queryKey: ['child', 'c1', 'home', 'homework'] })
    const retry = await screen.findByRole('button', { name: 'Try again' })
    expect(screen.queryByRole('button', { name: 'Exercise 4.2' })).toBeNull()
    // Retry is its own button and works: the homework comes back and the card opens it again.
    serveParent(server, { homework: { c1: [hw] } })
    await fireEvent.press(retry)
    await fireEvent.press(await screen.findByRole('button', { name: 'Exercise 4.2' }))
    expect(mockPush).toHaveBeenCalledWith({
      pathname: '/(parent)/learning',
      params: { child: 'c1', tab: 'homework', hw: 'hw1' },
    })
  })

  it('the latest marks grade pill takes its tone from the grade (as on Marks), and the total is labelled', async () => {
    const exam = (id: string, name: string) => ({
      id,
      name,
      term: 'T1',
      from: '2026-09-01',
      to: '2026-09-10',
      publishedOn: '2026-09-20',
      papers: [],
    })
    const card = (pct: number, grade: string) => ({
      subjects: [],
      total: pct,
      totalMax: 100,
      fullMax: 100,
      pct,
      grade,
    })
    serveParent(server, { results: { c1: [{ exam: exam('ex1', 'Unit Test 1'), card: card(30, 'E') }] } })
    await renderHome()
    expect(await screen.findByText('30/100 · 30%')).toBeTruthy()
    expect(screen.getByText('Total')).toBeTruthy()
    // E is CBSE's lowest band: the bad tone (error colour), not green.
    expect(StyleSheet.flatten(screen.getByText('E').props.style as TextStyle)?.color).toBe(pTones.bad.fg)
  })

  it('a good grade on the latest marks keeps the good tone', async () => {
    serveParent(server, {
      results: {
        c1: [
          {
            exam: {
              id: 'ex1',
              name: 'Mid-term',
              term: 'T1',
              from: '2026-09-01',
              to: '2026-09-10',
              publishedOn: '2026-09-20',
              papers: [],
            },
            card: { subjects: [], total: 88, totalMax: 100, fullMax: 100, pct: 88, grade: 'A2' },
          },
        ],
      },
    })
    await renderHome()
    expect(await screen.findByText('88/100 · 88%')).toBeTruthy()
    expect(StyleSheet.flatten(screen.getByText('A2').props.style as TextStyle)?.color).toBe(pTones.good.fg)
  })

  it.each([
    ['hi', /^NotoSansDevanagari_/],
    ['kn', /^NotoSansKannada_/],
    ['te', /^NotoSansTelugu_/],
  ] as const)('%s: the new Home text draws in its Noto face', async (lang, face) => {
    usePrefs.setState({ language: lang })
    serveParent(server)
    await renderScreen(
      <ScriptContext.Provider value={SCRIPT_OF[lang]}>
        <ParentHome />
      </ScriptContext.Provider>,
      client,
    )
    const focus = await screen.findByText(translate(lang, 'parentCore', 'native.home.focusTitle'))
    const att = screen.getByText(translate(lang, 'parentCore', 'native.home.attendanceTitle'))
    for (const node of [focus, att]) {
      const style = StyleSheet.flatten(node.props.style) as TextStyle
      expect(style.fontFamily).toMatch(face)
      expect(style.letterSpacing).toBe(0)
    }
    expectNoTruncation()
  })
})

describe("the school's today", () => {
  // A phone whose clock is a year ahead. Only Date is faked: timers and promises run for real.
  const REAL_TIMERS = [
    'setTimeout',
    'clearTimeout',
    'setInterval',
    'clearInterval',
    'setImmediate',
    'clearImmediate',
    'nextTick',
    'queueMicrotask',
    'requestAnimationFrame',
    'cancelAnimationFrame',
    'requestIdleCallback',
    'cancelIdleCallback',
    'performance',
    'hrtime',
  ] as const
  beforeEach(() => jest.useFakeTimers({ now: new Date('2027-12-05T10:00:00Z'), doNotFake: [...REAL_TIMERS] }))
  afterEach(() => jest.useRealTimers())

  it('fires no days query while /me is pending, then uses the day /me gives', async () => {
    serveParent(server, { days: { c1: [day(TODAY, 'absent')] } })
    let release: () => void = () => {}
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    server.on('GET', '/v1/me', async () => {
      await gate
      return { status: 200, body: me() }
    })
    await renderHome()
    await new Promise((r) => setTimeout(r, 300))
    expect(server.callsTo('GET', '/v1/attendance/students/c1/days')).toHaveLength(0)
    expect(screen.getByRole('progressbar')).toBeTruthy()

    release()
    expect(await screen.findByText('Marked absent')).toBeTruthy()
    const [call] = server.callsTo('GET', '/v1/attendance/students/c1/days')
    expect(call!.query).toContain(`to=${TODAY}`)
    expect(call!.query).not.toContain('2027')
  })

  it('falls back to the phone clock only when /me fails', async () => {
    server.on('GET', '/v1/me', () => fail(500, 'internal_error'))
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    )
    const { result } = await renderHook(() => useSchoolToday(), { wrapper })
    expect(result.current).toBeUndefined()
    await waitFor(() => expect(result.current).toBe('2027-12-05'))
  })
})

describe('this week card', () => {
  const fair = {
    id: 'e1',
    title: 'Science fair',
    date: '2026-12-08',
    endDate: null,
    type: 'event',
    audience: 'all',
    source: 'event',
    addedHere: true,
    holidayKind: null,
  }
  // A fresh `at` per tap, so the Inbox treats the same day tapped twice as a new link.
  const calendarAt = (date: string) => ({
    pathname: '/(parent)/inbox',
    params: { tab: 'calendar', date, at: expect.stringMatching(/^\d+$/) },
  })

  it('each day is a 48 dp button that opens the Inbox calendar on that day', async () => {
    serveParent(server, { calendar: [fair] })
    await renderHome()
    const tue = await screen.findByRole('button', { name: 'Tuesday, 8 December, 1 event' })
    // All seven fit the width: each button takes an equal seventh of the row (flex 1, no margin), with no gap between
    // buttons (the visible gap is padding inside each), so the touch target is the whole column; 64 dp tall.
    const hit = StyleSheet.flatten(tue.props.style)
    expect(hit).toMatchObject({ flex: 1, minHeight: 64 })
    expect(hit.margin ?? hit.marginHorizontal ?? hit.marginLeft ?? 0).toBe(0)
    const strip = StyleSheet.flatten(screen.getByTestId('week-strip').props.style)
    expect(strip).toMatchObject({ flexDirection: 'row' })
    expect(strip.gap ?? strip.columnGap ?? 0).toBe(0)
    expect(screen.getByTestId('week-strip').props.horizontal).toBeUndefined()
    await fireEvent.press(tue)
    expect(mockPush).toHaveBeenCalledWith(calendarAt('2026-12-08'))
    // The same day again is pushed again.
    await fireEvent.press(tue)
    expect(mockPush).toHaveBeenCalledTimes(2)
    expect(mockPush).toHaveBeenLastCalledWith(calendarAt('2026-12-08'))
    await fireEvent.press(screen.getByRole('button', { name: 'Saturday, 5 December, no events' }))
    expect(mockPush).toHaveBeenCalledWith(calendarAt('2026-12-05'))
    // Seven days, today first; a day with an event has a dot.
    for (let d = 5; d <= 11; d++)
      expect(screen.getByTestId(`week-day-2026-12-${String(d).padStart(2, '0')}`)).toBeTruthy()
    expect(screen.getByTestId('week-dot-2026-12-08-e1')).toBeTruthy()
    expect(screen.queryByTestId('week-dot-2026-12-07-e1')).toBeNull()
  })

  it("an event row and Open calendar open the calendar (the event's day, today)", async () => {
    serveParent(server, { calendar: [fair] })
    await renderHome()
    await fireEvent.press(await screen.findByRole('button', { name: 'Tue, 8 Dec · Science fair (Event)' }))
    expect(mockPush).toHaveBeenCalledWith(calendarAt('2026-12-08'))
    await fireEvent.press(screen.getByRole('button', { name: 'Open calendar' }))
    expect(mockPush).toHaveBeenLastCalledWith(calendarAt(TODAY))
    expect(screen.queryByText('Nothing scheduled this week.')).toBeNull()
  })

  it('the empty week says so once, below the strip (not inside it), with Open calendar', async () => {
    serveParent(server)
    await renderHome()
    const empty = await screen.findByText('Nothing scheduled this week.')
    expect(screen.getAllByText('Nothing scheduled this week.')).toHaveLength(1)
    const strip = screen.getByTestId('week-strip')
    const below = screen.getByTestId('week-below')
    expect(within(strip).queryByText('Nothing scheduled this week.')).toBeNull()
    expect(within(below).getByText('Nothing scheduled this week.')).toBe(empty)
    expect(within(below).getByRole('button', { name: 'Open calendar' })).toBeTruthy()
    // Strip, then the block below it: siblings in that order (a flow layout, nothing absolutely placed over the text).
    const body = screen.getByTestId('week-body')
    const order = (body.children as { props?: { testID?: string } }[]).map((n) => n.props?.testID)
    expect(order).toEqual(['week-strip', 'week-below'])
    expect(StyleSheet.flatten(below.props.style).position).toBeUndefined()
    expect(StyleSheet.flatten(below.props.style).paddingTop).toBeGreaterThan(0)
  })

  it('an event type the app does not know yet draws a neutral dot, not a crash', async () => {
    serveParent(server, { calendar: [{ ...fair, id: 'e9', type: 'sports_day', title: 'Sports day' }] })
    await renderHome()
    expect(await screen.findByText('Sports day')).toBeTruthy()
    const dot = screen.getByTestId('week-dot-2026-12-08-e9')
    expect(StyleSheet.flatten(dot.props.style).backgroundColor).toBe(pColors.outline)
    expect(eventColours('sports_day')).toEqual(eventColours('holiday'))
  })
})
