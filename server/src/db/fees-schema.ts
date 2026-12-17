// Drizzle definitions of the tables migrations 0017, 0019, 0022 and 0025 create (Prompts 16–18 and 20): fee structures
// (versioned), their heads and instalments, route fees and who rides, one-time heads, concession rules (versioned), fee
// accounts and the append-only ledger, the counter's records, and concession requests, late-fee rules and refunds. The
// migrations are the source of truth (constraints, RLS, grants, the triggers); these must match their columns. School
// tables: only reachable through withSchool. Amounts are bigint paise, read as numbers (every amount is at most ₹1
// crore, far inside a safe integer).
import {
  bigint,
  boolean,
  date,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  smallint,
  text,
  timestamp,
  uuid,
} from 'drizzle-orm/pg-core'
import { FEE_FREQUENCIES, FEE_HEAD_CATEGORIES, LEDGER_ENTRY_TYPES } from '@shared/fee-ledger'

const timestamptz = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' })
const paise = (name: string) => bigint(name, { mode: 'number' })

export const FEE_STRUCTURE_SOURCES = ['seed', 'edit', 'copy_previous_year'] as const
export const PAYMENT_MODES = ['upi', 'card', 'netbanking', 'cash', 'cheque', 'dd'] as const

export const feeStructures = pgTable('fee_structures', {
  id: uuid('id').primaryKey(),
  schoolId: uuid('school_id').notNull(),
  academicYearId: uuid('academic_year_id').notNull(),
  classId: uuid('class_id').notNull(),
  version: integer('version').notNull(),
  source: text('source', { enum: FEE_STRUCTURE_SOURCES }).notNull(),
  copiedFrom: text('copied_from'),
  createdBy: uuid('created_by'),
  createdByName: text('created_by_name').notNull(),
  createdAt: timestamptz('created_at').notNull().defaultNow(),
})

export const feeHeads = pgTable('fee_heads', {
  id: uuid('id').primaryKey(),
  schoolId: uuid('school_id').notNull(),
  structureId: uuid('structure_id').notNull(),
  position: smallint('position').notNull(),
  name: text('name').notNull(),
  category: text('category', { enum: FEE_HEAD_CATEGORIES }).notNull(),
  amountPaise: paise('amount_paise').notNull(),
  frequency: text('frequency', { enum: FEE_FREQUENCIES }).notNull(),
})

export const instalments = pgTable('instalments', {
  id: uuid('id').primaryKey(),
  schoolId: uuid('school_id').notNull(),
  structureId: uuid('structure_id').notNull(),
  seq: smallint('seq').notNull(),
  name: text('name').notNull(),
  dueDate: date('due_date').notNull(),
})

export const routeFees = pgTable('route_fees', {
  id: uuid('id').primaryKey(),
  schoolId: uuid('school_id').notNull(),
  academicYearId: uuid('academic_year_id').notNull(),
  routeKey: text('route_key').notNull(),
  name: text('name').notNull(),
  area: text('area'),
  amountPaise: paise('amount_paise').notNull(),
  createdAt: timestamptz('created_at').notNull().defaultNow(),
  updatedAt: timestamptz('updated_at').notNull().defaultNow(),
})

export const studentRoutes = pgTable(
  'student_routes',
  {
    schoolId: uuid('school_id').notNull(),
    academicYearId: uuid('academic_year_id').notNull(),
    studentId: uuid('student_id').notNull(),
    routeFeeId: uuid('route_fee_id').notNull(),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.schoolId, t.academicYearId, t.studentId] })],
)

export const oneTimeHeads = pgTable('one_time_heads', {
  id: uuid('id').primaryKey(),
  schoolId: uuid('school_id').notNull(),
  academicYearId: uuid('academic_year_id').notNull(),
  position: smallint('position').notNull(),
  name: text('name').notNull(),
  amountPaise: paise('amount_paise').notNull(),
  refundable: boolean('refundable').notNull(),
  note: text('note'),
  createdAt: timestamptz('created_at').notNull().defaultNow(),
})

export const concessionRules = pgTable('concession_rules', {
  id: uuid('id').primaryKey(),
  schoolId: uuid('school_id').notNull(),
  academicYearId: uuid('academic_year_id').notNull(),
  ruleKey: text('rule_key').notNull(),
  version: integer('version').notNull(),
  name: text('name').notNull(),
  kind: text('kind', { enum: ['percent', 'fixed', 'discretionary'] }).notNull(),
  percentBp: integer('percent_bp'),
  amountPaise: paise('amount_paise'),
  capPaise: paise('cap_paise'),
  appliesTo: text('applies_to', { enum: ['tuition', 'all'] }).notNull(),
  automatic: text('automatic', { enum: ['sibling'] }),
  eligibility: text('eligibility').notNull(),
  approverRole: text('approver_role', { enum: ['accountant', 'principal', 'admin'] }).notNull(),
  active: boolean('active').notNull(),
  createdBy: uuid('created_by'),
  createdByName: text('created_by_name').notNull(),
  createdAt: timestamptz('created_at').notNull().defaultNow(),
})

