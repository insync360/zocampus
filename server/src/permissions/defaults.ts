// A school's starting permissions (shared/permissions.ts DEFAULT_PERMISSIONS and DEFAULT_FIELD_PERMISSIONS, the mock
// school's table). Written by platform_app, which creates schools, through the narrow SECURITY DEFINER function
// write_default_permissions (migration 0005): the seed now, onboarding later (Prompt 8 must call
// writeDefaultPermissions when it creates a school). platform_app has no write grant on the tables, and app_user
// can't write them without an admin or principal actor (the RESTRICTIVE policies). defaultRows() is the TypeScript
// copy of the same cells; db.test.ts checks the function writes exactly these.
import { sql } from 'drizzle-orm'
import {
  DEFAULT_FIELD_PERMISSIONS,
  DEFAULT_PERMISSIONS,
  FIELD_KEYS,
  MATRIX_ROLES,
  PERMISSION_LEVELS,
  PERMISSION_MODULES,
} from '@shared/permissions'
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
 * Writes a school's defaults through write_default_permissions (migration 0005), in a platform_app transaction.
 * Cells that exist keep the school's own choice, unless `reset` (the demo school's reset puts the defaults back and
 * the function records it in the audit log, as the platform user when one is given).
 */
export async function seedDefaultPermissions(
  tx: PlatformTx,
  schoolId: string,
  { reset = false, platformUserId = null }: { reset?: boolean; platformUserId?: string | null } = {},
): Promise<void> {
  await tx.execute(sql`SELECT write_default_permissions(${schoolId}::uuid, ${reset}, ${platformUserId}::uuid)`)
}

/** For onboarding: a new school's defaults, in their own transaction. */
export function writeDefaultPermissions(
  platformDb: PlatformDatabase,
  schoolId: string,
  platformUserId: string | null = null,
): Promise<void> {
  return withPlatform(platformDb, (tx) => seedDefaultPermissions(tx, schoolId, { platformUserId }))
}
