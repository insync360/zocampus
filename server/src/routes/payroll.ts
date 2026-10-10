// Payroll runs and payslips (Prompt 29; PRD HR-4, HR-6). The contract is shared/payroll.ts.
//
//   GET    /payroll/runs                    payroll.view + salaries     every run, and the month that can be run next
//   GET    /payroll/preview?month=          payroll.view + salaries     the month worked out as it stands; writes nothing
//   POST   /payroll/runs                    payroll.manage + salaries   start a month's run (201), or the open run of
//                                                                        that month as it is (200); a locked month: 409
//   GET    /payroll/runs/:id                payroll.view + salaries     the run and its register
//   POST   /payroll/runs/:id/calculate      payroll.manage + salaries   work it out and replace its payslips (audited)
//   DELETE /payroll/runs/:id                payroll.manage + salaries   discard an open run (audited)
//   POST   /payroll/runs/:id/lock           payroll.lock + salaries     lock exactly what was calculated and shown, or
//                                                                        409 (stale, changed, blocked) (audited)
//   POST   /payroll/runs/:id/publish        payroll.lock + salaries     payslips to the staff; the month's claims paid
//                                                                        (audited; the staff's bells)
//   POST   /payroll/exports/bank-file       payroll.export + salaries   the bank transfer sheet of a locked run (CSV;
//                                                                        audited before the first byte)
//   GET    /payroll/payslips/me             payroll.payslips.own        the person's own PUBLISHED payslips
//   GET    /payroll/payslips?staffId=       payroll.view + salaries     a staff member's locked payslips (the office)
//   GET    /payroll/payslips/:id            payroll.payslips.own        one payslip: one's own once published, or (for
//                                                                        the office, with salaries) anyone's
//
// The office routes are whole-school only and need the salaries field rule. A payslip is its owner's to read only once
// published; anyone else's is 403 whether or not it exists. Bank account numbers appear in the bank file alone.
import { Hono } from 'hono'
import { can, canSeeField } from '@shared/permissions'
import { type ApiMyPayslips } from '@shared/payroll'
import { audit, auditContextOf } from '../audit/audit'
import { signedIn } from '../auth/middleware'
import { principalOf } from '../auth/principal'
import { withSchool } from '../db/school-scope'
import { hrStaffById, hrToday, toHrStaff } from '../hr/common'
import { noticeClaimOutcome, pushStaffNotices } from '../hr/notify'
import { completeIdempotentIn, idempotent } from '../http/idempotency'
import { authorize, permission, withSchoolFor } from '../http/permission'
import type { AppEnv } from '../http/types'
import { validate } from '../http/validate'
import { AppError } from '../lib/errors'
import { planBankFile, type Transaction } from '../payroll/export'
import { noticePayslipsReady, queuePayrollPush } from '../payroll/notify'
import { getPayslip, payslipsOf } from '../payroll/payslips'
import {
  calculateRun,
  createRun,
  discardRun,
  listRuns,
  lockRun,
  previewRun,
  publishRun,
  runDetail,
  runView,
} from '../payroll/runs'
import { hrActorFor } from './hr-leave'
import { needSalaries } from './payroll-setup'
import { byId, byRun, createRunBody, lockRunBody, monthQuery, staffQuery } from './payroll-schemas'
import { readSchool } from './students'

const SCHOOL_ONLY = { scope: 'school-only' } as const

