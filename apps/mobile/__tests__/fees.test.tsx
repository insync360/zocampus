// Task F1: the parent's Fees tab (account summary, instalments, history, receipts, the online switch).
import AsyncStorage from '@react-native-async-storage/async-storage'
import { configure, fireEvent, screen, within } from '@testing-library/react-native'
import ParentFees from '../app/(parent)/fees/index'
import { clearTokens, saveTokens } from '../src/api/tokens'
import { duePill, feeAccountKey, istToday, nextDue, paidPercent, totalDuePaise } from '../src/data/fees'
import { prefsReady, usePrefs } from '../src/store/prefs'
import { appTokens, fakeServer } from './helpers/fakeServer'
import { AARAMBH, account, instalment, receipt, renderScreen, serveParent } from './helpers/feeFixtures'

jest.setTimeout(20_000)
// The first render waits for the saved prefs and /v1/me; give the queries time under a loaded suite.
configure({ asyncUtilTimeout: 5000 })

let server: ReturnType<typeof fakeServer>

// The saved prefs load once, before any test sets them (a late load would overwrite the test's state).
beforeAll(() => prefsReady())

beforeEach(async () => {
  await AsyncStorage.clear()
  await clearTokens()
  usePrefs.setState({
    language: 'en',
    school: AARAMBH,
    role: 'parent',
    roles: ['parent'],
    selectedChildId: null,
    openOrder: null,
  })
  await saveTokens(appTokens(1, 'parent'))
  server = fakeServer()
  globalThis.fetch = server.fetch as unknown as typeof fetch
})

describe('fee rules', () => {
  it('pill: overdue is bad, today and up to 7 days warn, further out nothing', () => {
    expect(duePill('2026-12-01', '2026-12-05')).toEqual({ tone: 'bad', kind: 'overdue' })
    expect(duePill('2026-12-05', '2026-12-05')).toEqual({ tone: 'warn', kind: 'today' })
    expect(duePill('2026-12-12', '2026-12-05')).toEqual({ tone: 'warn', kind: 'soon', days: 7 })
    expect(duePill('2026-12-13', '2026-12-05')).toBeNull()
  })

  it('due, next due and paid share come from the instalments', () => {
    const a = account()
    expect(totalDuePaise(a)).toBe(2_000_000)
    expect(nextDue(a)?.name).toBe('Term 3')
    expect(paidPercent(a)).toBe(67)
    expect(paidPercent(account({ annualFeePaise: 0 }))).toBe(0)
  })

  it('today is the date in India', () => {
    expect(istToday(new Date('2026-12-04T19:00:00Z'))).toBe('2026-12-05')
    expect(istToday(new Date('2026-12-04T18:00:00Z'))).toBe('2026-12-04')
  })

  it('query keys include child id', () => {
    expect(feeAccountKey('c2')).toEqual(['child', 'c2', 'fees', 'account'])
  })
})

describe('fees screen', () => {
  it('due within 7 days shows warn pill', async () => {
    serveParent(server)
    await renderScreen(<ParentFees />)
    const summary = await screen.findByTestId('fee-summary')
    expect(within(summary).getByText('Due in 3 days')).toBeTruthy()
    expect(within(summary).getByTestId('pill-warn')).toBeTruthy()
    expect(within(summary).queryByTestId('pill-bad')).toBeNull()
  })

  it('overdue shows bad pill', async () => {
    serveParent(
      server,
      account({ instalments: [instalment({ name: 'Term 3', dueDate: '2026-12-01', status: 'overdue' })] }),
    )
    await renderScreen(<ParentFees />)
    const summary = await screen.findByTestId('fee-summary')
    expect(within(summary).getByText('Overdue')).toBeTruthy()
    expect(within(summary).getByTestId('pill-bad')).toBeTruthy()
  })

  it('pay hidden and counter text shown when online disabled', async () => {
    serveParent(server, account(), { enabled: false, provider: null, mode: 'test' })
    await renderScreen(<ParentFees />)
    expect(await screen.findByText(/Pay at the school’s fees counter/)).toBeTruthy()
    expect(screen.queryByRole('button', { name: /^Pay / })).toBeNull()
  })

  it('pay shown when online enabled', async () => {
    serveParent(server)
    await renderScreen(<ParentFees />)
    expect(await screen.findByRole('button', { name: 'Pay ₹20,000' })).toBeTruthy()
  })

  it('amounts formatted in lakh grouping', async () => {
    serveParent(server, account({ annualFeePaise: 62_000_000, paidPaise: 60_000_000 }))
    await renderScreen(<ParentFees />)
    const summary = await screen.findByTestId('fee-summary')
    expect(within(summary).getByText('₹6,20,000')).toBeTruthy()
    expect(within(summary).getByText('₹6,00,000')).toBeTruthy()
    expect(within(summary).getByText('₹20,000')).toBeTruthy()
  })

  it('lists instalments and the payment history', async () => {
    serveParent(server)
    await renderScreen(<ParentFees />)
    expect(await screen.findByText('Instalments')).toBeTruthy()
    expect(screen.getByText('Paid 10 Jun · AY26-0001')).toBeTruthy()
    expect(screen.getByText('Due 8 Dec')).toBeTruthy()
    expect(screen.getByText('Payment history')).toBeTruthy()
  })

  it('a receipt row opens the receipt in a sheet', async () => {
    serveParent(server)
    server.on('GET', '/v1/fees/receipts/r2', () => ({ status: 200, body: receipt() }))
    await renderScreen(<ParentFees />)
    await fireEvent.press(await screen.findByRole('button', { name: 'View receipt AY26-0002' }))
    expect(await screen.findByText('Shalini Kamath')).toBeTruthy()
    expect(server.callsTo('GET', '/v1/fees/receipts/r2')).toHaveLength(1)
  })

  it('nothing due shows all fees paid', async () => {
    serveParent(
      server,
      account({
        instalments: [
          instalment({
            name: 'Term 3',
            dueDate: '2026-12-08',
            remainingPaise: 0,
            paidPaise: 2_000_000,
            status: 'paid',
          }),
        ],
      }),
    )
    await renderScreen(<ParentFees />)
    expect(await screen.findByText('All fees paid')).toBeTruthy()
    expect(screen.queryByRole('button', { name: /^Pay / })).toBeNull()
  })

  it('an account that fails to load offers try again', async () => {
    serveParent(server)
    server.on('GET', '/v1/fees/accounts/c1', () => ({ status: 500 }))
    await renderScreen(<ParentFees />)
    expect(await screen.findByRole('button', { name: 'Try again' })).toBeTruthy()
  })

  it('long Kannada text wraps without hiding the pay action', async () => {
    usePrefs.setState({ language: 'kn' })
    serveParent(
      server,
      account({
        instalments: [
          instalment({ name: 'Term 3 — ಶಾಲಾ ಶುಲ್ಕದ ಮೂರನೇ ಕಂತು ಮತ್ತು ಸಾರಿಗೆ ಶುಲ್ಕ ಸೇರಿ', dueDate: '2026-12-08' }),
        ],
      }),
    )
    await renderScreen(<ParentFees />)
    expect(within(await screen.findByTestId('pay-action')).getByRole('button')).toBeTruthy()
    // No text on the screen is cut to a fixed number of lines.
    expect(screen.root?.queryAll((n) => typeof n.props.numberOfLines === 'number') ?? []).toHaveLength(0)
  })
})
