import AsyncStorage from '@react-native-async-storage/async-storage'
import { fireEvent, renderRouter, screen, waitFor } from 'expo-router/testing-library'
import * as WebBrowser from 'expo-web-browser'
import type { MyPrivacy, PrivacyRequest } from '@shared/privacy'
import { CACHE_KEY, queryClient } from '../src/api/queryClient'
import { clearTokens, readTokens, saveTokens } from '../src/api/tokens'
import { MY_PRIVACY_KEY, pendingQuestions } from '../src/data/privacy'
import { usePrefs } from '../src/store/prefs'
import { appTokens, fakeServer } from './helpers/fakeServer'

jest.mock('expo-web-browser', () => ({ openBrowserAsync: jest.fn(async () => ({ type: 'opened' })) }))

const AARAMBH = { subdomain: 'aarambh', name: 'Aarambh Public School' }
jest.setTimeout(90_000)

let server: ReturnType<typeof fakeServer>

const NOTICE = { version: 'draft-1', status: 'draft' as const }
const answered = {
  decision: 'granted' as const,
  decidedAt: '2026-12-01T00:00:00Z',
  method: 'app' as const,
  noticeVersion: 'draft-1',
}

function privacy(over: Partial<MyPrivacy> = {}): MyPrivacy {
  return {
    notice: NOTICE,
    purposes: ['photographs', 'sms'],
    mine: {},
    children: [{ studentId: 'c1', name: 'Rahul Sharma', consents: {}, effect: {} }],
    pending: true,
    officer: null,
    responseTargetDays: 30,
    ...over,
  }
}

const ANSWERED = privacy({
  pending: false,
  mine: { sms: answered },
  children: [{ studentId: 'c1', name: 'Rahul Sharma', consents: { photographs: answered }, effect: {} }],
})

function request(over: Partial<PrivacyRequest> = {}): PrivacyRequest {
  return {
    id: 'r1',
    ref: 'DR-1',
    kind: 'correction',
    status: 'open',
    student: null,
    guardian: null,
    raisedVia: 'app',
    raisedByName: 'Suresh Sharma',
    raisedAt: '2026-12-05T04:00:00Z',
    dueOn: '2027-01-04',
    overdue: false,
    details: 'Wrong spelling',
    response: null,
    handledByName: null,
    closedAt: null,
    export: null,
    erasure: null,
    ...over,
  }
}

beforeEach(async () => {
  await AsyncStorage.clear()
  await clearTokens()
  queryClient.clear()
  usePrefs.setState({ language: 'en', school: AARAMBH, role: 'parent', roles: ['parent'], selectedChildId: null })
  await saveTokens(appTokens(1, 'parent'))
  server = fakeServer()
  server.on('GET', '/v1/app/config', () => ({ status: 200, body: { minVersionCode: 1 } }))
  server.on('GET', '/v1/me', () => ({
    status: 200,
    body: {
      user: { id: 'u1', name: 'Suresh Sharma', phone: '9876543210', email: null },
      school: AARAMBH,
      roles: [{ role: 'parent', scope: 'own_children' }],
      activeRole: 'parent',
      staff: null,
      children: [{ id: 'c1', admissionNo: 'APS-1', name: 'Rahul Sharma' }],
      permissions: {},
      session: { method: 'otp', expiresAt: '2027-12-05T00:00:00Z', idleExpiresAt: '2027-06-05T00:00:00Z' },
    },
  }))
  server.on('GET', '/v1/students', () => ({ status: 200, body: { items: [], total: 0, page: 1, limit: 100 } }))
  server.on('GET', '/v1/notifications/unread-count', () => ({ status: 200, body: { unread: 0 } }))
  server.on('GET', '/v1/privacy/contact', () => ({
    status: 200,
    body: { officer: { name: 'Ms Rao', email: 'rao@school.in', phone: null } },
  }))
  globalThis.fetch = server.fetch as unknown as typeof fetch
})

afterEach(() => queryClient.clear())

/** Starts at Home (the launch gate's own route) and opens Profile & settings (the old More) from the header avatar. */
async function openMore(hello = "Rahul's day", more: RegExp | string = 'Profile & settings') {
  const r = await renderRouter('./app', { initialUrl: '/(parent)' })
  await screen.findByText(hello)
  await fireEvent.press(screen.getByRole('button', { name: more }))
  await waitFor(() => expect(r.getPathname()).toBe('/more'))
  return r
}

/** Opens Privacy the way a parent does: Profile & settings, then the Privacy row. */
async function openPrivacy(hello?: string, more?: RegExp | string, row: RegExp = /^My data and privacy/) {
  const r = await openMore(hello, more)
  await fireEvent.press(await screen.findByRole('button', { name: row }))
  await waitFor(() => expect(r.getPathname()).toBe('/more/privacy'))
  return r
}

