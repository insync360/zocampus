// Razorpay's own checkout (the native SDK, react-native-razorpay) for an order our server made. The key id is public by
// design. Whatever the checkout hands back is passed to the server and proves nothing here: the app shows a payment
// as paid only when the server's order says `paid` (the gateway's signed webhook, or reconciliation).
//
// The SDK is loaded on first use, not at start-up: it is a native module, and nothing else in the app needs it.
import type { ApiCheckout } from '@shared/fee-online'
import { modules } from '../theme'

export type RazorpayCheckoutInfo = Extract<ApiCheckout, { provider: 'razorpay' }>

/**
 * returned: the checkout says a payment was made (its id and signature go to the server). closed: it closed without
 * that (cancelled, failed, or lost); a payment may still have been made, so the app asks the server either way.
 */
export type RazorpayOutcome = { kind: 'returned'; providerPaymentId: string; signature: string } | { kind: 'closed' }

/** The checkout couldn't be shown at all (the native module is missing or refused the options). */
export class CheckoutUnavailableError extends Error {
  override name = 'CheckoutUnavailableError'
}

/** The SDK's rejection: an object with a numeric code (cancelled, failed, network). Anything else is our failure. */
function isCheckoutClosure(reason: unknown): boolean {
  return (
    typeof reason === 'object' &&
    reason !== null &&
    !(reason instanceof Error) &&
    typeof (reason as { code?: unknown }).code === 'number'
  )
}

export async function openRazorpay(checkout: RazorpayCheckoutInfo): Promise<RazorpayOutcome> {
  let sdk: typeof import('react-native-razorpay').default
  try {
    // A plain require, made on first use (Metro bundles it; it runs only now).
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    sdk = (require('react-native-razorpay') as typeof import('react-native-razorpay')).default
  } catch (error) {
    throw new CheckoutUnavailableError(error instanceof Error ? error.message : 'Razorpay Checkout is not available.')
  }
  try {
    const result = await sdk.open({
      key: checkout.keyId,
      order_id: checkout.providerOrderId,
      amount: checkout.amountPaise,
      currency: 'INR',
      name: checkout.name,
      description: checkout.description,
      theme: { color: modules.finance.color },
    })
    // Without both there is nothing to tell the server; it still hears from the gateway itself.
    if (result.razorpay_payment_id && result.razorpay_signature) {
      return { kind: 'returned', providerPaymentId: result.razorpay_payment_id, signature: result.razorpay_signature }
    }
    return { kind: 'closed' }
  } catch (reason) {
    if (isCheckoutClosure(reason)) return { kind: 'closed' }
    throw new CheckoutUnavailableError(reason instanceof Error ? reason.message : 'Razorpay Checkout could not open.')
  }
}
