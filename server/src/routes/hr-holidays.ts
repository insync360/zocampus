// HR → Holidays (Prompt 28; PRD HR-1): the school's one holiday list. The contract is shared/hr.ts.
//
//   GET    /hr/holidays         anyone signed in at the school   the current year's holidays and working weekdays
//   POST   /hr/holidays         hr.edit, whole school            201 add one (audited)
//   PUT    /hr/holidays/:id     hr.edit, whole school            change its dates, name or kind (audited)
//   DELETE /hr/holidays/:id     hr.edit, whole school            remove it (audited)
//
// The list is what the school publishes to everyone in it (the calendar shows it to parents and staff), so reading it
// needs only a session at the school; RLS keeps it to that school. Every change counts the leave requests it touches
// again in the same transaction and says how many approved ones changed (`recounted`).
import { Hono } from 'hono'
import { audit, auditContextOf } from '../audit/audit'
import { addHoliday, listHolidays, removeHoliday, updateHoliday } from '../hr/holidays'
import { completeIdempotentIn, idempotent } from '../http/idempotency'
import { permission, withSchoolFor } from '../http/permission'
import type { AppEnv } from '../http/types'
import { validate } from '../http/validate'
import type { ApiHoliday } from '@shared/hr'
import { byId, holidayBody } from './hr-schemas'
import { hrActorFor } from './hr-leave'

const view = (h: ApiHoliday) => ({ title: h.name, date: h.date, endDate: h.endDate, kind: h.kind })

export function hrHolidayRoutes() {
  const r = new Hono<AppEnv>()

  r.get('/hr/holidays', permission('signed_in'), async (c) => {
    const { clock } = c.var.deps
    return c.json(await withSchoolFor(c, (scope) => listHolidays(scope, clock)))
  })

  r.post(
    '/hr/holidays',
    permission('hr.edit', { scope: 'school-only' }),
    idempotent(),
    validate('json', holidayBody),
    async (c) => {
      const input = c.req.valid('json')
      const { clock } = c.var.deps
      const actorOf = await hrActorFor(c)
      const result = await withSchoolFor(c, async (scope) => {
        const result = await addHoliday(scope, clock, input, await actorOf(scope))
        await audit(scope, auditContextOf(c), 'holiday.create', { type: 'holiday', id: result.holiday.id }, null, {
          ...view(result.holiday),
          leaveRecounted: result.recounted,
          ...(result.overdrawn ? { leaveOverdrawn: result.overdrawn } : {}),
        })
        await completeIdempotentIn(c, scope.tx, 201, result)
        return result
      })
      return c.json(result, 201)
    },
  )

  r.put(
    '/hr/holidays/:id',
    permission('hr.edit', { scope: 'school-only' }),
    idempotent(),
    validate('param', byId),
    validate('json', holidayBody),
    async (c) => {
      const { id } = c.req.valid('param')
      const input = c.req.valid('json')
      const { clock } = c.var.deps
      const actorOf = await hrActorFor(c)
      const result = await withSchoolFor(c, async (scope) => {
        const { before, holiday, recounted, overdrawn } = await updateHoliday(
          scope,
          clock,
          id,
          input,
          await actorOf(scope),
        )
        await audit(scope, auditContextOf(c), 'holiday.update', { type: 'holiday', id }, view(before), {
          ...view(holiday),
          ...(recounted ? { leaveRecounted: recounted } : {}),
          ...(overdrawn ? { leaveOverdrawn: overdrawn } : {}),
        })
        const result = { holiday, recounted, overdrawn }
        await completeIdempotentIn(c, scope.tx, 200, result)
        return result
      })
      return c.json(result)
    },
  )

  r.delete(
    '/hr/holidays/:id',
    permission('hr.edit', { scope: 'school-only' }),
    idempotent(),
    validate('param', byId),
    async (c) => {
      const { id } = c.req.valid('param')
      const { clock } = c.var.deps
      const actorOf = await hrActorFor(c)
      const result = await withSchoolFor(c, async (scope) => {
        const result = await removeHoliday(scope, clock, id, await actorOf(scope))
        await audit(scope, auditContextOf(c), 'holiday.delete', { type: 'holiday', id }, view(result.holiday), {
          removed: true,
          leaveRecounted: result.recounted,
          ...(result.overdrawn ? { leaveOverdrawn: result.overdrawn } : {}),
        })
        await completeIdempotentIn(c, scope.tx, 200, result)
        return result
      })
      return c.json(result)
    },
  )

  return r
}
