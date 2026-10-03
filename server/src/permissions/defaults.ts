// A school's starting permissions (shared/permissions.ts DEFAULT_PERMISSIONS and DEFAULT_FIELD_PERMISSIONS, the mock
// school's table). Written for every school by the seed now and by onboarding later (Prompt 8 must call
// writeDefaultPermissions when it creates a school), always as the system actor: the RESTRICTIVE policies of
// migration 0005 allow a write without a person only then. A source scan keeps SYSTEM_ACTOR to this file and the seed.
import { sql } from 'drizzle-orm'
import {
  DEFAULT_FIELD_PERMISSIONS,
  DEFAULT_PERMISSIONS,
  FIELD_KEYS,
  MATRIX_ROLES,
  PERMISSION_LEVELS,
  PERMISSION_MODULES,
} from '@shared/permissions'
import type { Database } from '../db/pool'
import { fieldPermissions, rolePermissions } from '../db/permissions-schema'
import { SYSTEM_ACTOR, withSchool, type SchoolScope } from '../db/school-scope'

/** Every cell of the default table, as rows (the table is complete: one row per role × module × level). */
export function defaultRows(schoolId: string) {
  const roles = MATRIX_ROLES.flatMap((role) =>
    PERMISSION_MODULES.flatMap((module) =>
      PERMISSION_LEVELS.map((level) => ({
        schoolId,
        role,
        module,
        level,
        allowed: (DEFAULT_PERMISSIONS[role][module] ?? []).includes(level),
      })),
    ),
  )
  const fields = FIELD_KEYS.flatMap((field) =>
    MATRIX_ROLES.map((role) => ({ schoolId, field, role, allowed: DEFAULT_FIELD_PERMISSIONS[field][role] })),
  )
  return { roles, fields }
}

/**
 * Writes the defaults into a scope opened with SYSTEM_ACTOR. Cells that exist keep the school's own choice, unless
 * `reset` (the demo school's reset puts the defaults back).
 */
export async function seedDefaultPermissions(scope: SchoolScope, { reset = false } = {}): Promise<void> {
  if (scope.actor?.role !== SYSTEM_ACTOR.role) throw new Error('seedDefaultPermissions needs the system actor')
  const { roles, fields } = defaultRows(scope.schoolId)
  const roleInsert = scope.tx.insert(rolePermissions).values(roles)
  await (reset
    ? roleInsert.onConflictDoUpdate({
        target: [rolePermissions.schoolId, rolePermissions.role, rolePermissions.module, rolePermissions.level],
        set: { allowed: sql`excluded.allowed` },
      })
    : roleInsert.onConflictDoNothing())
  const fieldInsert = scope.tx.insert(fieldPermissions).values(fields)
  await (reset
    ? fieldInsert.onConflictDoUpdate({
        target: [fieldPermissions.schoolId, fieldPermissions.field, fieldPermissions.role],
        set: { allowed: sql`excluded.allowed` },
      })
    : fieldInsert.onConflictDoNothing())
}

/** For onboarding: a new school's defaults, in their own transaction. */
export function writeDefaultPermissions(db: Database, schoolId: string): Promise<void> {
  return withSchool(db, schoolId, (scope) => seedDefaultPermissions(scope), SYSTEM_ACTOR)
}
