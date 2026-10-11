// Academic years and the year rollover (Prompt 34; PRD CORE-6). The contract is shared/rollover.ts.
//
//   GET  /academic-years                 anyone signed in at the school   the years one can look at, and the current one
//   GET  /rollover                       rollover.view     where the school stands, and its last rollover
//   POST /rollover/prepare               rollover.manage   make the next year ready (adds only what is missing; audited)
//   POST /rollover/fee-structures/copy   rollover.manage   copy this year's fee structures for the classes of the new
//                                                          year that have none (audited)
//   GET  /rollover/plan                  rollover.view     THE DRY RUN: every student's next class, what is carried
//                                                          forward, the checks. Writes nothing
//   PUT  /rollover/decisions             rollover.manage   detained, leaving, or another section (audited)
//   POST /rollover/commit                rollover.commit   apply the plan that was reviewed: all or nothing (audited)
//
// Whole-school roles only. The commit runs as its actor (withSchool's app.actor_*): Postgres checks again that an
// admin of the school is committing (migration 0033). Its idempotency claim is given ten minutes before a retry may
// take it over; the rollover's own lock and "already rolled over?" check are what make a second run do nothing.
import { Hono } from 'hono'
import { canSeeField, type FieldKey } from '@shared/permissions'
import { rupeesOfPaise } from '@shared/fee-ledger'
import type { ApiRolloverSummary } from '@shared/rollover'
import { audit, auditContextOf } from '../audit/audit'
import { principalOf } from '../auth/principal'
import { signedIn } from '../auth/middleware'
import { findUserById } from '../auth/users'
import { completeIdempotentIn, idempotent } from '../http/idempotency'
import { hideFields, permission, withSchoolFor } from '../http/permission'
import { canSetUpYears } from '../http/view-year'
import type { AppEnv } from '../http/types'
import { validate } from '../http/validate'
import { AppError } from '../lib/errors'
import { listYears } from '../rollover/common'
import { commitRollover } from '../rollover/commit'
import { copyFeeStructures, prepareNextYear } from '../rollover/prepare'
import { rolloverPlan, rolloverStatus, saveDecisions } from '../rollover/status'
import { commitBody, decisionsBody, prepareBody } from './lifecycle-schemas'
import { lifecycleActorFor, readSchool } from './students'

const SCHOOL_ONLY = { scope: 'school-only' } as const

/** What is owed or held is a fee figure: only for roles the fee_dues rule lets see dues. */
const ROLLOVER_FIELDS: Record<string, FieldKey> = {
  duesPaise: 'fee_dues',
  creditPaise: 'fee_dues',
  carryPaise: 'fee_dues',
}

/** A rollover's figures for the audit log (rupees as the office reads them, never a long run of digits). */
const summaryForAudit = (s: ApiRolloverSummary) => ({
  students: s.students,
  promoted: s.promoted,
  detained: s.detained,
  graduated: s.graduated,
  left: s.left,
  placed: s.placed,
  accountsOpened: s.feeAccounts,
  balancesCarried: s.carriedAccounts,
  carriedOwed: rupeesOfPaise(s.duesPaise ?? 0),
  carriedCredit: rupeesOfPaise(s.creditPaise ?? 0),
  riders: s.riders,
  leaveEntries: s.leaveEntries,
})

