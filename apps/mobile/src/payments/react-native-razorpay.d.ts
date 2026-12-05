// Types for react-native-razorpay 3.0.0's entry (RazorpayCheckout.js ships without a declaration). Only what the app
// calls: open() resolves with the checkout's hand-back after a payment and rejects with { code, description } when the
// checkout closes without one (cancelled, failed, or a network error).
declare module 'react-native-razorpay' {
  export interface RazorpayCheckoutOptions {
    key: string
    order_id: string
    amount: number
    currency: 'INR'
    name: string
    description: string
    theme?: { color?: string }
  }

  export interface RazorpaySuccess {
    razorpay_payment_id: string
    razorpay_order_id?: string
    razorpay_signature?: string
  }

  const RazorpayCheckout: {
    open(options: RazorpayCheckoutOptions): Promise<RazorpaySuccess>
  }
  export default RazorpayCheckout
}
