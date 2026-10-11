// Drizzle definitions of the tables migration 0033 creates (Prompt 34): the student lifecycle's history, transfer
// certificates, and the year rollover's run, exceptions and carried balances. The migration is the source of truth
// (constraints, RLS, grants, the state machine and the archive guards); these must match its columns. School tables:
// only reachable through withSchool.
import { bigint, date, jsonb, pgTable, primaryKey, text, timestamp, uuid } from 'drizzle-orm/pg-core'
import { LIFECYCLE_EVENT_KINDS, WITHDRAWAL_REASONS } from '@shared/student-lifecycle'
import { ROLLOVER_DECISIONS } from '@shared/rollover'
import { STUDENT_STATUSES } from '@shared/people'

const timestamptz = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' })

export const rolloverRuns = pgTable('rollover_runs', {
  id: uuid('id').primaryKey(),
  schoolId: uuid('school_id').notNull(),
  fromYearId: uuid('from_year_id').notNull(),
  toYearId: uuid('to_year_id').notNull(),
  status: text('status', { enum: ['draft', 'committed'] })
    .notNull()
    .default('draft'),
  planHash: text('plan_hash'),
  summary: jsonb('summary'),
  acknowledged: text('acknowledged').array().notNull().default([]),
  preparedBy: uuid('prepared_by'),
  preparedByName: text('prepared_by_name').notNull(),
  preparedAt: timestamptz('prepared_at').notNull().defaultNow(),
  committedBy: uuid('committed_by'),
  committedByName: text('committed_by_name'),
  committedAt: timestamptz('committed_at'),
  createdAt: timestamptz('created_at').notNull().defaultNow(),
  updatedAt: timestamptz('updated_at').notNull().defaultNow(),
})

export const studentLifecycleEvents = pgTable('student_lifecycle_events', {
  id: uuid('id').primaryKey(),
  schoolId: uuid('school_id').notNull(),
  /** The order events were recorded in (an identity, assigned by the database). */
  eventNo: bigint('event_no', { mode: 'number' }).generatedAlwaysAsIdentity(),
  studentId: uuid('student_id').notNull(),
  kind: text('kind', { enum: LIFECYCLE_EVENT_KINDS }).notNull(),
  effectiveOn: date('effective_on').notNull(),
  fromStatus: text('from_status', { enum: STUDENT_STATUSES }),
  toStatus: text('to_status', { enum: STUDENT_STATUSES }).notNull(),
  academicYearId: uuid('academic_year_id'),
  fromEnrolmentId: uuid('from_enrolment_id'),
  toEnrolmentId: uuid('to_enrolment_id'),
  reasonCode: text('reason_code', { enum: WITHDRAWAL_REASONS }),
  note: text('note'),
  rolloverRunId: uuid('rollover_run_id'),
  /** Stamped by the database: the transaction that wrote the row. */
  txid: bigint('txid', { mode: 'number' }).notNull().default(0),
  createdBy: uuid('created_by'),
  createdByName: text('created_by_name').notNull(),
  createdAt: timestamptz('created_at').notNull().defaultNow(),
})

export const studentCertificates = pgTable('student_certificates', {
  id: uuid('id').primaryKey(),
  schoolId: uuid('school_id').notNull(),
  studentId: uuid('student_id').notNull(),
  kind: text('kind', { enum: ['transfer'] }).notNull(),
  financialYear: text('financial_year').notNull(),
  seq: bigint('seq', { mode: 'number' }).notNull(),
  certificateNo: text('certificate_no').notNull(),
  lifecycleEventId: uuid('lifecycle_event_id').notNull(),
  issuedOn: date('issued_on').notNull(),
  data: jsonb('data').notNull(),
  issuedBy: uuid('issued_by'),
  issuedByName: text('issued_by_name').notNull(),
  createdAt: timestamptz('created_at').notNull().defaultNow(),
})

export const rolloverDecisions = pgTable(
  'rollover_decisions',
  {
    schoolId: uuid('school_id').notNull(),
    runId: uuid('run_id').notNull(),
    studentId: uuid('student_id').notNull(),
    action: text('action', { enum: ROLLOVER_DECISIONS }).notNull(),
    toSectionId: uuid('to_section_id'),
    note: text('note'),
    decidedBy: uuid('decided_by'),
    decidedByName: text('decided_by_name').notNull(),
    decidedAt: timestamptz('decided_at').notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.schoolId, t.runId, t.studentId] })],
)

export const rolloverFeeCarries = pgTable('rollover_fee_carries', {
  id: uuid('id').primaryKey(),
  schoolId: uuid('school_id').notNull(),
  runId: uuid('run_id').notNull(),
  studentId: uuid('student_id').notNull(),
  fromAccountId: uuid('from_account_id').notNull(),
  toAccountId: uuid('to_account_id').notNull(),
  amountPaise: bigint('amount_paise', { mode: 'number' }).notNull(),
  ledgerEntryId: uuid('ledger_entry_id').notNull(),
  entryType: text('entry_type', { enum: ['opening_balance'] })
    .notNull()
    .default('opening_balance'),
  createdAt: timestamptz('created_at').notNull().defaultNow(),
})

export const lifecycleSchema = {
  rolloverRuns,
  studentLifecycleEvents,
  studentCertificates,
  rolloverDecisions,
  rolloverFeeCarries,
}
