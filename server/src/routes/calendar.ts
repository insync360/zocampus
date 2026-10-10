// The school calendar (Prompt 22; PRD COM-7). Contract: shared/circulars.ts.
//
//   GET  /calendar?from&to        anyone signed in at the school   events and holidays overlapping the range
//   POST /calendar/events         communication.calendar.edit      201 add an event, or a holiday to the school's one
//                                                                   holiday list (audited); with `notify`, the parents
//                                                                   it is for get a circular about it, in the same
//                                                                   transaction
//
// The calendar is what the school publishes to everyone in it (parents, staff, the office), so reading it needs only
// a session at the school; RLS limits it to that school. Holidays come from the holidays table HR edits and attendance
// skips: the calendar keeps no copy.
import { Hono } from 'hono'
import { eventNoticeAudience } from '@shared/circulars'
import { audit, auditContextOf } from '../audit/audit'
import { signedIn } from '../auth/middleware'
import { findUserById } from '../auth/users'
import { addCalendarEntry, listCalendar } from '../circulars/calendar'
import { createCircular, type NextStep } from '../circulars/create'
import { hrActor, lockCalendarForChange } from '../hr/common'
import { recountLeave } from '../hr/leave'
import { dispatchCircular, settleDispatch } from '../circulars/send'
import { completeIdempotentIn, idempotent } from '../http/idempotency'
import { permission, withSchoolFor } from '../http/permission'
import type { AppEnv } from '../http/types'
import { validate } from '../http/validate'
import { formatDate, parseISODate } from '@shared/format'
import { calendarEventBody, calendarQuery } from './circulars-schemas'
import { circularDeps } from './circulars'

const when = (from: string, to?: string) =>
  to && to !== from
    ? `${formatDate(parseISODate(from))} to ${formatDate(parseISODate(to))}`
    : formatDate(parseISODate(from))

export function calendarRoutes() {
  const r = new Hono<AppEnv>()

  r.get('/calendar', permission('signed_in'), validate('query', calendarQuery), async (c) => {
    const range = c.req.valid('query')
    return c.json(await withSchoolFor(c, (scope) => listCalendar(scope, range)))
  })

  r.post(
    '/calendar/events',
    permission('communication.calendar.edit', { scope: 'school-only' }),
    idempotent(),
    validate('json', calendarEventBody),
    async (c) => {
      const input = c.req.valid('json')
      const session = signedIn(c)
      const { clock, files, jobs, messaging, db } = c.var.deps
      const name = (await findUserById(db, session.userId))?.name?.trim() || 'School office'
      const notice = input.notify ? eventNoticeAudience(input.audience) : null
      const { body, circular } = await withSchoolFor(c, async (scope) => {
        // Prompt 28: a holiday changes what approved staff leave costs, so it is added under the calendar's lock and
        // the leave it touches is counted again in this transaction (as HR → Holidays does).
        if (input.type === 'holiday') await lockCalendarForChange(scope)
        const entry = await addCalendarEntry(scope, clock, input, session.userId)
        const recount =
          entry.source === 'holiday'
            ? await recountLeave(
                scope,
                clock,
                { from: entry.date, to: entry.endDate ?? entry.date },
                await hrActor(scope, session.userId, name),
              )
            : { changed: 0, overdrawn: 0 }
        await audit(
          scope,
          auditContextOf(c),
          entry.source === 'holiday' ? 'holiday.create' : 'calendar_event.create',
          { type: entry.source === 'holiday' ? 'holiday' : 'calendar_event', id: entry.id },
          null,
          {
            title: entry.title,
            type: entry.type,
            date: entry.date,
            endDate: entry.endDate,
            audience: entry.audience,
            ...(recount.changed ? { leaveRecounted: recount.changed } : {}),
            ...(recount.overdrawn ? { leaveOverdrawn: recount.overdrawn } : {}),
          },
        )
        let sent: { id: string; next: NextStep } | null = null
        if (notice) {
          const text = when(input.date, input.endDate)
          const created = await createCircular(
            scope,
            { clock, files, recipientKey: messaging.recipientKey, enqueue: jobs.enqueue },
            {
              title: `${entry.title}: ${text}`.slice(0, 120),
              body: `${entry.title} is on ${text}. You'll find it on the school calendar in the app.`,
              audience: notice,
              channels: ['push', 'whatsapp'],
            },
            { userId: session.userId, name },
          )
          await audit(scope, auditContextOf(c), 'circular.sent', { type: 'circular', id: created.row.id }, null, {
            title: created.row.title,
            audience: created.row.audience_label,
            channels: created.row.channels.join(','),
            recipients: created.recipients,
            event: entry.id,
          })
          sent = { id: created.row.id, next: created.next }
        }
        const result = { entry, circularId: sent?.id ?? null }
        await completeIdempotentIn(c, scope.tx, 201, result)
        return { body: result, circular: sent }
      })
      if (circular?.next === 'inline') {
        await dispatchCircular(circularDeps(c), session.schoolId, circular.id).catch(async (error: unknown) => {
          c.var.log.error({ err: error, circularId: circular.id }, 'event notice dispatch failed')
          await settleDispatch(circularDeps(c), session.schoolId, circular.id).catch(() => undefined)
        })
      }
      return c.json(body, 201)
    },
  )

  return r
}
