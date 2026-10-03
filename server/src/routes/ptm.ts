// PTMs and slot booking (Prompt 23; PRD COM-7). Contract: shared/threads.ts.
//
//   GET  /ptm                           communication.calendar.edit        every PTM: teachers × slots, each booking with
//                                                                          the family (the console's PTM tab)
//   GET  /ptm/family                    communication.view                 a parent's children's PTMs: taken times (never
//                                                                          whose), their own bookings
//   POST /ptm                           communication.calendar.edit        201 a PTM: its calendar event and setup
//   POST /ptm/:eventId/invites          communication.circulars.manage     "Send invites": a circular per audience (all
//                                                                          parents, or each class), through the gateway
//   POST /ptm/:eventId/bookings         communication.edit                 a parent books a slot for their child: 201;
//                                                                          409 slot_taken / already_booked
//
// A parent books only for their own child, only with a teacher of that child at that PTM, only one of its slots, once per
// child per PTM; the database refuses a second family in a slot (two parents at once: one 201, one 409 slot_taken).
import { Hono } from 'hono'
import { formatDate, formatTime, parseISODate } from '@shared/format'
import type { CircularAudience } from '@shared/circulars'
import type { PtmInvitesResult } from '@shared/threads'
import { audit, auditContextOf } from '../audit/audit'
import { signedIn } from '../auth/middleware'
import { principalOf } from '../auth/principal'
import { findUserById } from '../auth/users'
import { createCircular, type NextStep } from '../circulars/create'
import { dispatchCircular, settleDispatch } from '../circulars/send'
import { completeIdempotentIn, idempotent } from '../http/idempotency'
import { authorize, authorizeList, permission, withSchoolFor } from '../http/permission'
import { rateLimit } from '../http/rate-limit'
import type { AppEnv } from '../http/types'
import { validate } from '../http/validate'
import { AppError } from '../lib/errors'
import { businessNow, guardianFor } from '../threads/context'
import { bookSlot, consolePtms, coversWholeSchool, createPtm, familyPtms, markInvited, ptmSetup } from '../threads/ptm'
import { circularDeps } from './circulars'
import { bookPtmBody, byEventId, createPtmBody, ptmInvitesBody } from './threads-schemas'

const SCHOOL_ONLY = { scope: 'school-only' } as const
const BOOK_LIMIT = rateLimit({ name: 'ptm-bookings', limit: 30, windowSeconds: 60, by: 'user' })
/** Invites are a paid send to every family of the PTM's classes. */
const INVITE_LIMIT = rateLimit({ name: 'ptm-invites', limit: 10, windowSeconds: 3600, by: 'user' })

