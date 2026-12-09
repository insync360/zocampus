import { act, fireEvent, renderRouter, screen, waitFor } from 'expo-router/testing-library'
import { queryClient } from '../src/api/queryClient'
import { INBOX_KEYS } from '../src/data/inbox'
import { usePrefs } from '../src/store/prefs'
import { gate, setUpFamily, tearDown, type Server } from './helpers/inbox'

// Each test renders the whole app (expo-router), which is slow when the suite runs in parallel.
jest.setTimeout(90_000)

let server: Server

/** The server takes a message into Priya's thread and answers with just that message, as the API does. */
function sentMessage(text: string, id = 'm9') {
  const message = {
    id,
    from: 'parent' as const,
    authorId: 'g1',
    authorName: 'Suresh Sharma',
    text,
    sentAt: '2026-09-10T07:40:00.000Z',
  }
  const th = server.state.threads.threads[0]!
  th.messages.push(message)
  th.lastMessageAt = message.sentAt
  return { status: 201, body: { ...th, messages: [message] } }
}

async function openPriya() {
  await renderRouter('./app', { initialUrl: '/inbox?tab=messages' })
  await fireEvent.press(await screen.findByRole('button', { name: /^Priya Sharma, / }))
  await screen.findByText('Yes, chapters 3 and 4.')
}

const box = () => screen.getByLabelText('Message Priya Sharma')
const sendButton = () => screen.getByRole('button', { name: 'Send' })

beforeEach(async () => {
  server = await setUpFamily()
})
afterEach(tearDown)

