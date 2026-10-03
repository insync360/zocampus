// A school's starting permissions (shared/permissions.ts DEFAULT_PERMISSIONS and DEFAULT_FIELD_PERMISSIONS, the mock
// school's table). Written by platform_app, which creates schools: the seed now, onboarding later (Prompt 8 must call
// writeDefaultPermissions when it creates a school). app_user can't write them without an admin or principal actor
// (migration 0005's RESTRICTIVE policies); there is no system actor for it.
import { sql } from 'drizzle-orm'
import {
  DEFAULT_FIELD_PERMISSIONS,
  DEFAULT_PERMISSIONS,
  FIELD_KEYS,
  MATRIX_ROLES,
  PERMISSION_LEVELS,
  PERMISSION_MODULES,
} from '@shared/permissions'
import { fieldPermissions, rolePermissions } from '../db/permissions-schema'
import { withPlatform, type PlatformDatabase, type PlatformTx } from '../db/school-scope'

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
 * Writes a school's defaults in a platform_app transaction. Cells that exist keep the school's own choice, unless
 * `reset` (the demo school's reset puts the defaults back).
 */
export async function seedDefaultPermissions(tx: PlatformTx, schoolId: string, { reset = false } = {}): Promise<void> {
  const { roles, fields } = defaultRows(schoolId)
  const roleInsert = tx.insert(rolePermissions).values(roles)
  await (reset
    ? roleInsert.onConflictDoUpdate({
        target: [rolePermissions.schoolId, rolePermissions.role, rolePermissions.module, rolePermissions.level],
        set: { allowed: sql`excluded.allowed` },
      })
    : roleInsert.onConflictDoNothing())
  const fieldInsert = tx.insert(fieldPermissions).values(fields)
  await (reset
    ? fieldInsert.onConflictDoUpdate({
        target: [fieldPermissions.schoolId, fieldPermissions.field, fieldPermissions.role],
        set: { allowed: sql`excluded.allowed` },
      })
    : fieldInsert.onConflictDoNothing())
}

/** For onboarding: a new school's defaults, in their own transaction. */
export function writeDefaultPermissions(platformDb: PlatformDatabase, schoolId: string): Promise<void> {
  return withPlatform(platformDb, (tx) => seedDefaultPermissions(tx, schoolId))
}
