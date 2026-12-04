// Exams and marks entry (Prompt 25; PRD ACA-1, ACA-2, ACA-3). Contract: shared/exams.ts.
//
//   GET  /exams                            academics.view           this year's exams with their papers (a teacher:
//                                                                   the class-subjects she teaches), the school's
//                                                                   grading scheme and day
//   POST /exams                            academics.exams.manage   201 Create exam (a draft, every section × subject)
//   POST /exams/:id/open                   academics.exams.manage   open marks entry (draft → marks_entry)
//   GET  /exam-papers/:id/marks            academics.view           a paper with its class and marks (a teacher: a
//                                                                   class-subject she teaches, or her own class's)
//   PUT  /exam-papers/:id/marks            academics.marks.enter    save a draft: any rows, each checked against the
//                                                                   paper's max (400 marks_invalid names the rows)
//   POST /exam-papers/:id/submit           academics.marks.enter    the final rows, then lock the paper for
//                                                                   moderation: every student has marks or is absent
//   POST /exam-papers/:id/import-preview   academics.marks.enter    an uploaded sheet matched to the class (no write)
//
// A teacher's papers are the timetable's (Prompt 12): her subject_teachers rows and her lessons this year. The exam cell
// is the admin (whole school). A paper takes marks only while its exam is in marks entry and the paper is a draft: a
// submitted paper refuses every save and submit (409 paper_locked) whoever asks, and the database refuses them too
// (migration 0026's marks_guard). What happens after a submit (moderation, approval, publishing) is
// routes/exam-moderation.ts; parents get 403 here and read published results in routes/report-cards.ts.
import type { Context } from 'hono'
import { Hono } from 'hono'
import { can, type PermissionRecord } from '@shared/permissions'
import {
  markProblemMessage,
  type ApiPaperStudent,
  type ExamList,
  type MarkRowProblem,
  type PaperMarks,
} from '@shared/exams'
import { audit, auditContextOf } from '../audit/audit'
import { principalOf } from '../auth/principal'
import type { SchoolScope } from '../db/school-scope'
import { completeIdempotentIn, idempotent } from '../http/idempotency'
import { authorize, authorizeList, permission, withSchoolFor } from '../http/permission'
import type { AppEnv } from '../http/types'
import { rateLimit } from '../http/rate-limit'
import { validate } from '../http/validate'
import { AppError } from '../lib/errors'
import { learningRefs, postedAtFor, schoolDay, taughtClassSubjects, teachesClassSubject } from '../learning/common'
import { frozenRoster } from '../exams/cards'
import { syncExamStatus } from '../exams/moderation'
import {
  findPaper,
  gradingSchemeOf,
  listExams,
  paperMarks,
  paperModerations,
  paperRoster,
  paperStaffIds,
  type ExamLock,
  type PaperWithExam,
} from '../exams/read'
import { previewMarksSheet } from '../exams/sheet'
import { assertOpen, blankStudents, createExam, markSubmitted, openMarksEntry, saveRows } from '../exams/write'
import { resolveExamSubjects } from '../exams/subjects'
import { byId, createExamBody, marksSheetBody, saveMarksBody } from './exams-schemas'

const SCHOOL_ONLY = { scope: 'school-only' } as const
// The sheet preview reads an uploaded file in the request (small: 512 KB, a class's rows), so it is rate-limited.
const PREVIEW_LIMIT = rateLimit({ name: 'marks-sheet-preview', limit: 20, windowSeconds: 60, by: 'user' })

/**
 * What a paper is for the scope check. Reading: the section (whole-school roles, and a teacher's own class-teacher
 * section), or the teacher herself when she teaches the class-subject. Entering marks: only the latter for a teacher.
 */
async function paperRecord(
  c: Context<AppEnv>,
  scope: SchoolScope,
  paper: { sectionId: string; subjectId: string },
  forWrite: boolean,
): Promise<PermissionRecord> {
  const principal = await principalOf(c)
  if (principal.role !== 'teacher' || !principal.staffId) return { sectionId: paper.sectionId }
  if (!forWrite && can(principal, 'academics.view', { sectionId: paper.sectionId }))
    return { sectionId: paper.sectionId }
  const teaches = await teachesClassSubject(scope, principal.staffId, paper.sectionId, paper.subjectId)
  return teaches ? { staffId: principal.staffId } : { sectionId: forWrite ? null : paper.sectionId }
}

/**
 * The paper, after the caller's check on it: 403 for one she may not touch, then 404 for one that doesn't exist. With
 * `lock`, read again with its exam and then itself locked (see ExamLock; true is 'share').
 */
export async function loadPaper(
  c: Context<AppEnv>,
  scope: SchoolScope,
  id: string,
  action: 'academics.view' | 'academics.marks.enter' | 'academics.marks.moderate' | 'academics.marks.approve',
  options: { lock?: boolean | ExamLock } = {},
): Promise<PaperWithExam> {
  // Checked before the lock: someone who may not touch the paper never takes its row lock.
  const seen = await findPaper(scope, id)
  if (!seen) {
    // Whole-school roles learn it's missing; a scoped role gets the same 403 as for one it can't reach.
    await authorize(c, action, { sectionId: null })
    throw new AppError('not_found', 'No such exam paper.')
  }
  await authorize(c, action, await paperRecord(c, scope, seen.paper, action === 'academics.marks.enter'))
  if (!options.lock) return seen
  // Read again under the lock (its status may have changed since); who may touch it depends on nothing that changes.
  const locked = await findPaper(scope, id, { lock: options.lock })
  if (!locked) throw new AppError('not_found', 'No such exam paper.')
  return locked
}

