// Task F2: paying fees online. The checkouts are mocked; "paid" must only ever come from the server's order.
import AsyncStorage from '@react-native-async-storage/async-storage'
import { configure, act, fireEvent, screen, waitFor, within } from '@testing-library/react-native'
import RazorpayCheckout from 'react-native-razorpay'
import * as WebBrowser from 'expo-web-browser'
import { ApiError } from '@shared/api/client'
import type { ApiOnlineOrder } from '@shared/fee-online'
import ParentFees from '../app/(parent)/fees/index'
import { clearTokens, saveTokens } from '../src/api/tokens'
import { feeAccountKey } from '../src/data/fees'
import {
  amountError,
  OpenOrderPendingError,
  parseAmountPaise,
  payTiming,
  sendReturn,
  startPayment,
  type StartPaymentDeps,
} from '../src/data/pay'
import { simulatedPayUrl } from '../src/payments/simulated'
import { schoolWebAddress } from '../src/session'
import { prefsReady, usePrefs } from '../src/store/prefs'
import { appTokens, fakeServer, type Call } from './helpers/fakeServer'
import { AARAMBH, account, me, order, renderScreen, serveParent, SIM_CONFIG } from './helpers/feeFixtures'

jest.mock('react-native-razorpay', () => ({ __esModule: true, default: { open: jest.fn() } }))
jest.mock('expo-web-browser', () => ({ openBrowserAsync: jest.fn(async () => ({ type: 'opened' })) }))

const openRazorpay = RazorpayCheckout.open as jest.Mock
const openBrowser = WebBrowser.openBrowserAsync as jest.Mock

jest.setTimeout(20_000)
// The first render waits for the saved prefs and /v1/me; give the queries time under a loaded suite.
configure({ asyncUtilTimeout: 5000 })

let server: ReturnType<typeof fakeServer>

const RAZORPAY_CHECKOUT = {
  provider: 'razorpay',
  keyId: 'rzp_live_KEY',
  providerOrderId: 'order_P1',
  amountPaise: 2_000_000,
  currency: 'INR',
  name: 'Aarambh Public School',
  description: 'Fees for Rahul',
}

/** POST /v1/fees/online/orders answers with order o1 and the given checkout. */
function serveCreate(checkout: unknown = RAZORPAY_CHECKOUT) {
  server.on('POST', '/v1/fees/online/orders', () => ({ status: 201, body: { order: order('created'), checkout } }))
}

/** GET /v1/fees/online/orders/o1 answers each status in turn, then keeps the last. */
function serveStatuses(...statuses: ApiOnlineOrder['status'][]) {
  let i = 0
  server.on('GET', '/v1/fees/online/orders/o1', () => {
    const status = statuses[Math.min(i, statuses.length - 1)]!
    i += 1
    return { status: 200, body: order(status) }
  })
}

/** The summary's Pay button, and the sheet's own (both read "Pay ₹…"). */
const payButton = async () => within(await screen.findByTestId('pay-action')).getByRole('button', { name: /^Pay/ })
const submitButton = async () => within(await screen.findByTestId('pay-sheet')).getByRole('button', { name: /^Pay/ })

async function openSheetAndPay() {
  await fireEvent.press(await payButton())
  await fireEvent.press(await submitButton())
}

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
  openRazorpay.mockReset()
  openBrowser.mockClear()
  payTiming.pollMs = 20
  payTiming.slowPollMs = 40
  payTiming.retryMs = 1
  payTiming.slowAfterMs = 60_000
  payTiming.failedGraceMs = 45_000
})

describe('amount rules', () => {
  it('parses rupees to paise', () => {
    expect(parseAmountPaise('20000')).toBe(2_000_000)
    expect(parseAmountPaise('1.5')).toBe(150)
    expect(parseAmountPaise('')).toBeNull()
    expect(parseAmountPaise('1.234')).toBeNull()
    expect(parseAmountPaise('abc')).toBeNull()
  })

  it('amount below MIN_ONLINE_PAISE or above the due is refused', () => {
    expect(amountError(null, 2_000_000)).toBe('enter')
    expect(amountError(0, 2_000_000)).toBe('min')
    expect(amountError(99, 2_000_000)).toBe('min')
    expect(amountError(100, 2_000_000)).toBeNull()
    expect(amountError(2_000_001, 2_000_000)).toBe('max')
  })

  it('the school web address follows the build', () => {
    expect(schoolWebAddress('aarambh', 'staging')).toBe('https://aarambh.staging.zocampus.in')
    expect(schoolWebAddress('aarambh', 'production')).toBe('https://aarambh.zocampus.in')
    // The tests run as the staging build.
    expect(schoolWebAddress('aarambh')).toBe('https://aarambh.staging.zocampus.in')
  })

  it('the simulated gateway page is on the school web host for the build', () => {
    const checkout = { provider: 'simulated' as const, url: '/sim-gateway/pay?order=sim_o1' }
    expect(simulatedPayUrl(checkout, 'aarambh', 'staging')).toBe(
      'https://aarambh.staging.zocampus.in/sim-gateway/pay?order=sim_o1',
    )
    expect(simulatedPayUrl(checkout, 'aarambh', 'production')).toBe(
      'https://aarambh.zocampus.in/sim-gateway/pay?order=sim_o1',
    )
    expect(() =>
      simulatedPayUrl({ provider: 'simulated', url: 'https://evil.example/pay' }, 'aarambh', 'staging'),
    ).toThrow()
  })
})

