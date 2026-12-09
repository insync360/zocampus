// Student leave (Prompt 14; PRD ATT-5): a parent applies for a child, the class teacher approves or declines, and
// approved leave pre-fills registers (ATT-2) and shows on the parent's calendar. The contract is
// shared/attendance-office.ts.
//
//   GET  /attendance/leave                  attendance.view + scope            requests, newest first: a parent's
//                                                                               children's, a teacher's class-teacher
//                                                                               sections', or the whole school's
//   POST /attendance/leave                  attendance.leave.apply (parents)   apply for an own child: 201 (audited)
//   POST /attendance/leave/:id/decision     attendance.leave.decide (teachers) approve or decline a pending request of
//                                                                               her own class (audited); once. The
//                                                                               child's parents hear (bell + push)
import type { Context } from 'hono'
import { Hono } from 'hono'
import { leaveDatesProblem } from '@shared/attendance-office'
import { audit, auditContextOf } from '../audit/audit'
import { signedIn } from '../auth/middleware'
import { findUserById } from '../auth/users'
import {
  applicantFor,
  applyLeave,
  decideLeave,
  getLeave,
  leaveStudent,
  listLeave,
  type LeaveFilter,
} from '../attendance/leave'
import { noticeStudentLeaveDecided } from '../attendance/leave-notify'
import { attendanceActor } from '../attendance/register-writes'
import { isDemoSchool } from '../attendance/teaching'
import { pushStaffNotices, queueStaffPush } from '../hr/notify'
import { completeIdempotentIn, idempotent } from '../http/idempotency'
import { authorize, authorizeList, permission, withSchoolFor, type ListScope } from '../http/permission'
import type { AppEnv } from '../http/types'
import { validate } from '../http/validate'
import { AppError } from '../lib/errors'
import { applyLeaveBody, byId, decideLeaveBody, leaveListQuery } from './attendance-office-schemas'
import { readSchool } from './students'

function filterOf(scope: ListScope): LeaveFilter {
  if ('all' in scope) return { all: true }
  if ('sectionIds' in scope) return { sectionIds: scope.sectionIds }
  if ('childIds' in scope) return { studentIds: scope.childIds }
  // Staff limited to their own record have no students.
  return { studentIds: [] }
}

const accountOf = async (c: Context<AppEnv>) => findUserById(c.var.deps.db, auditContextOf(c).actorId)

export function attendanceLeaveRoutes() {
  const r = new Hono<AppEnv>()

  r.get('/attendance/leave', permission('attendance.view'), validate('query', leaveListQuery), async (c) => {
    const q = c.req.valid('query')
    const scope = await authorizeList(c, 'attendance.view')
    const page = await readSchool(c, (db) =>
      listLeave(db, {
        filter: filterOf(scope),
        studentId: q.studentId,
        status: q.status,
        page: q.page,
        limit: q.limit,
      }),
    )
    return c.json(page)
  })

  r.post(
    '/attendance/leave',
    permission('attendance.leave.apply'),
    idempotent(),
    validate('json', applyLeaveBody),
    async (c) => {
      const input = c.req.valid('json')
      const { clock } = c.var.deps
      const ctx = auditContextOf(c)
      const account = await accountOf(c)
      const request = await withSchoolFor(c, async (scope) => {
        // Own children only: 403 for anyone else's child, whether or not the id exists.
        await authorize(c, 'attendance.leave.apply', { studentId: input.studentId })
        const student = await leaveStudent(scope, input.studentId)
        if (!student) throw new AppError('not_found', 'No such student.')
        // The demo school runs on the mock's fixed date (10 September 2026): only the range itself is checked there.
        const today = (await isDemoSchool(scope)) ? input.from : clock.todayIST()
        const problem = leaveDatesProblem(input, today)
        if (problem) throw new AppError('bad_request', problem)
        const applicant = (await applicantFor(scope, input.studentId, account?.phone ?? null)) ?? {
          guardianId: null,
          name: account?.name?.trim() || 'Parent',
        }
        const created = await applyLeave(scope, clock, input, { userId: ctx.actorId, ...applicant })
        await audit(scope, ctx, 'student_leave.apply', { type: 'student_leave_request', id: created.id }, null, {
          studentId: created.student.id,
          from: created.from,
          to: created.to,
          status: created.status,
        })
        await completeIdempotentIn(c, scope.tx, 201, created)
        return created
      })
      return c.json(request, 201)
    },
  )

  r.post(
    '/attendance/leave/:id/decision',
    permission('attendance.leave.decide'),
    idempotent(),
    validate('param', byId),
    validate('json', decideLeaveBody),
    async (c) => {
      const { id } = c.req.valid('param')
      const { decision } = c.req.valid('json')
      const { clock, db, jobs, messaging } = c.var.deps
      const ctx = auditContextOf(c)
      const accountName = (await accountOf(c))?.name ?? ''
      const { decided, queued, ids } = await withSchoolFor(c, async (scope) => {
        const leave = await getLeave(scope, id)
        // Her own class's requests only (the student's section this year): 403 otherwise, whether or not it exists.
        await authorize(c, 'attendance.leave.decide', { sectionId: leave?.student.sectionId ?? null })
        if (!leave) throw new AppError('not_found', 'No such leave request.')
        const actor = await attendanceActor(scope, ctx.actorId, accountName)
        const { before, after } = await decideLeave(scope, clock, id, decision, actor)
        await audit(
          scope,
          ctx,
          'student_leave.decide',
          { type: 'student_leave_request', id },
          { status: before.status },
          { status: after.status, studentId: after.student.id, from: after.from, to: after.to },
        )
        // The child's parents hear (bell + push, src/attendance/leave-notify.ts). decideLeave refuses a request that was
        // already decided (409) and a replay is answered from the idempotency store, so a no-op never gets here.
        const ids = before.status !== after.status ? await noticeStudentLeaveDecided(scope, clock, after) : []
        const queued = await queueStaffPush(scope, jobs.enqueue, ids)
        await completeIdempotentIn(c, scope.tx, 200, after)
        return { decided: after, queued, ids }
      })
      // The queue isn't running: push after the commit (never fails the decision; the bell items are in either way).
      if (queued === 'inline') {
        await pushStaffNotices({ db, clock, gateway: messaging.gateway, log: c.var.log }, signedIn(c).schoolId, ids)
      }
      return c.json(decided)
    },
  )

  return r
}
