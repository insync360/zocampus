// zod schemas for Prompt 19's online payment API, mirroring shared/fee-online.ts. Request validation only.
import { z } from 'zod'
import { MAX_AMOUNT_PAISE } from '@shared/fee-ledger'
import { GATEWAY_LIMITS, GATEWAY_PROVIDERS, MIN_ONLINE_PAISE } from '@shared/fee-online'
import { PAYMENT_MODES } from '@shared/uat'

export const createOrderBody = z.strictObject({
  studentId: z.uuid(),
  amountPaise: z.number().int().min(MIN_ONLINE_PAISE).max(MAX_AMOUNT_PAISE),
})

export const returnBody = z.strictObject({
  providerPaymentId: z.string().regex(/^[A-Za-z0-9_]{6,30}$/),
  signature: z.string().regex(/^[0-9a-fA-F]{64}$/),
})

export const resolveMismatchBody = z.strictObject({
  action: z.enum(['post', 'dismiss']),
  note: z.string().trim().min(GATEWAY_LIMITS.minNote).max(GATEWAY_LIMITS.note),
})

export const gatewayModeParam = z.object({ mode: z.enum(PAYMENT_MODES) })

const secret = z.string().trim().min(8).max(GATEWAY_LIMITS.secret).optional()

export const saveGatewayBody = z.strictObject({
  provider: z.enum(GATEWAY_PROVIDERS),
  keyId: z
    .string()
    .trim()
    .regex(/^[A-Za-z0-9_]{8,40}$/)
    .optional(),
  keySecret: secret,
  webhookSecret: secret,
  enabled: z.boolean(),
})

/** The simulated gateway's pay page (routes/sim-gateway.ts). */
export const simOrderQuery = z.object({
  order: z.string().regex(/^order_sim_[A-Za-z0-9]{14}$/),
  a: z.string().regex(/^[A-Za-z0-9_-]{32,64}$/),
  t: z.string().regex(/^[0-9a-f]{64}$/),
})

export const simPayBody = z.strictObject({
  outcome: z.enum(['success', 'failure']),
  method: z.enum(['upi', 'card', 'netbanking']).default('upi'),
  /** Send the webhook (the default), or lose it: the payment is captured but we are never told (for reconciliation). */
  webhook: z.enum(['send', 'drop']).default('send'),
})
