// Drizzle definitions of the core school tables created by migration 0002. The migration is the source of truth
// (constraints, RLS and grants live there); these must match its columns, which an integration test checks.
// Every table except schools has school_id, and is only reachable through withSchool (src/db/school-scope.ts).
import { sql } from 'drizzle-orm'
import {
  bigint,
  boolean,
  date,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  smallint,
  text,
  time,
  timestamp,
  uuid,
} from 'drizzle-orm/pg-core'
import { LIFECYCLE_STATES } from '@shared/lifecycle'
import { DEFAULT_NUMBER_FORMATS } from '@shared/onboarding'

const timestamptz = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' })
const audit = {
  createdAt: timestamptz('created_at').notNull().defaultNow(),
  updatedAt: timestamptz('updated_at').notNull().defaultNow(),
}
const schoolId = () => uuid('school_id').notNull()

/** shared/lifecycle.ts is the one list (migration 0002's CHECK has the same values). */
export const SCHOOL_LIFECYCLE_STATES = LIFECYCLE_STATES

export const schools = pgTable('schools', {
  id: uuid('id').primaryKey(),
  name: text('name').notNull(),
  subdomain: text('subdomain').notNull().unique(),
  lifecycleState: text('lifecycle_state', { enum: SCHOOL_LIFECYCLE_STATES }).notNull().default('draft'),
  board: text('board'),
  address: text('address'),
  city: text('city'),
  state: text('state'),
  gstin: text('gstin'),
  settings: jsonb('settings').$type<Record<string, unknown>>().notNull().default({}),
  // Platform-controlled (migration 0006): never granted to app_user.
  isDemo: boolean('is_demo').notNull().default(false),
  plan: text('plan', { enum: ['monthly', 'annual'] }),
  monthlyPricePaise: integer('monthly_price_paise'),
  goLiveOn: date('go_live_on'),
  lifecycleChangedAt: timestamptz('lifecycle_changed_at'),
  // Platform settings per school (migration 0008): platform_app may change them, app_user only reads them.
  annualDiscountPct: smallint('annual_discount_pct').notNull().default(0),
  gradingScheme: text('grading_scheme', { enum: ['cbse', 'icse', 'state'] })
    .notNull()
    .default('cbse'),
  brandAccent: text('brand_accent').notNull().default('admin'),
  logoKey: text('logo_key'),
  numberFormats: jsonb('number_formats').$type<Record<string, string>>().notNull().default(DEFAULT_NUMBER_FORMATS),
  languages: text('languages').array().notNull().default(['en']),
  messagingChannels: text('messaging_channels').array().notNull().default([]),
  messagingCapPaise: bigint('messaging_cap_paise', { mode: 'number' }).notNull().default(0),
  messagingMarkupPct: smallint('messaging_markup_pct').notNull().default(20),
  uatWhitelist: jsonb('uat_whitelist')
    .$type<{ phones: string[]; emails: string[] }>()
    .notNull()
    .default({ phones: [], emails: [] }),
  // UAT, training and handover (migration 0011). Set only through SECURITY DEFINER functions, except payment_mode
  // (platform_app); payment_mode_effective is computed by the database (shared/uat.ts effectivePaymentMode).
  isTraining: boolean('is_training').notNull().default(false),
  trainingOf: uuid('training_of'),
  paymentMode: text('payment_mode', { enum: ['test', 'live'] })
    .notNull()
    .default('test'),
  paymentModeEffective: text('payment_mode_effective', { enum: ['test', 'live'] }).generatedAlwaysAs(
    sql`CASE WHEN NOT is_training AND lifecycle_state IN ('live', 'suspended') THEN payment_mode ELSE 'test' END`,
  ),
  billingStartsOn: date('billing_starts_on'),
  // Prompt 32 (0030): where the school's invoices and reminders are sent. The platform's to set.
  billingEmail: text('billing_email'),
  handoverSignedAt: timestamptz('handover_signed_at'),
  handoverSignedBy: uuid('handover_signed_by'),
  ...audit,
})

export const academicYears = pgTable('academic_years', {
  id: uuid('id').primaryKey(),
  schoolId: schoolId(),
  label: text('label').notNull(),
  startsOn: date('starts_on').notNull(),
  endsOn: date('ends_on').notNull(),
  isCurrent: boolean('is_current').notNull().default(false),
  /** Set by the year rollover (migration 0033): the year is read-only from then on. */
  archivedAt: timestamp('archived_at', { withTimezone: true, mode: 'date' }),
  ...audit,
})

export const classes = pgTable('classes', {
  id: uuid('id').primaryKey(),
  schoolId: schoolId(),
  name: text('name').notNull(),
  sortOrder: smallint('sort_order').notNull().default(0),
  ...audit,
})

export const subjects = pgTable('subjects', {
  id: uuid('id').primaryKey(),
  schoolId: schoolId(),
  name: text('name').notNull(),
  code: text('code').notNull(),
  shortName: text('short_name'),
  ...audit,
})

export const bellPeriods = pgTable('bell_periods', {
  id: uuid('id').primaryKey(),
  schoolId: schoolId(),
  period: smallint('period').notNull(),
  startsAt: time('starts_at').notNull(),
  endsAt: time('ends_at').notNull(),
  ...audit,
})

