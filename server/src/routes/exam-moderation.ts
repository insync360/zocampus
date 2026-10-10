// Moderation and publishing (Prompt 26; PRD ACA-3, ACA-4). Contract: shared/exams.ts; the rules: src/exams/moderation.ts
// and src/exams/publish.ts.
//
//   PUT  /exam-papers/:id/moderation   academics.marks.moderate    the exam cell changes marks on a submitted paper (a
//                                                                  moderation edit) or a published one (a correction),
//                                                                  with a reason; each row names the mark it was made
//                                                                  on (409 marks_changed when it is no longer that)
//   POST /exam-papers/:id/approve      academics.marks.approve     submitted → approved (moderated after an edit)
//   POST /exam-papers/:id/send-back    academics.marks.approve     submitted → draft: the teacher's again
//   POST /exam-papers/:id/reopen       academics.marks.approve     approved or moderated → submitted
//   POST /exams/:id/approve-all        academics.marks.approve     exactly the papers named, all or none
//   POST /exams/:id/publish            PUBLISH_RESULTS             all or nothing: every paper approved, a frozen
//                                                                  report card per student, families told
//
// The exam cell is the admin; the principal approves, sends back, reopens and publishes too, but never changes a mark.
// A teacher holds none of these (403). Every route is whole-school (no scoped role may call it) and every write is one
// transaction with the exam locked first, then its paper or papers, so two decisions on one paper never both win: the
// second sees the first's status and gets 409 transition_not_allowed.
import { Hono } from 'hono'
import type { ApiExam, PaperMarks, PublishResult } from '@shared/exams'
import { PUBLISH_RESULTS } from '@shared/permissions'
import { audit, auditContextOf } from '../audit/audit'
import { signedIn } from '../auth/middleware'
import { principalOf } from '../auth/principal'
import type { SchoolScope } from '../db/school-scope'
import { completeIdempotentIn, idempotent } from '../http/idempotency'
import { permission, withSchoolFor } from '../http/permission'
import type { AppEnv } from '../http/types'
import { validate } from '../http/validate'
import { JobQueueNotRunningError } from '../jobs/enqueue'
import { AppError } from '../lib/errors'
import { postedAtFor, schoolDay } from '../learning/common'
import {
  approvePaper,
  mapGuardErrors,
  moderateMarks,
  reopenPaper,
  sendBackPaper,
  type PaperActor,
} from '../exams/moderation'
import { frozenRoster } from '../exams/cards'
import { publishExam, pushResults } from '../exams/publish'
import { examPapers, findExam, lockExam, paperRoster, type PaperWithExam } from '../exams/read'
import { blankStudents } from '../exams/write'
import { classOfPaper, loadPaper, paperBody } from './exams'
import { approveAllBody, byId, moderateBody, sendBackBody } from './exams-schemas'

const SCHOOL_ONLY = { scope: 'school-only' } as const

/** The exam with all its papers, in the list's order (by date, then class), for the answer to an exam-wide write. */
async function examBody(scope: SchoolScope, examId: string): Promise<ApiExam> {
  const exam = (await findExam(scope, examId))!
  const papers = await examPapers(scope, examId)
  return { ...exam, papers: papers.sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id)) }
}

