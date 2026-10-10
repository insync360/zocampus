// Results and report cards (Prompt 26; PRD ACA-4, ACA-5). Contract: shared/report-cards.ts.
//
//   GET  /students/:id/results                        academics.view            a student's published results this
//                                                                               year, each with its frozen card, and
//                                                                               the class's exams still to come (names
//                                                                               and dates only). A parent: own children
//                                                                               only, without class averages
//   GET  /exams/:id/report-cards?sectionId=           academics.view            a class's cards in roll order: the
//                                                                               frozen ones once published (the print
//                                                                               run); before that a preview, for those
//                                                                               who may publish
//   GET  /exams/:id/analysis                          academics.view            a published exam from its frozen cards
//                                                                               (whole-school roles)
//   PUT  /exams/:examId/report-card-notes/:studentId  academics.marks.enter     the class teacher's remark and
//                                                                               co-scholastic grades, until published
//   POST /exams/:id/report-cards/reissue              PUBLISH_RESULTS           new versions of some students' cards
//                                                                               after a correction; families told
//
// What a family can reach: only GET /students/:id/results, only for their own children (403 for anyone else's, the same
// as for a student who doesn't exist), and only cards of published exams (the query joins on the exam's status).
// Nothing here reads the marks table for a family: a draft, a moderation note or another student's mark has no path
// out. The class average is left off a family's copy (forFamily); the rank stays, as it is on the printed card.
import { Hono } from 'hono'
import { can, PUBLISH_RESULTS } from '@shared/permissions'
import {
  forFamily,
  type ApiReportCard,
  type ExamAnalysis,
  type ReissueResult,
  type ReportCardNote,
  type ResultExam,
  type SectionReportCards,
  type StudentResults,
} from '@shared/report-cards'
import { audit, auditContextOf } from '../audit/audit'
import { signedIn } from '../auth/middleware'
import { completeIdempotentIn, idempotent } from '../http/idempotency'
import { authorize, permission, withSchoolFor } from '../http/permission'
import type { AppEnv } from '../http/types'
import { validate } from '../http/validate'
import { JobQueueNotRunningError } from '../jobs/enqueue'
import { AppError } from '../lib/errors'
import { learningRefs, schoolDay } from '../learning/common'
import { buildCards, sectionCards, studentCards, withOutdated } from '../exams/cards'
import { pushResults, reissueCards } from '../exams/publish'
import { currentYear, findExam, gradingSchemeOf, lockExam } from '../exams/read'
import { examAnalysis, examHasSection, resultStudent, saveNote, sectionExams } from '../exams/results'
import { byExamAndStudent, byId, bySection, reissueBody, reportCardNoteBody } from './exams-schemas'

const SCHOOL_ONLY = { scope: 'school-only' } as const

