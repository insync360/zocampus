// The payment gateway's mode for a school (Prompt 11; PLAT-3). Prompt 18's gateway integration must take its mode from
// here, never from the configured schools.payment_mode: the database computes payment_mode_effective (migration 0011)
// from the configured mode, the lifecycle state and the training flag, so UAT, Handover, every earlier state and every
// training sandbox are in test mode whatever the platform configured (shared/uat.ts effectivePaymentMode mirrors it).
import { sql } from 'drizzle-orm'
import { PAYMENT_MODES, type PaymentMode } from '@shared/uat'
import type { SchoolScope } from '../db/school-scope'

/** `forceTest`: this deployment never takes real money (staging; payments-config.ts), whatever the school's state. */
export interface ModePolicy {
  forceTest?: boolean
}

export async function paymentModeFor({ tx, schoolId }: SchoolScope, policy: ModePolicy = {}): Promise<PaymentMode> {
  if (policy.forceTest) return 'test'
  const { rows } = await tx.execute<{ mode: string }>(
    sql`SELECT payment_mode_effective AS mode FROM schools WHERE id = ${schoolId}`,
  )
  const mode = rows[0]?.mode
  // Anything unexpected (no row) fails safe: test mode never moves real money.
  return (PAYMENT_MODES as readonly string[]).includes(mode ?? '') ? (mode as PaymentMode) : 'test'
}
