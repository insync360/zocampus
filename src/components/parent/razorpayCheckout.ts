// Razorpay's Standard Checkout, opened from the parent's Pay dialog (Prompt 19). The script is Razorpay's own, loaded
// once from their domain when a parent first pays; the key id is public by design and the order was made by our
// server. What the handler hands back is passed to the server and proves nothing here: the dialog shows a payment as
// paid only when the server's order says so (the gateway's signed webhook, or reconciliation).
//
// Written to Razorpay's documented Checkout options (https://razorpay.com/docs/payments/payment-gateway/web-integration/standard/).
// It cannot be exercised locally: no Razorpay keys exist in development (the simulated gateway stands in).
import type { ApiCheckout } from '@shared/fee-online'

interface RazorpaySuccess {
  razorpay_payment_id: string
  razorpay_order_id: string
  razorpay_signature: string
}

interface RazorpayOptions {
  key: string
  order_id: string
  amount: number
  currency: 'INR'
  name: string
  description: string
  handler: (response: RazorpaySuccess) => void
  modal: { ondismiss: () => void }
}

declare global {
  interface Window {
    Razorpay?: new (options: RazorpayOptions) => { open: () => void }
  }
}

const SCRIPT_URL = 'https://checkout.razorpay.com/v1/checkout.js'

const LOAD_TIMEOUT_MS = 15_000

let loading: Promise<void> | null = null

/** Loads Razorpay's checkout script once; a failed load can be tried again. */
export function loadRazorpayCheckout(): Promise<void> {
  if (window.Razorpay) return Promise.resolve()
  loading ??= new Promise<void>((resolve, reject) => {
    const script = document.createElement('script')
    script.src = SCRIPT_URL
    script.async = true
    script.onload = () => (window.Razorpay ? resolve() : reject(new Error('Razorpay Checkout did not load.')))
    script.onerror = () => reject(new Error('Razorpay Checkout did not load.'))
    // A script that never answers (a blocked or very slow connection) must not leave the parent waiting forever.
    window.setTimeout(() => reject(new Error('Razorpay Checkout did not load in time.')), LOAD_TIMEOUT_MS)
    document.head.appendChild(script)
  }).catch((error: unknown) => {
    loading = null
    throw error
  })
  return loading
}

/**
 * Opens the checkout for an order. `onReturn` gets what Razorpay hands the browser after a payment; `onDismiss` runs
 * when the parent closes the checkout without one.
 */
export async function openRazorpayCheckout(
  checkout: Extract<ApiCheckout, { provider: 'razorpay' }>,
  on: { onReturn: (providerPaymentId: string, signature: string) => void; onDismiss: () => void; onOpen?: () => void },
): Promise<void> {
  await loadRazorpayCheckout()
  if (!window.Razorpay) throw new Error('Razorpay Checkout did not load.')
  let returned = false
  new window.Razorpay({
    key: checkout.keyId,
    order_id: checkout.providerOrderId,
    amount: checkout.amountPaise,
    currency: 'INR',
    name: checkout.name,
    description: checkout.description,
    handler: (response) => {
      returned = true
      on.onReturn(response.razorpay_payment_id, response.razorpay_signature)
    },
    modal: {
      ondismiss: () => {
        if (!returned) on.onDismiss()
      },
    },
  }).open()
  on.onOpen?.()
}
