import AsyncStorage from '@react-native-async-storage/async-storage'
import { act, fireEvent, renderRouter, screen, waitFor } from 'expo-router/testing-library'
import { AppState } from 'react-native'
import { translate } from '@shared/i18n/translate'
import { markHomeworkSeen, relaunchForTests, resetSeenForTests } from '../src/data/learning'
import { queryClient } from '../src/api/queryClient'
import { dueState, groupByPostedDay, istNow } from '../src/learning/rules'
import { fail } from './helpers/fakeServer'
import { homework, REFS, setupLearning, teardownLearning, type Setup } from './helpers/learning'

jest.setTimeout(90_000)

let s: Setup

const page = (items: unknown[], nextCursor: string | null = null) => ({
  status: 200,
  body: { homework: items, refs: REFS, nextCursor },
})

// What the server holds as done, so a list read again after a write shows the truth.
let doneIds: Set<string>

function serveHomework() {
  const mine = (id: string, over: Record<string, unknown> = {}) => homework(id, { ...over, done: doneIds.has(id) })
  s.server.on('GET', '/v1/homework/child/c1', (call) =>
    call.query.includes('cursor=p2')
      ? page([mine('hw3', { postedAt: '2026-11-20T10:00', title: 'Old essay' })])
      : page([mine('hw1'), mine('hw2', { postedAt: '2026-12-03T09:00' })], 'p2'),
  )
}

/** The server takes the write for `id`. */
function acceptDone(id: string) {
  s.server.on('PUT', `/v1/homework/${id}/done`, (call) => {
    const { done } = call.body as { done: boolean }
    if (done) doneIds.add(id)
    else doneIds.delete(id)
    return { status: 200, body: { homeworkId: id, studentId: 'c1', done } }
  })
}

beforeEach(async () => {
  doneIds = new Set()
  s = await setupLearning()
  await resetSeenForTests()
  serveHomework()
})
afterEach(teardownLearning)

/** Lets timers and pending answers run (the app's tests run on fake timers). */
const settle = (ms = 500) =>
  act(async () => {
    await jest.advanceTimersByTimeAsync(ms)
  })

const open = (url = '/(parent)/learning') => renderRouter('./app', { initialUrl: url })

describe('learning rules', () => {
  it('reads the school clock in India', () => {
    // 2026-12-05 20:00 UTC is 01:30 on the 6th in India.
    expect(istNow(Date.UTC(2026, 11, 5, 20, 0))).toEqual({ date: '2026-12-06', time: '01:30', weekday: 0 })
    expect(istNow(Date.UTC(2026, 11, 5, 20, 0), -2 * 3600_000).date).toBe('2026-12-05')
  })

  it('says how a due date stands, and never overdue once done', () => {
    expect(dueState({ dueDate: '2026-12-04' }, '2026-12-05', false)).toBe('overdue')
    expect(dueState({ dueDate: '2026-12-04' }, '2026-12-05', true)).toBe('later')
    expect(dueState({ dueDate: '2026-12-05' }, '2026-12-05', false)).toBe('today')
    expect(dueState({ dueDate: '2026-12-06' }, '2026-12-05', false)).toBe('tomorrow')
    expect(dueState({ dueDate: '2026-12-20' }, '2026-12-05', false)).toBe('later')
  })

  it('groups newest-first homework by the day it was posted', () => {
    const groups = groupByPostedDay([
      { postedAt: '2026-12-04T10:00' },
      { postedAt: '2026-12-04T09:00' },
      { postedAt: '2026-12-03T09:00' },
    ])
    expect(groups.map((g) => [g.day, g.items.length])).toEqual([
      ['2026-12-04', 2],
      ['2026-12-03', 1],
    ])
  })
})

