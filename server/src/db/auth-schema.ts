// Drizzle definitions of the sign-in tables created by migration 0004 (the migration is the source of truth).
// Identity tables (users, user_credentials, sessions, otp_challenges, auth_lockouts) are platform-level and only
// src/auth/** may use them (a source scan checks); user_roles and staff_invites are school tables (withSchool);
// platform_* are the platform team's realm (platform_app only).
import {
  bigint,
  boolean,
  customType,
  integer,
  jsonb,
  pgTable,
  smallint,
  text,
  timestamp,
  uuid,
} from 'drizzle-orm/pg-core'
import { SCHOOL_ROLES, ROLE_SCOPES } from '@shared/auth'

const timestamptz = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' })
const bytea = customType<{ data: Buffer; driverData: Buffer }>({ dataType: () => 'bytea' })

export const users = pgTable('users', {
  id: uuid('id').primaryKey(),
  name: text('name').notNull(),
  phone: text('phone'),
  email: text('email'),
  disabledAt: timestamptz('disabled_at'),
  createdAt: timestamptz('created_at').notNull().defaultNow(),
  updatedAt: timestamptz('updated_at').notNull().defaultNow(),
})

export const userCredentials = pgTable('user_credentials', {
  userId: uuid('user_id').primaryKey(),
  passwordHash: text('password_hash'),
  passwordChangedAt: timestamptz('password_changed_at'),
  totpSecret: text('totp_secret'),
  totpEnabledAt: timestamptz('totp_enabled_at'),
  totpLastStep: bigint('totp_last_step', { mode: 'number' }),
  updatedAt: timestamptz('updated_at').notNull().defaultNow(),
})

export const SESSION_METHODS = ['otp', 'password'] as const
export const SESSION_STATES = ['active', 'mfa_pending'] as const
/** Migration 0009: a platform session may also be 'enrolling' (opened by a used enrolment link, authenticator next). */
export const PLATFORM_SESSION_STATES = ['active', 'mfa_pending', 'enrolling'] as const
export const DEVICES = ['phone', 'desktop'] as const
export const SESSION_CLIENTS = ['web', 'app'] as const

export const sessions = pgTable('sessions', {
  id: uuid('id').primaryKey(),
  tokenHash: bytea('token_hash').notNull(),
  userId: uuid('user_id').notNull(),
  schoolId: uuid('school_id').notNull(),
  method: text('method', { enum: SESSION_METHODS }).notNull(),
  activeRole: text('active_role', { enum: SCHOOL_ROLES }).notNull(),
  state: text('state', { enum: SESSION_STATES }).notNull(),
  device: text('device', { enum: DEVICES }).notNull(),
  remember: boolean('remember').notNull().default(false),
  idleSeconds: integer('idle_seconds').notNull(),
  createdAt: timestamptz('created_at').notNull(),
  lastSeenAt: timestamptz('last_seen_at').notNull(),
  idleExpiresAt: timestamptz('idle_expires_at').notNull(),
  expiresAt: timestamptz('expires_at').notNull(),
  mfaVerifiedAt: timestamptz('mfa_verified_at'),
  revokedAt: timestamptz('revoked_at'),
  /** Migration 0040: 'app' for the native app's bearer sessions (src/auth/app-sessions.ts). */
  client: text('client', { enum: SESSION_CLIENTS }).notNull().default('web'),
  /** App sessions: when the current access token (token_hash) stops working. NULL for web sessions. */
  accessExpiresAt: timestamptz('access_expires_at'),
  /** App sessions: the install's device id (a UUID the app generates once). NULL for web sessions. */
  deviceId: text('device_id'),
})

/** Migration 0040: an app session's refresh tokens (sha256 only), each single use. */
export const appRefreshTokens = pgTable('app_refresh_tokens', {
  id: uuid('id').primaryKey(),
  sessionId: uuid('session_id').notNull(),
  tokenHash: bytea('token_hash').notNull(),
  usedAt: timestamptz('used_at'),
  createdAt: timestamptz('created_at').notNull(),
})

// invite_address (migration 0048): the code that proves a copied invite link's address (src/auth/invites.ts).
export const OTP_PURPOSES = ['parent_sign_in', 'password_reset', 'invite_address'] as const

export const otpChallenges = pgTable('otp_challenges', {
  id: uuid('id').primaryKey(),
  purpose: text('purpose', { enum: OTP_PURPOSES }).notNull(),
  subjectHash: text('subject_hash').notNull(),
  schoolId: uuid('school_id'),
  codeHash: text('code_hash').notNull(),
  attempts: smallint('attempts').notNull().default(0),
  createdAt: timestamptz('created_at').notNull(),
  expiresAt: timestamptz('expires_at').notNull(),
  consumedAt: timestamptz('consumed_at'),
  ticketHash: bytea('ticket_hash'),
  ticketUserId: uuid('ticket_user_id'),
  ticketSchoolIds: uuid('ticket_school_ids').array(),
  ticketExpiresAt: timestamptz('ticket_expires_at'),
})