export function payrollRoutes() {
  const r = new Hono<AppEnv>()

  r.get('/payroll/runs', permission('payroll.view', SCHOOL_ONLY), async (c) => {
    await needSalaries(c)
    const { clock } = c.var.deps
    return c.json(await readSchool(c, async (scope) => listRuns(scope, await hrToday(scope, clock))))
  })

  r.get('/payroll/preview', permission('payroll.view', SCHOOL_ONLY), validate('query', monthQuery), async (c) => {
    await needSalaries(c)
    const { month } = c.req.valid('query')
    const { clock } = c.var.deps
    return c.json(await readSchool(c, async (scope) => previewRun(scope, month, await hrToday(scope, clock))))
  })

  r.post(
    '/payroll/runs',
    permission('payroll.manage', SCHOOL_ONLY),
    idempotent(),
    validate('json', createRunBody),
    async (c) => {
      await needSalaries(c)
      const { month } = c.req.valid('json')
      const { clock } = c.var.deps
      const ctx = auditContextOf(c)
      const actorOf = await hrActorFor(c)
      const { run, created } = await withSchoolFor(c, async (scope) => {
        const today = await hrToday(scope, clock)
        const result = await createRun(scope, clock, month, await actorOf(scope), today)
        if (result.created) {
          await audit(scope, ctx, 'payroll_run.create', { type: 'payroll_run', id: result.run.id, key: month }, null, {
            month,
            status: 'draft',
          })
        }
        await completeIdempotentIn(c, scope.tx, result.created ? 201 : 200, result.run)
        return result
      })
      return c.json(run, created ? 201 : 200)
    },
  )

  r.get('/payroll/runs/:id', permission('payroll.view', SCHOOL_ONLY), validate('param', byId), async (c) => {
    await needSalaries(c)
    const { id } = c.req.valid('param')
    const detail = await readSchool(c, (scope) => runDetail(scope, id))
    if (!detail) throw new AppError('not_found', 'No such payroll run.')
    return c.json(detail)
  })

  r.post(
    '/payroll/runs/:id/calculate',
    permission('payroll.manage', SCHOOL_ONLY),
    idempotent(),
    validate('param', byId),
    async (c) => {
      await needSalaries(c)
      const { id } = c.req.valid('param')
      const { clock } = c.var.deps
      const ctx = auditContextOf(c)
      const actorOf = await hrActorFor(c)
      const detail = await withSchoolFor(c, async (scope) => {
        const today = await hrToday(scope, clock)
        const result = await calculateRun(scope, clock, id, await actorOf(scope), today)
        await audit(
          scope,
          ctx,
          'payroll_run.calculate',
          { type: 'payroll_run', id, key: result.detail.run.month },
          runView(result.before),
          { ...runView(result.detail.run), asOf: today },
        )
        await completeIdempotentIn(c, scope.tx, 200, result.detail)
        return result.detail
      })
      return c.json(detail)
    },
  )

  r.delete(
    '/payroll/runs/:id',
    permission('payroll.manage', SCHOOL_ONLY),
    idempotent(),
    validate('param', byId),
    async (c) => {
      await needSalaries(c)
      const { id } = c.req.valid('param')
      const ctx = auditContextOf(c)
      const body = await withSchoolFor(c, async (scope) => {
        const run = await discardRun(scope, id)
        await audit(scope, ctx, 'payroll_run.discard', { type: 'payroll_run', id, key: run.month }, runView(run), {
          month: run.month,
          status: 'discarded',
        })
        const answer = { discarded: true as const, month: run.month }
        await completeIdempotentIn(c, scope.tx, 200, answer)
        return answer
      })
      return c.json(body)
    },
  )

  r.post(
    '/payroll/runs/:id/lock',
    permission('payroll.lock', SCHOOL_ONLY),
    idempotent(),
    validate('param', byId),
    validate('json', lockRunBody),
    async (c) => {
      await needSalaries(c)
      const { id } = c.req.valid('param')
      const input = c.req.valid('json')
      const { clock } = c.var.deps
      const ctx = auditContextOf(c)
      const actorOf = await hrActorFor(c)
      const detail = await withSchoolFor(c, async (scope) => {
        const today = await hrToday(scope, clock)
        const result = await lockRun(scope, clock, id, input, await actorOf(scope), today)
        await audit(
          scope,
          ctx,
          'payroll_run.lock',
          { type: 'payroll_run', id, key: result.detail.run.month },
          // Who worked it out is on record beside who locked it (the two may be one person: the school decides).
          { ...runView(result.before), calculatedBy: result.before.calculatedByName },
          { ...runView(result.detail.run), lockedBy: result.detail.run.lockedByName },
        )
        await completeIdempotentIn(c, scope.tx, 200, result.detail)
        return result.detail
      })
      return c.json(detail)
    },
  )

  r.post(
    '/payroll/runs/:id/publish',
    permission('payroll.lock', SCHOOL_ONLY),
    idempotent(),
    validate('param', byId),
    async (c) => {
      await needSalaries(c)
      const { id } = c.req.valid('param')
      const { clock, jobs, db, messaging } = c.var.deps
      const ctx = auditContextOf(c)
      const actorOf = await hrActorFor(c)
      const { run, queued, ids } = await withSchoolFor(c, async (scope) => {
        const result = await publishRun(scope, clock, id, await actorOf(scope))
        await audit(
          scope,
          ctx,
          'payroll_run.payslips_published',
          { type: 'payroll_run', id, key: result.run.month },
          { status: result.before.status },
          { ...runView(result.run), payslips: result.staffIds.length, claimsPaid: result.claims.map((x) => x.number) },
        )
        const ids = await noticePayslipsReady(scope, clock, result.run, result.staffIds)
        for (const claim of result.claims) ids.push(...(await noticeClaimOutcome(scope, clock, claim, 'paid')))
        const queued = await queuePayrollPush(scope, jobs.enqueue, ids)
        await completeIdempotentIn(c, scope.tx, 200, result.run)
        return { run: result.run, queued, ids }
      })
      if (queued === 'inline') {
        await pushStaffNotices({ db, clock, gateway: messaging.gateway, log: c.var.log }, signedIn(c).schoolId, ids)
      }
      return c.json(run)
    },
  )

  // ── The bank transfer sheet ───────────────────────────────────────────────────────────────────────────────────

  r.post(
    '/payroll/exports/bank-file',
    permission('payroll.export', SCHOOL_ONLY),
    validate('json', byRun),
    async (c) => {
      await needSalaries(c)
      const { runId } = c.req.valid('json')
      const { db, auth } = c.var.deps
      const schoolId = signedIn(c).schoolId
      const run: Transaction = (fn) => withSchool(db, schoolId, fn)
      const plan = await planBankFile(run, auth.secrets, runId)
      // Audited before a byte leaves: who took which month's account numbers out of School OS, and how many.
      await withSchoolFor(c, (scope) =>
        audit(
          scope,
          auditContextOf(c),
          'payroll.bank_file.export',
          { type: 'payroll_export', id: runId, key: plan.month },
          null,
          {
            month: plan.month,
            file: plan.fileName,
            transfers: plan.rows,
            totalRupees: plan.totalPaise / 100,
            withoutDetails: plan.withoutBank,
            contains: 'full account numbers',
          },
        ),
      )
      const encoder = new TextEncoder()
      const log = c.var.log
      const body = new ReadableStream<Uint8Array>({
        async pull(controller) {
          try {
            const next = await plan.body.next()
            if (next.done) controller.close()
            else controller.enqueue(encoder.encode(next.value))
          } catch (error) {
            // The file is already on its way: it can only be cut short (the download fails), never finished wrong.
            log.error({ err: error, report: 'bank_file' }, 'bank transfer sheet failed part-way')
            controller.error(error)
          }
        },
        async cancel() {
          await plan.body.return(undefined)
        },
      })
      return c.body(body, 200, {
        'content-type': plan.contentType,
        'content-disposition': `attachment; filename="${plan.fileName}"`,
        'cache-control': 'no-store',
        'x-export-rows': String(plan.rows),
        'x-export-total-paise': String(plan.totalPaise),
        'x-export-without-bank': String(plan.withoutBank),
      })
    },
  )

  // ── Payslips ──────────────────────────────────────────────────────────────────────────────────────────────────

  r.get('/payroll/payslips/me', permission('payroll.payslips.own'), async (c) => {
    const principal = await principalOf(c)
    if (!principal.staffId) throw new AppError('forbidden', 'Only staff with a staff record here have payslips.')
    await authorize(c, 'payroll.payslips.own', { staffId: principal.staffId })
    const staffId = principal.staffId
    const body = await readSchool(c, async (scope): Promise<ApiMyPayslips> => {
      const staff = await hrStaffById(scope, staffId)
      if (!staff) throw new AppError('not_found', 'No such staff member.')
      return { staff: toHrStaff(staff), items: await payslipsOf(scope, staffId, true) }
    })
    return c.json(body)
  })

  r.get('/payroll/payslips', permission('payroll.view', SCHOOL_ONLY), validate('query', staffQuery), async (c) => {
    await needSalaries(c)
    const { staffId } = c.req.valid('query')
    return c.json({ items: await readSchool(c, (scope) => payslipsOf(scope, staffId, false)) })
  })

  r.get('/payroll/payslips/:id', permission('payroll.payslips.own'), validate('param', byId), async (c) => {
    const { id } = c.req.valid('param')
    const principal = await principalOf(c)
    const slip = await readSchool(c, async (scope) => {
      const found = await getPayslip(scope, id)
      const own = Boolean(found && principal.staffId && principal.staffId === found.staff.id)
      // The office (a role that reads payroll, with the salaries rule) reads anyone's locked payslip; anyone else
      // only their own, once published. 403 otherwise, whether or not the payslip exists.
      const office =
        can(principal, 'payroll.view') && principal.scope === 'school' && canSeeField(principal, 'salaries')
      if (office) await authorize(c, 'payroll.payslips.own', { staffId: found?.staff.id ?? null })
      else if (own && found!.runStatus === 'published')
        await authorize(c, 'payroll.payslips.own', { staffId: found!.staff.id })
      else throw new AppError('forbidden', "You don't have permission to do that.")
      if (!found || found.runStatus === 'draft') throw new AppError('not_found', 'No such payslip.')
      return found
    })
    return c.json(slip)
  })

  return r
}
