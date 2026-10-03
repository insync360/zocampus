// Drizzle definitions of the tables migration 0008 creates (onboarding, Prompt 8). The migration is the source of
// truth: RLS, the RESTRICTIVE setup-step policies and the grants live there. School tables: only reachable through
// withSchool (and written at onboarding by create_school, a SECURITY DEFINER function).
import { bigint, date, jsonb, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core'
import { NUMBER_SERIES_KINDS, SETUP_STEPS } from '@shared/onboarding'

const timestamptz = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' })
const audit = {
  createdAt: timestamptz('created_at').notNull().defaultNow(),
  updatedAt: timestamptz('updated_at').notNull().defaultNow(),
}

export const holidays = pgTable('holidays', {
  id: uuid('id').primaryKey(),
  schoolId: uuid('school_id').notNull(),
  academicYearId: uuid('academic_year_id').notNull(),
  startsOn: date('starts_on').notNull(),
  endsOn: date('ends_on').notNull(),
  name: text('name').notNull(),
  kind: text('kind', { enum: ['national', 'state', 'festival', 'school'] }).notNull(),
  ...audit,
})

export const messageTemplates = pgTable('message_templates', {
  id: uuid('id').primaryKey(),
  schoolId: uuid('school_id').notNull(),
  key: text('key').notNull(),
  name: text('name').notNull(),
  useNote: text('use_note'),
  title: text('title').notNull(),
  variables: text('variables').array().notNull().default([]),
  bodies: jsonb('bodies').$type<Record<string, string>>().notNull(),
  ...audit,
})

export const numberSeries = pgTable('number_series', {
  id: uuid('id').primaryKey(),
  schoolId: uuid('school_id').notNull(),
  kind: text('kind', { enum: NUMBER_SERIES_KINDS }).notNull(),
  financialYear: text('financial_year').notNull(),
  nextValue: bigint('next_value', { mode: 'number' }).notNull().default(1),
  ...audit,
})

export const schoolSetupSteps = pgTable('school_setup_steps', {
  id: uuid('id').primaryKey(),
  schoolId: uuid('school_id').notNull(),
  step: text('step', { enum: SETUP_STEPS }).notNull(),
  completedAt: timestamptz('completed_at').notNull(),
  completedBy: uuid('completed_by'),
  data: jsonb('data').$type<Record<string, unknown>>().notNull().default({}),
  ...audit,
})

export const onboardingSchema = { holidays, messageTemplates, numberSeries, schoolSetupSteps }
