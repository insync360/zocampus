// Drizzle definitions of the school tables migration 0034 creates (Prompt 35): consent answers, the school's privacy
// settings, data exports, rights requests and the retention schedule. The migration is the source of truth
// (constraints, RLS, grants, the append-only trigger on consent_events); these must match its columns. School tables:
// only reachable through withSchool. school_offboardings is the platform's and is read with SQL (src/platform).
import { bigint, date, integer, jsonb, pgTable, primaryKey, smallint, text, timestamp, uuid } from 'drizzle-orm/pg-core'
import {
  CONSENT_DECISIONS,
  CONSENT_METHODS,
  CONSENT_PURPOSES,
  EXPORT_SCOPES,
  EXPORT_STATUSES,
  REQUEST_KINDS,
  REQUEST_STATUSES,
} from '@shared/privacy'

const timestamptz = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' })
const audit = {
  createdAt: timestamptz('created_at').notNull().defaultNow(),
  updatedAt: timestamptz('updated_at').notNull().defaultNow(),
}

export const consentEvents = pgTable('consent_events', {
  id: uuid('id').primaryKey(),
  schoolId: uuid('school_id').notNull(),
  guardianId: uuid('guardian_id').notNull(),
  studentId: uuid('student_id'),
  purpose: text('purpose', { enum: CONSENT_PURPOSES }).notNull(),
  decision: text('decision', { enum: CONSENT_DECISIONS }).notNull(),
  noticeVersion: text('notice_version').notNull(),
  language: text('language').notNull(),
  method: text('method', { enum: CONSENT_METHODS }).notNull(),
  recordedBy: uuid('recorded_by').notNull(),
  recordedByName: text('recorded_by_name').notNull(),
  ipHash: text('ip_hash'),
  formKey: text('form_key'),
  formName: text('form_name'),
  formType: text('form_type'),
  formSize: integer('form_size'),
  signedOn: date('signed_on'),
  decidedAt: timestamptz('decided_at').notNull(),
  seq: bigint('seq', { mode: 'number' }).generatedAlwaysAsIdentity(),
  createdAt: timestamptz('created_at').notNull().defaultNow(),
})

export const privacySettings = pgTable('privacy_settings', {
  schoolId: uuid('school_id').primaryKey(),
  officerName: text('officer_name'),
  officerEmail: text('officer_email'),
  officerPhone: text('officer_phone'),
  responseTargetDays: smallint('response_target_days').notNull().default(30),
  updatedBy: uuid('updated_by'),
  updatedByName: text('updated_by_name'),
  ...audit,
})

export const privacyExports = pgTable('privacy_exports', {
  id: uuid('id').primaryKey(),
  schoolId: uuid('school_id').notNull(),
  scope: text('scope', { enum: EXPORT_SCOPES }).notNull(),
  guardianId: uuid('guardian_id'),
  studentId: uuid('student_id'),
  status: text('status', { enum: EXPORT_STATUSES }).notNull().default('queued'),
  parts: jsonb('parts').notNull().default([]),
  contents: jsonb('contents'),
  problem: text('problem'),
  requestedBy: uuid('requested_by').notNull(),
  requestedByName: text('requested_by_name').notNull(),
  requestedAt: timestamptz('requested_at').notNull(),
  startedAt: timestamptz('started_at'),
  readyAt: timestamptz('ready_at'),
  expiresAt: timestamptz('expires_at'),
  downloads: integer('downloads').notNull().default(0),
  ...audit,
})

export const dataRequests = pgTable('data_requests', {
  id: uuid('id').primaryKey(),
  schoolId: uuid('school_id').notNull(),
  number: integer('number').notNull(),
  kind: text('kind', { enum: REQUEST_KINDS }).notNull(),
  status: text('status', { enum: REQUEST_STATUSES }).notNull().default('open'),
  guardianId: uuid('guardian_id'),
  studentId: uuid('student_id'),
  raisedVia: text('raised_via', { enum: ['app', 'school'] }).notNull(),
  raisedBy: uuid('raised_by').notNull(),
  raisedByName: text('raised_by_name').notNull(),
  raisedAt: timestamptz('raised_at').notNull(),
  dueOn: date('due_on').notNull(),
  details: text('details'),
  response: text('response'),
  handledBy: uuid('handled_by'),
  handledByName: text('handled_by_name'),
  closedAt: timestamptz('closed_at'),
  exportId: uuid('export_id'),
  erasurePlan: jsonb('erasure_plan'),
  erasureStartedAt: timestamptz('erasure_started_at'),
  reviewedBy: uuid('reviewed_by'),
  reviewedByName: text('reviewed_by_name'),
  reviewedAt: timestamptz('reviewed_at'),
  executedBy: uuid('executed_by'),
  executedByName: text('executed_by_name'),
  executedAt: timestamptz('executed_at'),
  outcome: jsonb('outcome'),
  ...audit,
})

export const retentionRules = pgTable(
  'retention_rules',
  {
    schoolId: uuid('school_id').notNull(),
    category: text('category').notNull(),
    months: smallint('months'),
    note: text('note'),
    updatedBy: uuid('updated_by').notNull(),
    updatedByName: text('updated_by_name').notNull(),
    confirmedBy: uuid('confirmed_by'),
    confirmedByName: text('confirmed_by_name'),
    confirmedAt: timestamptz('confirmed_at'),
    ...audit,
  },
  (t) => [primaryKey({ columns: [t.schoolId, t.category] })],
)

export const retentionRuns = pgTable('retention_runs', {
  id: uuid('id').primaryKey(),
  schoolId: uuid('school_id').notNull(),
  ranAt: timestamptz('ran_at').notNull(),
  result: jsonb('result').notNull(),
  createdAt: timestamptz('created_at').notNull().defaultNow(),
})

export const privacySchema = {
  consentEvents,
  privacySettings,
  privacyExports,
  dataRequests,
  retentionRules,
  retentionRuns,
}
