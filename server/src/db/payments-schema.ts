// Drizzle definitions of the tables migration 0024 creates (Prompt 19: online payment through the school's gateway).
// The migration is the source of truth (constraints, RLS, grants, the append-only triggers); these must match its
// columns. School tables: only reachable through withSchool. gateway_accounts holds the school's key secret and webhook
// secret sealed by the application (src/payments/accounts.ts): nothing outside that file reads those two columns.
import { bigint, boolean, date, integer, jsonb, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core'
import { GATEWAY_PROVIDERS, MISMATCH_KINDS } from '@shared/fee-online'
import { PAYMENT_MODES as GATEWAY_MODES } from '@shared/uat'

const timestamptz = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' })
const paise = (name: string) => bigint(name, { mode: 'number' })

export const gatewayAccounts = pgTable('gateway_accounts', {
  id: uuid('id').primaryKey(),
  schoolId: uuid('school_id').notNull(),
  mode: text('mode', { enum: GATEWAY_MODES }).notNull(),
  provider: text('provider', { enum: GATEWAY_PROVIDERS }).notNull(),
  keyId: text('key_id').notNull(),
  keySecretSealed: text('key_secret_sealed').notNull(),
  webhookSecretSealed: text('webhook_secret_sealed').notNull(),
  webhookToken: text('webhook_token').notNull(),
  enabled: boolean('enabled').notNull().default(true),
  lastTestedAt: timestamptz('last_tested_at'),
  lastTestOk: boolean('last_test_ok'),
  lastTestMessage: text('last_test_message'),
  updatedBy: uuid('updated_by'),
  updatedByName: text('updated_by_name').notNull(),
  createdAt: timestamptz('created_at').notNull().defaultNow(),
  updatedAt: timestamptz('updated_at').notNull().defaultNow(),
})

export const gatewayOrders = pgTable('gateway_orders', {
  id: uuid('id').primaryKey(),
  schoolId: uuid('school_id').notNull(),
  gatewayAccountId: uuid('gateway_account_id').notNull(),
  provider: text('provider', { enum: GATEWAY_PROVIDERS }).notNull(),
  mode: text('mode', { enum: GATEWAY_MODES }).notNull(),
  accountId: uuid('account_id').notNull(),
  amountPaise: paise('amount_paise').notNull(),
  currency: text('currency').notNull(),
  providerOrderId: text('provider_order_id').notNull(),
  createdBy: uuid('created_by').notNull(),
  payerGuardianId: uuid('payer_guardian_id'),
  payerName: text('payer_name'),
  idempotencyKey: uuid('idempotency_key'),
  createdAt: timestamptz('created_at').notNull(),
})

export const GATEWAY_PAYMENT_STATUSES = ['recorded', 'held'] as const
export const HOLD_REASONS = ['amount_mismatch', 'currency_mismatch', 'order_already_paid', 'mode_mismatch'] as const
export type HoldReason = (typeof HOLD_REASONS)[number]
export const PAYMENT_SOURCES = ['webhook', 'reconciliation'] as const
export type PaymentSource = (typeof PAYMENT_SOURCES)[number]

export const gatewayPayments = pgTable('gateway_payments', {
  id: uuid('id').primaryKey(),
  schoolId: uuid('school_id').notNull(),
  orderId: uuid('order_id').notNull(),
  accountId: uuid('account_id').notNull(),
  provider: text('provider', { enum: GATEWAY_PROVIDERS }).notNull(),
  providerPaymentId: text('provider_payment_id').notNull(),
  amountPaise: paise('amount_paise').notNull(),
  currency: text('currency').notNull(),
  method: text('method').notNull(),
  status: text('status', { enum: GATEWAY_PAYMENT_STATUSES }).notNull(),
  holdReason: text('hold_reason', { enum: HOLD_REASONS }),
  source: text('source', { enum: PAYMENT_SOURCES }).notNull(),
  capturedAt: timestamptz('captured_at').notNull(),
  createdAt: timestamptz('created_at').notNull().defaultNow(),
})

export const EVENT_OUTCOMES = ['recorded', 'duplicate', 'held', 'failed', 'noted', 'ignored'] as const
export type EventOutcome = (typeof EVENT_OUTCOMES)[number]

export const gatewayEvents = pgTable('gateway_events', {
  id: uuid('id').primaryKey(),
  schoolId: uuid('school_id').notNull(),
  gatewayAccountId: uuid('gateway_account_id').notNull(),
  provider: text('provider', { enum: GATEWAY_PROVIDERS }).notNull(),
  eventId: text('event_id').notNull(),
  eventType: text('event_type').notNull(),
  source: text('source', { enum: ['webhook', 'return'] }).notNull(),
  providerOrderId: text('provider_order_id'),
  providerPaymentId: text('provider_payment_id'),
  outcome: text('outcome', { enum: EVENT_OUTCOMES }).notNull(),
  payload: jsonb('payload').$type<Record<string, unknown>>().notNull(),
  receivedAt: timestamptz('received_at').notNull(),
  createdAt: timestamptz('created_at').notNull().defaultNow(),
})

export const gatewayMismatches = pgTable('gateway_mismatches', {
  id: uuid('id').primaryKey(),
  schoolId: uuid('school_id').notNull(),
  kind: text('kind', { enum: MISMATCH_KINDS }).notNull(),
  provider: text('provider', { enum: GATEWAY_PROVIDERS }).notNull(),
  providerPaymentId: text('provider_payment_id').notNull(),
  gatewayPaymentId: uuid('gateway_payment_id').notNull(),
  gatewayAmountPaise: paise('gateway_amount_paise'),
  expectedAmountPaise: paise('expected_amount_paise'),
  detail: text('detail'),
  foundBy: text('found_by', { enum: PAYMENT_SOURCES }).notNull(),
  foundAt: timestamptz('found_at').notNull(),
  createdAt: timestamptz('created_at').notNull().defaultNow(),
})

export const gatewayMismatchResolutions = pgTable('gateway_mismatch_resolutions', {
  id: uuid('id').primaryKey(),
  schoolId: uuid('school_id').notNull(),
  mismatchId: uuid('mismatch_id').notNull(),
  action: text('action', { enum: ['posted', 'dismissed'] }).notNull(),
  note: text('note').notNull(),
  feePaymentId: uuid('fee_payment_id'),
  resolvedOn: date('resolved_on').notNull(),
  resolvedAt: timestamptz('resolved_at').notNull(),
  resolvedBy: uuid('resolved_by'),
  resolvedByName: text('resolved_by_name').notNull(),
  createdAt: timestamptz('created_at').notNull().defaultNow(),
})

export const gatewaySettlements = pgTable('gateway_settlements', {
  id: uuid('id').primaryKey(),
  schoolId: uuid('school_id').notNull(),
  provider: text('provider', { enum: GATEWAY_PROVIDERS }).notNull(),
  providerPaymentId: text('provider_payment_id').notNull(),
  settlementId: text('settlement_id').notNull(),
  utr: text('utr'),
  amountPaise: paise('amount_paise').notNull(),
  feePaise: paise('fee_paise').notNull(),
  taxPaise: paise('tax_paise').notNull(),
  settledOn: date('settled_on').notNull(),
  createdAt: timestamptz('created_at').notNull().defaultNow(),
})

export const gatewayReconciliationRuns = pgTable('gateway_reconciliation_runs', {
  id: uuid('id').primaryKey(),
  schoolId: uuid('school_id').notNull(),
  gatewayAccountId: uuid('gateway_account_id').notNull(),
  provider: text('provider', { enum: GATEWAY_PROVIDERS }).notNull(),
  mode: text('mode', { enum: GATEWAY_MODES }).notNull(),
  triggeredBy: text('triggered_by', { enum: ['job', 'manual'] }).notNull(),
  windowFrom: timestamptz('window_from').notNull(),
  windowTo: timestamptz('window_to').notNull(),
  status: text('status', { enum: ['ok', 'failed'] }).notNull(),
  gatewayPayments: integer('gateway_payments').notNull(),
  recovered: integer('recovered').notNull(),
  held: integer('held').notNull(),
  mismatches: integer('mismatches').notNull(),
  settled: integer('settled').notNull(),
  error: text('error'),
  ranAt: timestamptz('ran_at').notNull(),
  runBy: uuid('run_by'),
  runByName: text('run_by_name').notNull(),
  createdAt: timestamptz('created_at').notNull().defaultNow(),
})

export const simGatewayPayments = pgTable('sim_gateway_payments', {
  id: uuid('id').primaryKey(),
  schoolId: uuid('school_id').notNull(),
  gatewayAccountId: uuid('gateway_account_id').notNull(),
  providerOrderId: text('provider_order_id').notNull(),
  providerPaymentId: text('provider_payment_id').notNull(),
  amountPaise: paise('amount_paise').notNull(),
  status: text('status', { enum: ['captured', 'failed'] }).notNull(),
  method: text('method', { enum: ['upi', 'card', 'netbanking'] }).notNull(),
  paidAt: timestamptz('paid_at').notNull(),
  createdAt: timestamptz('created_at').notNull().defaultNow(),
})

export const paymentsSchema = {
  gatewayAccounts,
  gatewayOrders,
  gatewayPayments,
  gatewayEvents,
  gatewayMismatches,
  gatewayMismatchResolutions,
  gatewaySettlements,
  gatewayReconciliationRuns,
  simGatewayPayments,
}