/**
 * Whether the caller only fills blanks on a draft paper: the exam cell (anyone who isn't the paper's teacher). A mark
 * a teacher entered is hers until she submits; the exam cell changes one after that, as a moderation edit.
 */
async function fillsOnly(c: Context<AppEnv>): Promise<boolean> {
  return (await principalOf(c)).role !== 'teacher'
}

/**
 * A paper's class. A published paper's is the students its report cards were issued to (someone who has left the
 * section since still has a mark to read and correct; someone who joined after has none); before that, the section
 * as it is. A published exam with no cards (seeded before report cards existed) falls back to the section.
 */
export async function classOfPaper(scope: SchoolScope, found: PaperWithExam): Promise<ApiPaperStudent[]> {
  if (found.paper.status === 'published') {
    const frozen = await frozenRoster(scope, found.exam.id, found.paper.sectionId)
    if (frozen.length) return frozen
  }
  return paperRoster(scope, found.paper.sectionId)
}

/** The paper with its class, marks, the exam cell's changes to them, the grading scheme and the records it names. */
export async function paperBody(scope: SchoolScope, id: string): Promise<PaperMarks> {
  const found = (await findPaper(scope, id))!
  const [students, marks, moderations, gradingScheme] = [
    await classOfPaper(scope, found),
    await paperMarks(scope, id),
    await paperModerations(scope, id),
    await gradingSchemeOf(scope),
  ]
  const refs = await learningRefs(scope, {
    sectionIds: [found.paper.sectionId],
    subjectIds: [found.paper.subjectId],
    teacherIds: [...paperStaffIds(found.paper), ...moderations.flatMap((m) => (m.byStaffId ? [m.byStaffId] : []))],
  })
  return { exam: found.exam, paper: found.paper, students, marks, moderations, gradingScheme, refs }
}