export const authLockouts = pgTable('auth_lockouts', {
  subjectHash: text('subject_hash').primaryKey(),
  failures: smallint('failures').notNull(),
  lastFailureAt: timestamptz('last_failure_at').notNull(),
  lockedUntil: timestamptz('locked_until'),
})

export const userRoles = pgTable('user_roles', {
  id: uuid('id').primaryKey(),
  schoolId: uuid('school_id').notNull(),
  userId: uuid('user_id').notNull(),
  role: text('role', { enum: SCHOOL_ROLES }).notNull(),
  scope: text('scope', { enum: ROLE_SCOPES }).notNull(),
  createdAt: timestamptz('created_at').notNull().defaultNow(),
})

export const staffInvites = pgTable('staff_invites', {
  id: uuid('id').primaryKey(),
  schoolId: uuid('school_id').notNull(),
  staffId: uuid('staff_id').notNull(),
  roles: text('roles').array().notNull(),
  channel: text('channel', { enum: ['phone', 'email'] }).notNull(),
  sentToHash: text('sent_to_hash').notNull(),
  tokenHash: bytea('token_hash').notNull(),
  /** A school user, or (onboarding, migration 0008) NULL and createdByPlatform the platform user. */
  createdBy: uuid('created_by'),
  createdByPlatform: uuid('created_by_platform'),
  createdAt: timestamptz('created_at').notNull(),
  expiresAt: timestamptz('expires_at').notNull(),
  acceptedAt: timestamptz('accepted_at'),
  acceptedUserId: uuid('accepted_user_id'),
  revokedAt: timestamptz('revoked_at'),
  /** Migration 0048: 'sent' by SMS or email, or 'link' (copied by the inviter to share by hand: the address unproven). */
  delivery: text('delivery', { enum: ['sent', 'link'] })
    .notNull()
    .default('sent'),
})

export const platformUsers = pgTable('platform_users', {
  id: uuid('id').primaryKey(),
  email: text('email').notNull(),
  name: text('name').notNull(),
  role: text('role', { enum: ['owner', 'support'] }).notNull(),
  /** NULL until the person sets one through their enrolment link (migration 0009). */
  passwordHash: text('password_hash'),
  /** Sealed (encryptSecret). Pending until totpEnabledAt is set; NULL before enrolment. */
  totpSecret: text('totp_secret'),
  totpLastStep: bigint('totp_last_step', { mode: 'number' }),
  /** When the authenticator was confirmed: only an account with this set can sign in. */
  totpEnabledAt: timestamptz('totp_enabled_at'),
  disabledAt: timestamptz('disabled_at'),
  createdAt: timestamptz('created_at').notNull().defaultNow(),
  updatedAt: timestamptz('updated_at').notNull().defaultNow(),
})

export const platformSessions = pgTable('platform_sessions', {
  id: uuid('id').primaryKey(),
  tokenHash: bytea('token_hash').notNull(),
  platformUserId: uuid('platform_user_id').notNull(),
  state: text('state', { enum: PLATFORM_SESSION_STATES }).notNull(),
  idleSeconds: integer('idle_seconds').notNull(),
  createdAt: timestamptz('created_at').notNull(),
  lastSeenAt: timestamptz('last_seen_at').notNull(),
  idleExpiresAt: timestamptz('idle_expires_at').notNull(),
  expiresAt: timestamptz('expires_at').notNull(),
  mfaVerifiedAt: timestamptz('mfa_verified_at'),
  revokedAt: timestamptz('revoked_at'),
})

/** Migration 0009: one-time enrolment links for a new platform team member (only the token's sha256). */
export const platformEnrolments = pgTable('platform_enrolments', {
  id: uuid('id').primaryKey(),
  platformUserId: uuid('platform_user_id').notNull(),
  tokenHash: bytea('token_hash').notNull(),
  createdAt: timestamptz('created_at').notNull(),
  expiresAt: timestamptz('expires_at').notNull(),
  usedAt: timestamptz('used_at'),
  revokedAt: timestamptz('revoked_at'),
})

export const platformAudit = pgTable('platform_audit', {
  id: uuid('id').primaryKey(),
  occurredAt: timestamptz('occurred_at').notNull().defaultNow(),
  realm: text('realm', { enum: ['school', 'platform'] }).notNull(),
  actorType: text('actor_type', { enum: ['user', 'platform', 'system'] }).notNull(),
  actorId: uuid('actor_id'),
  action: text('action').notNull(),
  entityType: text('entity_type').notNull(),
  entityId: uuid('entity_id'),
  detail: jsonb('detail').$type<Record<string, unknown>>(),
  requestId: text('request_id'),
  // Migration 0006: which school a platform action was about, what changed and why.
  schoolId: uuid('school_id'),
  before: jsonb('before').$type<Record<string, unknown>>(),
  after: jsonb('after').$type<Record<string, unknown>>(),
  reason: text('reason'),
})

export const authSchema = {
  users,
  userCredentials,
  sessions,
  appRefreshTokens,
  otpChallenges,
  authLockouts,
  userRoles,
  staffInvites,
  platformUsers,
  platformSessions,
  platformEnrolments,
  platformAudit,
}