describe('sendReturn', () => {
  const fees = (impl: () => Promise<ApiOnlineOrder>) => ({ orderReturn: jest.fn(impl) })

  it('tries again after a network error, up to RETURN_ATTEMPTS', async () => {
    const api = fees(async () => {
      throw new ApiError({ code: 'network_error', status: 0, message: 'offline' })
    })
    await expect(sendReturn(api, 'o1', { providerPaymentId: 'pay_1', signature: 'sig' })).rejects.toBeInstanceOf(
      ApiError,
    )
    expect(api.orderReturn).toHaveBeenCalledTimes(3)
  })

  it('a 4xx other than 429 is final', async () => {
    const api = fees(async () => {
      throw new ApiError({ code: 'bad_request', status: 400, message: 'no' })
    })
    await expect(sendReturn(api, 'o1', { providerPaymentId: 'pay_1', signature: 'sig' })).rejects.toBeInstanceOf(
      ApiError,
    )
    expect(api.orderReturn).toHaveBeenCalledTimes(1)
  })
})

describe('startPayment', () => {
  it('refuses while another payment is open, and leaves it as it was', async () => {
    const open = {
      orderId: 'o1',
      studentId: 'c2',
      unsentReturn: { providerPaymentId: 'pay_1', signature: 'sig_1' },
      returnedAt: 1,
    }
    usePrefs.setState({ openOrder: open })
    const fees = { createOrder: jest.fn(), orderReturn: jest.fn() }
    const razorpay = jest.fn()
    await expect(
      startPayment(
        { studentId: 'c1', amountPaise: 100, idempotencyKey: 'k' },
        { fees, prefs: usePrefs, razorpay, simulated: jest.fn() },
      ),
    ).rejects.toBeInstanceOf(OpenOrderPendingError)
    expect(fees.createOrder).not.toHaveBeenCalled()
    expect(razorpay).not.toHaveBeenCalled()
    expect(usePrefs.getState().openOrder).toEqual(open)
  })

  it('a closed checkout (created, nothing came back) does not hold a new payment, which replaces it', async () => {
    usePrefs.setState({ openOrder: { orderId: 'o9', studentId: 'c2', lastStatus: 'created' } })
    const fees = {
      createOrder: jest.fn(async () => ({ order: order('created', { id: 'o2' }), checkout: RAZORPAY_CHECKOUT })),
      orderReturn: jest.fn(),
    }
    const razorpay = jest.fn(async () => ({ kind: 'closed' as const }))
    const started = await startPayment(
      { studentId: 'c1', amountPaise: 100, idempotencyKey: 'k' },
      { fees: fees as unknown as StartPaymentDeps['fees'], prefs: usePrefs, razorpay, simulated: jest.fn() },
    )
    expect(started).toEqual({ orderId: 'o2', studentId: 'c1' })
    expect(usePrefs.getState().openOrder).toEqual({ orderId: 'o2', studentId: 'c1' })
  })

  it('a payment just reported, or processing, holds a new one', async () => {
    const fees = { createOrder: jest.fn(), orderReturn: jest.fn() }
    const deps = { fees, prefs: usePrefs, razorpay: jest.fn(), simulated: jest.fn() }
    for (const open of [
      { orderId: 'o9', studentId: 'c2', returnedAt: Date.now() },
      { orderId: 'o9', studentId: 'c2', lastStatus: 'processing' },
    ]) {
      usePrefs.setState({ openOrder: open })
      await expect(
        startPayment({ studentId: 'c1', amountPaise: 100, idempotencyKey: 'k' }, deps),
      ).rejects.toBeInstanceOf(OpenOrderPendingError)
      expect(usePrefs.getState().openOrder).toEqual(open)
    }
    expect(fees.createOrder).not.toHaveBeenCalled()
  })
})

