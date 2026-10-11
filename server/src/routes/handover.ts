// The handover, the school's side (Prompt 11; PLAT-6). The whole school only (school-only scope).
//
//   GET  /handover            HandoverView: the checklist, the sign-off, why the caller can't sign now   admin, principal
//   POST /handover/sign-off   { confirmName } → SignOffResponse; idempotent; moves the school to Live      admin only
//
// The platform team ticks the checklist (/api/platform/schools/:id/handover/items/:item); only the school's admin
// signs, and the database checks it again (sign_off_handover).
import { Hono } from 'hono'
import { z } from 'zod'
import { auditContextOf } from '../audit/audit'
import { signedIn } from '../auth/middleware'
import { withSchool } from '../db/school-scope'
import { completeIdempotentIn, idempotent } from '../http/idempotency'
import { principalOf } from '../auth/principal'
import { permission, schoolIdOf } from '../http/permission'
import type { AppEnv } from '../http/types'
import { validate } from '../http/validate'
import { schoolHandoverView, signOffHandover } from '../settings/handover'

const signOffBody = z.strictObject({ confirmName: z.string().max(200) })

export function handoverRoutes() {
  const r = new Hono<AppEnv>()

  r.get('/handover', permission('handover.view', { scope: 'school-only' }), async (c) => {
    const db = c.var.deps.db
    // The session's role; a support view (Prompt 33) reads it as the office does (it can sign nothing: it never writes).
    const role = c.var.session?.activeRole ?? (await principalOf(c)).role
    return c.json(await withSchool(db, schoolIdOf(c), (scope) => schoolHandoverView(db, scope, role)))
  })

  r.post(
    '/handover/sign-off',
    permission('handover.sign', { scope: 'school-only' }),
    idempotent(),
    validate('json', signOffBody),
    async (c) => {
      const session = signedIn(c)
      const ctx = auditContextOf(c)
      const { response, subdomain } = await withSchool(
        c.var.deps.db,
        session.schoolId,
        async (scope) => {
          const signed = await signOffHandover(scope, ctx, {
            userId: session.userId,
            confirmName: c.req.valid('json').confirmName,
            requestId: c.var.requestId,
            now: c.var.deps.clock.now(),
          })
          await completeIdempotentIn(c, scope.tx, 200, signed.response)
          return signed
        },
        { userId: session.userId, role: session.activeRole },
      )
      // The school is live now: this instance forgets its cached state at once (others within the directory's minute).
      c.var.deps.auth.schools.forget(subdomain)
      c.var.log.info({ school_id: session.schoolId }, 'handover signed: the school is live')
      return c.json(response, 200)
    },
  )

  return r
}
