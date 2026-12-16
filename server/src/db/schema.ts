// Drizzle table definitions. They describe tables the SQL migrations in server/db/migrations create; the migrations
// are the source of truth, and these must match them (the integration tests use both).
import { index, integer, pgTable, primaryKey, text, timestamp, uuid } from 'drizzle-orm/pg-core'
import { admissionsSchema } from './admissions-schema'
import { attendanceOfficeSchema } from './attendance-office-schema'
import { attendanceSchema } from './attendance-schema'
import { authSchema } from './auth-schema'
import { circularsSchema } from './circulars-schema'
import { coreSchema } from './core-schema'
import { examsSchema } from './exams-schema'
import { feesSchema } from './fees-schema'
import { hostelSchema } from './hostel-schema'
import { hrSchema } from './hr-schema'
import { payrollSchema } from './payroll-schema'
import { paymentsSchema } from './payments-schema'
import { privacySchema } from './privacy-schema'
import { importsSchema } from './imports-schema'
import { learningSchema } from './learning-schema'
import { lifecycleSchema } from './lifecycle-schema'
import { notificationsSchema } from './notifications-schema'
import { onboardingSchema } from './onboarding-schema'
import { peopleSchema } from './people-schema'
import { permissionsSchema } from './permissions-schema'
import { threadsSchema } from './threads-schema'
import { timetableSchema } from './timetable-schema'

const timestamptz = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' })

export const idempotencyKeys = pgTable(
  'idempotency_keys',
  {
    scope: text('scope').notNull(),
    key: uuid('key').notNull(),
    method: text('method').notNull(),
    path: text('path').notNull(),
    requestHash: text('request_hash').notNull(),
    status: text('status', { enum: ['in_progress', 'completed'] }).notNull(),
    claimId: uuid('claim_id').notNull(),
    responseStatus: integer('response_status'),
    responseBody: text('response_body'),
    responseContentType: text('response_content_type'),
    /** The school a signed-in key belongs to; also part of its scope ('user:<id>@<school>', migration 0004). */
    schoolId: uuid('school_id'),
    createdAt: timestamptz('created_at').notNull(),
    expiresAt: timestamptz('expires_at').notNull(),
  },
  (t) => [primaryKey({ columns: [t.scope, t.key] }), index('idempotency_keys_expires_at_idx').on(t.expiresAt)],
)

export const rateLimitCounters = pgTable(
  'rate_limit_counters',
  {
    key: text('key').notNull(),
    windowStart: timestamptz('window_start').notNull(),
    count: integer('count').notNull(),
    expiresAt: timestamptz('expires_at').notNull(),
  },
  (t) => [primaryKey({ columns: [t.key, t.windowStart] }), index('rate_limit_counters_expires_at_idx').on(t.expiresAt)],
)

export const schema = {
  idempotencyKeys,
  rateLimitCounters,
  ...coreSchema,
  ...authSchema,
  ...permissionsSchema,
  ...onboardingSchema,
  ...peopleSchema,
  ...importsSchema,
  ...notificationsSchema,
  ...attendanceSchema,
  ...attendanceOfficeSchema,
  ...timetableSchema,
  ...circularsSchema,
  ...feesSchema,
  ...learningSchema,
  ...threadsSchema,
  ...hrSchema,
  ...payrollSchema,
  ...examsSchema,
  ...paymentsSchema,
  ...privacySchema,
  ...admissionsSchema,
  ...lifecycleSchema,
  ...hostelSchema,
}