export const feeAccounts = pgTable('fee_accounts', {
  id: uuid('id').primaryKey(),
  schoolId: uuid('school_id').notNull(),
  studentId: uuid('student_id').notNull(),
  academicYearId: uuid('academic_year_id').notNull(),
  structureId: uuid('structure_id').notNull(),
  routeFeeId: uuid('route_fee_id'),
  transportPaise: paise('transport_paise'),
  siblingRuleId: uuid('sibling_rule_id'),
  createdBy: uuid('created_by'),
  createdByName: text('created_by_name').notNull(),
  createdAt: timestamptz('created_at').notNull().defaultNow(),
})

/** Append-only: insert and read only (the migration's triggers refuse UPDATE and DELETE). */
export const ledgerEntries = pgTable('ledger_entries', {
  id: uuid('id').primaryKey(),
  schoolId: uuid('school_id').notNull(),
  /** The order entries went in (the database's identity, assigned at insert). Never set by code. */
  entryNo: bigint('entry_no', { mode: 'number' }),
  accountId: uuid('account_id').notNull(),
  entryType: text('entry_type', { enum: LEDGER_ENTRY_TYPES }).notNull(),
  amountPaise: paise('amount_paise').notNull(),
  instalmentId: uuid('instalment_id'),
  /** Charges and concessions: the account's structure (the instalment must be of it). */
  structureId: uuid('structure_id'),
  concessionRuleId: uuid('concession_rule_id'),
  effectiveOn: date('effective_on').notNull(),
  description: text('description').notNull(),
  note: text('note'),
  paymentMode: text('payment_mode', { enum: PAYMENT_MODES }),
  reversesEntryId: uuid('reverses_entry_id'),
  reversedAmountPaise: paise('reversed_amount_paise'),
  reversedEntryType: text('reversed_entry_type', {
    enum: [
      'charge',
      'concession',
      'opening_balance',
      'imported_payment',
      'payment',
      'late_fee',
      'refund',
      'extra_charge',
    ],
  }),
  reason: text('reason'),
  importBatchId: uuid('import_batch_id'),
  /** Payment entries (0019): the payment (of the same account) this is a share of. */
  paymentId: uuid('payment_id'),
  /** Concessions approved from a request (0022): the request (of the same account). */
  concessionRequestId: uuid('concession_request_id'),
  /** Late fees (0022): the rule version and the period (the day, or the week's first day) it is for. */
  lateFeeRuleId: uuid('late_fee_rule_id'),
  lateFeePeriod: date('late_fee_period'),
  /** Refunds (0022): the approved refund (of the same account). */
  refundId: uuid('refund_id'),
  /** Extra charges (0052): the day it falls due. */
  dueOn: date('due_on'),
  /** Extra charges, and the payment entries that pay them (0052): what it is for ("Hostel fee"). */
  chargeName: text('charge_name'),
  /** Extra charges (0052): the hostel allotment it is the fee of (one charge per allotment). */
  hostelAllotmentId: uuid('hostel_allotment_id'),
  createdBy: uuid('created_by'),
  createdByName: text('created_by_name').notNull(),
  createdAt: timestamptz('created_at').notNull().defaultNow(),
})

/** The office's notes on an account (0052, Task 7): append-only, never shown to the family. */
export const feeAccountNotes = pgTable('fee_account_notes', {
  id: uuid('id').primaryKey(),
  schoolId: uuid('school_id').notNull(),
  accountId: uuid('account_id').notNull(),
  body: text('body').notNull(),
  createdBy: uuid('created_by'),
  createdByName: text('created_by_name').notNull(),
  createdAt: timestamptz('created_at').notNull(),
})

// ── The counter (migration 0019, Prompt 17): append-only like the ledger; a change of state is a new row ────────────

export const PAYMENT_CHANNELS = ['counter', 'online'] as const

export const feePayments = pgTable('fee_payments', {
  id: uuid('id').primaryKey(),
  schoolId: uuid('school_id').notNull(),
  accountId: uuid('account_id').notNull(),
  amountPaise: paise('amount_paise').notNull(),
  mode: text('mode', { enum: PAYMENT_MODES }).notNull(),
  channel: text('channel', { enum: PAYMENT_CHANNELS }).notNull(),
  reference: text('reference'),
  bank: text('bank'),
  remarks: text('remarks'),
  /** The IST day it was taken. */
  paidOn: date('paid_on').notNull(),
  collectedAt: timestamptz('collected_at').notNull(),
  collectedBy: uuid('collected_by'),
  collectedByName: text('collected_by_name').notNull(),
  idempotencyKey: uuid('idempotency_key'),
  /** Who paid (0022): one of the student's guardians, and the name as it was then. */
  payerGuardianId: uuid('payer_guardian_id'),
  payerName: text('payer_name'),
  /** Online payments (0024): the gateway payment (same account) it records; one fee payment per gateway payment. */
  gatewayPaymentId: uuid('gateway_payment_id'),
  createdAt: timestamptz('created_at').notNull().defaultNow(),
})

