// What a payroll run reads (Prompt 29; PRD HR-3). The contract is shared/payroll.ts.
//
//   GET  /payroll/structures                payroll.view + salaries     templates, what is scheduled, everyone's structure
//   PUT  /payroll/templates/:key            payroll.manage + salaries   a template's components from a month (audited)
//   PUT  /payroll/structures/:staffId       payroll.manage + salaries   a person's structure from a month; never one's
//                                                                        own (403) (audited)
//   GET  /payroll/bank-accounts             payroll.manage + salaries   salary accounts, masked (last four digits)
//   PUT  /payroll/bank-accounts/:staffId    payroll.manage + salaries   set an account (audited; the number is sealed)
//   POST /payroll/bank-accounts/:staffId/reveal   payroll.manage + salaries   one full number (audited BEFORE it is
//                                                                        returned; rate-limited)
//   GET  /payroll/loans                     payroll.view + salaries     loans and advances with what is still owed
//   POST /payroll/loans                     payroll.manage + salaries   201; never one's own (403) (audited)
//   POST /payroll/loans/:id/cancel          payroll.manage + salaries   stop the recovery, with a reason (audited)
//   GET  /payroll/adjustments?status=       payroll.view + salaries     adjustments (pending, applied, cancelled)
//   POST /payroll/adjustments               payroll.manage + salaries   201: waits for the next run; never one's own
//   POST /payroll/adjustments/:id/cancel    payroll.manage + salaries   withdraw a pending one, with a reason (audited)
//
// Every route is whole-school only (a teacher, the counsellor, the front office and a parent get 403), and every one
// also needs the salaries field rule: with "HM can see salaries" off, the admin and the principal get 403 here.
// Nothing changes a month whose payroll is locked: a change takes effect from a later month (409 payroll_locked).
import { Hono, type Context } from 'hono'
import { canSeeField } from '@shared/permissions'
import { audit, auditContextOf } from '../audit/audit'
import { principalOf } from '../auth/principal'
import { hrToday } from '../hr/common'
import { completeIdempotentIn, idempotent } from '../http/idempotency'
import { permission, withSchoolFor } from '../http/permission'
import { rateLimit } from '../http/rate-limit'
import type { AppEnv } from '../http/types'
import { validate } from '../http/validate'
import { AppError } from '../lib/errors'
import { bankForAudit, listBankAccounts, revealBankAccount, saveBankAccount } from '../payroll/bank'
import {
  adjustmentView,
  cancelAdjustment,
  cancelLoan,
  createAdjustment,
  createLoan,
  listAdjustments,
  listLoans,
  loanView,
} from '../payroll/entries'
import { assignStructure, lockPayroll, salarySetup, scheduleTemplateChange } from '../payroll/structures'
import { hrActorFor } from './hr-leave'
import {
  adjustmentBody,
  adjustmentListQuery,
  assignStructureBody,
  bankAccountBody,
  byId,
  byStaffId,
  byTemplateKey,
  cancelBody,
  loanBody,
  templateChangeBody,
} from './payroll-schemas'
import { readSchool } from './students'

const SCHOOL_ONLY = { scope: 'school-only' } as const

/** Pay is for roles with the salaries field rule (the accountant; the admin and the principal while the flag is on). */
export async function needSalaries(c: Context<AppEnv>): Promise<void> {
  if (!canSeeField(await principalOf(c), 'salaries')) {
    throw new AppError('forbidden', 'Your role can’t see salary figures.', { details: { reason: 'salaries_hidden' } })
  }
}

const REVEAL_LIMIT = rateLimit({ name: 'payroll.bank.reveal', limit: 30, windowSeconds: 600, by: 'user' })

