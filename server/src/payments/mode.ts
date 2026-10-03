// The payment gateway's mode for a school (Prompt 11; PLAT-3). Prompt 18's gateway integration must take its mode from
// here, never from the configured schools.payment_mode: the database computes payment_mode_effective (migration 0010)
// from the configured mode, the lifecycle state and the training flag, so UAT, Handover, every earlier state and every
// training sandbox are in test mode whatever the platform configured (shared/uat.ts effectivePaymentMode mirrors it).
import { sql } from 'drizzle-orm'
import { PAYMENT_MODES, type PaymentMode } from '@shared/uat'
import type { SchoolScope } from '../db/school-scope'

export async function paymentModeFor({ tx, schoolId }: SchoolScope): Promise<PaymentMode> {
  const { rows } = await tx.execute<{ mode: string }>(
    sql`SELECT payment_mode_effective AS mode FROM schools WHERE id = ${schoolId}`,
  )
  const mode = rows[0]?.mode
  // Anything unexpected (no row) fails safe: test mode never moves real money.
  return (PAYMENT_MODES as readonly string[]).includes(mode ?? '') ? (mode as PaymentMode) : 'test'
}
