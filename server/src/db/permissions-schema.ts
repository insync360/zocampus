// Drizzle definitions of the permission tables created by migration 0005 (the migration is the source of truth: the
// RESTRICTIVE write policies and the grants live there). School tables: only reachable through withSchool.
import { boolean, pgTable, primaryKey, text, timestamp, uuid } from 'drizzle-orm/pg-core'
import { FIELD_KEYS, MATRIX_ROLES, PERMISSION_LEVELS, PERMISSION_MODULES } from '@shared/permissions'

const timestamptz = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' })

export const rolePermissions = pgTable(
  'role_permissions',
  {
    schoolId: uuid('school_id').notNull(),
    role: text('role', { enum: MATRIX_ROLES }).notNull(),
    module: text('module', { enum: PERMISSION_MODULES }).notNull(),
    level: text('level', { enum: PERMISSION_LEVELS }).notNull(),
    allowed: boolean('allowed').notNull(),
    updatedAt: timestamptz('updated_at').notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.schoolId, t.role, t.module, t.level] })],
)

export const fieldPermissions = pgTable(
  'field_permissions',
  {
    schoolId: uuid('school_id').notNull(),
    field: text('field', { enum: FIELD_KEYS }).notNull(),
    role: text('role', { enum: MATRIX_ROLES }).notNull(),
    allowed: boolean('allowed').notNull(),
    updatedAt: timestamptz('updated_at').notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.schoolId, t.field, t.role] })],
)

export const permissionsSchema = { rolePermissions, fieldPermissions }
