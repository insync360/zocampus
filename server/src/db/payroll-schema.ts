// Drizzle definitions of the tables migration 0029 creates (Prompt 29): salary templates and their versions, each
// person's structure, salary bank accounts, loans, adjustments, payroll runs, payslips and their lines. The migration is
// the source of truth (constraints, RLS, grants, the state machine and freeze triggers); these must match its columns.
// School tables: only reachable through withSchool.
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
import type { RuleOrigins } from '@shared/statutory'
import type { StatutoryRules } from '@shared/statutory-rules'
import {
  PAYROLL_RUN_STATUSES,
  type ApiNotOnPayroll,
  type LopDay,
  type PayrollException,
  type SalaryComponent,
} from '@shared/payroll'

/** What a run keeps of the statutory rules it was calculated with (payroll_runs.statutory). */
export interface RunStatutory {
  rules: StatutoryRules
  origins: RuleOrigins
}

const timestamptz = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' })
const paise = (name: string) => bigint(name, { mode: 'number' })

export const salaryTemplates = pgTable('salary_templates', {
  id: uuid('id').primaryKey(),
  schoolId: uuid('school_id').notNull(),
  key: text('key').notNull(),
  name: text('name').notNull(),
  description: text('description').notNull().default(''),
  basicMinPaise: paise('basic_min_paise').notNull(),
  basicMaxPaise: paise('basic_max_paise').notNull(),
  sortOrder: smallint('sort_order').notNull().default(0),
  createdAt: timestamptz('created_at').notNull().defaultNow(),
  updatedAt: timestamptz('updated_at').notNull().defaultNow(),
})

export const salaryTemplateVersions = pgTable('salary_template_versions', {
  id: uuid('id').primaryKey(),
  schoolId: uuid('school_id').notNull(),
  templateId: uuid('template_id').notNull(),
  effectiveMonth: text('effective_month').notNull(),
  components: jsonb('components').$type<SalaryComponent[]>().notNull(),
  summary: text('summary'),
  createdBy: uuid('created_by'),
  createdByName: text('created_by_name').notNull(),
  createdAt: timestamptz('created_at').notNull(),
})

export const staffSalaryStructures = pgTable('staff_salary_structures', {
  id: uuid('id').primaryKey(),
  schoolId: uuid('school_id').notNull(),
  staffId: uuid('staff_id').notNull(),
  effectiveMonth: text('effective_month').notNull(),
  templateId: uuid('template_id'),
  basicPayPaise: paise('basic_pay_paise').notNull(),
  tdsMonthlyPaise: paise('tds_monthly_paise').notNull().default(0),
  createdBy: uuid('created_by'),
  createdByName: text('created_by_name').notNull(),
  createdAt: timestamptz('created_at').notNull(),
})

export const staffBankAccounts = pgTable(
  'staff_bank_accounts',
  {
    schoolId: uuid('school_id').notNull(),
    staffId: uuid('staff_id').notNull(),
    holderName: text('holder_name').notNull(),
    bankName: text('bank_name').notNull(),
    ifsc: text('ifsc').notNull(),
    accountSealed: text('account_sealed').notNull(),
    accountLast4: text('account_last4').notNull(),
    accountFingerprint: text('account_fingerprint').notNull(),
    updatedBy: uuid('updated_by'),
    updatedByName: text('updated_by_name'),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
    updatedAt: timestamptz('updated_at').notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.schoolId, t.staffId] })],
)

export const staffLoans = pgTable('staff_loans', {
  id: uuid('id').primaryKey(),
  schoolId: uuid('school_id').notNull(),
  staffId: uuid('staff_id').notNull(),
  kind: text('kind', { enum: ['advance', 'loan'] }).notNull(),
  description: text('description').notNull(),
  principalPaise: paise('principal_paise').notNull(),
  instalmentPaise: paise('instalment_paise').notNull(),
  startMonth: text('start_month').notNull(),
  status: text('status', { enum: ['active', 'cancelled'] })
    .notNull()
    .default('active'),
  createdBy: uuid('created_by'),
  createdByName: text('created_by_name').notNull(),
  createdAt: timestamptz('created_at').notNull(),
  cancelledBy: uuid('cancelled_by'),
  cancelledByName: text('cancelled_by_name'),
  cancelledAt: timestamptz('cancelled_at'),
  cancelReason: text('cancel_reason'),
})

