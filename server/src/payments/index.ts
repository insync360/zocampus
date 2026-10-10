// Builds the payment gateways for a process (createRuntime, and the unit-test app): which adapters are wired at all is
// the environment's decision (payments-config.ts), which one a school uses is its own gateway account's.
//
//   razorpay    production builds only (staging and production). Never in development or tests: nothing there may call
//               a real gateway.
//   simulated   development and tests (and staging when it is switched on there). Never in real production.
//
// A provider that isn't wired here can't be connected in Settings, can't make an order and gets 404 on its webhook.
import type { GatewayProvider } from '@shared/fee-online'
import type { Database } from '../db/pool'
import { AppError } from '../lib/errors'
import type { GatewayAdapter } from './gateway'
import type { PaymentsConfig } from './payments-config'
import { RazorpayAdapter } from './razorpay'
import { SimulatedGateway, type SimWebhook } from './simulated'

export interface Payments {
  /** The providers a school may connect here, in the order Settings offers them. */
  providers: readonly GatewayProvider[]
  /** The adapter of a wired provider (503 for one that isn't: a row left from another environment). */
  adapterOf(provider: GatewayProvider): GatewayAdapter
  isWired(provider: string): provider is GatewayProvider
  /** Staging: every school is in test mode and no live account can be connected (payments-config.ts). */
  forceTestMode: boolean
  /**
   * The simulated gateway only: how it reaches our own webhook endpoint. createApp sets it to the app's own fetch, so
   * its webhooks go through the real route (rate limit, signature check and all). Unset: nothing is delivered.
   */
  deliverSimWebhook?: (hook: SimWebhook) => Promise<{ status: number }>
  /** How long the simulated gateway waits before sending its webhook (0 in tests: sent before its page answers). */
  simWebhookDelayMs: number
}

export function createPayments(
  config: { nodeEnv: string; payments: PaymentsConfig },
  db: Database,
  options: { fetch?: typeof fetch } = {},
): Payments {
  const adapters = new Map<GatewayProvider, GatewayAdapter>()
  // Checked here as well as in the config: a production build never constructs the simulated gateway unless staging
  // asked for it, and nothing but a production build constructs Razorpay's.
  if (config.payments.razorpay && config.nodeEnv === 'production') {
    const fetchImpl = options.fetch ?? fetch
    adapters.set('razorpay', new RazorpayAdapter((input, init) => fetchImpl(input, init)))
  }
  if (config.payments.simulated) adapters.set('simulated', new SimulatedGateway(db))
  return {
    providers: [...adapters.keys()],
    adapterOf(provider) {
      const adapter = adapters.get(provider)
      if (!adapter) {
        throw new AppError('service_unavailable', 'This payment gateway isn’t available on this server.')
      }
      return adapter
    },
    isWired: (provider): provider is GatewayProvider => adapters.has(provider as GatewayProvider),
    forceTestMode: config.payments.forceTest,
    simWebhookDelayMs: config.nodeEnv === 'test' ? 0 : 1500,
  }
}

export type { GatewayAdapter, GatewayCredentials, GatewayEvent, GatewayPayment } from './gateway'
