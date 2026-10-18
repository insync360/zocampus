// Homework (Prompt 24; PRD COM-8). Contract: shared/learning.ts.
//
//   GET  /homework?sectionId=&subjectId=  academics.view            a section's homework with "seen by N of M" and
//                                                                   the done ticks (staff: whole school, or a teacher's
//                                                                   class-teacher section or one she teaches)
//   GET  /homework/child/:studentId       academics.view            a child's homework, each with the child's tick
//                                                                   (a parent's own children; whole-school roles)
//   POST /homework/attachments            academics.homework.post   201 a signed upload link for an attachment
//   POST /homework                        academics.homework.post   201 post homework for a class-subject she teaches;
//                                                                   the class's parents get a bell item and a push
//   POST /homework/:id/seen               academics.homework.seen   a parent opened it for their child ("seen by")
//   PUT  /homework/:id/done               academics.homework.done   a parent's "Done" tick for their child (audited)
//   GET  /homework/:id/attachment         academics.view            a 5-minute signed download link, for anyone who
//                                                                   may read the homework
//
// The teacher's class-subjects are the timetable's (Prompt 12): her subject_teachers rows and her lessons this year.
// Read receipts ("seen") are not audited (like a circular's or the bell's); every other write is.
import type { Context } from 'hono'
import { Hono } from 'hono'
import { can, type PermissionRecord } from '@shared/permissions'
import type { ApiHomework, HomeworkDoneResult, HomeworkList } from '@shared/learning'
import { audit, auditContextOf } from '../audit/audit'
import { signedIn } from '../auth/middleware'
import { principalOf } from '../auth/principal'
import { findUserById } from '../auth/users'
import type { SchoolScope } from '../db/school-scope'
import { decodeCursor } from '../http/cursor'
import { completeIdempotentIn, idempotent } from '../http/idempotency'
import { authorize, authorizeList, permission, withSchoolFor } from '../http/permission'
import type { AppEnv } from '../http/types'
import { validate } from '../http/validate'
import { JobQueueNotRunningError } from '../jobs/enqueue'
import { AppError } from '../lib/errors'
import { learningRefs, schoolDay, taughtClassSubjects, teachesClassSubject } from '../learning/common'
import {
  childHomework,
  classSize,
  createHomework,
  getHomeworkRow,
  guardiansOfChild,
  markSeen,
  sectionHomework,
  setDone,
  studentExists,
  studentSection,
  toApiHomework,
  type HomeworkRow,
} from '../learning/homework'
import {
  homeworkAttachmentLink,
  pushHomework,
  requestHomeworkUpload,
  verifiedHomeworkAttachment,
} from '../learning/notify'
import {
  byId,
  byStudent,
  childHomeworkQuery,
  createHomeworkBody,
  doneBody,
  homeworkAttachmentRequest,
  homeworkListQuery,
  seenBody,
} from './learning-schemas'

/**
 * What a section's homework is for the read scope: the section, for whole-school roles and its class teacher; the
 * teacher's own record when she teaches the class-subject (or, without a subject, any subject in the section).
 */
async function readRecord(
  c: Context<AppEnv>,
  scope: SchoolScope,
  sectionId: string,
  subjectId?: string,
): Promise<PermissionRecord> {
  const bySection: PermissionRecord = { sectionId }
  const principal = await principalOf(c)
  if (can(principal, 'academics.view', bySection) || principal.role !== 'teacher' || !principal.staffId)
    return bySection
  const teaches = subjectId
    ? await teachesClassSubject(scope, principal.staffId, sectionId, subjectId)
    : (await taughtClassSubjects(scope, principal.staffId)).some((t) => t.sectionId === sectionId)
  return teaches ? { staffId: principal.staffId } : bySection
}

/** A parent's child in the homework's section, for the attachment's read check (null: none of theirs is in it). */
async function childInSection(c: Context<AppEnv>, scope: SchoolScope, sectionId: string): Promise<string | null> {
  const principal = await principalOf(c)
  for (const child of principal.childIds) {
    if ((await studentSection(scope, child)) === sectionId) return child
  }
  return null
}

async function refsFor(scope: SchoolScope, list: ApiHomework[]) {
  return learningRefs(scope, {
    sectionIds: list.map((h) => h.sectionId),
    subjectIds: list.map((h) => h.subjectId),
    teacherIds: list.map((h) => h.teacherId),
  })
}

