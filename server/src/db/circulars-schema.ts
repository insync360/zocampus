// Drizzle definitions of the tables migration 0018 creates (circulars and the calendar, Prompt 22). The migration is
// the source of truth (constraints, RLS, grants); these must match its columns. School tables: only reachable through
// withSchool. The circulars code writes them with SQL (server/src/circulars); the seed loads them through these.
import { date, integer, jsonb, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core'

const timestamptz = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' })

export const circulars = pgTable('circulars', {
  id: uuid('id').primaryKey(),
  schoolId: uuid('school_id').notNull(),
  title: text('title').notNull(),
  body: text('body').notNull(),
  audienceKind: text('audience_kind').notNull(),
  audienceValue: text('audience_value'),
  audienceLabel: text('audience_label').notNull(),
  customPhones: text('custom_phones').array(),
  channels: text('channels').array().notNull(),
  templateId: uuid('template_id'),
  templateVars: jsonb('template_vars').$type<Record<string, string>>().notNull().default({}),
  attachmentName: text('attachment_name'),
  attachmentKey: text('attachment_key'),
  attachmentType: text('attachment_type'),
  attachmentSize: integer('attachment_size'),
  status: text('status', { enum: ['scheduled', 'sent', 'cancelled'] }).notNull(),
  scheduledFor: timestamptz('scheduled_for'),
  sentAt: timestamptz('sent_at'),
  dispatchedAt: timestamptz('dispatched_at'),
  dispatchSettledAt: timestamptz('dispatch_settled_at'),
  resentAt: timestamptz('resent_at'),
  resendSettledAt: timestamptz('resend_settled_at'),
  batchIds: uuid('batch_ids').array().notNull().default([]),
  createdBy: uuid('created_by'),
  sentByName: text('sent_by_name').notNull(),
  extraRecipients: integer('extra_recipients').notNull().default(0),
  extraDelivered: integer('extra_delivered').notNull().default(0),
  extraRead: integer('extra_read').notNull().default(0),
  createdAt: timestamptz('created_at').notNull().defaultNow(),
  updatedAt: timestamptz('updated_at').notNull().defaultNow(),
})

export const circularRecipients = pgTable('circular_recipients', {
  id: uuid('id').primaryKey(),
  schoolId: uuid('school_id').notNull(),
  circularId: uuid('circular_id').notNull(),
  kind: text('kind', { enum: ['parent', 'staff', 'number'] }).notNull(),
  guardianId: uuid('guardian_id'),
  staffId: uuid('staff_id'),
  phone: text('phone'),
  studentIds: uuid('student_ids').array().notNull().default([]),
  userId: uuid('user_id'),
  channel: text('channel', { enum: ['app', 'whatsapp', 'sms'] }).notNull(),
  recipientHash: text('recipient_hash'),
  deliveredAt: timestamptz('delivered_at'),
  readAt: timestamptz('read_at'),
  resentAt: timestamptz('resent_at'),
  resendBatch: uuid('resend_batch'),
  resendDispatchedAt: timestamptz('resend_dispatched_at'),
  paidDispatchedAt: timestamptz('paid_dispatched_at'),
  paidHandedAt: timestamptz('paid_handed_at'),
  createdAt: timestamptz('created_at').notNull().defaultNow(),
})

export const calendarEvents = pgTable('calendar_events', {
  id: uuid('id').primaryKey(),
  schoolId: uuid('school_id').notNull(),
  title: text('title').notNull(),
  eventType: text('event_type', { enum: ['exam', 'ptm', 'event', 'fee_due'] }).notNull(),
  startsOn: date('starts_on').notNull(),
  endsOn: date('ends_on').notNull(),
  audience: text('audience').notNull(),
  createdBy: uuid('created_by'),
  createdAt: timestamptz('created_at').notNull().defaultNow(),
  updatedAt: timestamptz('updated_at').notNull().defaultNow(),
})

export const circularsSchema = { circulars, circularRecipients, calendarEvents }
