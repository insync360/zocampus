// /api/v1/settings/permissions: the school's permission table (Settings → Roles & permissions; AUTH-7).
//
//   GET  /settings/permissions   { matrix, fields }                       admin, principal
//   PUT  /settings/permissions   { matrix?, fields? } → { matrix, fields }  admin, principal; idempotent, CSRF-checked
//
// PUT sets the cells it names (role × module → levels; field × role → allowed) and leaves the rest. Every changed
// cell gets its own audit entry, in the same transaction. Postgres checks the actor again (migration 0005).
import { Hono } from 'hono'
import { z } from 'zod'
import { FIELD_KEYS, MATRIX_ROLES, PERMISSION_LEVELS, PERMISSION_MODULES } from '@shared/permissions'
import { auditContextOf } from '../audit/audit'
import { signedIn } from '../auth/middleware'
import { withSchool } from '../db/school-scope'
import { completeIdempotentIn, idempotent } from '../http/idempotency'
import { permission } from '../http/permission'
import type { AppEnv } from '../http/types'
import { validate } from '../http/validate'
import { applyPermissionChanges, loadPermissionSettings } from '../permissions/store'

const levels = z.array(z.enum(PERMISSION_LEVELS)).max(PERMISSION_LEVELS.length)
const changes = z.strictObject({
  matrix: z.partialRecord(z.enum(MATRIX_ROLES), z.partialRecord(z.enum(PERMISSION_MODULES), levels)).optional(),
  fields: z.partialRecord(z.enum(FIELD_KEYS), z.partialRecord(z.enum(MATRIX_ROLES), z.boolean())).optional(),
})

export function settingsRoutes() {
  const r = new Hono<AppEnv>()

  r.get('/settings/permissions', permission('settings.permissions.view', { scope: 'school-only' }), async (c) => {
    const session = signedIn(c)
    return c.json(await withSchool(c.var.deps.db, session.schoolId, (scope) => loadPermissionSettings(scope)))
  })

  r.put(
    '/settings/permissions',
    permission('settings.permissions.edit', { scope: 'school-only' }),
    idempotent(),
    validate('json', changes),
    async (c) => {
      const session = signedIn(c)
      const ctx = auditContextOf(c)
      const body = await withSchool(
        c.var.deps.db,
        session.schoolId,
        async (scope) => {
          const result = await applyPermissionChanges(scope, ctx, c.req.valid('json'))
          await completeIdempotentIn(c, scope.tx, 200, result)
          return result
        },
        { userId: session.userId, role: session.activeRole },
      )
      return c.json(body, 200)
    },
  )

  return r
}
