// The office's and the parents' attendance (Prompt 14; PRD ATT-4, ATT-5). The contract is shared/attendance-office.ts.
//
//   GET /attendance/overview?date=                 attendance.view, whole school   every section's morning register
//                                                                                   or head count, and who is absent
//   GET /attendance/sections/:id/month?month=      attendance.view + scope         the monthly register
//   GET /attendance/students/:id/days?from=&to=    attendance.view + scope         a student's days (the daily view)
//   PUT /attendance/headcounts                     attendance.edit + scope         a section's head count (audited)
//   GET /attendance/corrections?from=&to=          attendance.view, whole school   the corrections audit
//
// Marking a register on a teacher's behalf uses Prompt 13's register endpoints (src/routes/attendance.ts) with the
// office's own scope; the register and its audit entry name the person who submitted it.
//
// Scope: a parent reads only their own children's days; a teacher her class-teacher sections' months and students. A
// scoped role gets 403 for a record outside its scope whether or not it exists; whole-school roles get 404.
import { Hono } from 'hono'
import { audit, auditContextOf } from '../audit/audit'
import { findUserById } from '../auth/users'
import { dayStudent, sectionMonth, studentDays } from '../attendance/daily'
import { leaveStudent } from '../attendance/leave'
import { listCorrections, overviewOn, recordHeadcount } from '../attendance/office'
import { attendanceActor } from '../attendance/register-writes'
import { registerSection } from '../attendance/registers'
import { completeIdempotentIn, idempotent } from '../http/idempotency'
import { authorize, permission, withSchoolFor } from '../http/permission'
import type { AppEnv } from '../http/types'
import { validate } from '../http/validate'
import { AppError } from '../lib/errors'
import {
  byId,
  correctionsQuery,
  dateQuery,
  headcountBody,
  monthQuery,
  studentDaysQuery,
} from './attendance-office-schemas'
import { readSchool } from './students'

export function attendanceOfficeRoutes() {
  const r = new Hono<AppEnv>()

  r.get(
    '/attendance/overview',
    permission('attendance.view', { scope: 'school-only' }),
    validate('query', dateQuery),
    async (c) => {
      const { date } = c.req.valid('query')
      return c.json(await readSchool(c, (scope) => overviewOn(scope, date)))
    },
  )

  r.get(
    '/attendance/sections/:id/month',
    permission('attendance.view'),
    validate('param', byId),
    validate('query', monthQuery),
    async (c) => {
      const { id } = c.req.valid('param')
      const { month } = c.req.valid('query')
      const body = await readSchool(c, async (scope) => {
        const section = await registerSection(scope, id)
        await authorize(c, 'attendance.view', { sectionId: id })
        if (!section) throw new AppError('not_found', 'No such section.')
        return sectionMonth(scope, section, month)
      })
      return c.json(body)
    },
  )

  r.get(
    '/attendance/students/:id/days',
    permission('attendance.view'),
    validate('param', byId),
    validate('query', studentDaysQuery),
    async (c) => {
      const { id } = c.req.valid('param')
      const { from, to } = c.req.valid('query')
      const body = await readSchool(c, async (scope) => {
        const placed = await leaveStudent(scope, id)
        // A parent: their own children; a teacher: students in her class-teacher sections (403 either way).
        await authorize(c, 'attendance.view', { studentId: id, sectionId: placed?.sectionId ?? null })
        const student = placed ? await dayStudent(scope, id) : null
        if (!student) throw new AppError('not_found', 'No such student.')
        return { student, from, to, days: await studentDays(scope, id, from, to) }
      })
      return c.json(body)
    },
  )

  r.put(
    '/attendance/headcounts',
    permission('attendance.edit'),
    idempotent(),
    validate('json', headcountBody),
    async (c) => {
      const input = c.req.valid('json')
      const { clock } = c.var.deps
      const ctx = auditContextOf(c)
      const accountName = (await findUserById(c.var.deps.db, ctx.actorId))?.name ?? ''
      const headcount = await withSchoolFor(c, async (scope) => {
        const section = await registerSection(scope, input.sectionId)
        await authorize(c, 'attendance.edit', { sectionId: input.sectionId })
        if (!section) throw new AppError('not_found', 'No such section.')
        const actor = await attendanceActor(scope, ctx.actorId, accountName)
        const { before, after } = await recordHeadcount(scope, clock, actor, section, input)
        await audit(
          scope,
          ctx,
          'attendance.headcount',
          { type: 'section_headcount', id: after.id },
          before ? { present: before.present, total: before.total } : null,
          { present: after.present, total: after.total, section: section.label, headcountDate: after.date },
        )
        await completeIdempotentIn(c, scope.tx, 200, after)
        return after
      })
      return c.json(headcount)
    },
  )

  r.get(
    '/attendance/corrections',
    permission('attendance.view', { scope: 'school-only' }),
    validate('query', correctionsQuery),
    async (c) => {
      const q = c.req.valid('query')
      const page = await readSchool(c, (scope) =>
        listCorrections(scope, { from: q.from, to: q.to, sectionId: q.sectionId, page: q.page, limit: q.limit }),
      )
      return c.json(page)
    },
  )

  return r
}
