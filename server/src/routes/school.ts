// The signed-in person's school (Prompt 7; PLAT-3, PLAT-9).
//
//   GET /school              SchoolStatus: state, read-only, demo, test mode (Prompt 11), payment mode, which modules
//                            are on and which may be                                                       anyone signed in
//   PUT /settings/modules    { modules: { fin: false, ... } } → SchoolStatus                          admin, principal
//
// v1.1 modules (admissions, operations, Ask AI) can be switched on only in the demo school: anywhere else the PUT is
// refused with 409 module_unavailable (and a CHECK on schools refuses it in the database too). Switching any module
// off is always allowed. Each change is audited (settings.modules_changed) in the same transaction.
import { sql } from 'drizzle-orm'
import { Hono } from 'hono'
import { z } from 'zod'
import { isLifecycleState, isReadOnly } from '@shared/lifecycle'
import {
  effectiveModules,
  moduleAvailable,
  MODULE_KEYS,
  parseModuleSwitches,
  refusedModules,
  type ModuleKey,
  type ModuleSwitches,
} from '@shared/modules'
import type { SchoolStatus } from '@shared/platform'
import { testModeOf, type PaymentMode } from '@shared/uat'
import { audit, auditContextOf } from '../audit/audit'
import { signedIn } from '../auth/middleware'
import { withSchool, type SchoolScope } from '../db/school-scope'
import { completeIdempotentIn, idempotent } from '../http/idempotency'
import { permission, schoolIdOf } from '../http/permission'
import type { AppEnv } from '../http/types'
import { validate } from '../http/validate'
import { AppError } from '../lib/errors'

const changes = z.strictObject({
  modules: z.partialRecord(z.enum(MODULE_KEYS), z.boolean()),
})

type SchoolRow = {
  name: string
  subdomain: string
  lifecycle_state: string
  is_demo: boolean
  is_training: boolean
  payment_mode_effective: PaymentMode
  modules: ModuleSwitches | null
}

/** The school's row; `forUpdate` locks it, so two module changes at once apply one after the other. */
async function loadSchool({ tx }: SchoolScope, forUpdate = false): Promise<SchoolRow> {
  const result = await tx.execute<SchoolRow>(
    sql`SELECT name, subdomain, lifecycle_state, is_demo, is_training, payment_mode_effective,
               settings -> 'modules' AS modules FROM schools
        ${forUpdate ? sql`FOR UPDATE` : sql``}`,
  )
  const row = result.rows[0]
  if (!row) throw new AppError('not_found', 'School not found.')
  return row
}

function statusOf(row: SchoolRow): SchoolStatus {
  if (!isLifecycleState(row.lifecycle_state)) throw new Error(`unknown lifecycle state ${row.lifecycle_state}`)
  return {
    name: row.name,
    subdomain: row.subdomain,
    lifecycleState: row.lifecycle_state,
    readOnly: isReadOnly(row.lifecycle_state),
    isDemo: row.is_demo,
    // Prompt 11: the "Test mode" banner, from the server's state (UAT, Handover, a training sandbox).
    testMode: testModeOf(row.lifecycle_state, row.is_training),
    paymentMode: row.payment_mode_effective,
    modules: effectiveModules(parseModuleSwitches(row.modules), row.is_demo),
    available: Object.fromEntries(MODULE_KEYS.map((k) => [k, moduleAvailable(k, row.is_demo)])) as Record<
      ModuleKey,
      boolean
    >,
  }
}

export function schoolRoutes() {
  const r = new Hono<AppEnv>()

  r.get('/school', permission('signed_in'), async (c) => {
    // The session's school, or a support view's (Prompt 33).
    return c.json(statusOf(await withSchool(c.var.deps.db, schoolIdOf(c), (scope) => loadSchool(scope))))
  })

  r.put(
    '/settings/modules',
    permission('settings.modules.edit', { scope: 'school-only' }),
    idempotent(),
    validate('json', changes),
    async (c) => {
      const session = signedIn(c)
      const ctx = auditContextOf(c)
      const requested = c.req.valid('json').modules
      const body = await withSchool(
        c.var.deps.db,
        session.schoolId,
        async (scope) => {
          const row = await loadSchool(scope, true)
          const refused = refusedModules(requested, row.is_demo)
          if (refused.length) {
            throw new AppError('module_unavailable', 'These modules are coming in v1.1 and can’t be switched on yet.', {
              details: { modules: refused },
            })
          }
          const before = parseModuleSwitches(row.modules)
          const next = { ...before, ...requested }
          await scope.tx.execute(
            sql`UPDATE schools SET settings = jsonb_set(settings, '{modules}', ${JSON.stringify(next)}::jsonb, true)
                 WHERE id = ${scope.schoolId}`,
          )
          await audit(
            scope,
            ctx,
            'settings.modules_changed',
            { type: 'school', id: scope.schoolId },
            effectiveModules(before, row.is_demo),
            effectiveModules(next, row.is_demo),
          )
          const result = statusOf({ ...row, modules: next })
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