export function ptmRoutes() {
  const r = new Hono<AppEnv>()

  // The console's PTM tab: the families behind every booking, for the roles that set PTMs up (admin, principal).
  r.get('/ptm', permission('communication.calendar.edit', SCHOOL_ONLY), async (c) =>
    c.json(await withSchoolFor(c, (scope) => consolePtms(scope))),
  )

  r.get('/ptm/family', permission('communication.view'), async (c) => {
    // The caller's own children only (a role without children gets none).
    const list = await authorizeList(c, 'communication.view')
    const childIds = 'childIds' in list ? list.childIds : []
    return c.json(await withSchoolFor(c, (scope) => familyPtms(scope, childIds)))
  })

  r.post(
    '/ptm',
    permission('communication.calendar.edit', SCHOOL_ONLY),
    idempotent(),
    validate('json', createPtmBody),
    async (c) => {
      const input = c.req.valid('json')
      const session = signedIn(c)
      const { clock } = c.var.deps
      const body = await withSchoolFor(c, async (scope) => {
        const now = await businessNow(scope, clock)
        const created = await createPtm(scope, input, session.userId, now)
        await audit(scope, auditContextOf(c), 'ptm.created', { type: 'calendar_event', id: created.eventId }, null, {
          date: input.date,
          start: input.start,
          end: input.end,
          slotMinutes: input.slotMinutes,
          teachers: input.teacherIds.length,
          sections: input.sectionIds.length,
          audience: created.audience,
        })
        const ptm = (await consolePtms(scope)).find((p) => p.eventId === created.eventId)!
        await completeIdempotentIn(c, scope.tx, 201, ptm)
        return ptm
      })
      return c.json(body, 201)
    },
  )

  r.post(
    '/ptm/:eventId/invites',
    permission('communication.circulars.manage', SCHOOL_ONLY),
    INVITE_LIMIT,
    idempotent(),
    validate('param', byEventId),
    validate('json', ptmInvitesBody),
    async (c) => {
      const { eventId } = c.req.valid('param')
      const { resend } = c.req.valid('json')
      const session = signedIn(c)
      const { clock, files, jobs, messaging, db } = c.var.deps
      const name = (await findUserById(db, session.userId))?.name?.trim() || 'Office'
      const { body, sent } = await withSchoolFor(c, async (scope) => {
        const setup = await ptmSetup(scope, eventId)
        if (!setup) throw new AppError('not_found', 'No such PTM.')
        // Once sent, they go again only when asked for (a double click or a second admin mustn't text every family twice).
        if (setup.invited_at && !resend)
          throw new AppError(
            'already_invited',
            'The invites have gone already. Use “Send invites again” to resend them.',
          )
        const day = formatDate(parseISODate(setup.base.date))
        const when = `${day}, ${formatTime(setup.base.start)} to ${formatTime(setup.base.end)}`
        // The whole school: one circular to all parents. Otherwise one per class, so each family reads its own.
        const audiences: { audience: CircularAudience; label: string | null }[] = (await coversWholeSchool(
          scope,
          setup.section_ids,
        ))
          ? [{ audience: { kind: 'all_parents' }, label: null }]
          : setup.base.sections.map((s) => ({
              audience: { kind: 'section', className: s.className, sectionName: s.sectionName },
              label: `${s.className}-${s.sectionName}`,
            }))
        const sent: { id: string; next: NextStep; audience: string }[] = []
        let recipients = 0
        for (const { audience, label } of audiences) {
          const created = await createCircular(
            scope,
            { clock, files, recipientKey: messaging.recipientKey, enqueue: jobs.enqueue },
            {
              title: `Parent-teacher meeting: ${day}`,
              body:
                `Dear parent, the parent-teacher meeting${label ? ` for Class ${label}` : ''} is on ${when}. ` +
                `Book a ${setup.slot_minutes}-minute slot with the class teacher from Inbox → Calendar in the app.`,
              audience,
              channels: ['push', 'whatsapp'],
            },
            { userId: session.userId, name },
          )
          await audit(scope, auditContextOf(c), 'circular.sent', { type: 'circular', id: created.row.id }, null, {
            title: created.row.title,
            audience: created.row.audience_label,
            channels: created.row.channels.join(','),
            recipients: created.recipients,
            event: eventId,
          })
          sent.push({ id: created.row.id, next: created.next, audience: created.row.audience_label })
          recipients += created.recipients
        }
        const invitedAt = clock.now()
        await markInvited(scope, setup.id, invitedAt)
        await audit(
          scope,
          auditContextOf(c),
          'ptm.invites_sent',
          { type: 'calendar_event', id: eventId },
          { invitedAt: setup.base.invitedAt },
          { circulars: sent.length, recipients },
        )
        const result: PtmInvitesResult = {
          eventId,
          circularIds: sent.map((s) => s.id),
          audiences: sent.map((s) => s.audience),
          recipients,
          invitedAt: invitedAt.toISOString(),
        }
        await completeIdempotentIn(c, scope.tx, 200, result)
        return { body: result, sent }
      })
      // Without a running job queue, each circular's messages go to the gateway here, after the commit.
      for (const circular of sent.filter((s) => s.next === 'inline')) {
        await dispatchCircular(circularDeps(c), session.schoolId, circular.id).catch(async (error: unknown) => {
          c.var.log.error({ err: error, circularId: circular.id }, 'PTM invite dispatch failed')
          await settleDispatch(circularDeps(c), session.schoolId, circular.id).catch(() => undefined)
        })
      }
      return c.json(body)
    },
  )

  r.post(
    '/ptm/:eventId/bookings',
    permission('communication.edit'),
    BOOK_LIMIT,
    idempotent(),
    validate('param', byEventId),
    validate('json', bookPtmBody),
    async (c) => {
      const { eventId } = c.req.valid('param')
      const input = c.req.valid('json')
      const principal = await principalOf(c)
      if (principal.role !== 'parent') throw new AppError('forbidden', 'PTM slots are booked by parents.')
      await authorize(c, 'communication.edit', { studentId: input.studentId })
      const phone = (await findUserById(c.var.deps.db, principal.userId))?.phone
      if (!phone) throw new AppError('forbidden', "You don't have permission to do that.")
      const { clock } = c.var.deps
      const body = await withSchoolFor(c, async (scope) => {
        const guardian = await guardianFor(scope, phone, input.studentId)
        if (!guardian) throw new AppError('forbidden', "You don't have permission to do that.")
        const now = await businessNow(scope, clock)
        const booking = await bookSlot(
          scope,
          { eventId, ...input, guardianId: guardian.id, userId: principal.userId },
          now,
        )
        await audit(scope, auditContextOf(c), 'ptm.booked', { type: 'ptm_booking', id: booking.id }, null, {
          eventId,
          studentId: input.studentId,
          staffId: input.staffId,
          time: input.time,
        })
        const ptm = (await familyPtms(scope, principal.childIds)).find((p) => p.eventId === eventId)!
        await completeIdempotentIn(c, scope.tx, 201, ptm)
        return ptm
      })
      return c.json(body, 201)
    },
  )

  return r
}