export interface ReceiptLineRow {
  label: string
  amountPaise: number
}

export const feeReceipts = pgTable('fee_receipts', {
  id: uuid('id').primaryKey(),
  schoolId: uuid('school_id').notNull(),
  paymentId: uuid('payment_id').notNull(),
  financialYear: text('financial_year').notNull(),
  seq: bigint('seq', { mode: 'number' }).notNull(),
  receiptNo: text('receipt_no').notNull(),
  issuedOn: date('issued_on').notNull(),
  lines: jsonb('lines').$type<ReceiptLineRow[]>().notNull(),
  head: text('head').notNull(),
  balanceAfterPaise: paise('balance_after_paise').notNull(),
  createdAt: timestamptz('created_at').notNull().defaultNow(),
})

export const feeReceiptCancellations = pgTable('fee_receipt_cancellations', {
  id: uuid('id').primaryKey(),
  schoolId: uuid('school_id').notNull(),
  receiptId: uuid('receipt_id').notNull(),
  reason: text('reason').notNull(),
  cancelledOn: date('cancelled_on').notNull(),
  cancelledAt: timestamptz('cancelled_at').notNull(),
  cancelledBy: uuid('cancelled_by'),
  cancelledByName: text('cancelled_by_name').notNull(),
  createdAt: timestamptz('created_at').notNull().defaultNow(),
})

export interface ModeTotalRow {
  mode: (typeof PAYMENT_MODES)[number]
  count: number
  amountPaise: number
}

export const dayClosings = pgTable('day_closings', {
  id: uuid('id').primaryKey(),
  schoolId: uuid('school_id').notNull(),
  closedOn: date('closed_on').notNull(),
  closedAt: timestamptz('closed_at').notNull(),
  closedBy: uuid('closed_by'),
  closedByName: text('closed_by_name').notNull(),
  slipNo: text('slip_no').notNull(),
  receiptCount: integer('receipt_count').notNull(),
  totalPaise: paise('total_paise').notNull(),
  cashPaise: paise('cash_paise').notNull(),
  cashCount: integer('cash_count').notNull(),
  instrumentsPaise: paise('instruments_paise').notNull(),
  instrumentCount: integer('instrument_count').notNull(),
  digitalPaise: paise('digital_paise').notNull(),
  /** Of the digital money, what came through the gateway (0024). */
  onlinePaise: paise('online_paise').notNull().default(0),
  onlineCount: integer('online_count').notNull().default(0),
  byMode: jsonb('by_mode').$type<ModeTotalRow[]>().notNull(),
  createdAt: timestamptz('created_at').notNull().defaultNow(),
})

export const bankDeposits = pgTable('bank_deposits', {
  id: uuid('id').primaryKey(),
  schoolId: uuid('school_id').notNull(),
  closingId: uuid('closing_id').notNull(),
  depositedOn: date('deposited_on').notNull(),
  amountPaise: paise('amount_paise').notNull(),
  reference: text('reference').notNull(),
  note: text('note'),
  recordedBy: uuid('recorded_by'),
  recordedByName: text('recorded_by_name').notNull(),
  createdAt: timestamptz('created_at').notNull().defaultNow(),
})

// ── Concessions, late fees and refunds (migration 0022, Prompt 18): append-only; a decision is a row of its own ─────

export const DECISIONS = ['approved', 'rejected'] as const

export const concessionRequests = pgTable('concession_requests', {
  id: uuid('id').primaryKey(),
  schoolId: uuid('school_id').notNull(),
  accountId: uuid('account_id').notNull(),
  ruleId: uuid('rule_id').notNull(),
  amountPaise: paise('amount_paise').notNull(),
  reason: text('reason').notNull(),
  requestedOn: date('requested_on').notNull(),
  requestedAt: timestamptz('requested_at').notNull(),
  requestedBy: uuid('requested_by'),
  requestedByName: text('requested_by_name').notNull(),
  idempotencyKey: uuid('idempotency_key'),
  createdAt: timestamptz('created_at').notNull().defaultNow(),
})

