// The school's permission table (role_permissions, field_permissions): read it, and change it with an audit entry
// per changed cell in the same transaction. Who may change it is checked twice: the route (can(...,
// 'settings.permissions.edit')) and Postgres (the scope's actor, migration 0005's RESTRICTIVE policies).
import { and, eq, sql } from 'drizzle-orm'
import {
  FIELD_KEYS,
  MATRIX_ROLES,
  normalizeLevels,
  PERMISSION_LEVELS,
  PERMISSION_MODULES,
  type FieldKey,
  type FieldPermissions,
  type MatrixRole,
  type ModuleLevels,
  type PermissionLevel,
  type PermissionMatrix,
  type PermissionModule,
  type PermissionSettings,
} from '@shared/permissions'
import { audit, type AuditContext } from '../audit/audit'
import { fieldPermissions, rolePermissions } from '../db/permissions-schema'
import type { SchoolScope } from '../db/school-scope'

/** PUT /api/v1/settings/permissions: the cells to set (anything left out stays as it is). */
export interface PermissionChanges {
  matrix?: Partial<Record<MatrixRole, Partial<Record<PermissionModule, PermissionLevel[]>>>>
  fields?: Partial<Record<FieldKey, Partial<Record<MatrixRole, boolean>>>>
}

function emptyMatrix(): PermissionMatrix {
  return Object.fromEntries(MATRIX_ROLES.map((r) => [r, {}])) as PermissionMatrix
}

/** The whole table. A missing row counts as not allowed (fail closed); seeding makes the table complete. */
export async function loadPermissionSettings(
  { tx }: SchoolScope,
  { forUpdate = false } = {},
): Promise<PermissionSettings> {
  const roleQuery = tx
    .select({
      role: rolePermissions.role,
      module: rolePermissions.module,
      level: rolePermissions.level,
      allowed: rolePermissions.allowed,
    })
    .from(rolePermissions)
  const fieldQuery = tx
    .select({ field: fieldPermissions.field, role: fieldPermissions.role, allowed: fieldPermissions.allowed })
    .from(fieldPermissions)
  // Changes lock the school's table first, so two admins saving at once write (and audit) one after the other.
  const [roleRows, fieldRows] = forUpdate
    ? [await roleQuery.for('update'), await fieldQuery.for('update')]
    : [await roleQuery, await fieldQuery]
  const matrix = emptyMatrix()
  for (const row of roleRows) if (row.allowed) (matrix[row.role][row.module] ??= []).push(row.level)
  for (const role of MATRIX_ROLES) {
    for (const module of PERMISSION_MODULES) {
      const levels = matrix[role][module]
      if (levels) matrix[role][module] = normalizeOrder(levels)
    }
  }
  const fields = Object.fromEntries(
    FIELD_KEYS.map((f) => [f, Object.fromEntries(MATRIX_ROLES.map((r) => [r, false]))]),
  ) as FieldPermissions
  for (const row of fieldRows) fields[row.field][row.role] = row.allowed
  return { matrix, fields }
}

const normalizeOrder = (levels: PermissionLevel[]) => PERMISSION_LEVELS.filter((l) => levels.includes(l))

/** One role's row and field flags (the per-request principal). */
export async function loadRolePermissions(
  { tx }: SchoolScope,
  role: MatrixRole,
): Promise<{ modules: ModuleLevels; fields: Partial<Record<FieldKey, boolean>> }> {
  const roleRows = await tx
    .select({ module: rolePermissions.module, level: rolePermissions.level })
    .from(rolePermissions)
    .where(and(eq(rolePermissions.role, role), eq(rolePermissions.allowed, true)))
  const fieldRows = await tx
    .select({ field: fieldPermissions.field, allowed: fieldPermissions.allowed })
    .from(fieldPermissions)
    .where(eq(fieldPermissions.role, role))
  const modules: ModuleLevels = {}
  for (const row of roleRows) (modules[row.module] ??= []).push(row.level)
  for (const m of Object.keys(modules) as PermissionModule[]) modules[m] = normalizeOrder(modules[m]!)
  const fields: Partial<Record<FieldKey, boolean>> = {}
  for (const f of FIELD_KEYS) fields[f] = false
  for (const row of fieldRows) fields[row.field] = row.allowed
  return { modules, fields }
}

/**
 * Applies the changes and writes one audit entry per changed cell ("permissions.module_changed" for a role × module,
 * "permissions.field_changed" for a field rule), all in the scope's transaction. Levels follow the table's rule (Edit
 * or Approve give View). Unchanged cells write nothing. Returns the table after the change.
 */
export async function applyPermissionChanges(
  scope: SchoolScope,
  ctx: AuditContext,
  changes: PermissionChanges,
): Promise<PermissionSettings> {
  const { tx, schoolId } = scope
  const current = await loadPermissionSettings(scope, { forUpdate: true })

  for (const role of MATRIX_ROLES) {
    const modules = changes.matrix?.[role]
    if (!modules) continue
    for (const module of PERMISSION_MODULES) {
      const wanted = modules[module]
      if (!wanted) continue
      const before = current.matrix[role][module] ?? []
      const after = normalizeLevels(wanted)
      if (before.join() === after.join()) continue
      await tx
        .insert(rolePermissions)
        .values(PERMISSION_LEVELS.map((level) => ({ schoolId, role, module, level, allowed: after.includes(level) })))
        .onConflictDoUpdate({
          target: [rolePermissions.schoolId, rolePermissions.role, rolePermissions.module, rolePermissions.level],
          set: { allowed: sql`excluded.allowed` },
        })
      await audit(
        scope,
        ctx,
        'permissions.module_changed',
        { type: 'role_permissions', key: `${role}.${module}` },
        { levels: before },
        { levels: after },
      )
      if (after.length) current.matrix[role][module] = after
      else delete current.matrix[role][module]
    }
  }

  for (const field of FIELD_KEYS) {
    const roles = changes.fields?.[field]
    if (!roles) continue
    for (const role of MATRIX_ROLES) {
      const allowed = roles[role]
      if (allowed === undefined || current.fields[field][role] === allowed) continue
      await tx
        .insert(fieldPermissions)
        .values({ schoolId, field, role, allowed })
        .onConflictDoUpdate({
          target: [fieldPermissions.schoolId, fieldPermissions.field, fieldPermissions.role],
          set: { allowed: sql`excluded.allowed` },
        })
      await audit(
        scope,
        ctx,
        'permissions.field_changed',
        { type: 'field_permissions', key: `${field}.${role}` },
        { allowed: current.fields[field][role] },
        { allowed },
      )
      current.fields[field][role] = allowed
    }
  }
  return current
}