describe('pendingQuestions', () => {
  it('asks each child first, then the parent, and skips answers under the current notice', () => {
    expect(pendingQuestions(privacy()).map((q) => q.key)).toEqual(['photographs:c1', 'sms'])
    expect(pendingQuestions(ANSWERED)).toEqual([])
    // An answer to an older notice is asked again.
    const old = privacy({ mine: { sms: { ...answered, noticeVersion: 'draft-0' } } })
    expect(pendingQuestions(old).map((q) => q.key)).toContain('sms')
  })
})

describe('consent gate', () => {
  it('unanswered notice blocks tabs until saved', async () => {
    let saved = false
    server.on('GET', '/v1/privacy/me', () => ({ status: 200, body: saved ? ANSWERED : privacy() }))
    server.on('PUT', '/v1/privacy/me/consents', () => {
      saved = true
      return { status: 200, body: ANSWERED }
    })
    await renderRouter('./app', { initialUrl: '/(parent)' })
    expect(await screen.findByText('Before you continue')).toBeTruthy()
    // The draft label and the notice's own wording are shown, and no tab is.
    expect(screen.getByText('Draft: needs lawyer review')).toBeTruthy()
    expect(screen.getByText('Photographs')).toBeTruthy()
    expect(screen.queryByText("Rahul's day")).toBeNull()
    expect(screen.queryByRole('button', { name: /^Fees/ })).toBeNull()

    // Saving with a question open sends nothing.
    await fireEvent.press(screen.getByRole('button', { name: 'Save my choices' }))
    expect(screen.getAllByText('Choose yes or no for each one.').length).toBe(2)
    expect(server.callsTo('PUT', '/v1/privacy/me/consents')).toHaveLength(0)

    const yes = screen.getAllByRole('radio', { name: 'Yes, I agree' })
    await fireEvent.press(yes[0]!)
    await fireEvent.press(screen.getAllByRole('radio', { name: 'No' })[1]!)
    await fireEvent.press(screen.getByRole('button', { name: 'Save my choices' }))

    expect(await screen.findByText("Rahul's day")).toBeTruthy()
    const put = server.callsTo('PUT', '/v1/privacy/me/consents')
    expect(put).toHaveLength(1)
    expect(put[0]!.body).toEqual({
      noticeVersion: 'draft-1',
      language: 'en',
      answers: [
        { purpose: 'photographs', studentId: 'c1', granted: true },
        { purpose: 'sms', granted: false },
      ],
    })
    expect(put[0]!.headers['idempotency-key']).toBeTruthy()
  })

  it('answered notice passes through', async () => {
    server.on('GET', '/v1/privacy/me', () => ({ status: 200, body: ANSWERED }))
    await renderRouter('./app', { initialUrl: '/(parent)' })
    expect(await screen.findByText("Rahul's day")).toBeTruthy()
    expect(screen.queryByText('Before you continue')).toBeNull()
  })

  it('shows the notice in the active language', async () => {
    usePrefs.setState({ language: 'hi' })
    server.on('GET', '/v1/privacy/me', () => ({ status: 200, body: privacy() }))
    await renderRouter('./app', { initialUrl: '/(parent)' })
    expect(await screen.findByText('स्कूल आपके बच्चे की जानकारी का उपयोग कैसे करता है')).toBeTruthy()
  })
})

