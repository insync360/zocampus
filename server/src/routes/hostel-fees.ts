// Hostel fee categories (Hostel, Task 7; docs/superpowers/specs/2026-12-16-hostel-design.md "Hostel fee"). The
// contract is shared/hostel.ts; the rules src/hostel/fee-categories.ts. Every route needs the school's Hostel module on
// (409 module_unavailable). Whole-school roles only: a warden has no say over (or sight of) the fees.
//
//   GET   /hostel/fee-categories?year=        hostel.view       the year's categories (default: the current year), so
//                                                                the office can see what a room charges
//   POST  /hostel/fee-categories?year=        hostel.fees.edit  201 a category for the year (audited)
//   PATCH /hostel/fee-categories/:id          hostel.fees.edit  rename or change the amount (audited); applies to
//                                                                charges made afterwards, never to ones on accounts
//   POST  /hostel/allotments/:id/charge       hostel.fees.edit  201 the hostel fee of a current stay never charged (the
//                                                                rollover found no category, or Hostel was off), on the
//                                                                year's account; 409 if the student already has one
//
// hostel.fees.edit is admin and accountant, and also needs the school's Finance edit (shared/permissions.ts).
import { Hono } from 'hono'
import {
  feeCategoryBody,
  feeCategoryPatchBody,
  stayChargeBody,
  type ApiHostelFeeCategoryList,
  type ApiStayCharge,
} from '@shared/hostel'
import { auditContextOf } from '../audit/audit'
import { findUserById } from '../auth/users'
import type { SchoolScope } from '../db/school-scope'
import { feeActor, feeYear, type FeeYear } from '../fees/setup'
import { chargeStay } from '../hostel/stay-charge'
import { createCategory, listCategories, updateCategory } from '../hostel/fee-categories'
import { requireHostelOn } from '../hostel/gate'
import { completeIdempotentIn, idempotent } from '../http/idempotency'
import { permission, withSchoolFor } from '../http/permission'
import type { AppEnv } from '../http/types'
import { validate } from '../http/validate'
import { AppError } from '../lib/errors'
import { yearQuery } from './fees-schemas'
import { byId } from './hostel-schemas'

const VIEW = 'hostel.view'
const FEES = 'hostel.fees.edit'

async function yearOrThrow(scope: SchoolScope, label?: string): Promise<FeeYear> {
  const year = await feeYear(scope, label)
  if (!year) {
    throw new AppError(
      'not_found',
      label ? `The school has no academic year ${label}.` : 'Set up the current year first.',
    )
  }
  return year
}

export function hostelFeeRoutes() {
  const r = new Hono<AppEnv>()

  r.get(
    '/hostel/fee-categories',
    permission(VIEW, { scope: 'school-only' }),
    validate('query', yearQuery),
    async (c) => {
      const { year } = c.req.valid('query')
      const body = await withSchoolFor(c, async (scope): Promise<ApiHostelFeeCategoryList> => {
        await requireHostelOn(scope)
        const y = await yearOrThrow(scope, year)
        return { year: { id: y.id, label: y.label }, categories: await listCategories(scope, y.id) }
      })
      return c.json(body)
    },
  )

  r.post(
    '/hostel/fee-categories',
    permission(FEES, { scope: 'school-only' }),
    idempotent(),
    validate('query', yearQuery),
    validate('json', feeCategoryBody),
    async (c) => {
      const { year } = c.req.valid('query')
      const input = c.req.valid('json')
      const body = await withSchoolFor(c, async (scope) => {
        await requireHostelOn(scope)
        const y = await yearOrThrow(scope, year)
        const category = await createCategory(scope, c.var.deps.clock, y.id, input, auditContextOf(c))
        await completeIdempotentIn(c, scope.tx, 201, category)
        return category
      })
      return c.json(body, 201)
    },
  )

  r.patch(
    '/hostel/fee-categories/:id',
    permission(FEES, { scope: 'school-only' }),
    idempotent(),
    validate('param', byId),
    validate('json', feeCategoryPatchBody),
    async (c) => {
      const { id } = c.req.valid('param')
      const input = c.req.valid('json')
      const body = await withSchoolFor(c, async (scope) => {
        await requireHostelOn(scope)
        const category = await updateCategory(scope, c.var.deps.clock, id, input, auditContextOf(c))
        await completeIdempotentIn(c, scope.tx, 200, category)
        return category
      })
      return c.json(body)
    },
  )

  r.post(
    '/hostel/allotments/:id/charge',
    permission(FEES, { scope: 'school-only' }),
    idempotent(),
    validate('param', byId),
    validate('json', stayChargeBody),
    async (c) => {
      const { id } = c.req.valid('param')
      const input = c.req.valid('json')
      const ctx = auditContextOf(c)
      const accountName = (await findUserById(c.var.deps.db, ctx.actorId))?.name ?? null
      const body = await withSchoolFor(c, async (scope): Promise<ApiStayCharge> => {
        await requireHostelOn(scope)
        const entryId = await chargeStay(scope, c.var.deps.clock, id, input, {
          audit: ctx,
          fee: await feeActor(scope, ctx.actorId, accountName),
          requestId: ctx.requestId ?? null,
          // idempotent() has checked it is a UUID.
          idempotencyKey: c.req.header('idempotency-key')!.toLowerCase(),
        })
        const charged = { allotmentId: id, entryId }
        await completeIdempotentIn(c, scope.tx, 201, charged)
        return charged
      })
      return c.json(body, 201)
    },
  )

  return r
}
