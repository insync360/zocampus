// Drizzle definitions of the tables migration 0017 creates (Prompt 16): fee structures (versioned), their heads and
// instalments, route fees and who rides, one-time heads, concession rules (versioned), fee accounts and the append-only
// ledger. The migration is the source of truth (constraints, RLS, grants, the ledger's triggers); these must match its
// columns. School tables: only reachable through withSchool. Amounts are bigint paise, read as numbers (every amount is
// at most ₹1 crore, far inside a safe integer).
import {
  bigint,
  boolean,
  date,
  integer,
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
    enum: ['charge', 'concession', 'opening_balance', 'imported_payment'],
  }),
  reason: text('reason'),
  importBatchId: uuid('import_batch_id'),
  createdBy: uuid('created_by'),
  createdByName: text('created_by_name').notNull(),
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
  ledgerEntries,
}