export function rolloverRoutes() {
  const r = new Hono<AppEnv>()

  r.get('/academic-years', permission('signed_in'), async (c) => {
    const otherYears = canSetUpYears(signedIn(c).activeRole)
    return c.json(await withSchoolFor(c, (scope) => listYears(scope, { otherYears })))
  })

  r.get('/rollover', permission('rollover.view', SCHOOL_ONLY), async (c) => {
    const { clock } = c.var.deps
    const principal = await principalOf(c)
    return c.json(hideFields(principal, await readSchool(c, (scope) => rolloverStatus(scope, clock)), ROLLOVER_FIELDS))
  })

  r.post(
    '/rollover/prepare',
    permission('rollover.manage', SCHOOL_ONLY),
    idempotent(),
    validate('json', prepareBody),
    async (c) => {
      const input = c.req.valid('json')
      const { clock } = c.var.deps
      const actorOf = await lifecycleActorFor(c)
      const userId = signedIn(c).userId
      const principal = await principalOf(c)
      const body = await withSchoolFor(c, async (scope) => {
        const actor = await actorOf(scope)
        const result = await prepareNextYear(
          scope,
          clock,
          { copyTimetable: input.copyTimetable ?? true },
          { userId, name: actor.name },
        )
        const { fromYear, toYear, ...added } = result
        const anything = Object.values(added).some((v) => v === true || (typeof v === 'number' && v > 0))
        if (anything) {
          await audit(scope, auditContextOf(c), 'rollover.prepare', { type: 'rollover', key: toYear }, null, {
            fromYear,
            toYear,
            ...added,
          })
        }
        const status = hideFields(principal, await rolloverStatus(scope, clock), ROLLOVER_FIELDS)
        const response = { ...result, status }
        await completeIdempotentIn(c, scope.tx, 200, response)
        return response
      })
      return c.json(body)
    },
  )

  r.post('/rollover/fee-structures/copy', permission('rollover.manage', SCHOOL_ONLY), idempotent(), async (c) => {
    const actorOf = await lifecycleActorFor(c)
    const body = await withSchoolFor(c, async (scope) => {
      const actor = await actorOf(scope)
      const copied = await copyFeeStructures(scope, { userId: actor.userId, name: actor.name })
      if (copied.length) {
        await audit(scope, auditContextOf(c), 'rollover.fee_structures_copied', { type: 'rollover' }, null, {
          classes: copied,
        })
      }
      const response = { copied }
      await completeIdempotentIn(c, scope.tx, 200, response)
      return response
    })
    return c.json(body)
  })

  r.get('/rollover/plan', permission('rollover.view', SCHOOL_ONLY), async (c) => {
    const { clock } = c.var.deps
    const principal = await principalOf(c)
    const plan = await readSchool(c, (scope) => rolloverPlan(scope, clock))
    return c.json(hideFields(principal, plan, ROLLOVER_FIELDS))
  })

  r.put(
    '/rollover/decisions',
    permission('rollover.manage', SCHOOL_ONLY),
    idempotent(),
    validate('json', decisionsBody),
    async (c) => {
      const { decisions } = c.req.valid('json')
      const { clock } = c.var.deps
      const actorOf = await lifecycleActorFor(c)
      const userId = signedIn(c).userId
      const body = await withSchoolFor(c, async (scope) => {
        const actor = await actorOf(scope)
        const saved = await saveDecisions(scope, clock, decisions, { userId, name: actor.name })
        if (saved.changed) {
          const count = (action: string) => decisions.filter((d) => d.action === action).length
          await audit(
            scope,
            auditContextOf(c),
            'rollover.decisions_changed',
            { type: 'rollover', id: saved.runId },
            null,
            {
              students: saved.changed,
              detain: count('detain'),
              leave: count('leave'),
              promote: count('promote'),
              // Who, and what was decided for each (the first hundred; the rest are in rollover_decisions).
              decisions: decisions
                .slice(0, 100)
                .map((d) => ({ studentId: d.studentId, action: d.action, toSectionId: d.toSectionId ?? null })),
            },
          )
        }
        const response = { changed: saved.changed }
        await completeIdempotentIn(c, scope.tx, 200, response)
        return response
      })
      return c.json(body)
    },
  )

  r.post(
    '/rollover/commit',
    permission('rollover.commit', SCHOOL_ONLY),
    idempotent({ inProgressTimeoutMs: 10 * 60_000 }),
    validate('json', commitBody),
    async (c) => {
      const input = c.req.valid('json')
      const { clock } = c.var.deps
      const session = signedIn(c)
      const principal = await principalOf(c)
      // The commit moves every student and every balance: whoever commits must be able to see what is carried.
      if (!canSeeField(principal, 'fee_dues')) {
        throw new AppError('forbidden', 'Committing the rollover needs permission to see fee dues.')
      }
      const accountName = (await findUserById(c.var.deps.db, session.userId))?.name ?? null
      const actorOf = await lifecycleActorFor(c)
      const body = await withSchoolFor(
        c,
        async (scope) => {
          const actor = await actorOf(scope)
          const {
            fromYearId,
            toYearId: _to,
            runId,
            ...result
          } = await commitRollover(scope, clock, input, {
            userId: session.userId,
            name: actor.name || accountName || 'School office',
          })
          if (result.committed) {
            await audit(
              scope,
              auditContextOf(c),
              'rollover.commit',
              { type: 'academic_year', id: fromYearId },
              { currentYear: result.fromYear },
              {
                currentYear: result.toYear,
                archived: result.fromYear,
                rolloverId: runId,
                ...summaryForAudit(result.summary),
              },
            )
          }
          await completeIdempotentIn(c, scope.tx, 200, result)
          return result
        },
        { userId: session.userId, role: session.activeRole },
      )
      return c.json(body)
    },
  )

  return r
}
