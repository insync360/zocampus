// Fee setup and accounts (Prompt 16; PRD FEE-1, FEE-2). The contract is shared/fee-setup.ts; the money rules
// shared/fee-ledger.ts; queries src/fees/*.
//
//   GET  /fees/setup?year=                  finance.view, whole school   the Structure tab's data (ApiFeeSetup)
//   PUT  /fees/structures/:classId          finance.edit, whole school   a new version of a class's structure (409 when
//                                                                        the edit was made on an older version)
//   PUT  /fees/route-fees/:id               finance.edit, whole school   a route's annual fee
//   POST /fees/accounts/generate            finance.edit, whole school   an account for every enrolled student without
//                                                                        one this year (or one class's)
//   GET  /fees/accounts/:studentId?year=    finance.view + fee_dues,     a student's account, read from the ledger,
//                                           whole school or a parent's   with its payments and receipts (Prompt 17)
//                                           own children
//
// Every write is idempotent (Idempotency-Key), one transaction, and audited in it. Changes to a structure or a route
// fee apply to accounts generated afterwards: accounts already made keep their charges (the ledger is append-only).
// Parents read their own children's accounts (Prompt 17); their own fee screen arrives with Prompt 20.
import { Hono } from 'hono'
import { canSeeField } from '@shared/permissions'
import type { ApiClassFees } from '@shared/fee-setup'
import { audit, auditContextOf } from '../audit/audit'
import { findUserById } from '../auth/users'
import { generateAccounts, readAccount } from '../fees/accounts'
import {
  feeActor,
  feeYear,
  headsForAudit,
  previousYearOf,
  readSetup,
  setRouteFee,
  writeStructureVersion,
  yearClasses,
  type FeeYear,
} from '../fees/setup'
import type { SchoolScope } from '../db/school-scope'
import { completeIdempotentIn, idempotent } from '../http/idempotency'
import { authorize, permission, withSchoolFor } from '../http/permission'
import type { AppEnv } from '../http/types'
import { validate } from '../http/validate'
import { AppError } from '../lib/errors'
import {
  classParam,
  generateBody,
  routeFeeBody,
  routeParam,
  structureBody,
  studentParam,
  yearQuery,
} from './fees-schemas'
import { readSchool } from './students'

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