describe('privacy screen', () => {
  it('raise and withdraw request', async () => {
    let list: PrivacyRequest[] = []
    server.on('GET', '/v1/privacy/me', () => ({ status: 200, body: ANSWERED }))
    server.on('GET', '/v1/privacy/me/requests', () => ({ status: 200, body: { requests: list } }))
    server.on('POST', '/v1/privacy/me/requests', () => {
      list = [request()]
      return { status: 201, body: request() }
    })
    server.on('POST', '/v1/privacy/me/requests/r1/withdraw', () => ({
      status: 200,
      body: request({ status: 'withdrawn' }),
    }))
    await openPrivacy()
    await fireEvent.press(await screen.findByRole('button', { name: 'New request' }))

    await fireEvent.press(screen.getByRole('radio', { name: 'Correct my data' }))
    // A correction needs words; nothing is sent without them.
    await fireEvent.press(screen.getByRole('button', { name: 'Send request' }))
    expect(await screen.findByText('Write a few words so the school knows what you need.')).toBeTruthy()
    expect(server.callsTo('POST', '/v1/privacy/me/requests')).toHaveLength(0)

    await fireEvent.changeText(screen.getByLabelText('Details'), 'Wrong spelling')
    await fireEvent.press(screen.getByRole('button', { name: 'Send request' }))
    expect(await screen.findByText('DR-1 · Correct my data')).toBeTruthy()
    const raised = server.callsTo('POST', '/v1/privacy/me/requests')
    expect(raised).toHaveLength(1)
    expect(raised[0]!.body).toEqual({ kind: 'correction', details: 'Wrong spelling' })
    expect(raised[0]!.headers['idempotency-key']).toBeTruthy()

    await fireEvent.press(screen.getByRole('button', { name: 'Withdraw request' }))
    await waitFor(() => expect(server.callsTo('POST', '/v1/privacy/me/requests/r1/withdraw')).toHaveLength(1))
    expect(await screen.findByText('Withdrawn')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Withdraw request' })).toBeNull()
  })

  it('opens a ready export in the browser and shows the grievance officer', async () => {
    const ready = request({
      kind: 'access',
      status: 'completed',
      export: {
        status: 'ready',
        parts: [{ name: 'data.zip', sizeBytes: 2_000_000 }],
        expiresAt: '2026-12-12T00:00:00Z',
      } as PrivacyRequest['export'],
    })
    server.on('GET', '/v1/privacy/me', () => ({ status: 200, body: ANSWERED }))
    server.on('GET', '/v1/privacy/me/requests', () => ({ status: 200, body: { requests: [ready] } }))
    server.on('POST', '/v1/privacy/me/requests/r1/export-link', () => ({
      status: 200,
      body: { url: 'https://files.example/x', expiresAt: '2026-12-05T10:05:00Z' },
    }))
    await openPrivacy()
    expect(await screen.findByText('Ms Rao')).toBeTruthy()
    await fireEvent.press(await screen.findByRole('button', { name: /^Download data\.zip/ }))
    await waitFor(() => expect(WebBrowser.openBrowserAsync).toHaveBeenCalledWith('https://files.example/x'))
    expect(server.callsTo('POST', '/v1/privacy/me/requests/r1/export-link')[0]!.body).toEqual({ part: 0 })
  })
})

describe('privacy screen safety and wording', () => {
  const readyExport = request({
    kind: 'access',
    status: 'completed',
    export: {
      status: 'ready',
      parts: [{ name: 'data.zip', sizeBytes: 2_000_000 }],
      expiresAt: '2026-12-12T00:00:00Z',
    } as PrivacyRequest['export'],
  })

  it('does not open a download link that is not https', async () => {
    server.on('GET', '/v1/privacy/me', () => ({ status: 200, body: ANSWERED }))
    server.on('GET', '/v1/privacy/me/requests', () => ({ status: 200, body: { requests: [readyExport] } }))
    server.on('POST', '/v1/privacy/me/requests/r1/export-link', () => ({
      status: 200,
      body: { url: 'http://files.example/x', expiresAt: '2026-12-05T10:05:00Z' },
    }))
    ;(WebBrowser.openBrowserAsync as jest.Mock).mockClear()
    await openPrivacy()
    await fireEvent.press(await screen.findByRole('button', { name: /^Download data.zip/ }))
    await waitFor(() => expect(server.callsTo('POST', '/v1/privacy/me/requests/r1/export-link')).toHaveLength(1))
    expect(await screen.findByText('The download could not start. Try again.')).toBeTruthy()
    expect(WebBrowser.openBrowserAsync).not.toHaveBeenCalled()
  })

  it('shows the offline message when the privacy data cannot be fetched', async () => {
    let offline = false
    server.on('GET', '/v1/privacy/me', () => {
      if (offline) throw new TypeError('Network request failed')
      return { status: 200, body: ANSWERED }
    })
    await openPrivacy()
    offline = true
    void queryClient.invalidateQueries({ queryKey: MY_PRIVACY_KEY })
    expect(
      await screen.findByText('Could not reach ZoCampus. Check your connection.', {}, { timeout: 15_000 }),
    ).toBeTruthy()
  })

  it('renders the gate and the privacy screen in Kannada without losing any action', async () => {
    usePrefs.setState({ language: 'kn' })
    server.on('GET', '/v1/privacy/me', () => ({ status: 200, body: privacy() }))
    await renderRouter('./app', { initialUrl: '/(parent)' })
    expect(await screen.findByText('ಮುಂದುವರಿಯುವ ಮೊದಲು')).toBeTruthy()
    // The longest strings still sit on screen as whole text (wrap, never truncated), and the buttons are reachable.
    expect(screen.getByRole('button', { name: 'ನನ್ನ ಆಯ್ಕೆಗಳನ್ನು ಉಳಿಸಿ' })).toBeTruthy()
    expect(screen.getAllByRole('radio', { name: 'ಹೌದು, ನಾನು ಒಪ್ಪುತ್ತೇನೆ' }).length).toBe(2)
    expect(screen.getAllByRole('radio', { name: 'ಬೇಡ' }).length).toBe(2)
    expect(JSON.stringify(screen.toJSON())).not.toContain('numberOfLines')
  })

  it('renders the privacy screen in Kannada', async () => {
    usePrefs.setState({ language: 'kn' })
    server.on('GET', '/v1/privacy/me', () => ({ status: 200, body: ANSWERED }))
    server.on('GET', '/v1/privacy/me/requests', () => ({ status: 200, body: { requests: [] } }))
    await openPrivacy('Rahul ಅವರ ದಿನ', 'ಪ್ರೊಫೈಲ್ ಮತ್ತು ಸೆಟ್ಟಿಂಗ್‌ಗಳು', /^ನನ್ನ ಡೇಟಾ ಮತ್ತು ಗೌಪ್ಯತೆ/)
    expect(await screen.findByText('ನನ್ನ ಡೇಟಾ ಮತ್ತು ಗೌಪ್ಯತೆ')).toBeTruthy()
    expect(
      screen.getByText('ನಿಮ್ಮ ಆಯ್ಕೆಗಳು, ನಿಮ್ಮ ವಿನಂತಿಗಳು ಮತ್ತು ನಿಮ್ಮ ಕುಟುಂಬದ ಮಾಹಿತಿಯ ಬಗ್ಗೆ ಶಾಲೆಯನ್ನು ಸಂಪರ್ಕಿಸುವ ವಿಧಾನ.'),
    ).toBeTruthy()
    expect(await screen.findByRole('button', { name: 'ಹೊಸ ವಿನಂತಿ' })).toBeTruthy()
  })

  it('a consent change retried after a failure reuses its Idempotency-Key', async () => {
    let calls = 0
    server.on('GET', '/v1/privacy/me', () => ({ status: 200, body: ANSWERED }))
    server.on('GET', '/v1/privacy/me/requests', () => ({ status: 200, body: { requests: [] } }))
    server.on('PUT', '/v1/privacy/me/consents', () => {
      calls += 1
      return calls === 1
        ? { status: 500, body: { error: { code: 'internal', message: 'x' } } }
        : { status: 200, body: ANSWERED }
    })
    await openPrivacy()
    const toggle = await screen.findAllByRole('button', { name: /^(Withdraw|Agree)/ })
    await fireEvent.press(toggle[0]!)
    await waitFor(() => expect(server.callsTo('PUT', '/v1/privacy/me/consents')).toHaveLength(1))
    await fireEvent.press((await screen.findAllByRole('button', { name: /^(Withdraw|Agree)/ }))[0]!)
    await waitFor(() => expect(server.callsTo('PUT', '/v1/privacy/me/consents')).toHaveLength(2))
    const [a, b] = server.callsTo('PUT', '/v1/privacy/me/consents')
    expect(a!.headers['idempotency-key']).toBeTruthy()
    expect(b!.headers['idempotency-key']).toBe(a!.headers['idempotency-key'])
  })
})

describe('more', () => {
  it('sign out from more clears session', async () => {
    server.on('GET', '/v1/privacy/me', () => ({ status: 200, body: ANSWERED }))
    server.on('POST', '/v1/auth/app/sign-out', () => ({ status: 204 }))
    await AsyncStorage.setItem(CACHE_KEY, '{"clientState":{}}')
    const r = await openMore()
    expect(await screen.findByText('Suresh Sharma')).toBeTruthy()
    expect(screen.getByText('Phone: 9876543210')).toBeTruthy()
    expect(await screen.findByText('Rahul Sharma')).toBeTruthy()
    await fireEvent.press(screen.getByRole('button', { name: 'Sign out' }))
    await waitFor(() => expect(r.getPathname()).toBe('/sign-in'))
    expect(server.callsTo('POST', '/v1/auth/app/sign-out')).toHaveLength(1)
    expect(await readTokens()).toBeNull()
    expect(usePrefs.getState().role).toBeNull()
    expect(await AsyncStorage.getItem(CACHE_KEY)).toBeNull()
    expect(queryClient.getQueryCache().getAll()).toHaveLength(0)
  })

  it('help opens the school help page in the browser', async () => {
    server.on('GET', '/v1/privacy/me', () => ({ status: 200, body: ANSWERED }))
    await openMore()
    await fireEvent.press(await screen.findByRole('button', { name: /^Help/ }))
    expect(WebBrowser.openBrowserAsync).toHaveBeenCalledWith('https://aarambh.staging.zocampus.in/help')
  })
})
