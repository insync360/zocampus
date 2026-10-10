// Syllabus plans and chapters (Prompt 24; PRD COM-8). Contract: shared/learning.ts.
//
//   GET   /syllabus/plans                                  academics.view               the plans in the caller's
//                                                          scope with their figures for the school's day, largest gap
//                                                          first (whole school: every plan; a teacher: hers and the
//                                                          class-subjects she teaches; a parent: none)
//   GET   /syllabus/plans/:id                              academics.view               one plan
//   POST  /syllabus/plans                                  academics.syllabus.plan      201 Create plan (audited)
//   PATCH /syllabus/plans/:id/chapters/:chapterId          academics.syllabus.plan      the office's inline edit of a
//                                                          chapter; the teacher's last update stays (audited)
//   POST  /syllabus/plans/:id/recalculate                  academics.syllabus.plan      spread the unfinished chapters
//                                                          from today to the last target date (audited)
//   POST  /syllabus/plans/:id/chapters/:chapterId/progress academics.syllabus.progress  the teacher's progress update
//                                                          with an optional note; moves her last update (audited)
//   POST  /syllabus/plans/:id/nudge                        academics.syllabus.nudge     a bell item and a push to the
//                                                          plan's teacher, once a day per plan (audited)
//
// Every figure is worked out on the server for the school's day (the IST date; the demo school's fixed day), with
// shared/learning.ts, so the teacher's ring, the principal's gap and the dashboard's behind and stale counts agree.
import type { Context } from 'hono'
import { Hono } from 'hono'
import type { PermissionRecord } from '@shared/permissions'
import type { SyllabusPlanList, SyllabusPlanResult } from '@shared/learning'
import { audit, auditContextOf } from '../audit/audit'
import { signedIn } from '../auth/middleware'
import { principalOf } from '../auth/principal'
import type { SchoolScope } from '../db/school-scope'
import { completeIdempotentIn, idempotent } from '../http/idempotency'
import { authorize, authorizeList, permission, withSchoolFor } from '../http/permission'
import type { AppEnv } from '../http/types'
import { validate } from '../http/validate'
import { JobQueueNotRunningError } from '../jobs/enqueue'
import { AppError } from '../lib/errors'
import { learningRefs, schoolDay, taughtClassSubjects, teachesClassSubject, type SchoolDay } from '../learning/common'
import { pushNudges, writeNudge } from '../learning/notify'
import {
  createPlan,
  editChapter,
  getPlan,
  getPlanRow,
  listPlans,
  planTargets,
  recalculatePlan,
  updateProgress,
  type PlanFilter,
} from '../learning/syllabus'
import { byChapter, byId, chapterEditBody, createPlanBody, progressBody } from './learning-schemas'

const SCHOOL_ONLY = { scope: 'school-only' } as const

/** One plan with its day and refs (404 when it doesn't exist). */
async function planResult(scope: SchoolScope, id: string, day: SchoolDay): Promise<SyllabusPlanResult> {
  const plan = await getPlan(scope, id, day.today)
  if (!plan) throw new AppError('not_found', 'No such syllabus plan.')
  const refs = await learningRefs(scope, {
    sectionIds: [plan.sectionId],
    subjectIds: [plan.subjectId],
    teacherIds: [plan.teacherId],
  })
  return { today: day.today, weekStart: day.weekStart, plan, refs }
}

/** "10-A Maths", for the audit and the nudge. */
function labelOf(result: SyllabusPlanResult): string {
  const section = result.refs.sections[0]?.label ?? ''
  const subject = result.refs.subjects[0]
  return `${section} ${subject?.shortName ?? subject?.name ?? ''}`.trim()
}

/**
 * What a plan is for the scope check: its section, for whole-school roles; the teacher's own record when the plan is
 * hers or she teaches its class-subject. Otherwise, for reading, its section (so its class teacher may read it); for a
 * write, nothing a scoped role can pass (a class teacher who doesn't teach the subject can't update it).
 */
async function planRecord(
  c: Context<AppEnv>,
  scope: SchoolScope,
  plan: { section_id: string; subject_id: string; teacher_id: string },
  use: 'read' | 'write',
): Promise<PermissionRecord> {
  const principal = await principalOf(c)
  if (principal.scope === 'school') return { sectionId: plan.section_id }
  // Writes follow the timetable (who teaches it now); reading also allows the plan's named teacher.
  if (
    principal.staffId &&
    ((use === 'read' && plan.teacher_id === principal.staffId) ||
      (await teachesClassSubject(scope, principal.staffId, plan.section_id, plan.subject_id)))
  ) {
    return { staffId: principal.staffId }
  }
  return { sectionId: use === 'read' ? plan.section_id : null }
}