export function payrollSetupRoutes() {
  const r = new Hono<AppEnv>()

  r.get('/payroll/structures', permission('payroll.view', SCHOOL_ONLY), async (c) => {
    await needSalaries(c)
    const { clock } = c.var.deps
    return c.json(await readSchool(c, async (scope) => salarySetup(scope, await hrToday(scope, clock))))
  })

  r.put(
    '/payroll/templates/:key',
    permission('payroll.manage', SCHOOL_ONLY),
    idempotent(),
    validate('param', byTemplateKey),
    validate('json', templateChangeBody),
    async (c) => {
      await needSalaries(c)
      const { key } = c.req.valid('param')
      const input = c.req.valid('json')
      const { clock } = c.var.deps
      const ctx = auditContextOf(c)
      const actorOf = await hrActorFor(c)
      const body = await withSchoolFor(c, async (scope) => {
        const today = await hrToday(scope, clock)
        const result = await scheduleTemplateChange(scope, clock, key, input, await actorOf(scope), today)
        await audit(
          scope,
          ctx,
          'salary_template.change',
          { type: 'salary_structure', key: `${key}.${input.effectiveMonth}` },
          result.before ? { components: result.before } : null,
          { template: result.template, effectiveMonth: input.effectiveMonth, components: input.components },
        )
        const setup = await salarySetup(scope, today)
        await completeIdempotentIn(c, scope.tx, 200, setup)
        return setup
      })
      return c.json(body)
    },
  )

  r.put(
    '/payroll/structures/:staffId',
    permission('payroll.manage', SCHOOL_ONLY),
    idempotent(),
    validate('param', byStaffId),
    validate('json', assignStructureBody),
    async (c) => {
      await needSalaries(c)
      const { staffId } = c.req.valid('param')
      const input = c.req.valid('json')
      const { clock } = c.var.deps
      const ctx = auditContextOf(c)
      const actorOf = await hrActorFor(c)
      const body = await withSchoolFor(c, async (scope) => {
        const today = await hrToday(scope, clock)
        const result = await assignStructure(scope, clock, staffId, input, await actorOf(scope), today)
        await audit(
          scope,
          ctx,
          'salary_structure.assign',
          { type: 'salary_structure', id: staffId, key: input.effectiveMonth },
          result.before
            ? {
                effectiveMonth: result.before.effectiveMonth,
                basicRupees: result.before.basicPayPaise / 100,
                tdsRupees: result.before.tdsMonthlyPaise / 100,
              }
            : null,
          {
            staff: result.staffName,
            template: result.template,
            effectiveMonth: result.after.effectiveMonth,
            basicRupees: result.after.basicPayPaise / 100,
            tdsRupees: result.after.tdsMonthlyPaise / 100,
          },
        )
        const setup = await salarySetup(scope, today)
        const mine = setup.staff.find((s) => s.staff.id === staffId) ?? null
        const answer = { earliestEffectiveMonth: setup.earliestEffectiveMonth, structure: mine }
        await completeIdempotentIn(c, scope.tx, 200, answer)
        return answer
      })
      return c.json(body)
    },
  )

  // ── Bank accounts ─────────────────────────────────────────────────────────────────────────────────────────────

  r.get('/payroll/bank-accounts', permission('payroll.manage', SCHOOL_ONLY), async (c) => {
    await needSalaries(c)
    return c.json({ items: await readSchool(c, listBankAccounts) })
  })

  r.put(
    '/payroll/bank-accounts/:staffId',
    permission('payroll.manage', SCHOOL_ONLY),
    idempotent(),
    validate('param', byStaffId),
    validate('json', bankAccountBody),
    async (c) => {
      await needSalaries(c)
      const { staffId } = c.req.valid('param')
      const input = c.req.valid('json')
      const ctx = auditContextOf(c)
      const actorOf = await hrActorFor(c)
      const account = await withSchoolFor(c, async (scope) => {
        // With the payroll lock: an account can't change between a run being worked out and being locked.
        await lockPayroll(scope)
        const { before, after } = await saveBankAccount(
          scope,
          c.var.deps.auth.secrets,
          staffId,
          input,
          await actorOf(scope),
        )
        await audit(
          scope,
          ctx,
          'staff_bank.update',
          { type: 'payroll_bank_account', id: staffId },
          before ? bankForAudit(before) : null,
          // The number is never recorded; a change of number alone still shows (the last four digits, and this mark).
          { ...bankForAudit(after), numberSet: true, at: after.updatedOn },
        )
        // The stored answer carries no number either (the request's does not come back).
        await completeIdempotentIn(c, scope.tx, 200, after)
        return after
      })
      return c.json(account)
    },
  )

  r.post(
    '/payroll/bank-accounts/:staffId/reveal',
    permission('payroll.manage', SCHOOL_ONLY),
    REVEAL_LIMIT,
    validate('param', byStaffId),
    async (c) => {
      await needSalaries(c)
      const { staffId } = c.req.valid('param')
      const ctx = auditContextOf(c)
      const body = await withSchoolFor(c, async (scope) => {
        const found = await revealBankAccount(scope, c.var.deps.auth.secrets, staffId)
        // In the same transaction as the read: if the entry can't be written, the number isn't returned.
        await audit(scope, ctx, 'staff_bank.reveal', { type: 'payroll_bank_account', id: staffId }, null, {
          ...bankForAudit(found.account),
          shown: 'full number',
        })
        return { staffId, accountNumber: found.accountNumber }
      })
      c.header('cache-control', 'no-store')
      return c.json(body)
    },
  )

  // ── Loans ─────────────────────────────────────────────────────────────────────────────────────────────────────

  r.get('/payroll/loans', permission('payroll.view', SCHOOL_ONLY), async (c) => {
    await needSalaries(c)
    return c.json({ items: await readSchool(c, listLoans) })
  })

  r.post(
    '/payroll/loans',
    permission('payroll.manage', SCHOOL_ONLY),
    idempotent(),
    validate('json', loanBody),
    async (c) => {
      await needSalaries(c)
      const input = c.req.valid('json')
      const { clock } = c.var.deps
      const ctx = auditContextOf(c)
      const actorOf = await hrActorFor(c)
      const loan = await withSchoolFor(c, async (scope) => {
        const created = await createLoan(scope, clock, input, await actorOf(scope))
        await audit(
          scope,
          ctx,
          'staff_loan.create',
          { type: 'staff_loan_pay', id: created.id },
          null,
          loanView(created),
        )
        await completeIdempotentIn(c, scope.tx, 201, created)
        return created
      })
      return c.json(loan, 201)
    },
  )

  r.post(
    '/payroll/loans/:id/cancel',
    permission('payroll.manage', SCHOOL_ONLY),
    idempotent(),
    validate('param', byId),
    validate('json', cancelBody),
    async (c) => {
      await needSalaries(c)
      const { id } = c.req.valid('param')
      const { reason } = c.req.valid('json')
      const { clock } = c.var.deps
      const ctx = auditContextOf(c)
      const actorOf = await hrActorFor(c)
      const loan = await withSchoolFor(c, async (scope) => {
        const { before, after } = await cancelLoan(scope, clock, id, reason, await actorOf(scope))
        await audit(
          scope,
          ctx,
          'staff_loan.cancel',
          { type: 'staff_loan_pay', id },
          { status: before.status },
          {
            ...loanView(after),
            recoveredRupees: after.recoveredPaise / 100,
            reason,
          },
        )
        await completeIdempotentIn(c, scope.tx, 200, after)
        return after
      })
      return c.json(loan)
    },
  )

  // ── Adjustments ───────────────────────────────────────────────────────────────────────────────────────────────

  r.get(
    '/payroll/adjustments',
    permission('payroll.view', SCHOOL_ONLY),
    validate('query', adjustmentListQuery),
    async (c) => {
      await needSalaries(c)
      const { status } = c.req.valid('query')
      return c.json({ items: await readSchool(c, (scope) => listAdjustments(scope, status)) })
    },
  )

  r.post(
    '/payroll/adjustments',
    permission('payroll.manage', SCHOOL_ONLY),
    idempotent(),
    validate('json', adjustmentBody),
    async (c) => {
      await needSalaries(c)
      const input = c.req.valid('json')
      const { clock } = c.var.deps
      const ctx = auditContextOf(c)
      const actorOf = await hrActorFor(c)
      const adjustment = await withSchoolFor(c, async (scope) => {
        const created = await createAdjustment(scope, clock, input, await actorOf(scope))
        await audit(scope, ctx, 'payroll_adjustment.create', { type: 'payroll_adjustment', id: created.id }, null, {
          ...adjustmentView(created),
          reason: created.reason,
        })
        await completeIdempotentIn(c, scope.tx, 201, created)
        return created
      })
      return c.json(adjustment, 201)
    },
  )

  r.post(
    '/payroll/adjustments/:id/cancel',
    permission('payroll.manage', SCHOOL_ONLY),
    idempotent(),
    validate('param', byId),
    validate('json', cancelBody),
    async (c) => {
      await needSalaries(c)
      const { id } = c.req.valid('param')
      const { reason } = c.req.valid('json')
      const { clock } = c.var.deps
      const ctx = auditContextOf(c)
      const actorOf = await hrActorFor(c)
      const adjustment = await withSchoolFor(c, async (scope) => {
        const { before, after } = await cancelAdjustment(scope, clock, id, reason, await actorOf(scope))
        await audit(
          scope,
          ctx,
          'payroll_adjustment.cancel',
          { type: 'payroll_adjustment', id },
          { status: before.status },
          { ...adjustmentView(after), reason },
        )
        await completeIdempotentIn(c, scope.tx, 200, after)
        return after
      })
      return c.json(adjustment)
    },
  )

  return r
}
