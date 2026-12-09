import { fireEvent, renderRouter, screen, waitFor } from 'expo-router/testing-library'
import { gate, query, setUpFamily, tearDown, type Server } from './helpers/inbox'

// Each test renders the whole app (expo-router), which is slow when the suite runs in parallel.
jest.setTimeout(90_000)

let server: Server

const NEW_QUERY = query({
  id: 'q31',
  number: 1031,
  category: 'Transport',
  status: 'open',
  raisedAt: '2026-09-10T07:40:00.000Z',
  updatedAt: '2026-09-10T07:40:00.000Z',
  messages: [
    {
      id: 'q31-m1',
      from: 'parent',
      author: 'Suresh Sharma',
      text: 'The bus was late three days this week.',
      sentAt: '2026-09-10T07:40:00.000Z',
    },
  ],
})

async function raise(text = 'The bus was late three days this week.') {
  await fireEvent.press(await screen.findByRole('button', { name: 'Raise a query' }))
  await fireEvent.press(await screen.findByRole('radio', { name: 'Transport' }))
  await fireEvent.changeText(screen.getByLabelText('Your message'), text)
}

beforeEach(async () => {
  server = await setUpFamily()
})
afterEach(tearDown)

describe('queries', () => {
  it('lists the selected child’s queries, latest update first', async () => {
    await renderRouter('./app', { initialUrl: '/inbox?tab=queries' })
    await screen.findByTestId('query-q24')
    const rows = screen.getAllByTestId(/^query-/).map((n) => n.props.testID as string)
    expect(rows).toEqual(['query-q24', 'query-q21'])
    // Ananya's query is under Ananya only.
    expect(screen.queryByTestId('query-q30')).toBeNull()
  })

  it('raise query then it lists first', async () => {
    server.on('POST', '/v1/queries', () => {
      server.state.queries.unshift(NEW_QUERY)
      return { status: 201, body: NEW_QUERY }
    })
    await renderRouter('./app', { initialUrl: '/inbox?tab=queries' })
    await raise()
    await fireEvent.press(screen.getByRole('button', { name: 'Raise query' }))
    // It opens, as on the web.
    expect(await screen.findByText('Q-1031 · Transport')).toBeTruthy()
    const [call] = server.callsTo('POST', '/v1/queries')
    expect(call?.body).toEqual({
      studentId: 'c1',
      category: 'Transport',
      text: 'The bus was late three days this week.',
    })
    expect(call?.headers['idempotency-key']).toBeTruthy()

    await fireEvent.press(screen.getByRole('button', { name: 'Back' }))
    await screen.findByTestId('query-q31')
    expect(screen.getAllByTestId(/^query-/)[0]?.props.testID).toBe('query-q31')
  })

  it('asks for a category and a sentence before sending', async () => {
    await renderRouter('./app', { initialUrl: '/inbox?tab=queries' })
    await fireEvent.press(await screen.findByRole('button', { name: 'Raise a query' }))
    await fireEvent.changeText(screen.getByLabelText('Your message'), 'Bus?')
    await fireEvent.press(screen.getByRole('button', { name: 'Raise query' }))
    expect(screen.getByText('Choose a category.')).toBeTruthy()
    expect(screen.getByText('Describe your query in a sentence or two.')).toBeTruthy()
    expect(server.callsTo('POST', '/v1/queries')).toHaveLength(0)
  })

  it('reply appends', async () => {
    server.on('POST', '/v1/queries/q24/messages', () => {
      const message = {
        id: 'q24-m2',
        from: 'parent' as const,
        author: 'Suresh Sharma',
        text: 'Any update on this?',
        sentAt: '2026-09-10T07:40:00.000Z',
      }
      const q = server.state.queries.find((x) => x.id === 'q24')!
      q.messages.push(message)
      q.updatedAt = message.sentAt
      return { status: 201, body: { ...q, messages: [message] } }
    })
    await renderRouter('./app', { initialUrl: '/inbox?tab=queries' })
    await fireEvent.press(await screen.findByTestId('query-q24'))
    await fireEvent.changeText(screen.getByLabelText('Add a reply'), 'Any update on this?')
    await fireEvent.press(screen.getByRole('button', { name: 'Send reply' }))
    expect(await screen.findByText('Any update on this?')).toBeTruthy()
    expect(screen.getByText('Term 3 receipt is missing.')).toBeTruthy()
    expect(server.callsTo('POST', '/v1/queries/q24/messages')[0]?.body).toEqual({ text: 'Any update on this?' })
  })

  it('a resolved query takes no reply', async () => {
    await renderRouter('./app', { initialUrl: '/inbox?tab=queries' })
    await fireEvent.press(await screen.findByTestId('query-q21'))
    expect(await screen.findByText('This query is resolved. Raise a new query if you need more help.')).toBeTruthy()
    expect(screen.queryByLabelText('Add a reply')).toBeNull()
  })

  it('double tap sends one request', async () => {
    const answer = gate()
    server.on('POST', '/v1/queries', async () => {
      await answer.wait
      server.state.queries.unshift(NEW_QUERY)
      return { status: 201, body: NEW_QUERY }
    })
    await renderRouter('./app', { initialUrl: '/inbox?tab=queries' })
    await raise()
    const submit = screen.getByRole('button', { name: 'Raise query' })
    // The second tap lands while the first is still on its way.
    await fireEvent.press(submit)
    await fireEvent.press(submit)
    await waitFor(() => expect(server.callsTo('POST', '/v1/queries')).toHaveLength(1))
    answer.open()
    expect(await screen.findByText('Q-1031 · Transport')).toBeTruthy()
    expect(server.callsTo('POST', '/v1/queries')).toHaveLength(1)
  })
})
