// Statutory deductions and exports (Prompt 30; PRD HR-5). The contract is shared/statutory.ts.
//
//   GET  /payroll/statutory?month=                     payroll.view + salaries     a month's EPF, ESI, PT and TDS as its
//                                                                                   run recorded them; exceptions; what
//                                                                                   blocks each file
//   GET  /payroll/statutory/rules                      payroll.view + salaries     the dated rules: in force, and every version
//   PUT  /payroll/statutory/rules/:kind                payroll.manage + salaries   the school's own rule from a month (audited)
//   GET  /payroll/statutory/settings                   payroll.view + salaries     the school's TAN and PT registration
//   PUT  /payroll/statutory/settings                   payroll.manage + salaries   (audited)
//   GET  /payroll/statutory/identifiers                payroll.manage + salaries   who has a PAN, UAN, ESI IP number: masked
//   PUT  /payroll/statutory/identifiers/:staffId       payroll.manage + salaries   set or remove (audited; values sealed)
//   POST /payroll/statutory/identifiers/:staffId/reveal payroll.manage + salaries  one value in full (audited BEFORE it is
//                                                                                   returned; rate-limited)
//   GET  /payroll/statutory/tds?month=                 payroll.view + salaries     TDS per person for a month
//   PUT  /payroll/statutory/tds/:staffId               payroll.manage + salaries   enter a month's TDS; never one's own (audited)
//   GET  /payroll/statutory/form16?fy=                 payroll.view + salaries     Form 16's list for a financial year
//   POST /payroll/exports/statutory                    payroll.export + salaries   a file of a LOCKED run (audited before
//                                                                                   the first byte)
//
// Every route is whole-school only (a teacher, the counsellor, the front office and a parent get 403) and needs the
// salaries field rule. No route returns a PAN, UAN or insured-person number except the one audited reveal; the files
// carry them, and each file is audited with what it contains. Nothing here calls any outside service.
import { Hono } from 'hono'
import { IDENTIFIER_LABEL } from '@shared/statutory'
import type { StatutoryKind, StatutoryRuleByKind } from '@shared/statutory-rules'
import { audit, auditContextOf } from '../audit/audit'
import { signedIn } from '../auth/middleware'
import { withSchool } from '../db/school-scope'
import { hrToday } from '../hr/common'
import { completeIdempotentIn, idempotent } from '../http/idempotency'
import { permission, withSchoolFor } from '../http/permission'
import { rateLimit } from '../http/rate-limit'
import type { AppEnv } from '../http/types'
import { validate } from '../http/validate'
import type { Transaction } from '../payroll/export'
import { identifiersForAudit, listIdentifiers, revealIdentifier, saveIdentifiers } from '../payroll/identifiers'
import { form16List, statutoryMonth } from '../payroll/statutory'
import { planStatutoryFile } from '../payroll/statutory-export'
import {
  saveRule,
  saveStatutorySettings,
  settingsForAudit,
  statutoryRules,
  statutorySettings,
} from '../payroll/statutory-rules'
import { checkEffectiveMonth, lastLockedMonth, lockPayroll } from '../payroll/structures'
import { saveTdsEntry, tdsMonth } from '../payroll/tds'
import { hrActorFor } from './hr-leave'
import { byStaffId, monthQuery } from './payroll-schemas'
import { needSalaries } from './payroll-setup'
import {
  byKind,
  exportBody,
  fyQuery,
  identifiersBody,
  revealBody,
  ruleBodyFor,
  settingsBody,
  tdsEntryBody,
} from './payroll-statutory-schemas'
import { readSchool } from './students'

const SCHOOL_ONLY = { scope: 'school-only' } as const
const REVEAL_LIMIT = rateLimit({ name: 'payroll.statutory.reveal', limit: 30, windowSeconds: 600, by: 'user' })