export function syllabusRoutes() {
  const r = new Hono<AppEnv>()

  r.get('/syllabus/plans', permission('academics.view'), async (c) => {
    const listScope = await authorizeList(c, 'academics.view')
    const principal = await principalOf(c)
    const body = await withSchoolFor(c, async (scope): Promise<SyllabusPlanList> => {
      const day = await schoolDay(scope, c.var.deps.clock)
      let filter: PlanFilter | null = null
      if ('all' in listScope) filter = { all: true }
      else if ('sectionIds' in listScope && principal.staffId) {
        filter = { teacherId: principal.staffId, classSubjects: await taughtClassSubjects(scope, principal.staffId) }
      }
      const plans = filter ? await listPlans(scope, filter, day.today) : []
      const refs = await learningRefs(scope, {
        sectionIds: plans.map((p) => p.sectionId),
        subjectIds: plans.map((p) => p.subjectId),
        teacherIds: plans.map((p) => p.teacherId),
      })
      return { today: day.today, weekStart: day.weekStart, plans, refs }
    })
    return c.json(body)
  })

  r.get('/syllabus/plans/:id', permission('academics.view'), validate('param', byId), async (c) => {
    const { id } = c.req.valid('param')
    const body = await withSchoolFor(c, async (scope) => {
      const row = await getPlanRow(scope, id)
      if (!row) {
        await authorize(c, 'academics.view', { sectionId: null })
        throw new AppError('not_found', 'No such syllabus plan.')
      }
      await authorize(c, 'academics.view', await planRecord(c, scope, row, 'read'))
      return planResult(scope, id, await schoolDay(scope, c.var.deps.clock))
    })
    return c.json(body)
  })

  r.post(
    '/syllabus/plans',
    permission('academics.syllabus.plan', SCHOOL_ONLY),
    idempotent(),
    validate('json', createPlanBody),
    async (c) => {
      const input = c.req.valid('json')
      const ctx = auditContextOf(c)
      const body = await withSchoolFor(c, async (scope) => {
        const targets = await planTargets(scope, input)
        if (!targets.section) throw new AppError('bad_request', 'Pick a section of this year.')
        if (!targets.subject) throw new AppError('bad_request', 'Pick a subject the school teaches.')
        if (!targets.teacher) throw new AppError('bad_request', 'Pick a teacher on the staff.')
        const day = await schoolDay(scope, c.var.deps.clock)
        const id = await createPlan(scope, input, day.today, ctx.actorId, c.var.deps.clock.now())
        const result = await planResult(scope, id, day)
        await audit(scope, ctx, 'syllabus_plan.create', { type: 'syllabus_plan', id }, null, {
          class: labelOf(result),
          teacherId: input.teacherId,
          chapters: input.chapters.length,
        })
        await completeIdempotentIn(c, scope.tx, 201, result)
        return result
      })
      return c.json(body, 201)
    },
  )

  r.patch(
    '/syllabus/plans/:id/chapters/:chapterId',
    permission('academics.syllabus.plan', SCHOOL_ONLY),
    idempotent(),
    validate('param', byChapter),
    validate('json', chapterEditBody),
    async (c) => {
      const { id, chapterId } = c.req.valid('param')
      const edit = c.req.valid('json')
      const ctx = auditContextOf(c)
      const body = await withSchoolFor(c, async (scope) => {
        if (!(await getPlanRow(scope, id, true))) throw new AppError('not_found', 'No such syllabus plan.')
        const day = await schoolDay(scope, c.var.deps.clock)
        const change = await editChapter(scope, id, chapterId, edit, day.today)
        const result = await planResult(scope, id, day)
        await audit(
          scope,
          ctx,
          'syllabus_chapter.edit',
          { type: 'syllabus_chapter', id: chapterId },
          { ...change.before },
          { ...change.after, class: labelOf(result) },
        )
        await completeIdempotentIn(c, scope.tx, 200, result)
        return result
      })
      return c.json(body)
    },
  )

  r.post(
    '/syllabus/plans/:id/recalculate',
    permission('academics.syllabus.plan', SCHOOL_ONLY),
    idempotent(),
    validate('param', byId),
    async (c) => {
      const { id } = c.req.valid('param')
      const ctx = auditContextOf(c)
      const body = await withSchoolFor(c, async (scope) => {
        const row = await getPlanRow(scope, id, true)
        if (!row) throw new AppError('not_found', 'No such syllabus plan.')
        if (row.tracked_expected_pct !== null) {
          throw new AppError('conflict', 'This class has no chapter plan on School OS to recalculate.')
        }
        const day = await schoolDay(scope, c.var.deps.clock)
        const recalculated = await recalculatePlan(scope, id, day.today)
        const result = await planResult(scope, id, day)
        await audit(
          scope,
          ctx,
          'syllabus_plan.recalculate',
          { type: 'syllabus_plan', id },
          { expectedPct: recalculated.expectedBefore },
          { expectedPct: recalculated.expectedAfter, chaptersMoved: recalculated.moved, class: labelOf(result) },
        )
        await completeIdempotentIn(c, scope.tx, 200, result)
        return result
      })
      return c.json(body)
    },
  )

  r.post(
    '/syllabus/plans/:id/chapters/:chapterId/progress',
    permission('academics.syllabus.progress'),
    idempotent(),
    validate('param', byChapter),
    validate('json', progressBody),
    async (c) => {
      const { id, chapterId } = c.req.valid('param')
      const input = c.req.valid('json')
      const ctx = auditContextOf(c)
      const body = await withSchoolFor(c, async (scope) => {
        const row = await getPlanRow(scope, id, true)
        // Her own class-subjects only: the same 403 for a plan that isn't hers and one that doesn't exist.
        await authorize(
          c,
          'academics.syllabus.progress',
          row ? await planRecord(c, scope, row, 'write') : { sectionId: null },
        )
        if (!row) throw new AppError('not_found', 'No such syllabus plan.')
        const day = await schoolDay(scope, c.var.deps.clock)
        const change = await updateProgress(scope, id, chapterId, input, day.today, row.last_updated_on)
        const result = await planResult(scope, id, day)
        await audit(
          scope,
          ctx,
          'syllabus_chapter.progress',
          { type: 'syllabus_chapter', id: chapterId },
          { ...change.before },
          { ...change.after, class: labelOf(result), ...(change.noteChanged ? { noteChanged: true } : {}) },
        )
        await completeIdempotentIn(c, scope.tx, 200, result)
        return result
      })
      return c.json(body)
    },
  )

  r.post(
    '/syllabus/plans/:id/nudge',
    permission('academics.syllabus.nudge', SCHOOL_ONLY),
    idempotent(),
    validate('param', byId),
    async (c) => {
      const { id } = c.req.valid('param')
      const ctx = auditContextOf(c)
      const { clock, jobs } = c.var.deps
      const { body, queued } = await withSchoolFor(c, async (scope) => {
        const row = await getPlanRow(scope, id, true)
        if (!row) throw new AppError('not_found', 'No such syllabus plan.')
        const day = await schoolDay(scope, clock)
        const plan = await planResult(scope, id, day)
        const written = await writeNudge(
          scope,
          row,
          labelOf(plan),
          { sectionId: row.section_id, subjectId: row.subject_id },
          // Once a day by the real IST date (the demo school's fixed day would allow one nudge per plan, ever).
          clock.todayIST(),
          clock.now(),
        )
        await audit(scope, ctx, 'syllabus_plan.nudge', { type: 'syllabus_plan', id }, null, {
          class: labelOf(plan),
          teacherId: row.teacher_id,
          gap: plan.plan.gap,
          notified: written.notified,
          ...(written.reason ? { reason: written.reason } : {}),
        })
        let queued = true
        if (written.notified) {
          try {
            await jobs.enqueue(scope, 'syllabus-nudge-push', { planId: id })
          } catch (error) {
            if (!(error instanceof JobQueueNotRunningError)) throw error
            queued = false
          }
        }
        const result = { planId: id, notified: written.notified, ...(written.reason ? { reason: written.reason } : {}) }
        await completeIdempotentIn(c, scope.tx, 200, result)
        return { body: result, queued }
      })
      if (!queued) {
        await pushNudges(
          { db: c.var.deps.db, clock, gateway: c.var.deps.messaging.gateway },
          signedIn(c).schoolId,
          id,
        ).catch((error: unknown) =>
          c.var.log.warn({ err: error, planId: id }, 'nudge push failed (the bell item is in)'),
        )
      }
      return c.json(body)
    },
  )

  return r
}
