// Drizzle definitions of the tables migration 0020 creates (messages, parent queries and PTM booking, Prompt 23). The
// migration is the source of truth (constraints, RLS, grants); these must match its columns. School tables: only
// reachable through withSchool. The threads code writes them with SQL (server/src/threads); the seed loads them through
// these.
import { integer, pgTable, smallint, text, time, timestamp, uuid } from 'drizzle-orm/pg-core'

const timestamptz = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' })

export const messageThreads = pgTable('message_threads', {
  id: uuid('id').primaryKey(),
  schoolId: uuid('school_id').notNull(),
  studentId: uuid('student_id').notNull(),
  staffId: uuid('staff_id').notNull(),
  guardianId: uuid('guardian_id').notNull(),
  lastMessageAt: timestamptz('last_message_at').notNull(),
  lastFrom: text('last_from', { enum: ['parent', 'staff'] }).notNull(),
  parentUnread: integer('parent_unread').notNull().default(0),
  staffUnread: integer('staff_unread').notNull().default(0),
  parentReadAt: timestamptz('parent_read_at'),
  staffReadAt: timestamptz('staff_read_at'),
  createdAt: timestamptz('created_at').notNull().defaultNow(),
  updatedAt: timestamptz('updated_at').notNull().defaultNow(),
})

export const threadMessages = pgTable('thread_messages', {
  id: uuid('id').primaryKey(),
  schoolId: uuid('school_id').notNull(),
  threadId: uuid('thread_id').notNull(),
  sender: text('sender', { enum: ['parent', 'staff'] }).notNull(),
  guardianId: uuid('guardian_id'),
  staffId: uuid('staff_id'),
  authorUserId: uuid('author_user_id'),
  body: text('body').notNull(),
  sentAt: timestamptz('sent_at').notNull(),
  createdAt: timestamptz('created_at').notNull().defaultNow(),
})

export const parentQueries = pgTable('parent_queries', {
  id: uuid('id').primaryKey(),
  schoolId: uuid('school_id').notNull(),
  number: integer('number').notNull(),
  studentId: uuid('student_id').notNull(),
  guardianId: uuid('guardian_id').notNull(),
  category: text('category', { enum: ['Fees', 'Transport', 'Academics', 'Other'] }).notNull(),
  status: text('status', { enum: ['open', 'in_progress', 'resolved'] }).notNull(),
  assigneeStaffId: uuid('assignee_staff_id'),
  raisedBy: uuid('raised_by'),
  raisedAt: timestamptz('raised_at').notNull(),
  lastActivityAt: timestamptz('last_activity_at').notNull(),
  firstReplyAt: timestamptz('first_reply_at'),
  resolvedAt: timestamptz('resolved_at'),
  createdAt: timestamptz('created_at').notNull().defaultNow(),
  updatedAt: timestamptz('updated_at').notNull().defaultNow(),
})

export const queryMessages = pgTable('query_messages', {
  id: uuid('id').primaryKey(),
  schoolId: uuid('school_id').notNull(),
  queryId: uuid('query_id').notNull(),
  sender: text('sender', { enum: ['parent', 'school'] }).notNull(),
  authorName: text('author_name').notNull(),
  authorUserId: uuid('author_user_id'),
  body: text('body').notNull(),
  sentAt: timestamptz('sent_at').notNull(),
  createdAt: timestamptz('created_at').notNull().defaultNow(),
})

export const ptmSetups = pgTable('ptm_setups', {
  id: uuid('id').primaryKey(),
  schoolId: uuid('school_id').notNull(),
  eventId: uuid('event_id').notNull(),
  startsAt: time('starts_at').notNull(),
  endsAt: time('ends_at').notNull(),
  slotMinutes: smallint('slot_minutes').notNull(),
  teacherIds: uuid('teacher_ids').array().notNull(),
  sectionIds: uuid('section_ids').array().notNull(),
  invitedAt: timestamptz('invited_at'),
  createdBy: uuid('created_by'),
  createdAt: timestamptz('created_at').notNull().defaultNow(),
  updatedAt: timestamptz('updated_at').notNull().defaultNow(),
})

export const ptmBookings = pgTable('ptm_bookings', {
  id: uuid('id').primaryKey(),
  schoolId: uuid('school_id').notNull(),
  ptmId: uuid('ptm_id').notNull(),
  staffId: uuid('staff_id').notNull(),
  slotTime: time('slot_time').notNull(),
  studentId: uuid('student_id').notNull(),
  guardianId: uuid('guardian_id'),
  bookedBy: uuid('booked_by'),
  bookedAt: timestamptz('booked_at').notNull(),
  createdAt: timestamptz('created_at').notNull().defaultNow(),
})

export const threadsSchema = { messageThreads, threadMessages, parentQueries, queryMessages, ptmSetups, ptmBookings }