export function payrollStatutoryRoutes() {
  const r = new Hono<AppEnv>()

  r.get('/payroll/statutory', permission('payroll.view', SCHOOL_ONLY), validate('query', monthQuery), async (c) => {
    await needSalaries(c)
    const { month } = c.req.valid('query')
    return c.json(await readSchool(c, (scope) => statutoryMonth(scope, month)))
  })

  // ── Rules ─────────────────────────────────────────────────────────────────────────────────────────────────────

  r.get('/payroll/statutory/rules', permission('payroll.view', SCHOOL_ONLY), async (c) => {
    await needSalaries(c)
    const { clock } = c.var.deps
    return c.json(
      await readSchool(c, async (scope) =>
        statutoryRules(scope, await hrToday(scope, clock), await lastLockedMonth(scope)),
      ),
    )
  })

  r.put(
    '/payroll/statutory/rules/:kind',
    permission('payroll.manage', SCHOOL_ONLY),
    idempotent(),
    validate('param', byKind),
    async (c) => {
      await needSalaries(c)
      const { kind } = c.req.valid('param')
      // The body's shape depends on the kind: validated here, by the kind's own schema.
      const input = ruleBodyFor(kind, await c.req.json().catch(() => null))
      const { clock } = c.var.deps
      const ctx = auditContextOf(c)
      const actorOf = await hrActorFor(c)
      const body = await withSchoolFor(c, async (scope) => {
        await lockPayroll(scope)
        const today = await hrToday(scope, clock)
        // Never a month whose payroll is locked: what it was worked out with stays.
        await checkEffectiveMonth(scope, input.effectiveMonth, today)
        const result = await saveRule<StatutoryKind>(
          scope,
          clock,
          kind,
          input as { effectiveMonth: string; rule: StatutoryRuleByKind[StatutoryKind]; note?: string | null },
          await actorOf(scope),
        )
        await audit(
          scope,
          ctx,
          'statutory_rule.change',
          { type: 'statutory_rule', key: `${kind}.${input.effectiveMonth}` },
          result.before ? { rule: result.before } : null,
          { kind, effectiveMonth: input.effectiveMonth, rule: result.after, why: input.note ?? null },
        )
        const rules = await statutoryRules(scope, today, await lastLockedMonth(scope))
        await completeIdempotentIn(c, scope.tx, 200, rules)
        return rules
      })
      return c.json(body)
    },
  )

  // ── The school's registrations ────────────────────────────────────────────────────────────────────────────────

  r.get('/payroll/statutory/settings', permission('payroll.view', SCHOOL_ONLY), async (c) => {
    await needSalaries(c)
    return c.json(await readSchool(c, statutorySettings))
  })

  r.put(
    '/payroll/statutory/settings',
    permission('payroll.manage', SCHOOL_ONLY),
    idempotent(),
    validate('json', settingsBody),
    async (c) => {
      await needSalaries(c)
      const input = c.req.valid('json')
      const ctx = auditContextOf(c)
      const actorOf = await hrActorFor(c)
      const body = await withSchoolFor(c, async (scope) => {
        const { before, after } = await saveStatutorySettings(scope, input, await actorOf(scope))
        await audit(
          scope,
          ctx,
          'statutory_settings.update',
          { type: 'statutory_settings' },
          settingsForAudit(before),
          settingsForAudit(after),
        )
        await completeIdempotentIn(c, scope.tx, 200, after)
        return after
      })
      return c.json(body)
    },
  )

  // ── Identifiers ───────────────────────────────────────────────────────────────────────────────────────────────

  r.get('/payroll/statutory/identifiers', permission('payroll.manage', SCHOOL_ONLY), async (c) => {
    await needSalaries(c)
    return c.json({ items: await readSchool(c, listIdentifiers) })
  })

  r.put(
    '/payroll/statutory/identifiers/:staffId',
    permission('payroll.manage', SCHOOL_ONLY),
    idempotent(),
    validate('param', byStaffId),
    validate('json', identifiersBody),
    async (c) => {
      await needSalaries(c)
      const { staffId } = c.req.valid('param')
      const input = c.req.valid('json')
      const ctx = auditContextOf(c)
      const actorOf = await hrActorFor(c)
      const body = await withSchoolFor(c, async (scope) => {
        const { before, after, changed } = await saveIdentifiers(
          scope,
          c.var.deps.auth.secrets,
          staffId,
          input,
          await actorOf(scope),
        )
        await audit(
          scope,
          ctx,
          'staff_statutory_ids.update',
          // A payroll entity: GET /audit shows its before and after only to a role with the salaries rule.
          { type: 'payroll_staff_ids', id: staffId },
          identifiersForAudit(before),
          // The values are never recorded; a value replaced by one with the same ending still shows (this mark).
          { ...identifiersForAudit(after), set: changed.map((f) => IDENTIFIER_LABEL[f]), at: after.updatedOn },
        )
        // The stored answer carries no value either (the request's does not come back).
        await completeIdempotentIn(c, scope.tx, 200, after)
        return after
      })
      return c.json(body)
    },
  )

  r.post(
    '/payroll/statutory/identifiers/:staffId/reveal',
    permission('payroll.manage', SCHOOL_ONLY),
    REVEAL_LIMIT,
    validate('param', byStaffId),
    validate('json', revealBody),
    async (c) => {
      await needSalaries(c)
      const { staffId } = c.req.valid('param')
      const { field } = c.req.valid('json')
      const ctx = auditContextOf(c)
      const body = await withSchoolFor(c, async (scope) => {
        const found = await revealIdentifier(scope, c.var.deps.auth.secrets, staffId, field)
        // In the same transaction as the read: if the entry can't be written, the value isn't returned.
        await audit(scope, ctx, 'staff_statutory_ids.reveal', { type: 'payroll_staff_ids', id: staffId }, null, {
          staff: found.ids.staff.name,
          shown: `full ${IDENTIFIER_LABEL[field]}`,
        })
        return { staffId, field, value: found.value }
      })
      c.header('cache-control', 'no-store')
      return c.json(body)
    },
  )

  // ── TDS by hand ───────────────────────────────────────────────────────────────────────────────────────────────

  r.get('/payroll/statutory/tds', permission('payroll.view', SCHOOL_ONLY), validate('query', monthQuery), async (c) => {
    await needSalaries(c)
    const { month } = c.req.valid('query')
    return c.json(await readSchool(c, (scope) => tdsMonth(scope, month)))
  })

  r.put(
    '/payroll/statutory/tds/:staffId',
    permission('payroll.manage', SCHOOL_ONLY),
    idempotent(),
    validate('param', byStaffId),
    validate('json', tdsEntryBody),
    async (c) => {
      await needSalaries(c)
      const { staffId } = c.req.valid('param')
      const input = c.req.valid('json')
      const { clock } = c.var.deps
      const ctx = auditContextOf(c)
      const actorOf = await hrActorFor(c)
      const body = await withSchoolFor(c, async (scope) => {
        // With the payroll lock: an entry can't change between a run being worked out and being locked.
        await lockPayroll(scope)
        const today = await hrToday(scope, clock)
        const result = await saveTdsEntry(scope, clock, staffId, input, await actorOf(scope), today)
        await audit(
          scope,
          ctx,
          'staff_tds.enter',
          { type: 'payroll_tds_entry', id: staffId, key: input.month },
          result.beforePaise === null ? null : { tdsRupees: result.beforePaise / 100 },
          {
            staff: result.staffName,
            month: input.month,
            tdsRupees: result.afterPaise === null ? null : result.afterPaise / 100,
            entry: result.afterPaise === null ? 'removed' : 'entered',
          },
        )
        const answer = await tdsMonth(scope, input.month)
        await completeIdempotentIn(c, scope.tx, 200, answer)
        return answer
      })
      return c.json(body)
    },
  )

  // ── Form 16 ───────────────────────────────────────────────────────────────────────────────────────────────────

  r.get('/payroll/statutory/form16', permission('payroll.view', SCHOOL_ONLY), validate('query', fyQuery), async (c) => {
    await needSalaries(c)
    const { fy } = c.req.valid('query')
    const { clock } = c.var.deps
    return c.json(await readSchool(c, async (scope) => form16List(scope, fy, await hrToday(scope, clock))))
  })

  // ── The files ─────────────────────────────────────────────────────────────────────────────────────────────────

  r.post(
    '/payroll/exports/statutory',
    permission('payroll.export', SCHOOL_ONLY),
    validate('json', exportBody),
    async (c) => {
      await needSalaries(c)
      const input = c.req.valid('json')
      const { db, auth } = c.var.deps
      const schoolId = signedIn(c).schoolId
      const run: Transaction = (fn) => withSchool(db, schoolId, fn)
      const plan = await planStatutoryFile(run, auth.secrets, input)
      // Audited before a byte leaves: who took which file out of School OS, for which period, and what it carries.
      await withSchoolFor(c, (scope) =>
        audit(
          scope,
          auditContextOf(c),
          'payroll.statutory.export',
          { type: 'payroll_export', id: input.runId ?? input.staffId ?? null, key: `${plan.kind}.${plan.period}` },
          null,
          {
            file: plan.fileName,
            // One person's file: whose identifiers left.
            ...(input.staffId ? { staffId: input.staffId } : {}),
            kind: plan.kind,
            period: plan.period,
            rows: plan.rows,
            exceptions: plan.exceptions,
            totalRupees: plan.totalPaise / 100,
            contains: plan.contains,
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
            log.error({ err: error, report: `statutory_${plan.kind}` }, 'statutory file failed part-way')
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
        'x-export-exceptions': String(plan.exceptions),
        'x-export-total-paise': String(plan.totalPaise),
      })
    },
  )

  return r
}
