// Hostel allotments (Hostel, Task 5; docs/superpowers/specs/2026-12-16-hostel-design.md "Allotment"). The contract is
// shared/hostel.ts; the rules are src/hostel/allotments*.ts. Every route needs the school's Hostel module on (409
// module_unavailable).
//
//   POST /hostel/allotments                  hostel.allot   201 a student into a free bed from today, with the hostel
//                                                           fee charged on their account (Task 7; audited)
//   POST /hostel/allotments/:id/move         hostel.allot   201 to another free bed: the old one ends, a new one starts
//                                                           (a dearer room's difference charged; a cheaper one noted)
//   POST /hostel/allotments/:id/vacate       hostel.allot   the bed is left on a date, with a reason (audited)
//   GET  /hostel/students/:id/allotments     hostel.view    the student's stays, newest first; a warden (or staff listed
//                                                           as one) sees only the stays in their own buildings;
//                                                           school-wide readers also get hostelFeeOnAccount
//   GET  /hostel/beds/:id/allotments         hostel.view    the bed's boarders, newest first; checked on its building
//
// Building-scoped checks name the building (authorize(c, action, { buildingId })), as the layout routes do.
import type { Context } from 'hono'
import { Hono } from 'hono'
import { allotBody, moveBody, vacateBody, type ApiAllotment, type ApiAllotmentList } from '@shared/hostel'
import { auditContextOf } from '../audit/audit'
import { findUserById } from '../auth/users'
import { feeActor } from '../fees/setup'
import type { SchoolScope } from '../db/school-scope'
import { allot, move, vacate, type AllotActor } from '../hostel/allotments'
import { allotmentsOfBed, allotmentsOfStudent, buildingOfBed } from '../hostel/allotments-read'
import { hostelFeeOnAccount } from '../hostel/charges'
import { requireHostelOn } from '../hostel/gate'
import { completeIdempotentIn, idempotent } from '../http/idempotency'
import { authorize, authorizeList, permission, withSchoolFor } from '../http/permission'
import type { AppEnv } from '../http/types'
import { validate } from '../http/validate'
import { byId } from './hostel-schemas'

const ALLOT = 'hostel.allot'
const VIEW = 'hostel.view'

/** Runs an allotment write in one transaction (module on, buildings checked) and answers with the allotment. */
async function write(
  c: Context<AppEnv>,
  status: 200 | 201,
  run: (scope: SchoolScope, actor: AllotActor) => Promise<ApiAllotment>,
) {
  const ctx = auditContextOf(c)
  const accountName = (await findUserById(c.var.deps.db, ctx.actorId))?.name ?? null
  const actor: AllotActor = {
    audit: ctx,
    guard: (buildingId) => authorize(c, ALLOT, { buildingId }),
    fee: (scope) => feeActor(scope, ctx.actorId, accountName),
    // idempotent() has checked it is a UUID.
    idempotencyKey: c.req.header('idempotency-key')!.toLowerCase(),
  }
  const body = await withSchoolFor(c, async (scope) => {
    await requireHostelOn(scope)
    const allotment = await run(scope, actor)
    await completeIdempotentIn(c, scope.tx, status, allotment)
    return allotment
  })
  return c.json(body, status)
}

export function hostelAllotmentRoutes() {
  const r = new Hono<AppEnv>()

  r.post('/hostel/allotments', permission(ALLOT), idempotent(), validate('json', allotBody), async (c) => {
    const input = c.req.valid('json')
    return write(c, 201, (scope, actor) => allot(scope, c.var.deps.clock, input, actor))
  })

  r.post(
    '/hostel/allotments/:id/move',
    permission(ALLOT),
    idempotent(),
    validate('param', byId),
    validate('json', moveBody),
    async (c) => {
      const { id } = c.req.valid('param')
      const input = c.req.valid('json')
      return write(c, 201, (scope, actor) => move(scope, c.var.deps.clock, id, input, actor))
    },
  )

  r.post(
    '/hostel/allotments/:id/vacate',
    permission(ALLOT),
    idempotent(),
    validate('param', byId),
    validate('json', vacateBody),
    async (c) => {
      const { id } = c.req.valid('param')
      const input = c.req.valid('json')
      return write(c, 200, (scope, actor) => vacate(scope, c.var.deps.clock, id, input, actor))
    },
  )

  r.get('/hostel/students/:id/allotments', permission(VIEW), validate('param', byId), async (c) => {
    const { id } = c.req.valid('param')
    const list = await authorizeList(c, VIEW)
    const body = await withSchoolFor(c, async (scope): Promise<ApiAllotmentList> => {
      await requireHostelOn(scope)
      const buildingIds = 'buildingIds' in list ? list.buildingIds : undefined
      // A warden's view leaves the fees out; school-wide readers get each stay's hostel fee, and whether this year's is
      // on the account already (the allot form then offers 0).
      const allotments = await allotmentsOfStudent(scope, id, buildingIds, { withFee: !buildingIds })
      return buildingIds ? { allotments } : { allotments, hostelFeeOnAccount: await hostelFeeOnAccount(scope, id) }
    })
    return c.json(body)
  })

  r.get('/hostel/beds/:id/allotments', permission(VIEW), validate('param', byId), async (c) => {
    const { id } = c.req.valid('param')
    const list = await authorizeList(c, VIEW)
    const body = await withSchoolFor(c, async (scope): Promise<ApiAllotmentList> => {
      await requireHostelOn(scope)
      await authorize(c, VIEW, { buildingId: await buildingOfBed(scope, id) })
      return { allotments: await allotmentsOfBed(scope, id, { withFee: !('buildingIds' in list) }) }
    })
    return c.json(body)
  })

  return r
}
