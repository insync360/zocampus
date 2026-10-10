// Drizzle definitions of the tables migration 0027 creates (Prompt 28): leave types, staff leave requests and their
// approved days, the append-only balance ledger, and reimbursement claims. The migration is the source of truth
// (constraints, RLS, grants, the append-only triggers); these must match its columns. School tables: only reachable
// through withSchool.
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
import { CLAIM_PAYOUTS, CLAIM_STATUSES, CLAIM_TYPES, LEAVE_ENTRY_KINDS, STAFF_LEAVE_STATUSES } from '@shared/hr'

const timestamptz = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' })
const audit = {
  createdAt: timestamptz('created_at').notNull().defaultNow(),
  updatedAt: timestamptz('updated_at').notNull().defaultNow(),
}

export const leaveTypes = pgTable('leave_types', {
  id: uuid('id').primaryKey(),
  schoolId: uuid('school_id').notNull(),
  code: text('code').notNull(),
  name: text('name').notNull(),
  paid: boolean('paid').notNull(),
  quotaHalfDays: smallint('quota_half_days'),
  carryForwardMaxHalfDays: smallint('carry_forward_max_half_days').notNull().default(0),
  sortOrder: smallint('sort_order').notNull().default(0),
  ...audit,
})

export const staffLeaveRequests = pgTable('staff_leave_requests', {
  id: uuid('id').primaryKey(),
  schoolId: uuid('school_id').notNull(),
  staffId: uuid('staff_id').notNull(),
  leaveTypeId: uuid('leave_type_id').notNull(),
  academicYearId: uuid('academic_year_id').notNull(),
  fromDate: date('from_date').notNull(),
  toDate: date('to_date').notNull(),
  halfDay: boolean('half_day').notNull().default(false),
  halfDays: smallint('half_days').notNull(),
  paid: boolean('paid').notNull(),
  reason: text('reason').notNull(),
  status: text('status', { enum: STAFF_LEAVE_STATUSES }).notNull(),
  appliedBy: uuid('applied_by'),
  appliedAt: timestamptz('applied_at').notNull(),
  decidedBy: uuid('decided_by'),
  decidedByStaffId: uuid('decided_by_staff_id'),
  decidedByName: text('decided_by_name'),
  decidedAt: timestamptz('decided_at'),
  decisionNote: text('decision_note'),
  cancelledBy: uuid('cancelled_by'),
  cancelledByName: text('cancelled_by_name'),
  cancelledAt: timestamptz('cancelled_at'),
  cancelReason: text('cancel_reason'),
  ...audit,
})

export const staffLeaveDays = pgTable(
  'staff_leave_days',
  {
    schoolId: uuid('school_id').notNull(),
    staffId: uuid('staff_id').notNull(),
    leaveDate: date('leave_date').notNull(),
    leaveRequestId: uuid('leave_request_id').notNull(),
    halfDays: smallint('half_days').notNull(),
    paid: boolean('paid').notNull(),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.schoolId, t.staffId, t.leaveDate] })],
)

export const leaveBalanceEntries = pgTable('leave_balance_entries', {
  id: uuid('id').primaryKey(),
  schoolId: uuid('school_id').notNull(),
  staffId: uuid('staff_id').notNull(),
  leaveTypeId: uuid('leave_type_id').notNull(),
  academicYearId: uuid('academic_year_id').notNull(),
  kind: text('kind', { enum: LEAVE_ENTRY_KINDS }).notNull(),
  halfDays: smallint('half_days').notNull(),
  leaveRequestId: uuid('leave_request_id'),
  reason: text('reason'),
  createdBy: uuid('created_by'),
  createdByName: text('created_by_name').notNull(),
  createdAt: timestamptz('created_at').notNull(),
})

export const staffClaims = pgTable('staff_claims', {
  id: uuid('id').primaryKey(),
  schoolId: uuid('school_id').notNull(),
  claimNo: integer('claim_no').notNull(),
  staffId: uuid('staff_id').notNull(),
  claimType: text('claim_type', { enum: CLAIM_TYPES }).notNull(),
  amountPaise: bigint('amount_paise', { mode: 'number' }).notNull(),
  expenseDate: date('expense_date').notNull(),
  description: text('description').notNull(),
  receiptKey: text('receipt_key'),
  receiptName: text('receipt_name'),
  receiptType: text('receipt_type'),
  receiptSize: bigint('receipt_size', { mode: 'number' }),
  status: text('status', { enum: CLAIM_STATUSES }).notNull(),
  submittedBy: uuid('submitted_by'),
  submittedAt: timestamptz('submitted_at').notNull(),
  decidedBy: uuid('decided_by'),
  decidedByStaffId: uuid('decided_by_staff_id'),
  decidedByName: text('decided_by_name'),
  decidedAt: timestamptz('decided_at'),
  decisionNote: text('decision_note'),
  payout: text('payout', { enum: CLAIM_PAYOUTS }),
  payrollMonth: text('payroll_month'),
  payoutSetBy: uuid('payout_set_by'),
  payoutSetByName: text('payout_set_by_name'),
  payoutSetAt: timestamptz('payout_set_at'),
  paidOn: date('paid_on'),
  paidReference: text('paid_reference'),
  paidBy: uuid('paid_by'),
  paidByName: text('paid_by_name'),
  paidAt: timestamptz('paid_at'),
  ...audit,
})

export const hrSchema = { leaveTypes, staffLeaveRequests, staffLeaveDays, leaveBalanceEntries, staffClaims }