export function reportCardRoutes() {
  const r = new Hono<AppEnv>()

  r.get('/students/:id/results', permission('academics.view'), validate('param', byId), async (c) => {
    const { id } = c.req.valid('param')
    const body = await withSchoolFor(c, async (scope): Promise<StudentResults> => {
      const student = await resultStudent(scope, id)
      // A parent may read their own children's, a class teacher her class's; anyone else's (or nobody's) is 403 for a
      // role limited to its own records, and 404 only for those who may see every student.
      const principal = await authorize(c, 'academics.view', {
        studentId: student?.id ?? null,
        sectionId: student?.sectionId ?? null,
      })
      if (!student) throw new AppError('not_found', 'No such student.')
      const year = await currentYear(scope)
      const cards = year ? await studentCards(scope, id, year.id) : []
      // The exams of each class a card was issued in (usually one), for their dates.
      const examsOf = new Map<string, Awaited<ReturnType<typeof sectionExams>>>()
      for (const sectionId of new Set([
        ...cards.map((c) => c.sectionId),
        ...(student.sectionId ? [student.sectionId] : []),
      ])) {
        examsOf.set(sectionId, await sectionExams(scope, sectionId))
      }
      const family = principal.scope === 'own_children'
      const results = cards.map(({ examId, sectionId, card }) => {
        const listed = examsOf.get(sectionId)?.published.find((e) => e.id === examId)
        const day = card.exam.publishedOn ?? ''
        const exam: ResultExam = listed ?? {
          id: examId,
          name: card.exam.name,
          term: card.exam.term,
          from: day,
          to: day,
          publishedOn: card.exam.publishedOn,
          papers: card.subjects.map((s) => ({ subjectId: s.subjectId, maxMarks: s.maxMarks, date: day })),
        }
        return { exam, card: family ? forFamily(card) : card }
      })
      const pending = student.sectionId ? (examsOf.get(student.sectionId)?.pending ?? []) : []
      const refs = await learningRefs(scope, {
        sectionIds: [...examsOf.keys()],
        subjectIds: [
          ...results.flatMap((x) => x.card.subjects.map((s) => s.subjectId)),
          ...pending.flatMap((e) => e.papers.map((p) => p.subjectId)),
        ],
        teacherIds: [],
      })
      return {
        studentId: id,
        sectionId: student.sectionId,
        results,
        pending,
        gradingScheme: await gradingSchemeOf(scope),
        refs,
      }
    })
    return c.json(body)
  })

  r.get(
    '/exams/:id/report-cards',
    permission('academics.view'),
    validate('param', byId),
    validate('query', bySection),
    async (c) => {
      const { id } = c.req.valid('param')
      const { sectionId } = c.req.valid('query')
      const { clock } = c.var.deps
      const body = await withSchoolFor(c, async (scope): Promise<SectionReportCards> => {
        const exam = await findExam(scope, id)
        // A class teacher reads her own class's cards; another class's is 403 whether or not the exam exists.
        const principal = await authorize(c, 'academics.view', { sectionId })
        if (!exam) throw new AppError('not_found', 'No such exam.')
        const mayPublish = can(principal, PUBLISH_RESULTS)
        let cards: ApiReportCard[]
        if (exam.status === 'published') {
          cards = await sectionCards(scope, id, sectionId)
          // Those who can reissue see which cards a correction has left behind.
          if (mayPublish && cards.length) {
            const live = await buildCards(scope, exam, {
              asOf: exam.publishedOn ?? (await schoolDay(scope, clock)).today,
              sectionIds: [sectionId],
              frozenClass: true,
            })
            cards = withOutdated(cards, live)
          }
        } else {
          // Before publishing nothing is frozen: a preview from the marks as they are now, for those who publish.
          if (!mayPublish) throw new AppError('conflict', 'Report cards are ready once these results are published.')
          const day = await schoolDay(scope, clock)
          const built = await buildCards(scope, exam, { asOf: day.today, sectionIds: [sectionId] })
          cards = built.map((b) => ({ ...b.data, version: 0, issuedAt: null }))
        }
        const refs = await learningRefs(scope, {
          sectionIds: [sectionId],
          subjectIds: cards.flatMap((card) => card.subjects.map((s) => s.subjectId)),
          teacherIds: [],
        })
        return { examId: id, sectionId, published: exam.status === 'published', cards, refs }
      })
      return c.json(body)
    },
  )

  r.get('/exams/:id/analysis', permission('academics.view', SCHOOL_ONLY), validate('param', byId), async (c) => {
    const { id } = c.req.valid('param')
    const body = await withSchoolFor(c, async (scope): Promise<ExamAnalysis> => {
      const analysis = await examAnalysis(scope, id)
      if (!analysis) throw new AppError('not_found', 'No such exam.')
      const refs = await learningRefs(scope, {
        sectionIds: analysis.byClass.map((x) => x.sectionId),
        subjectIds: analysis.bySubject.map((x) => x.subjectId),
        teacherIds: [],
      })
      return { ...analysis, gradingScheme: await gradingSchemeOf(scope), refs }
    })
    return c.json(body)
  })

  r.put(
    '/exams/:examId/report-card-notes/:studentId',
    permission('academics.marks.enter'),
    idempotent(),
    validate('param', byExamAndStudent),
    validate('json', reportCardNoteBody),
    async (c) => {
      const { examId, studentId } = c.req.valid('param')
      const input = c.req.valid('json')
      const ctx = auditContextOf(c)
      const body = await withSchoolFor(c, async (scope): Promise<ReportCardNote> => {
        const student = await resultStudent(scope, studentId)
        // The class teacher writes her own class's; the exam cell anyone's. 403 for any other class, or no student.
        await authorize(c, 'academics.marks.enter', { sectionId: student?.sectionId ?? null })
        if (!student) throw new AppError('not_found', 'No such student.')
        // Held against a publish (which takes the exam for itself): a remark is saved before the cards are frozen, or
        // refused after, never accepted and then left off the card.
        if (!(await lockExam(scope, examId, 'share'))) throw new AppError('not_found', 'No such exam.')
        const exam = await findExam(scope, examId)
        if (!exam) throw new AppError('not_found', 'No such exam.')
        if (exam.status === 'published') {
          throw new AppError('conflict', 'These results are published, so the report card’s remarks are final.')
        }
        if (!student.sectionId || !(await examHasSection(scope, examId, student.sectionId))) {
          throw new AppError('bad_request', 'This student’s class has no paper in this exam.')
        }
        const saved = await saveNote(scope, examId, studentId, input, ctx.actorId)
        await audit(
          scope,
          ctx,
          'report_card.note',
          { type: 'exam', id: examId, key: studentId },
          { remark: saved.before.remark, coScholastic: saved.before.coScholastic },
          { remark: saved.after.remark, coScholastic: saved.after.coScholastic },
        )
        await completeIdempotentIn(c, scope.tx, 200, saved.after)
        return saved.after
      })
      return c.json(body)
    },
  )

  r.post(
    '/exams/:id/report-cards/reissue',
    permission(PUBLISH_RESULTS, SCHOOL_ONLY),
    idempotent(),
    validate('param', byId),
    validate('json', reissueBody),
    async (c) => {
      const { id } = c.req.valid('param')
      const { studentIds, reason } = c.req.valid('json')
      const ctx = auditContextOf(c)
      const { clock, jobs, db, messaging } = c.var.deps
      const { body, queued } = await withSchoolFor(c, async (scope) => {
        // Issued on the real day and time, for the demo school too (as publishing is).
        const now = clock.now()
        const done = await reissueCards(scope, id, studentIds, reason, {
          today: clock.todayIST(),
          at: now,
          by: ctx.actorId,
          nowMs: now.getTime(),
        })
        if (!done) throw new AppError('not_found', 'No such exam.')
        if (done.reissued) {
          await audit(
            scope,
            ctx,
            'report_card.reissue',
            { type: 'exam', id },
            { cards: Object.fromEntries(done.changes.map((x) => [x.studentId, x.before])) },
            {
              cards: Object.fromEntries(done.changes.map((x) => [x.studentId, { ...x.after, version: x.version }])),
              reason,
              notified: done.notified,
            },
          )
        }
        let queued = true
        if (done.notified) {
          try {
            await jobs.enqueue(scope, 'results-push', { examId: id })
          } catch (error) {
            if (!(error instanceof JobQueueNotRunningError)) throw error
            queued = false
          }
        }
        const result: ReissueResult = { reissued: done.reissued, unchanged: done.unchanged, notified: done.notified }
        await completeIdempotentIn(c, scope.tx, 200, result)
        return { body: result, queued }
      })
      if (!queued) {
        await pushResults({ db, clock, gateway: messaging.gateway }, signedIn(c).schoolId, id).catch((error: unknown) =>
          c.var.log.warn({ err: error, examId: id }, 'results push failed (the report cards are in the app)'),
        )
      }
      return c.json(body)
    },
  )

  return r
}