export const concessionDecisions = pgTable('concession_decisions', {
  id: uuid('id').primaryKey(),
  schoolId: uuid('school_id').notNull(),
  requestId: uuid('request_id').notNull(),
  decision: text('decision', { enum: DECISIONS }).notNull(),
  appliedPaise: paise('applied_paise'),
  note: text('note'),
  decidedOn: date('decided_on').notNull(),
  decidedAt: timestamptz('decided_at').notNull(),
  decidedBy: uuid('decided_by'),
  decidedByName: text('decided_by_name').notNull(),
  createdAt: timestamptz('created_at').notNull().defaultNow(),
})

export const lateFeeRules = pgTable('late_fee_rules', {
  id: uuid('id').primaryKey(),
  schoolId: uuid('school_id').notNull(),
  academicYearId: uuid('academic_year_id').notNull(),
  version: integer('version').notNull(),
  kind: text('kind', { enum: ['fixed', 'percent'] }).notNull(),
  amountPaise: paise('amount_paise'),
  percentBp: integer('percent_bp'),
  per: text('per', { enum: ['day', 'week'] }).notNull(),
  graceDays: integer('grace_days').notNull(),
  capPaise: paise('cap_paise'),
  active: boolean('active').notNull(),
  effectiveFrom: date('effective_from').notNull(),
  createdBy: uuid('created_by'),
  createdByName: text('created_by_name').notNull(),
  createdAt: timestamptz('created_at').notNull().defaultNow(),
})

export const REFUND_MODES = ['cash', 'upi', 'card', 'cheque', 'netbanking'] as const

export const feeRefunds = pgTable('fee_refunds', {
  id: uuid('id').primaryKey(),
  schoolId: uuid('school_id').notNull(),
  accountId: uuid('account_id').notNull(),
  receiptId: uuid('receipt_id').notNull(),
  paymentId: uuid('payment_id').notNull(),
  amountPaise: paise('amount_paise').notNull(),
  mode: text('mode', { enum: REFUND_MODES }).notNull(),
  reference: text('reference'),
  reason: text('reason').notNull(),
  requestedOn: date('requested_on').notNull(),
  requestedAt: timestamptz('requested_at').notNull(),
  requestedBy: uuid('requested_by'),
  requestedByName: text('requested_by_name').notNull(),
  idempotencyKey: uuid('idempotency_key'),
  createdAt: timestamptz('created_at').notNull().defaultNow(),
})

export const feeRefundDecisions = pgTable('fee_refund_decisions', {
  id: uuid('id').primaryKey(),
  schoolId: uuid('school_id').notNull(),
  refundId: uuid('refund_id').notNull(),
  decision: text('decision', { enum: DECISIONS }).notNull(),
  note: text('note'),
  decidedOn: date('decided_on').notNull(),
  decidedAt: timestamptz('decided_at').notNull(),
  decidedBy: uuid('decided_by'),
  decidedByName: text('decided_by_name').notNull(),
  createdAt: timestamptz('created_at').notNull().defaultNow(),
})

// ── Fee reminders (migration 0025, Prompt 20): who was reminded about which due on which day. Not money. ───────────

export const feeReminderRuns = pgTable('fee_reminder_runs', {
  id: uuid('id').primaryKey(),
  schoolId: uuid('school_id').notNull(),
  sentOn: date('sent_on').notNull(),
  paid: boolean('paid').notNull(),
  batchId: uuid('batch_id').notNull(),
  estimatedPaise: paise('estimated_paise').notNull(),
  createdBy: uuid('created_by'),
  createdByName: text('created_by_name').notNull(),
  createdAt: timestamptz('created_at').notNull(),
  dispatchedAt: timestamptz('dispatched_at'),
  settledAt: timestamptz('settled_at'),
})

export const feeReminders = pgTable('fee_reminders', {
  id: uuid('id').primaryKey(),
  schoolId: uuid('school_id').notNull(),
  runId: uuid('run_id').notNull(),
  accountId: uuid('account_id').notNull(),
  /** The instalment's id, 'brought_forward', 'refund', or an extra charge's entry id (shared/fee-reports.ts dueKeyOf). */
  dueKey: text('due_key').notNull(),
  instalmentId: uuid('instalment_id'),
  sentOn: date('sent_on').notNull(),
  channel: text('channel', { enum: ['app', 'whatsapp', 'sms'] }).notNull(),
  createdAt: timestamptz('created_at').notNull().defaultNow(),
})

export const feesSchema = {
  feeStructures,
  feeHeads,
  instalments,
  routeFees,
  studentRoutes,
  oneTimeHeads,
  concessionRules,
  feeAccounts,
  feeAccountNotes,
  ledgerEntries,
  feePayments,
  feeReceipts,
  feeReceiptCancellations,
  dayClosings,
  bankDeposits,
  concessionRequests,
  concessionDecisions,
  lateFeeRules,
  feeRefunds,
  feeRefundDecisions,
  feeReminderRuns,
  feeReminders,
}
