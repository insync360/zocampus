// Payment gateway configuration (Prompt 19), read with the rest of the config by loadConfig.
//
// A school's gateway keys are never in the environment: each school connects its own account in Settings →
// Integrations, and the secrets are sealed in the database (gateway_accounts). What the environment decides is which
// adapters this process may wire at all:
//
//   razorpay    only with NODE_ENV=production (staging and production). Development and tests can never wire it: no
//               test or local run ever calls a real gateway (a school that saves Razorpay keys there is refused).
//   simulated   the simulated gateway (src/payments/simulated.ts): orders, a local pay / fail page and signed webhooks
//               to our own endpoint. Always in development and tests. In production never, with one exception:
//
// Staging (APP_ENV=staging) is forced into test mode: a school there uses its test account even when it is Live, and a
// live account can't be connected at all.
//
//   PAYMENT_SIMULATED_GATEWAY=true   staging only (APP_ENV=staging), so the demo school can be shown paying before
//                                    any school has Razorpay keys. Set with APP_ENV=production it stops the server.
import { z } from 'zod'

const optional = <T extends z.ZodType>(schema: T) =>
  z.preprocess((value) => (value === '' ? undefined : value), schema.optional())

export const paymentsEnvSchema = z.object({
  PAYMENT_SIMULATED_GATEWAY: optional(z.enum(['true', 'false'])),
})

export type PaymentsEnv = z.output<typeof paymentsEnvSchema> & { APP_ENV?: string }

export interface PaymentsConfig {
  /** The simulated gateway may be connected and used here. Never true in real production. */
  simulated: boolean
  /** The Razorpay adapter may be connected and called here. */
  razorpay: boolean
  /**
   * Staging (APP_ENV=staging): every school is in test mode whatever its lifecycle says, and no live account can be
   * connected. Staging never takes real money (Prompt 19: "UAT and staging force test mode").
   */
  forceTest: boolean
}

export function paymentsConfigProblems(env: PaymentsEnv, nodeEnv: string): [string, string][] {
  const problems: [string, string][] = []
  if (nodeEnv === 'production' && env.PAYMENT_SIMULATED_GATEWAY === 'true' && env.APP_ENV !== 'staging') {
    problems.push(['PAYMENT_SIMULATED_GATEWAY', 'is for staging only: production never uses the simulated gateway'])
  }
  return problems
}

export function toPaymentsConfig(env: PaymentsEnv, nodeEnv: 'development' | 'test' | 'production'): PaymentsConfig {
  const production = nodeEnv === 'production'
  return {
    simulated: !production || (env.APP_ENV === 'staging' && env.PAYMENT_SIMULATED_GATEWAY === 'true'),
    razorpay: production,
    forceTest: production && env.APP_ENV === 'staging',
  }
}