export function feeRoutes() {
  const r = new Hono<AppEnv>()

  r.get(
    '/fees/setup',
    permission('finance.view', { scope: 'school-only' }),
    validate('query', yearQuery),
    async (c) => {
      const { year } = c.req.valid('query')
      return c.json(await readSchool(c, async (scope) => readSetup(scope, await yearOrThrow(scope, year))))
    },
  )

  r.put(
    '/fees/structures/:classId',
    permission('finance.edit', { scope: 'school-only' }),
    idempotent(),
    validate('param', classParam),
    validate('json', structureBody),
    async (c) => {
      const { classId } = c.req.valid('param')
      const input = c.req.valid('json')
      const ctx = auditContextOf(c)
      const accountName = (await findUserById(c.var.deps.db, ctx.actorId))?.name ?? null
      const body = await withSchoolFor(c, async (scope) => {
        const year = await yearOrThrow(scope)
        const klass = (await yearClasses(scope, year.id)).find((k) => k.id === classId)
        if (!klass) throw new AppError('not_found', 'No such class this year.')
        if (input.copiedFrom !== undefined) {
          const previous = await previousYearOf(scope, year)
          if (previous?.label !== input.copiedFrom) {
            throw new AppError('bad_request', 'A structure can only be copied from the year before.')
          }
        }
        const { before, after } = await writeStructureVersion(scope, {
          yearId: year.id,
          classId,
          baseVersion: input.baseVersion,
          heads: input.heads,
          instalments: input.instalments,
          source: input.copiedFrom ? 'copy_previous_year' : 'edit',
          copiedFrom: input.copiedFrom ?? null,
          actor: await feeActor(scope, ctx.actorId, accountName),
        })
        await audit(
          scope,
          ctx,
          input.copiedFrom ? 'fee_structure.copy' : 'fee_structure.update',
          { type: 'fee_structure', id: after.id, key: `${year.label}:class-${klass.name}` },
          before
            ? {
                version: before.version,
                heads: headsForAudit(before.heads),
                plan: before.instalments.map((p) => `${p.name} ${p.dueDate}`),
              }
            : null,
          {
            version: after.version,
            heads: headsForAudit(after.heads),
            plan: after.instalments.map((p) => `${p.name} ${p.dueDate}`),
            ...(input.copiedFrom ? { copiedFrom: input.copiedFrom } : {}),
          },
        )
        const answer: ApiClassFees = {
          classId,
          className: klass.name,
          sortOrder: klass.sortOrder,
          structure: {
            id: after.id,
            version: after.version,
            source: after.source,
            createdAt: after.createdAt,
            createdByName: after.createdByName,
            heads: after.heads.map(({ name, category, amountPaise, frequency }) => ({
              name,
              category,
              amountPaise,
              frequency,
            })),
            instalments: after.instalments.map(({ seq, name, dueDate }) => ({ seq, name, dueDate })),
          },
        }
        await completeIdempotentIn(c, scope.tx, 200, answer)
        return answer
      })
      return c.json(body)
    },
  )

  r.put(
    '/fees/route-fees/:id',
    permission('finance.edit', { scope: 'school-only' }),
    idempotent(),
    validate('param', routeParam),
    validate('json', routeFeeBody),
    async (c) => {
      const { id } = c.req.valid('param')
      const { amountPaise } = c.req.valid('json')
      const ctx = auditContextOf(c)
      const body = await withSchoolFor(c, async (scope) => {
        const year = await yearOrThrow(scope)
        const { before, after } = await setRouteFee(scope, year.id, id, amountPaise)
        await audit(
          scope,
          ctx,
          'route_fee.update',
          { type: 'route_fee', id, key: `${year.label}:${after.key}` },
          { amountPaise: before.amountPaise },
          { amountPaise: after.amountPaise, route: after.name },
        )
        await completeIdempotentIn(c, scope.tx, 200, after)
        return after
      })
      return c.json(body)
    },
  )

  r.post(
    '/fees/accounts/generate',
    permission('finance.edit', { scope: 'school-only' }),
    idempotent(),
    validate('json', generateBody),
    async (c) => {
      const { classId } = c.req.valid('json')
      const ctx = auditContextOf(c)
      const { clock } = c.var.deps
      const accountName = (await findUserById(c.var.deps.db, ctx.actorId))?.name ?? null
      const body = await withSchoolFor(c, async (scope) => {
        const year = await yearOrThrow(scope)
        if (classId && !(await yearClasses(scope, year.id)).some((k) => k.id === classId)) {
          throw new AppError('not_found', 'No such class this year.')
        }
        const { accountIds, ...result } = await generateAccounts(scope, {
          year,
          classId,
          effectiveOn: clock.todayIST(),
          now: clock.now(),
          actor: await feeActor(scope, ctx.actorId, accountName),
        })
        await audit(scope, ctx, 'fee_accounts.generate', { type: 'fee_accounts', key: year.label }, null, {
          ...result,
          classId: classId ?? null,
          made: accountIds.length,
        })
        await completeIdempotentIn(c, scope.tx, 200, result)
        return result
      })
      return c.json(body)
    },
  )

  r.get(
    '/fees/accounts/:studentId',
    // A parent reads their own children's (Prompt 17: the parent portal shows what the counter collected).
    permission('finance.view'),
    validate('param', studentParam),
    validate('query', yearQuery),
    async (c) => {
      const { studentId } = c.req.valid('param')
      const { year } = c.req.valid('query')
      // Someone else's child is "not found", with no hint that the student exists.
      const principal = await authorize(c, 'finance.view', { studentId }).catch((error: unknown) => {
        if (error instanceof AppError && error.code === 'forbidden') {
          throw new AppError('not_found', 'This student has no fee account for that year.')
        }
        throw error
      })
      // An account is nothing but dues: a role without the fee_dues field rule sees none of it.
      if (!canSeeField(principal, 'fee_dues')) {
        throw new AppError('forbidden', 'Your role can’t see fee dues.')
      }
      const { clock } = c.var.deps
      const account = await readSchool(c, async (scope) =>
        readAccount(scope, studentId, await yearOrThrow(scope, year), clock.todayIST()),
      )
      if (!account) throw new AppError('not_found', 'This student has no fee account for that year.')
      // A family reads its dues, payments and ledger, not the office's notes on them (why a concession or a refund was
      // asked for, why a receipt was cancelled, the cashier's remarks), nor which member of staff wrote an entry or
      // took a payment, nor who else is a guardian or what each guardian paid (Prompts 18 and 20).
      if (principal.scope !== 'school') {
        const { notes: _notes, ...family } = account
        return c.json({
          ...family,
          instalments: account.instalments.map((i) => ({ ...i, paidBy: [] })),
          ledger: account.ledger.map((e) => ({ ...e, note: null, reason: null, payerName: null, createdByName: '' })),
          payments: account.payments.map((x) => ({ ...x, payerName: null, collectedByName: null, remarks: null })),
          guardians: [],
          payers: [],
        })
      }
      return c.json(account)
    },
  )

  return r
}