export const staff = pgTable('staff', {
  id: uuid('id').primaryKey(),
  schoolId: schoolId(),
  employeeId: text('employee_id').notNull(),
  name: text('name').notNull(),
  staffType: text('staff_type', { enum: ['teaching', 'non_teaching'] }).notNull(),
  department: text('department'),
  designation: text('designation'),
  phone: text('phone'),
  email: text('email'),
  qualification: text('qualification'),
  joiningDate: date('joining_date').notNull(),
  employmentType: text('employment_type', { enum: ['permanent', 'probation', 'contract'] })
    .notNull()
    .default('permanent'),
  status: text('status', { enum: ['active', 'on_probation', 'notice_period', 'left'] })
    .notNull()
    .default('active'),
  lastWorkingDay: date('last_working_day'),
  reportingToId: uuid('reporting_to_id'),
  basicPayPaise: bigint('basic_pay_paise', { mode: 'number' }),
  /** The person behind the record, once they accepted an invite (migration 0004). */
  userId: uuid('user_id'),
  /** Admissions field visits (migration 0043): the profile's "Admissions visits" switch, and when it last went off. */
  admissionsField: boolean('admissions_field').notNull().default(false),
  admissionsFieldOffAt: timestamptz('admissions_field_off_at'),
  ...audit,
})

export const staffDocuments = pgTable('staff_documents', {
  id: uuid('id').primaryKey(),
  schoolId: schoolId(),
  staffId: uuid('staff_id').notNull(),
  docType: text('doc_type').notNull(),
  fileName: text('file_name').notNull(),
  fileKey: text('file_key'),
  contentType: text('content_type'),
  sizeBytes: bigint('size_bytes', { mode: 'number' }),
  maskedValue: text('masked_value'),
  uploadedAt: timestamptz('uploaded_at'),
  ...audit,
})

export const sections = pgTable('sections', {
  id: uuid('id').primaryKey(),
  schoolId: schoolId(),
  academicYearId: uuid('academic_year_id').notNull(),
  classId: uuid('class_id').notNull(),
  name: text('name').notNull(),
  room: text('room'),
  classTeacherId: uuid('class_teacher_id'),
  ...audit,
})

export const students = pgTable('students', {
  id: uuid('id').primaryKey(),
  schoolId: schoolId(),
  admissionNo: text('admission_no').notNull(),
  firstName: text('first_name').notNull(),
  lastName: text('last_name'),
  dob: date('dob').notNull(),
  gender: text('gender', { enum: ['M', 'F', 'O'] }).notNull(),
  house: text('house'),
  apaarId: text('apaar_id'),
  status: text('status', { enum: ['active', 'withdrawn', 'graduated'] })
    .notNull()
    .default('active'),
  ...audit,
  /** Set when an erasure left this row as a shell (migration 0034): fee or exam records still refer to it. */
  erasedAt: timestamptz('erased_at'),
})

export const guardians = pgTable('guardians', {
  id: uuid('id').primaryKey(),
  schoolId: schoolId(),
  name: text('name').notNull(),
  phone: text('phone').notNull(),
  email: text('email'),
  language: text('language').notNull().default('en'),
  hasWhatsapp: boolean('has_whatsapp').notNull().default(false),
  ...audit,
  /** Set when an erasure replaced this guardian's details (migration 0034): a fee payment still names the row. */
  erasedAt: timestamptz('erased_at'),
})

export const studentGuardians = pgTable(
  'student_guardians',
  {
    schoolId: schoolId(),
    studentId: uuid('student_id').notNull(),
    guardianId: uuid('guardian_id').notNull(),
    relation: text('relation', { enum: ['father', 'mother', 'guardian'] }).notNull(),
    isPrimary: boolean('is_primary').notNull().default(false),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
    // Migration 0010 (an undo of an import must see a link edited after it).
    updatedAt: timestamptz('updated_at').notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.schoolId, t.studentId, t.guardianId] }),
    index('student_guardians_guardian_idx').on(t.schoolId, t.guardianId),
  ],
)

export const enrolments = pgTable('enrolments', {
  id: uuid('id').primaryKey(),
  schoolId: schoolId(),
  studentId: uuid('student_id').notNull(),
  academicYearId: uuid('academic_year_id').notNull(),
  sectionId: uuid('section_id').notNull(),
  rollNo: smallint('roll_no'),
  status: text('status', { enum: ['active', 'transferred', 'withdrawn', 'completed'] })
    .notNull()
    .default('active'),
  startsOn: date('starts_on').notNull(),
  endsOn: date('ends_on'),
  ...audit,
})

export const auditLog = pgTable('audit_log', {
  id: uuid('id').primaryKey(),
  schoolId: schoolId(),
  occurredAt: timestamptz('occurred_at').notNull().defaultNow(),
  actorType: text('actor_type', { enum: ['user', 'platform', 'system'] }).notNull(),
  actorId: uuid('actor_id'),
  action: text('action').notNull(),
  entityType: text('entity_type').notNull(),
  entityId: uuid('entity_id'),
  /** Which cell of a table an entry is about, when the entity has no id of its own (migration 0005). */
  entityKey: text('entity_key'),
  before: jsonb('before'),
  after: jsonb('after'),
  requestId: text('request_id'),
})

export const coreSchema = {
  schools,
  academicYears,
  classes,
  subjects,
  bellPeriods,
  staff,
  staffDocuments,
  sections,
  students,
  guardians,
  studentGuardians,
  enrolments,
  auditLog,
}