export const payrollRuns = pgTable('payroll_runs', {
  id: uuid('id').primaryKey(),
  schoolId: uuid('school_id').notNull(),
  month: text('month').notNull(),
  origin: text('origin', { enum: ['run', 'history'] })
    .notNull()
    .default('run'),
  status: text('status', { enum: PAYROLL_RUN_STATUSES }).notNull().default('draft'),
  monthDays: smallint('month_days').notNull(),
  workingDays: smallint('working_days').notNull().default(0),
  workingWeekdays: smallint('working_weekdays').array(),
  notOnPayroll: jsonb('not_on_payroll').$type<ApiNotOnPayroll[]>().notNull().default([]),
  asOf: date('as_of'),
  payDate: date('pay_date'),
  calcDigest: text('calc_digest'),
  headcount: integer('headcount').notNull().default(0),
  grossPaise: paise('gross_paise').notNull().default(0),
  deductionsPaise: paise('deductions_paise').notNull().default(0),
  netPaise: paise('net_paise').notNull().default(0),
  createdBy: uuid('created_by'),
  createdByName: text('created_by_name').notNull(),
  createdAt: timestamptz('created_at').notNull(),
  calculatedBy: uuid('calculated_by'),
  calculatedByName: text('calculated_by_name'),
  calculatedAt: timestamptz('calculated_at'),
  lockedBy: uuid('locked_by'),
  lockedByName: text('locked_by_name'),
  lockedAt: timestamptz('locked_at'),
  publishedBy: uuid('published_by'),
  publishedByName: text('published_by_name'),
  publishedAt: timestamptz('published_at'),
  updatedAt: timestamptz('updated_at').notNull().defaultNow(),
  // Migration 0032: the statutory rules the run was calculated with (null: a history run, or one from before it).
  statutory: jsonb('statutory').$type<RunStatutory | null>(),
})

export const payrollAdjustments = pgTable('payroll_adjustments', {
  id: uuid('id').primaryKey(),
  schoolId: uuid('school_id').notNull(),
  staffId: uuid('staff_id').notNull(),
  kind: text('kind', { enum: ['earning', 'deduction'] }).notNull(),
  label: text('label').notNull(),
  reason: text('reason').notNull(),
  amountPaise: paise('amount_paise').notNull(),
  forMonth: text('for_month'),
  status: text('status', { enum: ['pending', 'applied', 'cancelled'] })
    .notNull()
    .default('pending'),
  appliedRunId: uuid('applied_run_id'),
  createdBy: uuid('created_by'),
  createdByName: text('created_by_name').notNull(),
  createdAt: timestamptz('created_at').notNull(),
  cancelledBy: uuid('cancelled_by'),
  cancelledByName: text('cancelled_by_name'),
  cancelledAt: timestamptz('cancelled_at'),
  cancelReason: text('cancel_reason'),
})

export const payslips = pgTable('payslips', {
  id: uuid('id').primaryKey(),
  schoolId: uuid('school_id').notNull(),
  runId: uuid('run_id').notNull(),
  staffId: uuid('staff_id').notNull(),
  month: text('month').notNull(),
  employeeId: text('employee_id').notNull(),
  staffName: text('staff_name').notNull(),
  designation: text('designation'),
  department: text('department'),
  joiningDate: date('joining_date').notNull(),
  templateName: text('template_name'),
  monthDays: smallint('month_days').notNull(),
  paidHalfDays: smallint('paid_half_days').notNull(),
  lopHalfDays: smallint('lop_half_days').notNull(),
  lopLeaveHalfDays: smallint('lop_leave_half_days').notNull(),
  lopAttendanceHalfDays: smallint('lop_attendance_half_days').notNull(),
  notEmployedHalfDays: smallint('not_employed_half_days').notNull(),
  lopDays: jsonb('lop_days').$type<LopDay[]>().notNull().default([]),
  fullEarnings: jsonb('full_earnings').$type<number[]>().notNull().default([]),
  exceptions: jsonb('exceptions').$type<PayrollException[]>().notNull().default([]),
  grossPaise: paise('gross_paise').notNull(),
  deductionsPaise: paise('deductions_paise').notNull(),
  netPaise: paise('net_paise').notNull(),
  bankName: text('bank_name'),
  bankIfsc: text('bank_ifsc'),
  bankHolderName: text('bank_holder_name'),
  bankAccountLast4: text('bank_account_last4'),
  bankAccountSealed: text('bank_account_sealed'),
  createdAt: timestamptz('created_at').notNull().defaultNow(),
})

export const payslipLines = pgTable('payslip_lines', {
  id: uuid('id').primaryKey(),
  schoolId: uuid('school_id').notNull(),
  payslipId: uuid('payslip_id').notNull(),
  runId: uuid('run_id').notNull(),
  kind: text('kind', { enum: ['earning', 'deduction'] }).notNull(),
  code: text('code').notNull(),
  label: text('label').notNull(),
  amountPaise: paise('amount_paise').notNull(),
  fullPaise: paise('full_paise'),
  sort: smallint('sort').notNull(),
  claimId: uuid('claim_id'),
  adjustmentId: uuid('adjustment_id'),
  loanId: uuid('loan_id'),
  forMonth: text('for_month'),
  halfDays: smallint('half_days'),
})