/**
 * The parent's homework for one of their children: 403 for anyone else's child (whether or not the homework exists),
 * then the same 404 for a homework that doesn't exist and one that isn't the child's class's.
 */
async function childsHomework(
  c: Context<AppEnv>,
  scope: SchoolScope,
  action: 'academics.homework.seen' | 'academics.homework.done',
  homeworkId: string,
  studentId: string,
): Promise<HomeworkRow> {
  await authorize(c, action, { studentId })
  const row = await getHomeworkRow(scope, homeworkId)
  if (!row || (await studentSection(scope, studentId)) !== row.section_id) {
    throw new AppError('not_found', 'No such homework.')
  }
  return row
}

const accountPhone = async (c: Context<AppEnv>) =>
  (await findUserById(c.var.deps.db, signedIn(c).userId))?.phone ?? null

export function homeworkRoutes() {
  const r = new Hono<AppEnv>()

  r.get('/homework', permission('academics.view'), validate('query', homeworkListQuery), async (c) => {
    const { sectionId, subjectId, limit, cursor } = c.req.valid('query')
    const page = { limit, ...(cursor ? { cursor: decodeCursor(cursor) } : {}) }
    const body = await withSchoolFor(c, async (scope): Promise<HomeworkList> => {
      await authorize(c, 'academics.view', await readRecord(c, scope, sectionId, subjectId))
      const { homework, nextCursor } = await sectionHomework(scope, sectionId, subjectId, page)
      return { homework, refs: await refsFor(scope, homework), nextCursor }
    })
    return c.json(body)
  })

  r.get(
    '/homework/child/:studentId',
    permission('academics.view'),
    validate('param', byStudent),
    validate('query', childHomeworkQuery),
    async (c) => {
      const { studentId } = c.req.valid('param')
      const { limit, cursor } = c.req.valid('query')
      const page = { limit, ...(cursor ? { cursor: decodeCursor(cursor) } : {}) }
      const body = await withSchoolFor(c, async (scope): Promise<HomeworkList> => {
        // Own children only for a parent: 403 for anyone else's child, whether or not the id exists.
        await authorize(c, 'academics.view', { studentId })
        const sectionId = await studentSection(scope, studentId)
        // A whole-school role asking for a student who isn't this school's gets 404, not an empty list (Prompt 36:
        // the IDOR matrix refuses every id that isn't the caller's to read). A child with no class this year still
        // gets an empty list.
        if (!sectionId && !(await studentExists(scope, studentId))) throw new AppError('not_found', 'No such student.')
        const { homework, nextCursor } = sectionId
          ? await childHomework(scope, studentId, sectionId, page)
          : { homework: [], nextCursor: null }
        return { homework, refs: await refsFor(scope, homework), nextCursor }
      })
      return c.json(body)
    },
  )

  r.post(
    '/homework/attachments',
    permission('academics.homework.post'),
    idempotent(),
    validate('json', homeworkAttachmentRequest),
    async (c) => {
      const input = c.req.valid('json')
      const { clock, files } = c.var.deps
      // An upload link only: the class-subject is checked when the homework naming it is posted.
      await authorizeList(c, 'academics.homework.post')
      const body = await withSchoolFor(c, async (scope) => {
        const ticket = await requestHomeworkUpload(scope.schoolId, input, { clock, files })
        await completeIdempotentIn(c, scope.tx, 201, ticket)
        return ticket
      })
      return c.json(body, 201)
    },
  )

  r.post(
    '/homework',
    permission('academics.homework.post'),
    idempotent(),
    validate('json', createHomeworkBody),
    async (c) => {
      const input = c.req.valid('json')
      const { clock, files, jobs } = c.var.deps
      const ctx = auditContextOf(c)
      const principal = await principalOf(c)
      const { body, queued } = await withSchoolFor(c, async (scope) => {
        // Her own class-subjects only (the timetable's): 403 otherwise, whether or not the section or subject exists.
        const teaches =
          principal.staffId !== null &&
          (await teachesClassSubject(scope, principal.staffId, input.sectionId, input.subjectId))
        await authorize(c, 'academics.homework.post', teaches ? { staffId: principal.staffId } : { sectionId: null })
        const day = await schoolDay(scope, clock)
        if (input.dueDate < day.today) throw new AppError('bad_request', 'The due date cannot be in the past.')
        const file = input.attachment ? await verifiedHomeworkAttachment(scope.schoolId, input.attachment, files) : null
        const created = await createHomework(
          scope,
          { ...input, teacherId: principal.staffId!, createdBy: ctx.actorId },
          file,
          day,
          clock.now(),
        )
        const row = created.row
        await audit(scope, ctx, 'homework.post', { type: 'homework', id: row.id }, null, {
          title: row.title,
          sectionId: row.section_id,
          subjectId: row.subject_id,
          dueDate: row.due_on,
          notified: created.notified,
          ...(row.attachment_name ? { attachment: row.attachment_name } : {}),
        })
        let queued = true
        if (created.notified) {
          try {
            await jobs.enqueue(scope, 'homework-push', { homeworkId: row.id })
          } catch (error) {
            if (!(error instanceof JobQueueNotRunningError)) throw error
            queued = false
          }
        }
        const result: ApiHomework = {
          ...toApiHomework(row),
          seen: 0,
          total: await classSize(scope, row.section_id),
          doneStudentIds: [],
        }
        await completeIdempotentIn(c, scope.tx, 201, result)
        return { body: result, queued }
      })
      if (!queued) {
        // No job queue: push after the commit. Never fails the request: the homework and its bell items are in.
        const { db, gateway } = { db: c.var.deps.db, gateway: c.var.deps.messaging.gateway }
        await pushHomework({ db, clock, gateway }, signedIn(c).schoolId, body.id).catch((error: unknown) =>
          c.var.log.warn({ err: error, homeworkId: body.id }, 'homework push failed (the homework is in the app)'),
        )
      }
      return c.json(body, 201)
    },
  )

  r.post(
    '/homework/:id/seen',
    permission('academics.homework.seen'),
    idempotent(),
    validate('param', byId),
    validate('json', seenBody),
    async (c) => {
      const { id } = c.req.valid('param')
      const { studentId } = c.req.valid('json')
      const phone = await accountPhone(c)
      const body = await withSchoolFor(c, async (scope) => {
        await childsHomework(c, scope, 'academics.homework.seen', id, studentId)
        const guardians = await guardiansOfChild(scope, studentId, phone)
        if (!guardians.length) throw new AppError('not_found', 'No such homework.')
        const seen = await markSeen(scope, id, studentId, guardians, c.var.deps.clock.now())
        const result = { homeworkId: id, studentId, seenAt: seen.seenAt }
        await completeIdempotentIn(c, scope.tx, 200, result)
        return result
      })
      return c.json(body)
    },
  )

  r.put(
    '/homework/:id/done',
    permission('academics.homework.done'),
    idempotent(),
    validate('param', byId),
    validate('json', doneBody),
    async (c) => {
      const { id } = c.req.valid('param')
      const { studentId, done } = c.req.valid('json')
      const phone = await accountPhone(c)
      const ctx = auditContextOf(c)
      const body = await withSchoolFor(c, async (scope) => {
        const row = await childsHomework(c, scope, 'academics.homework.done', id, studentId)
        const guardianId = (await guardiansOfChild(scope, studentId, phone))[0] ?? null
        const { before } = await setDone(scope, id, studentId, done, guardianId, c.var.deps.clock.now())
        // A tap that changes nothing (already ticked) writes nothing, so it isn't audited.
        if (before !== done) {
          await audit(
            scope,
            ctx,
            done ? 'homework.done' : 'homework.undone',
            { type: 'homework', id },
            { studentId, done: before },
            { studentId, done, title: row.title },
          )
        }
        const result: HomeworkDoneResult = { homeworkId: id, studentId, done }
        await completeIdempotentIn(c, scope.tx, 200, result)
        return result
      })
      return c.json(body)
    },
  )

  r.get('/homework/:id/attachment', permission('academics.view'), validate('param', byId), async (c) => {
    const { id } = c.req.valid('param')
    const principal = await principalOf(c)
    const row = await withSchoolFor(c, async (scope) => {
      const found = await getHomeworkRow(scope, id)
      if (!found) {
        // Whole-school roles learn it's missing; a scoped role gets the same 403 as for one it can't read.
        await authorize(c, 'academics.view', { sectionId: null })
        throw new AppError('not_found', 'No such homework.')
      }
      const record: PermissionRecord =
        principal.role === 'parent'
          ? { studentId: await childInSection(c, scope, found.section_id) }
          : await readRecord(c, scope, found.section_id, found.subject_id)
      await authorize(c, 'academics.view', record)
      return found
    })
    return c.json(await homeworkAttachmentLink(c.var.deps.files, row))
  })

  return r
}
