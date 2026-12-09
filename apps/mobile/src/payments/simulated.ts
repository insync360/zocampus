// The simulated gateway (staging and development only; the server never offers it in production). Its pay page lives
// on the school's web host, so the app opens it in an in-app browser. The server delivers the simulated webhook
// itself, so when the browser closes the app simply asks the server about the order: no return URL is handled here.
import type { ApiCheckout } from '@shared/fee-online'
import type { Variant } from '../config'
import { schoolWebAddress } from '../session'
import { CheckoutUnavailableError } from './razorpay'

export type SimulatedCheckoutInfo = Extract<ApiCheckout, { provider: 'simulated' }>

const PAY_PAGE = '/sim-gateway/pay?'

/** The full pay-page address; only ever the simulated gateway's own page on the school's host. */
export function simulatedPayUrl(checkout: SimulatedCheckoutInfo, subdomain: string, variant: Variant): string {
  if (!checkout.url.startsWith(PAY_PAGE)) throw new CheckoutUnavailableError('Unexpected checkout address.')
  return `${schoolWebAddress(subdomain, variant)}${checkout.url}`
}

/** Opens the pay page in the in-app browser. Resolves once it is open (Android) or closed (iOS). */
export async function openSimulated(
  checkout: SimulatedCheckoutInfo,
  subdomain: string,
  variant: Variant,
): Promise<void> {
  const url = simulatedPayUrl(checkout, subdomain, variant)
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const WebBrowser = require('expo-web-browser') as typeof import('expo-web-browser')
  await WebBrowser.openBrowserAsync(url)
}