// Migration 0032 (Prompt 30): what each payslip's month comes to under the statutory rules. Written with the payslips,
// frozen with them.
export const payslipStatutory = pgTable('payslip_statutory', {
  id: uuid('id').primaryKey(),
  schoolId: uuid('school_id').notNull(),
  payslipId: uuid('payslip_id').notNull(),
  runId: uuid('run_id').notNull(),
  staffId: uuid('staff_id').notNull(),
  forMonth: text('for_month').notNull(),
  own: boolean('own').notNull(),
  pfApplies: boolean('pf_applies').notNull(),
  esiApplies: boolean('esi_applies').notNull(),
  ptApplies: boolean('pt_applies').notNull(),
  grossWagesPaise: paise('gross_wages_paise').notNull(),
  pfWagesPaise: paise('pf_wages_paise').notNull(),
  epsWagesPaise: paise('eps_wages_paise').notNull(),
  edliWagesPaise: paise('edli_wages_paise').notNull(),
  pfEmployeePaise: paise('pf_employee_paise').notNull(),
  epsEmployerPaise: paise('eps_employer_paise').notNull(),
  epfEmployerPaise: paise('epf_employer_paise').notNull(),
  esiWagesPaise: paise('esi_wages_paise').notNull(),
  esiEmployeePaise: paise('esi_employee_paise').notNull(),
  esiEmployerPaise: paise('esi_employer_paise').notNull(),
  ptPaise: paise('pt_paise').notNull(),
  tdsPaise: paise('tds_paise').notNull().default(0),
  ncpDays: smallint('ncp_days').notNull().default(0),
  pfFull: jsonb('pf_full').$type<number[]>().notNull().default([]),
  createdAt: timestamptz('created_at').notNull().defaultNow(),
})

/** A school's own dated statutory rule (migration 0032). */
export const statutoryRules = pgTable('statutory_rules', {
  id: uuid('id').primaryKey(),
  schoolId: uuid('school_id').notNull(),
  kind: text('kind', { enum: ['epf', 'esi', 'pt'] }).notNull(),
  effectiveMonth: text('effective_month').notNull(),
  rule: jsonb('rule').$type<Record<string, unknown>>().notNull(),
  note: text('note'),
  createdBy: uuid('created_by'),
  createdByName: text('created_by_name').notNull(),
  createdAt: timestamptz('created_at').notNull(),
})

export const schoolStatutorySettings = pgTable('school_statutory_settings', {
  schoolId: uuid('school_id').primaryKey(),
  tan: text('tan'),
  ptRegistration: text('pt_registration'),
  updatedBy: uuid('updated_by'),
  updatedByName: text('updated_by_name'),
  createdAt: timestamptz('created_at').notNull().defaultNow(),
  updatedAt: timestamptz('updated_at').notNull().defaultNow(),
})

/** A person's sealed PAN, UAN and ESI insured-person number (only src/payroll/identifiers.ts writes or opens them). */
export const staffStatutoryIds = pgTable(
  'staff_statutory_ids',
  {
    schoolId: uuid('school_id').notNull(),
    staffId: uuid('staff_id').notNull(),
    panSealed: text('pan_sealed'),
    panLast4: text('pan_last4'),
    panFingerprint: text('pan_fingerprint'),
    uanSealed: text('uan_sealed'),
    uanLast4: text('uan_last4'),
    uanFingerprint: text('uan_fingerprint'),
    esiIpSealed: text('esi_ip_sealed'),
    esiIpLast4: text('esi_ip_last4'),
    esiIpFingerprint: text('esi_ip_fingerprint'),
    updatedBy: uuid('updated_by'),
    updatedByName: text('updated_by_name'),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
    updatedAt: timestamptz('updated_at').notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.schoolId, t.staffId] })],
)

export const staffTdsEntries = pgTable(
  'staff_tds_entries',
  {
    schoolId: uuid('school_id').notNull(),
    staffId: uuid('staff_id').notNull(),
    month: text('month').notNull(),
    amountPaise: paise('amount_paise').notNull(),
    note: text('note'),
    updatedBy: uuid('updated_by'),
    updatedByName: text('updated_by_name').notNull(),
    updatedAt: timestamptz('updated_at').notNull(),
  },
  (t) => [primaryKey({ columns: [t.schoolId, t.staffId, t.month] })],
)

export const payrollSchema = {
  salaryTemplates,
  salaryTemplateVersions,
  staffSalaryStructures,
  staffBankAccounts,
  staffLoans,
  payrollRuns,
  payrollAdjustments,
  payslips,
  payslipLines,
  payslipStatutory,
  statutoryRules,
  schoolStatutorySettings,
  staffStatutoryIds,
  staffTdsEntries,
}