export function examRoutes() {
  const r = new Hono<AppEnv>()

  r.get('/exams', permission('academics.view'), async (c) => {
    const principal = await principalOf(c)
    const list = await authorizeList(c, 'academics.view')
    const body = await withSchoolFor(c, async (scope): Promise<ExamList> => {
      let pairs: { sectionId: string; subjectId: string }[] | null = null
      if (!('all' in list)) {
        // A teacher's own class-subjects; any other scoped role (a parent) reads results once they're published.
        if (principal.role !== 'teacher' || !principal.staffId) throw new AppError('forbidden', 'Not allowed.')
        pairs = await taughtClassSubjects(scope, principal.staffId)
      }
      const exams = await listExams(scope, pairs)
      const papers = exams.flatMap((e) => e.papers)
      const refs = await learningRefs(scope, {
        sectionIds: papers.map((p) => p.sectionId),
        subjectIds: papers.map((p) => p.subjectId),
        teacherIds: papers.flatMap(paperStaffIds),
      })
      const day = await schoolDay(scope, c.var.deps.clock)
      return { exams, refs, gradingScheme: await gradingSchemeOf(scope), today: day.today }
    })
    return c.json(body)
  })

  r.post(
    '/exams',
    permission('academics.exams.manage', SCHOOL_ONLY),
    idempotent(),
    validate('json', createExamBody),
    async (c) => {
      const input = c.req.valid('json')
      const ctx = auditContextOf(c)
      const { clock } = c.var.deps
      const body = await withSchoolFor(c, async (scope) => {
        const day = await schoolDay(scope, clock)
        const nowMs = clock.now().getTime()
        // Subjects typed in "Add subject" become the school's (an existing one by name, or a new one), in this
        // transaction: a refused exam leaves no subject behind.
        const { papers, created } = await resolveExamSubjects(scope, input.subjects, nowMs)
        const examId = await createExam(
          scope,
          { ...input, subjects: papers },
          { today: day.today, createdBy: ctx.actorId, nowMs },
        )
        for (const s of created) {
          await audit(scope, ctx, 'subject.create', { type: 'subject', id: s.id }, null, {
            name: s.name,
            code: s.code,
            from: 'create_exam',
          })
        }
        await audit(scope, ctx, 'exam.create', { type: 'exam', id: examId }, null, {
          name: input.name,
          term: input.term,
          sections: input.sectionIds.length,
          papers: input.sectionIds.length * papers.length,
          subjects: papers.map((s) => ({ subjectId: s.subjectId, maxMarks: s.maxMarks, date: s.date })),
        })
        const exam = (await listExams(scope, null, examId))[0]!
        await completeIdempotentIn(c, scope.tx, 201, exam)
        return exam
      })
      return c.json(body, 201)
    },
  )

  r.post(
    '/exams/:id/open',
    permission('academics.exams.manage', SCHOOL_ONLY),
    idempotent(),
    validate('param', byId),
    async (c) => {
      const { id } = c.req.valid('param')
      const ctx = auditContextOf(c)
      const body = await withSchoolFor(c, async (scope) => {
        const before = await openMarksEntry(scope, id)
        if (!before) throw new AppError('not_found', 'No such exam.')
        await audit(scope, ctx, 'exam.open', { type: 'exam', id }, { status: before }, { status: 'marks_entry' })
        const exam = (await listExams(scope, null, id))[0]
        if (!exam) throw new AppError('conflict', 'This exam is not one of this year’s.')
        await completeIdempotentIn(c, scope.tx, 200, exam)
        return exam
      })
      return c.json(body)
    },
  )

  r.get('/exam-papers/:id/marks', permission('academics.view'), validate('param', byId), async (c) => {
    const { id } = c.req.valid('param')
    const body = await withSchoolFor(c, async (scope) => {
      await loadPaper(c, scope, id, 'academics.view')
      return paperBody(scope, id)
    })
    return c.json(body)
  })

  r.put(
    '/exam-papers/:id/marks',
    permission('academics.marks.enter'),
    idempotent(),
    validate('param', byId),
    validate('json', saveMarksBody),
    async (c) => {
      const { id } = c.req.valid('param')
      const { rows } = c.req.valid('json')
      const ctx = auditContextOf(c)
      const body = await withSchoolFor(c, async (scope) => {
        const found = await loadPaper(c, scope, id, 'academics.marks.enter', { lock: true })
        assertOpen(found)
        const roster = await paperRoster(scope, found.paper.sectionId)
        const changed = await saveRows(scope, found, roster, rows, ctx.actorId, { blanksOnly: await fillsOnly(c) })
        // A save that changed nothing (the same draft sent again) leaves no audit entry.
        if (Object.keys(changed.after).length) {
          await audit(
            scope,
            ctx,
            'marks.save',
            { type: 'exam_paper', id },
            { marks: changed.before },
            { marks: changed.after },
          )
        }
        const result = await paperBody(scope, id)
        await completeIdempotentIn(c, scope.tx, 200, result)
        return result
      })
      return c.json(body)
    },
  )

  r.post(
    '/exam-papers/:id/submit',
    permission('academics.marks.enter'),
    idempotent(),
    validate('param', byId),
    validate('json', saveMarksBody),
    async (c) => {
      const { id } = c.req.valid('param')
      const { rows } = c.req.valid('json')
      const ctx = auditContextOf(c)
      const principal = await principalOf(c)
      const { clock } = c.var.deps
      const body = await withSchoolFor(c, async (scope) => {
        // A submit may move the exam's own status (its last draft paper), so it holds the exam for itself.
        const found = await loadPaper(c, scope, id, 'academics.marks.enter', { lock: 'update' })
        assertOpen(found)
        const roster = await paperRoster(scope, found.paper.sectionId)
        if (!roster.length) throw new AppError('conflict', 'There are no students in this class to submit marks for.')
        const changed = await saveRows(scope, found, roster, rows, ctx.actorId, { blanksOnly: await fillsOnly(c) })
        // A blank blocks the submit (as the screen does): every student needs marks or absent.
        const blanks = await blankStudents(scope, id, roster)
        if (blanks.length) {
          const problems: MarkRowProblem[] = blanks.map((studentId) => ({
            studentId,
            code: 'blank',
            message: markProblemMessage('blank', found.paper.maxMarks),
          }))
          const n = blanks.length
          throw new AppError(
            'marks_invalid',
            `${n} ${n === 1 ? 'student has' : 'students have'} no marks. Enter their marks or mark them absent, then submit.`,
            { details: problems },
          )
        }
        const day = await schoolDay(scope, clock)
        const at = postedAtFor(day, clock.now())
        await markSubmitted(scope, id, { staffId: principal.staffId, userId: ctx.actorId, at })
        // The exam is in moderation once none of its papers is a draft.
        await syncExamStatus(scope, found.exam.id)
        const result = await paperBody(scope, id)
        const absent = result.marks.filter((m) => m.absent).length
        await audit(
          scope,
          ctx,
          'marks.submit',
          { type: 'exam_paper', id },
          { status: 'draft', marks: changed.before },
          { status: 'submitted', marks: changed.after, entered: result.marks.length, absent },
        )
        await completeIdempotentIn(c, scope.tx, 200, result)
        return result
      })
      return c.json(body)
    },
  )

  r.post(
    '/exam-papers/:id/import-preview',
    permission('academics.marks.enter'),
    PREVIEW_LIMIT,
    validate('param', byId),
    validate('json', marksSheetBody),
    async (c) => {
      const { id } = c.req.valid('param')
      const input = c.req.valid('json')
      const body = await withSchoolFor(c, async (scope) => {
        const found = await loadPaper(c, scope, id, 'academics.marks.enter')
        assertOpen(found)
        const roster = await paperRoster(scope, found.paper.sectionId)
        return previewMarksSheet(input, roster, found.paper.maxMarks)
      })
      return c.json(body)
    },
  )

  return r
}
