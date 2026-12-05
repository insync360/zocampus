// Drizzle definitions of the notification tables created by migration 0014 (Prompt 15). The migration is the source of
// truth (constraints, RLS, grants); these must match its columns. School tables: only reachable through withSchool.
import { jsonb, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core'
import type { NotificationKey, PushLanguage } from '@shared/notifications'

const timestamptz = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' })

export const pushSubscriptions = pgTable('push_subscriptions', {
  id: uuid('id').primaryKey(),
  schoolId: uuid('school_id').notNull(),
  userId: uuid('user_id').notNull(),
  sessionId: uuid('session_id').notNull(),
  endpoint: text('endpoint').notNull(),
  p256dh: text('p256dh').notNull(),
  auth: text('auth').notNull(),
  createdAt: timestamptz('created_at').notNull(),
  updatedAt: timestamptz('updated_at').notNull(),
})

/** An installed app's FCM registration (migration 0041): the app's counterpart of pushSubscriptions. */
export const pushDevices = pgTable('push_devices', {
  id: uuid('id').primaryKey(),
  schoolId: uuid('school_id').notNull(),
  userId: uuid('user_id').notNull(),
  sessionId: uuid('session_id').notNull(),
  fcmToken: text('fcm_token').notNull(),
  platform: text('platform').$type<'android' | 'ios'>().notNull(),
  variant: text('variant').$type<'staging' | 'production'>().notNull(),
  createdAt: timestamptz('created_at').notNull(),
  updatedAt: timestamptz('updated_at').notNull(),
})

export const notifications = pgTable('notifications', {
  id: uuid('id').primaryKey(),
  schoolId: uuid('school_id').notNull(),
  userId: uuid('user_id').notNull(),
  titleKey: text('title_key').$type<NotificationKey>().notNull(),
  titleVars: jsonb('title_vars').$type<Record<string, string>>().notNull().default({}),
  params: jsonb('params').$type<Record<string, string>>().notNull().default({}),
  link: text('link').notNull(),
  module: text('module').notNull(),
  language: text('language').$type<PushLanguage>().notNull().default('en'),
  dedupeKey: text('dedupe_key'),
  createdAt: timestamptz('created_at').notNull(),
  readAt: timestamptz('read_at'),
  pushedAt: timestamptz('pushed_at'),
})

export const notificationsSchema = { pushSubscriptions, pushDevices, notifications }
