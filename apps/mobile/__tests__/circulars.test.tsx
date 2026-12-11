import { act, fireEvent, renderRouter, screen, waitFor } from 'expo-router/testing-library'
import * as WebBrowser from 'expo-web-browser'
import { BackHandler } from 'react-native'
import { usePrefs } from '../src/store/prefs'
import { LONG_KN_TITLE, circular, setUpFamily, tearDown, type Server } from './helpers/inbox'

jest.mock('expo-web-browser', () => ({ openBrowserAsync: jest.fn(async () => ({ type: 'opened' })) }))

// Each test renders the whole app (expo-router), which is slow when the suite runs in parallel.
jest.setTimeout(90_000)

let server: Server

beforeEach(async () => {
  server = await setUpFamily()
  server.on('POST', '/v1/circulars/cir-1/read', () => ({
    status: 200,
    body: { id: 'cir-1', readAt: '2026-09-10T07:40:00Z' },
  }))
})
afterEach(tearDown)

describe('circulars', () => {
  it('unread dot clears when opened', async () => {
    await renderRouter('./app', { initialUrl: '/inbox' })
    expect(await screen.findByTestId('unread-dot-cir-1')).toBeTruthy()
    // The badge counts the unread circular plus Priya's unread message.
    await waitFor(() => expect(screen.getByRole('button', { name: /^Inbox, 2 unread/ })).toBeTruthy())

    await fireEvent.press(screen.getByTestId('circular-cir-1'))
    expect(await screen.findByText('Dear parent, the PTM is on Saturday. Book a slot in the app.')).toBeTruthy()
    await waitFor(() => expect(server.callsTo('POST', '/v1/circulars/cir-1/read')).toHaveLength(1))
    expect(server.callsTo('POST', '/v1/circulars/cir-1/read')[0]?.headers['idempotency-key']).toBeTruthy()

    await fireEvent.press(screen.getByRole('button', { name: 'Back' }))
    await screen.findByTestId('circular-cir-1')
    expect(screen.queryByTestId('unread-dot-cir-1')).toBeNull()
    await waitFor(() => expect(screen.getByRole('button', { name: /^Inbox, 1 unread/ })).toBeTruthy())
  })

  it('a refused read leaves the circular unread and says why', async () => {
    server.on('POST', '/v1/circulars/cir-1/read', () => ({
      status: 403,
      body: { error: { code: 'forbidden', message: 'Not yours.' } },
    }))
    await renderRouter('./app', { initialUrl: '/inbox' })
    await fireEvent.press(await screen.findByTestId('circular-cir-1'))
    expect(await screen.findByText('Not yours.')).toBeTruthy()
    await fireEvent.press(screen.getByRole('button', { name: 'Back' }))
    expect(await screen.findByTestId('unread-dot-cir-1')).toBeTruthy()
    // Tried once, not again and again.
    expect(server.callsTo('POST', '/v1/circulars/cir-1/read')).toHaveLength(1)
  })

  it('opening deep link id shows that circular', async () => {
    await renderRouter('./app', { initialUrl: '/inbox?tab=circulars&id=cir-1' })
    expect(await screen.findByText('PTM on Saturday')).toBeTruthy()
    expect(screen.getByText('Dear parent, the PTM is on Saturday. Book a slot in the app.')).toBeTruthy()
    await waitFor(() => expect(server.callsTo('POST', '/v1/circulars/cir-1/read')).toHaveLength(1))
  })

  it('a link to a circular that is not theirs shows nothing of it', async () => {
    await renderRouter('./app', { initialUrl: '/inbox?tab=circulars&id=someone-elses' })
    expect(await screen.findByText('This is no longer in your Inbox.')).toBeTruthy()
    await fireEvent.press(screen.getByRole('button', { name: 'Back' }))
    expect(await screen.findByTestId('circular-cir-1')).toBeTruthy()
  })

  it('a link to a sibling’s circular selects that child and fills the translation for them', async () => {
    Object.assign(
      server.state.inbox.entries.find((c) => c.id === 'cir-2')!,
      {
        templateId: 'tpl-picnic',
        translations: { hi: '{student_name} ({class}) की पिकनिक है।', kn: '{student_name} ({class}) ಅವರ ಪಿಕ್ನಿಕ್.' },
      },
    )
    expect(usePrefs.getState().selectedChildId).toBe('c1')
    await renderRouter('./app', { initialUrl: '/inbox?tab=circulars&id=cir-2' })
    expect(await screen.findByText('Class 6 picnic')).toBeTruthy()
    expect(usePrefs.getState().selectedChildId).toBe('c2')
    await fireEvent.press(screen.getByRole('button', { name: 'हिन्दी' }))
    expect(await screen.findByText('Ananya Sharma (6-B) की पिकनिक है।')).toBeTruthy()
  })

  it('Android back closes a circular only while the Inbox is in front', async () => {
    type Handler = Parameters<typeof BackHandler.addEventListener>[1]
    const listeners = new Set<Handler>()
    const spy = jest.spyOn(BackHandler, 'addEventListener').mockImplementation((_event, handler) => {
      listeners.add(handler)
      return { remove: () => void listeners.delete(handler) }
    })
    // As Android does: the newest listener first, until one takes the press.
    const pressBack = () => [...listeners].reverse().some((handler) => handler({} as Parameters<Handler>[0]) === true)

    await renderRouter('./app', { initialUrl: '/inbox?tab=circulars&id=cir-1' })
    expect(await screen.findByText('PTM on Saturday')).toBeTruthy()
    await fireEvent.press(screen.getByRole('button', { name: /^Home/ }))
    await act(async () => void pressBack())
    // Back on the Inbox, the circular is still open: the press on Home was not the Inbox's to take.
    await fireEvent.press(screen.getByRole('button', { name: /^Inbox/ }))
    expect(await screen.findByText('Dear parent, the PTM is on Saturday. Book a slot in the app.')).toBeTruthy()
    // In front, it is: back to the list.
    let taken = false
    await act(async () => void (taken = pressBack()))
    expect(taken).toBe(true)
    expect(await screen.findByTestId('circular-cir-3')).toBeTruthy()
    spy.mockRestore()
  })

  it('a file link that is not https is not opened', async () => {
    jest.mocked(WebBrowser.openBrowserAsync).mockClear()
    server.on('GET', '/v1/circulars/cir-1/attachment', () => ({
      status: 200,
      body: { url: 'http://files.example/PTM.pdf', expiresAt: '2026-09-10T08:00:00Z' },
    }))
    await renderRouter('./app', { initialUrl: '/inbox?tab=circulars&id=cir-1' })
    await fireEvent.press(await screen.findByRole('button', { name: 'Open the file: PTM-schedule.pdf' }))
    await waitFor(() => expect(server.callsTo('GET', '/v1/circulars/cir-1/attachment')).toHaveLength(1))
    expect(await screen.findByText('Something went wrong. Please try again.')).toBeTruthy()
    expect(WebBrowser.openBrowserAsync).not.toHaveBeenCalled()
  })

  it('attachment opens browser with fetched url', async () => {
    const url = 'https://files.zocampus.in/signed/PTM-schedule.pdf?sig=abc'
    server.on('GET', '/v1/circulars/cir-1/attachment', () => ({
      status: 200,
      body: { url, expiresAt: '2026-09-10T08:00:00Z' },
    }))
    await renderRouter('./app', { initialUrl: '/inbox?tab=circulars&id=cir-1' })
    await fireEvent.press(await screen.findByRole('button', { name: 'Open the file: PTM-schedule.pdf' }))
    await waitFor(() => expect(WebBrowser.openBrowserAsync).toHaveBeenCalledWith(url))
    expect(server.callsTo('GET', '/v1/circulars/cir-1/attachment')).toHaveLength(1)
  })

  it('shows only the selected child’s circulars, and follows a switch', async () => {
    await renderRouter('./app', { initialUrl: '/inbox' })
    expect(await screen.findByTestId('circular-cir-1')).toBeTruthy()
    expect(screen.getByTestId('circular-cir-3')).toBeTruthy()
    expect(screen.queryByTestId('circular-cir-2')).toBeNull()
    await act(async () => usePrefs.getState().setSelectedChildId('c2'))
    expect(await screen.findByTestId('circular-cir-2')).toBeTruthy()
    expect(screen.queryByTestId('circular-cir-3')).toBeNull()
  })

  it('Translate fills the template for the family; Show original goes back', async () => {
    await renderRouter('./app', { initialUrl: '/inbox?tab=circulars&id=cir-1' })
    await fireEvent.press(await screen.findByRole('button', { name: 'हिन्दी' }))
    expect(await screen.findByText('Rahul Sharma (10-A) की PTM शनि, 12 सित॰ को है।')).toBeTruthy()
    expect(screen.getByText("Translated from the school's message template")).toBeTruthy()
    await fireEvent.press(screen.getByRole('button', { name: 'Show original' }))
    expect(await screen.findByText('Dear parent, the PTM is on Saturday. Book a slot in the app.')).toBeTruthy()
  })

  it('offers no Telugu when the server sent no Telugu text', async () => {
    // CIRCULARS' cir-1 carries hi and kn only (a server from before Telugu): no Telugu button.
    await renderRouter('./app', { initialUrl: '/inbox?tab=circulars&id=cir-1' })
    expect(await screen.findByRole('button', { name: 'हिन्दी' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'తెలుగు' })).toBeNull()
  })

  it('reads a circular in Telugu', async () => {
    const entry = server.state.inbox.entries.find((c) => c.id === 'cir-1')!
    entry.translations = { ...entry.translations!, te: '{student_name} ({class}) PTM {date} న.' }
    await renderRouter('./app', { initialUrl: '/inbox?tab=circulars&id=cir-1' })
    await fireEvent.press(await screen.findByRole('button', { name: 'తెలుగు' }))
    expect(await screen.findByText(/^Rahul Sharma \(10-A\) PTM శని, 12 సెప్టెం/)).toBeTruthy()
  })

  it('long kannada title wraps', async () => {
    server = await setUpFamily({ language: 'kn' })
    server.on('GET', '/v1/circulars/inbox', () => ({
      status: 200,
      body: {
        entries: [
          circular({
            id: 'cir-long',
            title: LONG_KN_TITLE,
            unread: true,
            attachment: {
              fileName: 'ವೇಳಾಪಟ್ಟಿ-ಪೋಷಕ-ಶಿಕ್ಷಕರ-ಸಭೆ-ಸೆಪ್ಟೆಂಬರ್-2026.pdf',
              contentType: 'application/pdf',
              sizeBytes: 1,
              hasFile: true,
            },
          }),
        ],
        unread: 1,
      },
    }))
    server.on('POST', '/v1/circulars/cir-long/read', () => ({
      status: 200,
      body: { id: 'cir-long', readAt: '2026-09-10T07:40:00Z' },
    }))
    await renderRouter('./app', { initialUrl: '/inbox?tab=circulars&id=cir-long' })
    const titles = await screen.findAllByText(LONG_KN_TITLE)
    for (const node of titles) {
      // Never cut to a number of lines: it wraps.
      expect(node.props.numberOfLines).toBeUndefined()
    }
    // The file's action is still there, under the full title, in Kannada.
    expect(screen.getByRole('button', { name: /^ಫೈಲ್ ತೆರೆಯಿರಿ: / })).toBeTruthy()
  })
})