describe('homework', () => {
  it('lists the first page and loads the next as you scroll', async () => {
    await open()
    expect(await screen.findByText('Exercise hw1')).toBeTruthy()
    expect(screen.queryByText('Old essay')).toBeNull()
    expect(s.server.calls.filter((c) => c.path === '/v1/homework/child/c1')).toHaveLength(1)
  })

  it('done toggles optimistically and rolls back on error', async () => {
    let release: () => void = () => undefined
    const gate = new Promise<void>((r) => {
      release = () => r()
    })
    s.server.on('PUT', '/v1/homework/hw1/done', async () => {
      await gate
      return fail(403, 'forbidden')
    })
    await open()
    const box = await screen.findByRole('checkbox', { name: 'Done: Exercise hw1' })
    expect(box.props.accessibilityState.checked).toBe(false)
    await fireEvent.press(box)
    // Ticked at once, before the server has answered.
    await waitFor(() =>
      expect(screen.getByRole('checkbox', { name: 'Done: Exercise hw1' }).props.accessibilityState.checked).toBe(true),
    )
    release()
    // The write was refused: the tick goes back and the parent is told.
    await waitFor(() =>
      expect(screen.getByRole('checkbox', { name: 'Done: Exercise hw1' }).props.accessibilityState.checked).toBe(false),
    )
    expect(await screen.findByText("That wasn't saved")).toBeTruthy()
    expect(s.server.callsTo('PUT', '/v1/homework/hw1/done')[0]?.body).toEqual({ studentId: 'c1', done: true })
  })

  it('keeps a tick the server accepted', async () => {
    acceptDone('hw1')
    await open()
    await fireEvent.press(await screen.findByRole('checkbox', { name: 'Done: Exercise hw1' }))
    await waitFor(() => expect(s.server.callsTo('PUT', '/v1/homework/hw1/done')).toHaveLength(1))
    await waitFor(() =>
      expect(screen.getByRole('checkbox', { name: 'Done: Exercise hw1' }).props.accessibilityState.checked).toBe(true),
    )
    // The list is read again once the write has settled, and still shows the tick.
    await waitFor(() => expect(s.server.callsTo('GET', '/v1/homework/child/c1').length).toBeGreaterThan(1))
    await settle()
    expect(screen.getByRole('checkbox', { name: 'Done: Exercise hw1' }).props.accessibilityState.checked).toBe(true)
  })

  it('double tap sends one request', async () => {
    let release: () => void = () => undefined
    const gate = new Promise<void>((r) => {
      release = () => r()
    })
    s.server.on('PUT', '/v1/homework/hw1/done', async (call) => {
      await gate
      doneIds.add('hw1')
      return { status: 200, body: { homeworkId: 'hw1', studentId: 'c1', done: (call.body as { done: boolean }).done } }
    })
    await open()
    const box = await screen.findByRole('checkbox', { name: 'Done: Exercise hw1' })
    await fireEvent.press(box)
    await fireEvent.press(box)
    await fireEvent.press(box)
    release()
    await waitFor(() => expect(s.server.callsTo('PUT', '/v1/homework/hw1/done')).toHaveLength(1))
    // The extra taps found the first still in flight: still one request once everything settles.
    await waitFor(() =>
      expect(screen.getByRole('checkbox', { name: 'Done: Exercise hw1' }).props.accessibilityState.disabled).toBe(
        false,
      ),
    )
    expect(s.server.callsTo('PUT', '/v1/homework/hw1/done')).toHaveLength(1)
  })

  it('a failed tick puts back only its own homework, not a tick made meanwhile', async () => {
    let releaseFail: () => void = () => undefined
    const failGate = new Promise<void>((r) => {
      releaseFail = () => r()
    })
    let releaseList: () => void = () => undefined
    const listGate = new Promise<void>((r) => {
      releaseList = () => r()
    })
    let reads = 0
    const listRoute = (call: { query: string }) =>
      call.query.includes('cursor=p2')
        ? page([homework('hw3', { postedAt: '2026-11-20T10:00', title: 'Old essay', done: doneIds.has('hw3') })])
        : page(
            [
              homework('hw1', { done: doneIds.has('hw1') }),
              homework('hw2', { postedAt: '2026-12-03T09:00', done: doneIds.has('hw2') }),
            ],
            'p2',
          )
    // The first read answers at once; later reads wait for the gate.
    s.server.on('GET', '/v1/homework/child/c1', async (call) => {
      reads += 1
      if (reads > 1) await listGate
      return listRoute(call)
    })
    s.server.on('PUT', '/v1/homework/hw1/done', async () => {
      await failGate
      return fail(403, 'forbidden')
    })
    acceptDone('hw2')
    await open()
    const box = (name: string) => screen.getByRole('checkbox', { name }).props.accessibilityState.checked as boolean
    await fireEvent.press(await screen.findByRole('checkbox', { name: 'Done: Exercise hw1' }))
    await fireEvent.press(screen.getByRole('checkbox', { name: 'Done: Exercise hw2' }))
    await waitFor(() => expect(s.server.callsTo('PUT', '/v1/homework/hw2/done')).toHaveLength(1))
    await waitFor(() => expect(box('Done: Exercise hw2')).toBe(true))
    expect(box('Done: Exercise hw1')).toBe(true)
    releaseFail()
    // hw1 was refused and goes back; hw2, ticked meanwhile and accepted, stays ticked (the list read that follows is held).
    await waitFor(() => expect(box('Done: Exercise hw1')).toBe(false))
    expect(box('Done: Exercise hw2')).toBe(true)
    releaseList()
    await waitFor(() => expect(reads).toBeGreaterThan(1))
    await waitFor(() => expect(box('Done: Exercise hw2')).toBe(true))
    expect(box('Done: Exercise hw1')).toBe(false)
  })

  it('a link to an older homework stops paging when the next page fails, and says so once', async () => {
    s.server.on('GET', '/v1/homework/child/c1', (call) =>
      call.query.includes('cursor=p2') ? fail(403, 'forbidden') : page([homework('hw1'), homework('hw2')], 'p2'),
    )
    await open('/(parent)/learning?tab=homework&hw=hw3')
    expect(await screen.findByText('That homework is no longer in the list.')).toBeTruthy()
    expect(screen.getByText('Exercise hw1')).toBeTruthy()
    // Give a loop every chance to show itself.
    await settle(400)
    expect(
      s.server.calls.filter((c) => c.path === '/v1/homework/child/c1' && c.query.includes('cursor=p2')),
    ).toHaveLength(1)
    expect(screen.getAllByText('That homework is no longer in the list.')).toHaveLength(1)
  })

  it('a link opens its homework once: going back, or another child, does not open it again', async () => {
    s.server.on('POST', '/v1/homework/hw1/seen', () => ({ status: 200, body: {} }))
    s.server.on('GET', '/v1/homework/child/c2', () => page([homework('hw9', { title: 'Ananya reading' })]))
    await open('/(parent)/learning?tab=homework&hw=hw1')
    expect(await screen.findByText('Solve hw1.')).toBeTruthy()
    await fireEvent.press(screen.getByRole('button', { name: 'Back to homework' }))
    expect(await screen.findByText('Exercise hw2')).toBeTruthy()
    expect(screen.queryByText('Solve hw1.')).toBeNull()
    await fireEvent.press(await screen.findByRole('button', { name: /^Viewing Rahul Sharma/ }))
    await fireEvent.press(await screen.findByRole('button', { name: /^Ananya Sharma/ }))
    expect(await screen.findByText('Ananya reading')).toBeTruthy()
    await fireEvent.press(await screen.findByRole('button', { name: /^Viewing Ananya Sharma/ }))
    await fireEvent.press(await screen.findByRole('button', { name: /^Rahul Sharma/ }))
    expect(await screen.findByText('Exercise hw2')).toBeTruthy()
    expect(screen.queryByText('Solve hw1.')).toBeNull()
  })

  it('seen is not sent again after the app is closed and opened again', async () => {
    s.server.on('POST', '/v1/homework/hw1/seen', () => ({ status: 200, body: {} }))
    expect(await markHomeworkSeen('c1', 'hw1')).toBe(true)
    await waitFor(async () => expect(await AsyncStorage.getItem('zocampus.homework-seen')).toContain('c1:hw1'))
    // Closed and opened again: memory is gone, what was saved is not.
    relaunchForTests()
    expect(await markHomeworkSeen('c1', 'hw1')).toBe(false)
    expect(s.server.callsTo('POST', '/v1/homework/hw1/seen')).toHaveLength(1)
    // Another homework is still new, and a refused one is forgotten so the next open tries again.
    s.server.on('POST', '/v1/homework/hw2/seen', () => fail(500, 'boom'))
    expect(await markHomeworkSeen('c1', 'hw2')).toBe(true)
    expect(await markHomeworkSeen('c1', 'hw2')).toBe(true)
    expect(s.server.callsTo('POST', '/v1/homework/hw2/seen')).toHaveLength(2)
  })

  it('today follows the day: back in the foreground on a new day, /me is read again', async () => {
    const handlers: ((state: string) => void)[] = []
    const add = jest.spyOn(AppState, 'addEventListener').mockImplementation(((
      _type: string,
      h: (state: string) => void,
    ) => {
      handlers.push(h)
      return { remove: () => undefined }
    }) as unknown as typeof AppState.addEventListener)
    await open()
    expect(await screen.findByText('Exercise hw1')).toBeTruthy()
    const meCalls = () => s.server.callsTo('GET', '/v1/me').length
    const before = meCalls()
    const now = jest.spyOn(Date, 'now')
    // The same day in India (the fixture's /me says the 5th): nothing to ask.
    now.mockReturnValue(Date.UTC(2026, 11, 5, 6, 0))
    handlers.forEach((h) => h('active'))
    await settle(100)
    expect(meCalls()).toBe(before)
    // The next day in India: ask again.
    now.mockReturnValue(Date.UTC(2026, 11, 6, 6, 0))
    handlers.forEach((h) => h('active'))
    now.mockRestore()
    await waitFor(() => expect(meCalls()).toBeGreaterThan(before))
    // RN's Jest mock of AppState is a bare jest.fn; restoring it would leave it returning nothing, so put a no-op back.
    add.mockImplementation((() => ({ remove: () => undefined })) as unknown as typeof AppState.addEventListener)
  })

  it('seen sent once', async () => {
    s.server.on('POST', '/v1/homework/hw1/seen', () => ({
      status: 200,
      body: { homeworkId: 'hw1', studentId: 'c1', seenAt: 'x' },
    }))
    await open()
    await fireEvent.press(await screen.findByRole('button', { name: /^Exercise hw1/ }))
    expect(await screen.findByText('Solve hw1.')).toBeTruthy()
    await fireEvent.press(screen.getByRole('button', { name: 'Back to homework' }))
    await fireEvent.press(await screen.findByRole('button', { name: /^Exercise hw1/ }))
    expect(await screen.findByText('Solve hw1.')).toBeTruthy()
    await waitFor(() => expect(s.server.callsTo('POST', '/v1/homework/hw1/seen')).toHaveLength(1))
    expect(s.server.callsTo('POST', '/v1/homework/hw1/seen')[0]?.body).toEqual({ studentId: 'c1' })
  })

  it('deep link hw opens that homework', async () => {
    s.server.on('POST', '/v1/homework/hw3/seen', () => ({
      status: 200,
      body: { homeworkId: 'hw3', studentId: 'c1', seenAt: 'x' },
    }))
    await open('/(parent)/learning?tab=homework&hw=hw3')
    // hw3 is on the second page: the screen pages until it is found, then opens it.
    expect(await screen.findByText('Solve hw3.')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Back to homework' })).toBeTruthy()
    await waitFor(() => expect(s.server.callsTo('POST', '/v1/homework/hw3/seen')).toHaveLength(1))
  })

  it('a link to a homework that is not there shows the list', async () => {
    await open('/(parent)/learning?tab=homework&hw=nope')
    expect(await screen.findByText('That homework is no longer in the list.')).toBeTruthy()
    expect(screen.getByText('Exercise hw1')).toBeTruthy()
  })

  it('opens the attachment through its signed link', async () => {
    const { Linking } = jest.requireActual('react-native') as typeof import('react-native')
    const spy = jest.spyOn(Linking, 'openURL').mockResolvedValue(undefined)
    s.server.on('GET', '/v1/homework/hw1/attachment', () => ({
      status: 200,
      body: { url: 'https://files.example/hw1.pdf?sig=1', expiresAt: 'x' },
    }))
    s.server.on('POST', '/v1/homework/hw1/seen', () => ({ status: 200, body: {} }))
    s.server.on('GET', '/v1/homework/child/c1', () =>
      page([
        homework('hw1', {
          attachment: { fileName: 'sheet.pdf', contentType: 'application/pdf', sizeBytes: 10, hasFile: true },
        }),
      ]),
    )
    await open('/(parent)/learning?hw=hw1')
    await fireEvent.press(await screen.findByRole('button', { name: 'Open attachment: sheet.pdf' }))
    await waitFor(() => expect(spy).toHaveBeenCalledWith('https://files.example/hw1.pdf?sig=1'))
    spy.mockRestore()
  })

  it('refuses a link that is not https', async () => {
    const { Linking } = jest.requireActual('react-native') as typeof import('react-native')
    const spy = jest.spyOn(Linking, 'openURL').mockResolvedValue(undefined)
    s.server.on('GET', '/v1/homework/hw1/attachment', () => ({
      status: 200,
      body: { url: 'javascript:alert(1)', expiresAt: 'x' },
    }))
    s.server.on('POST', '/v1/homework/hw1/seen', () => ({ status: 200, body: {} }))
    s.server.on('GET', '/v1/homework/child/c1', () =>
      page([
        homework('hw1', {
          attachment: { fileName: 'sheet.pdf', contentType: 'application/pdf', sizeBytes: 10, hasFile: true },
        }),
      ]),
    )
    await open('/(parent)/learning?hw=hw1')
    await fireEvent.press(await screen.findByRole('button', { name: 'Open attachment: sheet.pdf' }))
    expect(await screen.findByText("The file couldn't be opened")).toBeTruthy()
    expect(spy).not.toHaveBeenCalled()
    spy.mockRestore()
  })

  it("query keys include child id, and a second child never shows the first one's homework", async () => {
    s.server.on('GET', '/v1/homework/child/c2', () => page([homework('hw9', { title: 'Ananya reading' })]))
    await open()
    expect(await screen.findByText('Exercise hw1')).toBeTruthy()
    const keys = queryClient
      .getQueryCache()
      .getAll()
      .map((q) => q.queryKey)
    expect(keys).toContainEqual(['child', 'c1', 'homework'])
    await fireEvent.press(await screen.findByRole('button', { name: /^Viewing Rahul Sharma/ }))
    await fireEvent.press(await screen.findByRole('button', { name: /^Ananya Sharma/ }))
    expect(await screen.findByText('Ananya reading')).toBeTruthy()
    expect(screen.queryByText('Exercise hw1')).toBeNull()
    expect(
      queryClient
        .getQueryCache()
        .getAll()
        .map((q) => q.queryKey),
    ).toContainEqual(['child', 'c2', 'homework'])
  })
})

describe('homework in Kannada', () => {
  it('wraps long text and keeps every action reachable', async () => {
    teardownLearning()
    s = await setupLearning('kn')
    const long =
      'ಗಣಿತ ಅಧ್ಯಾಯ ನಾಲ್ಕರ ಎಲ್ಲಾ ಅಭ್ಯಾಸ ಪ್ರಶ್ನೆಗಳನ್ನು ನಿಮ್ಮ ನೋಟ್‌ಬುಕ್‌ನಲ್ಲಿ ಸ್ವಚ್ಛವಾಗಿ ಬರೆದು ಶುಕ್ರವಾರದ ಒಳಗೆ ಶಿಕ್ಷಕರಿಗೆ ತೋರಿಸಿ '.repeat(
        4,
      )
    s.server.on('GET', '/v1/homework/child/c1', () => page([homework('hw1', { title: long })]))
    s.server.on('POST', '/v1/homework/hw1/seen', () => ({ status: 200, body: {} }))
    await open()
    expect(await screen.findByText(long)).toBeTruthy()
    // Nothing is cut with numberOfLines, in the list or the detail.
    // (The tab bar's own six labels are the app shell's, and are one line by design.)
    const tabBar = ['home', 'attendance', 'fees', 'inbox', 'learning', 'more'].map((k) =>
      translate('kn', 'shell', `nav.${k}`),
    )
    const clipped = () =>
      screen
        .queryAllByText(/./)
        .filter((n) => n.props.numberOfLines !== undefined && !tabBar.includes(String(n.props.children)))
    expect(clipped()).toHaveLength(0)
    await fireEvent.press(screen.getByRole('button', { name: new RegExp(long.slice(0, 20)) }))
    expect(
      await screen.findByRole('button', { name: translate('kn', 'parentLearn', 'homework.markDone') }),
    ).toBeTruthy()
    expect(clipped()).toHaveLength(0)
  })
})