describe('messages with the class teacher', () => {
  it('sends and appears in thread', async () => {
    server.on('POST', '/v1/threads/th1/messages', (call) => sentMessage((call.body as { text: string }).text))
    await openPriya()
    // Opening the thread reads it.
    await waitFor(() => expect(server.callsTo('POST', '/v1/threads/th1/read')).toHaveLength(1))

    await fireEvent.changeText(box(), '  Thank you, ma’am.  ')
    await fireEvent.press(sendButton())
    expect(await screen.findByText('Thank you, ma’am.')).toBeTruthy()
    const [call] = server.callsTo('POST', '/v1/threads/th1/messages')
    expect(call?.body).toEqual({ text: 'Thank you, ma’am.' })
    expect(call?.headers['idempotency-key']).toBeTruthy()
    // The earlier conversation is still there, and the box is empty for the next message.
    expect(screen.getByText('Is the test on Monday?')).toBeTruthy()
    expect(box().props.value).toBe('')
  })

  it('a first message starts the thread with the child and the teacher', async () => {
    server.on('POST', '/v1/threads/messages', (call) => {
      const message = {
        id: 'n1',
        from: 'parent' as const,
        authorId: 'g1',
        authorName: 'Suresh Sharma',
        text: (call.body as { text: string }).text,
        sentAt: '2026-09-10T07:40:00.000Z',
      }
      const th = server.state.threads.threads[1]!
      th.id = 'th2'
      th.messages.push(message)
      return { status: 201, body: { ...th, messages: [message] } }
    })
    await renderRouter('./app', { initialUrl: '/inbox?tab=messages' })
    await act(async () => usePrefs.getState().setSelectedChildId('c2'))
    await fireEvent.press(await screen.findByRole('button', { name: /^Farah Siddiqui, / }))
    await fireEvent.changeText(screen.getByLabelText('Message Farah Siddiqui'), 'Ananya is better today.')
    await fireEvent.press(screen.getByRole('button', { name: 'Send' }))
    expect(await screen.findByText('Ananya is better today.')).toBeTruthy()
    expect(server.callsTo('POST', '/v1/threads/messages')[0]?.body).toEqual({
      studentId: 'c2',
      staffId: 's2',
      text: 'Ananya is better today.',
    })
  })

  it('blocks over 2000 characters', async () => {
    await openPriya()
    await fireEvent.changeText(box(), 'a'.repeat(2001))
    expect(screen.getByText('A message can be up to 2000 characters. Shorten it to send.')).toBeTruthy()
    expect(screen.getByText('2001 / 2000')).toBeTruthy()
    expect(sendButton().props.accessibilityState).toMatchObject({ disabled: true })
    await fireEvent.press(sendButton())
    expect(server.callsTo('POST', '/v1/threads/th1/messages')).toHaveLength(0)

    // 2000 exactly is fine.
    await fireEvent.changeText(box(), 'a'.repeat(2000))
    expect(screen.queryByText('A message can be up to 2000 characters. Shorten it to send.')).toBeNull()
    expect(sendButton().props.accessibilityState).toMatchObject({ disabled: false })
  })

  it('outside messaging hours shows note and disables composer', async () => {
    server = await setUpFamily({ canMessageNow: false })
    await openPriya()
    expect(screen.getByText('Messaging opens at 9:00 AM on the next school day.')).toBeTruthy()
    expect(screen.queryByLabelText('Message Priya Sharma')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Send' })).toBeNull()
    expect(screen.getByText('You can message between 9 AM and 5 PM on school days.')).toBeTruthy()
  })

  it('double tap sends one request', async () => {
    const answer = gate()
    server.on('POST', '/v1/threads/th1/messages', async (call) => {
      await answer.wait
      return sentMessage((call.body as { text: string }).text)
    })
    await openPriya()
    await fireEvent.changeText(box(), 'See you at the PTM.')
    const button = sendButton()
    // The second tap lands while the first is still on its way.
    await fireEvent.press(button)
    await fireEvent.press(button)
    await waitFor(() => expect(server.callsTo('POST', '/v1/threads/th1/messages')).toHaveLength(1))
    await fireEvent.press(sendButton())
    answer.open()
    expect(await screen.findByText('See you at the PTM.')).toBeTruthy()
    expect(server.callsTo('POST', '/v1/threads/th1/messages')).toHaveLength(1)
  })

  it('a retry after no answer reuses the idempotency key', async () => {
    let first = true
    server.on('POST', '/v1/threads/th1/messages', (call) => {
      if (first) {
        first = false
        return { status: 503, body: { error: { code: 'service_unavailable', message: 'Busy.' } } }
      }
      return sentMessage((call.body as { text: string }).text)
    })
    await openPriya()
    await fireEvent.changeText(box(), 'Second try.')
    await fireEvent.press(sendButton())
    expect(await screen.findByText(/^Message not sent/)).toBeTruthy()
    // The text stays for another try.
    expect(box().props.value).toBe('Second try.')
    await fireEvent.press(sendButton())
    expect(await screen.findByText('Second try.', { exact: true })).toBeTruthy()
    const calls = server.callsTo('POST', '/v1/threads/th1/messages')
    expect(calls).toHaveLength(2)
    expect(calls[1]?.headers['idempotency-key']).toBe(calls[0]?.headers['idempotency-key'])
  })

  it('a changed message after no answer is a new write with a new key', async () => {
    let first = true
    server.on('POST', '/v1/threads/th1/messages', (call) => {
      if (first) {
        first = false
        return { status: 503, body: { error: { code: 'service_unavailable', message: 'Busy.' } } }
      }
      return sentMessage((call.body as { text: string }).text)
    })
    await openPriya()
    await fireEvent.changeText(box(), 'See you Monday')
    await fireEvent.press(sendButton())
    expect(await screen.findByText(/^Message not sent/)).toBeTruthy()
    await fireEvent.changeText(box(), 'See you on Monday.')
    await fireEvent.press(sendButton())
    expect(await screen.findByText('See you on Monday.', { exact: true })).toBeTruthy()
    const calls = server.callsTo('POST', '/v1/threads/th1/messages')
    expect(calls).toHaveLength(2)
    expect(calls[1]?.headers['idempotency-key']).not.toBe(calls[0]?.headers['idempotency-key'])
  })

  it('a refused read is sent once per opening, not again on every refresh', async () => {
    server.on('POST', '/v1/threads/th1/read', () => ({
      status: 403,
      body: { error: { code: 'forbidden', message: 'Not yours.' } },
    }))
    await openPriya()
    await waitFor(() => expect(server.callsTo('POST', '/v1/threads/th1/read')).toHaveLength(1))
    // Refreshes of the threads (the 60-second poll, a write's refetch) don't send it again.
    const before = server.callsTo('GET', '/v1/threads').length
    for (let i = 1; i <= 3; i++) {
      await act(async () => void queryClient.invalidateQueries({ queryKey: INBOX_KEYS.threads }))
      await waitFor(() => expect(server.callsTo('GET', '/v1/threads').length).toBeGreaterThanOrEqual(before + i))
    }
    // Given time to come round again, it doesn't: still one.
    await expect(
      waitFor(() => expect(server.callsTo('POST', '/v1/threads/th1/read').length).toBeGreaterThan(1), {
        timeout: 1500,
      }),
    ).rejects.toThrow()
    expect(server.callsTo('POST', '/v1/threads/th1/read')).toHaveLength(1)
    // The count is back on the list, and opening the thread again tries once more.
    await fireEvent.press(screen.getByRole('button', { name: 'Back' }))
    await fireEvent.press(await screen.findByRole('button', { name: /^Priya Sharma, .*, 1$/ }))
    await waitFor(() => expect(server.callsTo('POST', '/v1/threads/th1/read')).toHaveLength(2))
  })
})