export function examModerationRoutes() {
  const r = new Hono<AppEnv>()

  /** Who is acting, and when by the school's clock (the demo school's fixed day, like a submit). */
  const actorOf = async (
    c: Parameters<typeof principalOf>[0],
    scope: SchoolScope,
  ): Promise<PaperActor & { role: 'admin' | 'principal' }> => {
    const principal = await principalOf(c)
    const { clock } = c.var.deps
    const day = await schoolDay(scope, clock)
    return {
      userId: signedIn(c).userId,
      staffId: principal.staffId,
      // The gate lets only these two roles in (FIXED_ACTIONS).
      role: principal.role === 'principal' ? 'principal' : 'admin',
      at: postedAtFor(day, clock.now()),
    }
  }

  r.put(
    '/exam-papers/:id/moderation',
    permission('academics.marks.moderate', SCHOOL_ONLY),
    idempotent(),
    validate('param', byId),
    validate('json', moderateBody),
    async (c) => {
      const { id } = c.req.valid('param')
      const { rows, reason } = c.req.valid('json')
      const ctx = auditContextOf(c)
      const body = await mapGuardErrors(() =>
        withSchoolFor(c, async (scope): Promise<PaperMarks> => {
          const found = await loadPaper(c, scope, id, 'academics.marks.moderate', { lock: 'share' })
          // A published paper is corrected for the class its report cards were issued to (a student who has left the
          // section since still has a card); a submitted one for the class as it is.
          const roster = await classOfPaper(scope, found)
          const actor = await actorOf(c, scope)
          if (found.paper.status === 'published') {
            // A correction is for a student with a report card to reissue: a published class with no cards (an exam
            // seeded before report cards existed, until the seed has given it its cards) takes none.
            if (!(await frozenRoster(scope, found.exam.id, found.paper.sectionId)).length) {
              throw new AppError(
                'conflict',
                'This class has no report cards for this exam yet, so there is nothing to correct.',
              )
            }
            // Dated like the publication it follows: the real time, for the demo school too.
            actor.at = c.var.deps.clock.now()
          }
          const changed = await moderateMarks(scope, found, roster, rows, reason, actor)
          // The same edit sent again changes nothing and leaves no entry.
          if (Object.keys(changed.after).length) {
            await audit(
              scope,
              ctx,
              changed.kind === 'correction' ? 'marks.correct' : 'marks.moderate',
              { type: 'exam_paper', id },
              { marks: changed.before },
              { marks: changed.after, reason },
            )
          }
          const result = await paperBody(scope, id)
          await completeIdempotentIn(c, scope.tx, 200, result)
          return result
        }),
      )
      return c.json(body)
    },
  )

  r.post(
    '/exam-papers/:id/approve',
    permission('academics.marks.approve', SCHOOL_ONLY),
    idempotent(),
    validate('param', byId),
    async (c) => {
      const { id } = c.req.valid('param')
      const ctx = auditContextOf(c)
      const body = await mapGuardErrors(() =>
        withSchoolFor(c, async (scope): Promise<PaperMarks> => {
          const found = await loadPaper(c, scope, id, 'academics.marks.approve', { lock: 'update' })
          const actor = await actorOf(c, scope)
          const roster = await paperRoster(scope, found.paper.sectionId)
          const status = await approvePaper(scope, found, await blankStudents(scope, id, roster), actor)
          await audit(
            scope,
            ctx,
            'marks.approve',
            { type: 'exam_paper', id },
            { status: found.paper.status },
            { status, as: actor.role },
          )
          const result = await paperBody(scope, id)
          await completeIdempotentIn(c, scope.tx, 200, result)
          return result
        }),
      )
      return c.json(body)
    },
  )

  r.post(
    '/exam-papers/:id/send-back',
    permission('academics.marks.approve', SCHOOL_ONLY),
    idempotent(),
    validate('param', byId),
    validate('json', sendBackBody),
    async (c) => {
      const { id } = c.req.valid('param')
      const { reason } = c.req.valid('json')
      const ctx = auditContextOf(c)
      const body = await mapGuardErrors(() =>
        withSchoolFor(c, async (scope): Promise<PaperMarks> => {
          const found = await loadPaper(c, scope, id, 'academics.marks.approve', { lock: 'update' })
          await sendBackPaper(scope, found, reason ?? null, await actorOf(c, scope))
          await audit(
            scope,
            ctx,
            'marks.send_back',
            { type: 'exam_paper', id },
            { status: found.paper.status, submittedBy: found.paper.submittedBy },
            { status: 'draft', submittedBy: null, ...(reason ? { reason } : {}) },
          )
          const result = await paperBody(scope, id)
          await completeIdempotentIn(c, scope.tx, 200, result)
          return result
        }),
      )
      return c.json(body)
    },
  )

  r.post(
    '/exam-papers/:id/reopen',
    permission('academics.marks.approve', SCHOOL_ONLY),
    idempotent(),
    validate('param', byId),
    async (c) => {
      const { id } = c.req.valid('param')
      const ctx = auditContextOf(c)
      const body = await mapGuardErrors(() =>
        withSchoolFor(c, async (scope): Promise<PaperMarks> => {
          const found = await loadPaper(c, scope, id, 'academics.marks.approve', { lock: 'update' })
          await reopenPaper(scope, found)
          await audit(
            scope,
            ctx,
            'marks.reopen',
            { type: 'exam_paper', id },
            { status: found.paper.status, decidedBy: found.paper.decidedBy, as: found.paper.decidedByRole },
            { status: 'submitted', decidedBy: null, as: null },
          )
          const result = await paperBody(scope, id)
          await completeIdempotentIn(c, scope.tx, 200, result)
          return result
        }),
      )
      return c.json(body)
    },
  )

  r.post(
    '/exams/:id/approve-all',
    permission('academics.marks.approve', SCHOOL_ONLY),
    idempotent(),
    validate('param', byId),
    validate('json', approveAllBody),
    async (c) => {
      const { id } = c.req.valid('param')
      const { paperIds } = c.req.valid('json')
      const ctx = auditContextOf(c)
      const body = await mapGuardErrors(() =>
        withSchoolFor(c, async (scope) => {
          if (!(await lockExam(scope, id, 'update'))) throw new AppError('not_found', 'No such exam.')
          // Every paper of the exam is locked, in the order every exam-wide write takes them.
          const papers = await examPapers(scope, id, true)
          const own = new Set(papers.map((p) => p.id))
          if (paperIds.some((paperId) => !own.has(paperId))) {
            throw new AppError('bad_request', 'Some of these papers are not this exam’s.')
          }
          const actor = await actorOf(c, scope)
          const exam = (await findExam(scope, id))!
          // All or none: checked first, so a paper that moved on (sent back, approved by someone else) or has a
          // student without marks stops the whole request before anything is written.
          const refused: { paperId: string; code: 'not_submitted' | 'incomplete'; status: string; blanks: number }[] =
            []
          const ready: PaperWithExam[] = []
          const wanted = new Set(paperIds)
          for (const paper of papers.filter((p) => wanted.has(p.id))) {
            const blanks = paper.total - paper.entered
            if (paper.status !== 'submitted' || exam.status === 'published') {
              refused.push({ paperId: paper.id, code: 'not_submitted', status: paper.status, blanks })
            } else if (blanks > 0) {
              refused.push({ paperId: paper.id, code: 'incomplete', status: paper.status, blanks })
            } else ready.push({ paper, exam })
          }
          if (refused.length) {
            const n = refused.length
            throw new AppError(
              'transition_blocked',
              `${n} of these papers can’t be approved now (${n === 1 ? 'it has' : 'they have'} moved on, or a student has no marks). Nothing was approved.`,
              { details: refused },
            )
          }
          for (const found of ready) {
            const status = await approvePaper(scope, found, [], actor)
            await audit(
              scope,
              ctx,
              'marks.approve',
              { type: 'exam_paper', id: found.paper.id },
              { status: found.paper.status },
              { status, as: actor.role, approveAll: true },
            )
          }
          const result = { exam: await examBody(scope, id), approved: ready.length }
          await completeIdempotentIn(c, scope.tx, 200, result)
          return result
        }),
      )
      return c.json(body)
    },
  )

  r.post(
    '/exams/:id/publish',
    permission(PUBLISH_RESULTS, SCHOOL_ONLY),
    idempotent(),
    validate('param', byId),
    async (c) => {
      const { id } = c.req.valid('param')
      const ctx = auditContextOf(c)
      const { clock, jobs, db, messaging, log } = { ...c.var.deps, log: c.var.log }
      const { body, queued } = await mapGuardErrors(() =>
        withSchoolFor(c, async (scope) => {
          // Results go out on the real day, for the demo school too: its fixed day is for its seeded data, and
          // "published on" is a fact about when a person pressed Publish (as a fee receipt carries the real date).
          const now = clock.now()
          const today = clock.todayIST()
          const published = await publishExam(scope, id, {
            today,
            at: now,
            by: ctx.actorId,
            notify: true,
            nowMs: now.getTime(),
          })
          if (!published) throw new AppError('not_found', 'No such exam.')
          await audit(
            scope,
            ctx,
            'exam.results_published',
            { type: 'exam', id },
            { status: published.before, publishedOn: null },
            {
              status: 'published',
              publishedOn: today,
              papers: published.papers,
              reportCards: published.reportCards,
              notified: published.notified,
            },
          )
          let queued = true
          if (published.notified) {
            try {
              await jobs.enqueue(scope, 'results-push', { examId: id })
            } catch (error) {
              if (!(error instanceof JobQueueNotRunningError)) throw error
              queued = false
            }
          }
          const result: PublishResult = {
            exam: await examBody(scope, id),
            reportCards: published.reportCards,
            notified: published.notified,
          }
          await completeIdempotentIn(c, scope.tx, 200, result)
          return { body: result, queued }
        }),
      )
      if (!queued) {
        // No job queue: push after the commit. Never fails the request: the results and their bell items are in.
        await pushResults({ db, clock, gateway: messaging.gateway }, signedIn(c).schoolId, id).catch((error: unknown) =>
          log.warn({ err: error, examId: id }, 'results push failed (the results are in the app)'),
        )
      }
      return c.json(body)
    },
  )

  return r
}