describe('pay online', () => {
  it('creates order then opens razorpay with order id and key', async () => {
    serveParent(server)
    serveCreate()
    serveStatuses('created')
    openRazorpay.mockReturnValue(new Promise(() => undefined))
    await renderScreen(<ParentFees />)
    await openSheetAndPay()
    await waitFor(() => expect(openRazorpay).toHaveBeenCalledTimes(1))
    const [create] = server.callsTo('POST', '/v1/fees/online/orders') as [Call]
    expect(create.body).toEqual({ studentId: 'c1', amountPaise: 2_000_000 })
    expect(create.headers['idempotency-key']).toMatch(/[0-9a-f-]{36}/)
    expect(openRazorpay.mock.calls[0][0]).toMatchObject({
      key: 'rzp_live_KEY',
      order_id: 'order_P1',
      amount: 2_000_000,
      currency: 'INR',
      name: 'Aarambh Public School',
      description: 'Fees for Rahul',
    })
    expect(usePrefs.getState().openOrder).toEqual({ orderId: 'o1', studentId: 'c1' })
  })

  it('sends return then polls to paid and shows receipt', async () => {
    serveParent(server)
    serveCreate()
    serveStatuses('processing', 'processing', 'paid')
    server.on('POST', '/v1/fees/online/orders/o1/return', () => ({ status: 200, body: order('processing') }))
    openRazorpay.mockResolvedValue({
      razorpay_payment_id: 'pay_1',
      razorpay_order_id: 'order_P1',
      razorpay_signature: 'sig_1',
    })
    await renderScreen(<ParentFees />)
    await openSheetAndPay()
    expect(await screen.findByText('AY26-0336')).toBeTruthy()
    expect(screen.getByText('Paid ₹20,000')).toBeTruthy()
    const [ret] = server.callsTo('POST', '/v1/fees/online/orders/o1/return') as [Call]
    expect(ret.body).toEqual({ providerPaymentId: 'pay_1', signature: 'sig_1' })
    expect(usePrefs.getState().openOrder).toBeNull()
    // The account is read again, so the instalment shows as paid.
    await waitFor(() => expect(server.callsTo('GET', '/v1/fees/accounts/c1').length).toBeGreaterThanOrEqual(2))
  })

  it('never shows paid before server says paid', async () => {
    serveParent(server)
    serveCreate()
    serveStatuses('processing')
    server.on('POST', '/v1/fees/online/orders/o1/return', () => ({ status: 200, body: order('processing') }))
    openRazorpay.mockResolvedValue({
      razorpay_payment_id: 'pay_1',
      razorpay_order_id: 'order_P1',
      razorpay_signature: 'sig_1',
    })
    await renderScreen(<ParentFees />)
    await openSheetAndPay()
    expect(await screen.findByText('Checking your payment…')).toBeTruthy()
    await waitFor(() => expect(server.callsTo('GET', '/v1/fees/online/orders/o1').length).toBeGreaterThanOrEqual(3))
    expect(screen.queryByText(/^Paid ₹/)).toBeNull()
    expect(screen.queryByText('Payment successful')).toBeNull()
    expect(usePrefs.getState().openOrder).toMatchObject({ orderId: 'o1', studentId: 'c1' })
    expect(usePrefs.getState().openOrder?.unsentReturn).toBeUndefined()
  })

  it('a lost return keeps checking: failed is not shown while the return is unsent', async () => {
    payTiming.failedGraceMs = 0 // only the unsent hand-back holds it back
    serveParent(server)
    serveCreate()
    serveStatuses('failed')
    server.on('POST', '/v1/fees/online/orders/o1/return', () => ({ status: 503 }))
    openRazorpay.mockResolvedValue({
      razorpay_payment_id: 'pay_1',
      razorpay_order_id: 'order_P1',
      razorpay_signature: 'sig_1',
    })
    await renderScreen(<ParentFees />)
    await openSheetAndPay()
    expect(await screen.findByText('Checking your payment…')).toBeTruthy()
    // Three tries at the checkout, then one more on every poll.
    await waitFor(() =>
      expect(server.callsTo('POST', '/v1/fees/online/orders/o1/return').length).toBeGreaterThanOrEqual(5),
    )
    await waitFor(() => expect(server.callsTo('GET', '/v1/fees/online/orders/o1').length).toBeGreaterThanOrEqual(2))
    expect(screen.queryByText('Payment failed')).toBeNull()
    expect(usePrefs.getState().openOrder).toMatchObject({
      orderId: 'o1',
      unsentReturn: { providerPaymentId: 'pay_1', signature: 'sig_1' },
    })
    expect(
      server
        .callsTo('POST', '/v1/fees/online/orders/o1/return')
        .every((c) => (c.body as { providerPaymentId: string }).providerPaymentId === 'pay_1'),
    ).toBe(true)
  })

  it('after a restart an unsent return is sent on the first poll, and failed is not shown', async () => {
    usePrefs.setState({
      openOrder: {
        orderId: 'o1',
        studentId: 'c1',
        unsentReturn: { providerPaymentId: 'pay_1', signature: 'sig_1' },
        returnedAt: Date.now() - 100_000,
      },
    })
    serveParent(server)
    let returns = 0
    // Without the signed hand-back the server calls the order failed (an earlier attempt failed); with it, it doesn't.
    server.on('GET', '/v1/fees/online/orders/o1', () => ({
      status: 200,
      body: order(returns >= 2 ? 'processing' : 'failed'),
    }))
    server.on('POST', '/v1/fees/online/orders/o1/return', () => {
      returns += 1
      // The first try is lost; the server then takes it.
      return returns === 1 ? { status: 503 } : { status: 200, body: order('processing') }
    })
    await renderScreen(<ParentFees />)
    expect(await screen.findByText('Checking your payment…')).toBeTruthy()
    await waitFor(() => expect(usePrefs.getState().openOrder?.unsentReturn).toBeUndefined())
    // Some polls after it was taken, too.
    const taken = server.callsTo('GET', '/v1/fees/online/orders/o1').length
    await waitFor(() => expect(server.callsTo('GET', '/v1/fees/online/orders/o1').length).toBeGreaterThan(taken + 1))
    const orderCalls = server.calls.filter((c) => c.path.startsWith('/v1/fees/online/orders/o1'))
    expect(orderCalls[0]).toMatchObject({
      method: 'POST',
      path: '/v1/fees/online/orders/o1/return',
      body: { providerPaymentId: 'pay_1', signature: 'sig_1' },
    })
    // While the return was unsent, the server's `failed` was not believed.
    expect(server.callsTo('GET', '/v1/fees/online/orders/o1').length).toBeGreaterThanOrEqual(1)
    expect(screen.queryByText('Payment failed')).toBeNull()
  })

  it('an accepted return, the grace period over, and the server says failed: failed is shown', async () => {
    // The grace period is ended by the test, not by the wall clock: a loaded machine can't skip the "checking" step.
    serveParent(server)
    serveCreate()
    serveStatuses('failed')
    server.on('POST', '/v1/fees/online/orders/o1/return', () => ({ status: 200, body: order('processing') }))
    openRazorpay.mockResolvedValue({
      razorpay_payment_id: 'pay_1',
      razorpay_order_id: 'order_P1',
      razorpay_signature: 'sig_1',
    })
    await renderScreen(<ParentFees />)
    await openSheetAndPay()
    // The return was taken (nothing unsent) and the server says failed, but inside the grace period it isn't believed.
    expect(await screen.findByText('Checking your payment…')).toBeTruthy()
    await waitFor(() => expect(usePrefs.getState().openOrder).toMatchObject({ orderId: 'o1', lastStatus: 'failed' }))
    expect(usePrefs.getState().openOrder?.unsentReturn).toBeUndefined()
    expect(usePrefs.getState().openOrder?.returnedAt).toEqual(expect.any(Number))
    const polls = server.callsTo('GET', '/v1/fees/online/orders/o1').length
    await waitFor(() => expect(server.callsTo('GET', '/v1/fees/online/orders/o1').length).toBeGreaterThan(polls + 1))
    expect(screen.queryByText('Payment failed')).toBeNull()
    // The grace period ends: the next answer is believed.
    payTiming.failedGraceMs = 0
    expect(await screen.findByText('Payment failed')).toBeTruthy()
    expect(usePrefs.getState().openOrder).toBeNull()
  })

  it('a closed checkout keeps checking and never says failed on its own', async () => {
    serveParent(server)
    serveCreate()
    serveStatuses('created')
    openRazorpay.mockRejectedValue({ code: 0, description: 'Payment cancelled by user' })
    await renderScreen(<ParentFees />)
    await openSheetAndPay()
    expect(await screen.findByText('Checking your payment…')).toBeTruthy()
    await waitFor(() => expect(server.callsTo('GET', '/v1/fees/online/orders/o1').length).toBeGreaterThanOrEqual(2))
    expect(screen.queryByText('Payment failed')).toBeNull()
    // Nothing was reported: the parent may put it away; the order stays open for Fees to resume.
    await fireEvent.press(await screen.findByRole('button', { name: 'Done' }))
    expect(screen.queryByText('Checking your payment…')).toBeNull()
    expect(usePrefs.getState().openOrder).toMatchObject({ orderId: 'o1' })
  })

  it('while the bank confirms, there is no Done until a minute has passed', async () => {
    usePrefs.setState({ openOrder: { orderId: 'o1', studentId: 'c1' } })
    serveParent(server)
    serveStatuses('processing')
    await renderScreen(<ParentFees />)
    expect(await screen.findByText('Checking your payment…')).toBeTruthy()
    await waitFor(() => expect(server.callsTo('GET', '/v1/fees/online/orders/o1').length).toBeGreaterThanOrEqual(2))
    expect(screen.queryByRole('button', { name: 'Done' })).toBeNull()
  })

  it('after a minute it asks less often', async () => {
    payTiming.slowAfterMs = 60
    payTiming.slowPollMs = 5000
    usePrefs.setState({ openOrder: { orderId: 'o1', studentId: 'c1' } })
    serveParent(server)
    serveStatuses('processing')
    await renderScreen(<ParentFees />)
    expect(await screen.findByText(/still waiting for the bank’s confirmation/)).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Done' })).toBeTruthy()
    const before = server.callsTo('GET', '/v1/fees/online/orders/o1').length
    await act(async () => new Promise((resolve) => setTimeout(resolve, 400)))
    expect(server.callsTo('GET', '/v1/fees/online/orders/o1').length).toBeLessThanOrEqual(before + 1)
  })

  it('a refused order is not headed as a failed payment', async () => {
    usePrefs.setState({ openOrder: { orderId: 'o1', studentId: 'c1' } })
    serveParent(server)
    server.on('GET', '/v1/fees/online/orders/o1', () => ({
      status: 404,
      body: { error: { code: 'not_found', message: 'no' } },
    }))
    await renderScreen(<ParentFees />)
    expect(await screen.findByText('We couldn’t check this payment')).toBeTruthy()
    expect(screen.queryByText('Payment failed')).toBeNull()
  })

  it("an unsent return on one child's payment holds Pay for every child, and says whose", async () => {
    usePrefs.setState({
      openOrder: {
        orderId: 'o1',
        studentId: 'c2',
        unsentReturn: { providerPaymentId: 'pay_1', signature: 'sig_1' },
        returnedAt: Date.now(),
      },
      selectedChildId: 'c1',
    })
    serveParent(server)
    server.on('GET', '/v1/me', () => ({
      status: 200,
      body: me([
        { id: 'c1', admissionNo: 'APS-1', name: 'Rahul Sharma' },
        { id: 'c2', admissionNo: 'APS-2', name: 'Ananya Sharma' },
      ]),
    }))
    server.on('POST', '/v1/fees/online/orders/o1/return', () => ({ status: 503 }))
    server.on('GET', '/v1/fees/online/orders/o1', () => ({ status: 200, body: order('created', { studentId: 'c2' }) }))
    await renderScreen(<ParentFees />)
    // The card names its child; Rahul's Pay waits, and the line says for whom.
    expect(await screen.findByText('For Ananya Sharma')).toBeTruthy()
    expect(
      await screen.findByText('Checking a payment for Ananya Sharma. Paying again waits until it is done.'),
    ).toBeTruthy()
    expect(await payButton()).toBeDisabled()
    // Put away, the card can be brought back from the line; the hand-back is still kept and sent.
    await fireEvent.press(await screen.findByRole('button', { name: 'Done' }))
    expect(screen.queryByText('For Ananya Sharma')).toBeNull()
    expect(await payButton()).toBeDisabled()
    await fireEvent.press(screen.getByRole('button', { name: 'See this payment' }))
    expect(await screen.findByText('For Ananya Sharma')).toBeTruthy()
    await waitFor(() =>
      expect(server.callsTo('POST', '/v1/fees/online/orders/o1/return').length).toBeGreaterThanOrEqual(2),
    )
    expect(usePrefs.getState().openOrder?.unsentReturn).toEqual({ providerPaymentId: 'pay_1', signature: 'sig_1' })
  })

  it("once the other child's payment has the server's final word, Pay works again", async () => {
    usePrefs.setState({ openOrder: { orderId: 'o1', studentId: 'c2' }, selectedChildId: 'c1' })
    serveParent(server)
    server.on('GET', '/v1/me', () => ({
      status: 200,
      body: me([
        { id: 'c1', admissionNo: 'APS-1', name: 'Rahul Sharma' },
        { id: 'c2', admissionNo: 'APS-2', name: 'Ananya Sharma' },
      ]),
    }))
    let final = false
    server.on('GET', '/v1/fees/online/orders/o1', () => ({
      status: 200,
      body: order(final ? 'failed' : 'processing', { studentId: 'c2' }),
    }))
    await renderScreen(<ParentFees />)
    await waitFor(async () => expect(await payButton()).toBeDisabled())
    final = true
    await waitFor(async () => expect(await payButton()).toBeEnabled())
    expect(usePrefs.getState().openOrder).toBeNull()
    expect(screen.queryByTestId('pay-waits')).toBeNull()
    serveCreate()
    server.on('GET', '/v1/fees/online/orders/o1', () => ({ status: 200, body: order('created') }))
    openRazorpay.mockReturnValue(new Promise(() => undefined))
    await openSheetAndPay()
    await waitFor(() => expect(openRazorpay).toHaveBeenCalledTimes(1))
    expect((server.callsTo('POST', '/v1/fees/online/orders')[0] as Call).body).toEqual({
      studentId: 'c1',
      amountPaise: 2_000_000,
    })
  })

  it.each(['c1', 'c2'])(
    'a closed checkout on Ananya’s order does not hold Pay (selected %s), and a new order replaces it',
    async (selected) => {
      usePrefs.setState({ openOrder: { orderId: 'o9', studentId: 'c2' }, selectedChildId: selected })
      serveParent(server)
      server.on('GET', '/v1/me', () => ({
        status: 200,
        body: me([
          { id: 'c1', admissionNo: 'APS-1', name: 'Rahul Sharma' },
          { id: 'c2', admissionNo: 'APS-2', name: 'Ananya Sharma' },
        ]),
      }))
      server.on('GET', '/v1/fees/accounts/c2', () => ({ status: 200, body: account({ studentId: 'c2' }) }))
      server.on('GET', '/v1/fees/online/orders/o9', () => ({
        status: 200,
        body: order('created', { id: 'o9', studentId: 'c2' }),
      }))
      serveCreate()
      serveStatuses('created')
      openRazorpay.mockReturnValue(new Promise(() => undefined))
      await renderScreen(<ParentFees />)
      await waitFor(() => expect(usePrefs.getState().openOrder?.lastStatus).toBe('created'))
      expect(await payButton()).toBeEnabled()
      expect(screen.queryByTestId('pay-waits')).toBeNull()
      await openSheetAndPay()
      await waitFor(() => expect(openRazorpay).toHaveBeenCalledTimes(1))
      expect((server.callsTo('POST', '/v1/fees/online/orders')[0] as Call).body).toEqual({
        studentId: selected,
        amountPaise: 2_000_000,
      })
      expect(usePrefs.getState().openOrder).toMatchObject({ orderId: 'o1', studentId: selected })
    },
  )

  it.each(['c1', 'c2'])('a processing order holds Pay for every child (selected %s)', async (selected) => {
    usePrefs.setState({ openOrder: { orderId: 'o9', studentId: 'c2' }, selectedChildId: selected })
    serveParent(server)
    server.on('GET', '/v1/me', () => ({
      status: 200,
      body: me([
        { id: 'c1', admissionNo: 'APS-1', name: 'Rahul Sharma' },
        { id: 'c2', admissionNo: 'APS-2', name: 'Ananya Sharma' },
      ]),
    }))
    server.on('GET', '/v1/fees/accounts/c2', () => ({ status: 200, body: account({ studentId: 'c2' }) }))
    server.on('GET', '/v1/fees/online/orders/o9', () => ({
      status: 200,
      body: order('processing', { id: 'o9', studentId: 'c2' }),
    }))
    await renderScreen(<ParentFees />)
    await waitFor(async () => expect(await payButton()).toBeDisabled())
    expect(screen.getByText('Checking a payment for Ananya Sharma. Paying again waits until it is done.')).toBeTruthy()
  })

  it('failed is shown when the server says failed', async () => {
    serveParent(server)
    serveCreate()
    serveStatuses('created', 'failed')
    openRazorpay.mockRejectedValue({ code: 0, description: 'Payment failed' })
    await renderScreen(<ParentFees />)
    await openSheetAndPay()
    expect(await screen.findByText('Payment failed')).toBeTruthy()
    expect(usePrefs.getState().openOrder).toBeNull()
  })

  it('a failed order right after the checkout reported a payment is not believed yet', async () => {
    serveParent(server)
    serveCreate()
    serveStatuses('failed')
    server.on('POST', '/v1/fees/online/orders/o1/return', () => ({ status: 200, body: order('failed') }))
    openRazorpay.mockResolvedValue({
      razorpay_payment_id: 'pay_2',
      razorpay_order_id: 'order_P1',
      razorpay_signature: 'sig_2',
    })
    await renderScreen(<ParentFees />)
    await openSheetAndPay()
    expect(await screen.findByText('Checking your payment…')).toBeTruthy()
    await waitFor(() => expect(server.callsTo('GET', '/v1/fees/online/orders/o1').length).toBeGreaterThanOrEqual(3))
    expect(screen.queryByText('Payment failed')).toBeNull()
  })

  it('resumes polling an open order after restart', async () => {
    usePrefs.setState({ openOrder: { orderId: 'o1', studentId: 'c1' } })
    serveParent(server)
    serveStatuses('processing', 'processing', 'paid')
    await renderScreen(<ParentFees />)
    expect(await screen.findByText('Checking your payment…')).toBeTruthy()
    expect(await screen.findByText('AY26-0336')).toBeTruthy()
    expect(usePrefs.getState().openOrder).toBeNull()
    expect(server.callsTo('POST', '/v1/fees/online/orders')).toHaveLength(0)
  })

  it('says so after a minute without an answer, and keeps asking', async () => {
    payTiming.slowAfterMs = 60
    usePrefs.setState({ openOrder: { orderId: 'o1', studentId: 'c1' } })
    serveParent(server)
    serveStatuses('processing')
    await renderScreen(<ParentFees />)
    expect(await screen.findByText(/still waiting for the bank’s confirmation/)).toBeTruthy()
    const before = server.callsTo('GET', '/v1/fees/online/orders/o1').length
    await waitFor(() => expect(server.callsTo('GET', '/v1/fees/online/orders/o1').length).toBeGreaterThan(before))
  })

  it('amount below MIN_ONLINE_PAISE refused', async () => {
    serveParent(server)
    serveCreate()
    await renderScreen(<ParentFees />)
    await fireEvent.press(await payButton())
    await fireEvent.changeText(await screen.findByLabelText('Amount'), '0')
    await fireEvent.press(await submitButton())
    expect(await screen.findByText('The least you can pay online is ₹1.')).toBeTruthy()
    expect(server.callsTo('POST', '/v1/fees/online/orders')).toHaveLength(0)
  })

  it('more than is due is refused', async () => {
    serveParent(server)
    serveCreate()
    await renderScreen(<ParentFees />)
    await fireEvent.press(await payButton())
    await fireEvent.changeText(await screen.findByLabelText('Amount'), '20001')
    await fireEvent.press(await submitButton())
    expect(await screen.findByText('The most you can pay now is ₹20,000.')).toBeTruthy()
    expect(server.callsTo('POST', '/v1/fees/online/orders')).toHaveLength(0)
  })

  it('double tap sends one request', async () => {
    serveParent(server)
    let release: () => void = () => undefined
    server.on(
      'POST',
      '/v1/fees/online/orders',
      () =>
        new Promise((resolve) => {
          release = () => resolve({ status: 201, body: { order: order('created'), checkout: RAZORPAY_CHECKOUT } })
        }),
    )
    serveStatuses('created')
    openRazorpay.mockReturnValue(new Promise(() => undefined))
    await renderScreen(<ParentFees />)
    await fireEvent.press(await payButton())
    const submit = await submitButton()
    await fireEvent.press(submit)
    await fireEvent.press(submit)
    await act(async () => release())
    await waitFor(() => expect(openRazorpay).toHaveBeenCalledTimes(1))
    expect(server.callsTo('POST', '/v1/fees/online/orders')).toHaveLength(1)
  })

  it('a retry after a lost answer reuses the Idempotency-Key', async () => {
    serveParent(server)
    let calls = 0
    server.on('POST', '/v1/fees/online/orders', () => {
      calls += 1
      return calls === 1
        ? { status: 503 }
        : { status: 201, body: { order: order('created'), checkout: RAZORPAY_CHECKOUT } }
    })
    serveStatuses('created')
    openRazorpay.mockReturnValue(new Promise(() => undefined))
    await renderScreen(<ParentFees />)
    await fireEvent.press(await payButton())
    await fireEvent.press(await submitButton())
    await waitFor(() => expect(server.callsTo('POST', '/v1/fees/online/orders')).toHaveLength(1))
    await waitFor(async () => expect(await submitButton()).toBeEnabled())
    await fireEvent.press(await submitButton())
    await waitFor(() => expect(openRazorpay).toHaveBeenCalledTimes(1))
    const [first, second] = server.callsTo('POST', '/v1/fees/online/orders') as [Call, Call]
    expect(second.headers['idempotency-key']).toBe(first.headers['idempotency-key'])
  })

  it('the key survives closing and reopening the sheet with the same amount', async () => {
    serveParent(server)
    let calls = 0
    server.on('POST', '/v1/fees/online/orders', () => {
      calls += 1
      return calls === 1
        ? { status: 503 }
        : { status: 201, body: { order: order('created'), checkout: RAZORPAY_CHECKOUT } }
    })
    serveStatuses('created')
    openRazorpay.mockReturnValue(new Promise(() => undefined))
    await renderScreen(<ParentFees />)
    await openSheetAndPay()
    await waitFor(() => expect(server.callsTo('POST', '/v1/fees/online/orders')).toHaveLength(1))
    await waitFor(async () => expect(await submitButton()).toBeEnabled())
    await fireEvent.press(screen.getAllByRole('button', { name: 'Close' })[0]!)
    await openSheetAndPay()
    await waitFor(() => expect(openRazorpay).toHaveBeenCalledTimes(1))
    const [first, second] = server.callsTo('POST', '/v1/fees/online/orders') as [Call, Call]
    expect(second.headers['idempotency-key']).toBe(first.headers['idempotency-key'])
  })

  it('an earlier payment still being confirmed (the server’s 409) is said plainly, and the open order is kept', async () => {
    // A closed checkout the app doesn't hold back on; the server knows a payment on it is still being confirmed.
    usePrefs.setState({ openOrder: { orderId: 'o9', studentId: 'c1' } })
    serveParent(server)
    server.on('GET', '/v1/fees/online/orders/o9', () => ({ status: 200, body: order('created', { id: 'o9' }) }))
    server.on('POST', '/v1/fees/online/orders', () => ({
      status: 409,
      body: { error: { code: 'payment_pending', message: 'pending' } },
    }))
    await renderScreen(<ParentFees />)
    expect(await screen.findByText('Checking your payment…')).toBeTruthy()
    await openSheetAndPay()
    expect(await screen.findByText(/An earlier payment is still being confirmed by the bank/)).toBeTruthy()
    expect(openRazorpay).not.toHaveBeenCalled()
    expect(usePrefs.getState().openOrder).toMatchObject({ orderId: 'o9', studentId: 'c1' })
    expect(screen.getAllByText('Checking your payment…')).toHaveLength(1)
    expect(server.callsTo('GET', '/v1/fees/online/orders/o1')).toHaveLength(0)
  })

  it('simulated opens in-app browser at the school web origin', async () => {
    serveParent(server, account(), SIM_CONFIG)
    serveCreate({ provider: 'simulated', url: '/sim-gateway/pay?order=sim_o1&a=acc1&t=tok' })
    serveStatuses('created', 'paid')
    await renderScreen(<ParentFees />)
    await openSheetAndPay()
    await waitFor(() => expect(openBrowser).toHaveBeenCalledTimes(1))
    expect(openBrowser.mock.calls[0][0]).toBe(
      'https://aarambh.staging.zocampus.in/sim-gateway/pay?order=sim_o1&a=acc1&t=tok',
    )
    expect(openRazorpay).not.toHaveBeenCalled()
    // Back from the browser: the server's word on the order decides.
    expect(await screen.findByText('AY26-0336')).toBeTruthy()
  })

  it('a simulated checkout address off the pay page is refused', async () => {
    serveParent(server, account(), SIM_CONFIG)
    serveCreate({ provider: 'simulated', url: 'https://evil.example/pay' })
    await renderScreen(<ParentFees />)
    await openSheetAndPay()
    expect(
      await screen.findByText('The payment page could not be opened. Check your connection and try again.'),
    ).toBeTruthy()
    expect(openBrowser).not.toHaveBeenCalled()
    expect(usePrefs.getState().openOrder).toBeNull()
  })
})

describe('the screen around an open sheet', () => {
  it('a fee account read that fails while the sheet is open leaves the sheet as it was (Lane 3d review M1)', async () => {
    serveParent(server)
    const { client } = await renderScreen(<ParentFees />)
    await fireEvent.press(await payButton())
    await fireEvent.changeText(await screen.findByLabelText('Amount'), '5000')
    // The account is read again and the read fails: the screen keeps the account it had, and says the read failed.
    server.on('GET', '/v1/fees/accounts/c1', () => ({
      status: 500,
      body: { error: { code: 'server_error', message: 'x' } },
    }))
    await act(async () => {
      await client.refetchQueries({ queryKey: feeAccountKey('c1') }).catch(() => undefined)
    })
    await waitFor(() => expect(server.callsTo('GET', '/v1/fees/accounts/c1').length).toBeGreaterThanOrEqual(2))
    await waitFor(() => expect(client.getQueryState(feeAccountKey('c1'))?.status).toBe('error'))
    // Still the same sheet: what the parent typed is still there.
    expect(within(await screen.findByTestId('pay-sheet')).getByLabelText('Amount').props.value).toBe('5000')
  })
})
