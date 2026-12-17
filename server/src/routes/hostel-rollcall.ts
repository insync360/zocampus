// The night roll call (Hostel, Task 10; docs/superpowers/specs/2026-12-16-hostel-design.md "Night roll call"). The
// contract is shared/hostel-rollcall.ts; the rules are src/hostel/rollcall*.ts. Every route needs the school's Hostel
// module on (409 module_unavailable).
//
//   GET  /hostel/rollcalls?night=                    hostel.view              the night's overview (tonight by
//                                                                             default): each building taken or not,
//                                                                             counts, absentees; a warden's buildings
//   GET  /hostel/rollcalls/:buildingId/:night        hostel.view              the building's boarders that night by
//                                                                             floor, each with its mark and onLeave
//   PUT  /hostel/rollcalls/:buildingId/:night        hostel.rollcall.take     the warden's marks (and submit): until
//                                                                             06:00 IST next morning (409
//                                                                             rollcall_closed), an offline phone's
//                                                                             recorded time trusted within bounds;
//                                                                             clientId replays change nothing (audited)
//   POST /hostel/rollcalls/:buildingId/:night/correct hostel.rollcall.correct the admin's change, with a reason
//                                                                             (audited, one row per boarder changed)
//   PUT  /hostel/rollcall-settings                   hostel.rollcall.correct the school's "roll call expected by"
//                                                                             time (Task 12; audited)
//
// School-wide readers (the office, not a warden) also get each mark's syncedLate and the night's corrections
// (src/hostel/rollcall-office.ts). The overview names the "expected by" time (22:00 unless the admin set another).
//
// A submitted roll call's absent boarders' parents hear (bell + push; src/hostel/rollcall-notify.ts), once per night.
// Building-scoped checks name the building (authorize(c, action, { buildingId })), so a warden removed from the
// building (hostel_wardens) gets 403, a replay from their phone included.
import type { Context } from 'hono'
import { Hono } from 'hono'
import { z } from 'zod'
import { can } from '@shared/permissions'
import {
  nightOf,
  rollcallCorrectBody,
  rollcallMarksBody,
  rollcallSettingsBody,
  rollcallSummaryQuery,
  type ApiRollcallSettings,
  type ApiRollcallSummary,
  type ApiRollcallWrite,
} from '@shared/hostel-rollcall'
import { audit, auditContextOf } from '../audit/audit'
import { findUserById } from '../auth/users'
import { queueStaffPush } from '../hr/notify'
import { requireHostelOn } from '../hostel/gate'
import { correctMarks, writeWardenMarks, type RollcallActor, type RollcallChange } from '../hostel/rollcall'
import { noticeHostelAbsences } from '../hostel/rollcall-notify'
import { readRollcallForOffice, rollcallByOn, setRollcallBy } from '../hostel/rollcall-office'
import { readRollcall, summarizeNight } from '../hostel/rollcall-read'
import { completeIdempotentIn, idempotent } from '../http/idempotency'
import { authorize, authorizeList, permission, withSchoolFor } from '../http/permission'
import type { AppEnv } from '../http/types'
import { validate, type ValidationIssue } from '../http/validate'
import { AppError } from '../lib/errors'
import { pushAfter } from './hr-leave'

const VIEW = 'hostel.view'
const TAKE = 'hostel.rollcall.take'
const CORRECT = 'hostel.rollcall.correct'

const rollcallParams = z.object({ buildingId: z.uuid(), night: z.iso.date() })

/** "Away with permission" without a note is 422 note_required; a correction without a reason 422 reason_required. */
const refuseMarks = (issues: ValidationIssue[]) =>
  issues.some((i) => /^marks\.\d+\.note$/.test(i.path) && i.code === 'custom')
    ? new AppError('note_required', 'Say why the boarder is away with permission (1-200 characters).')
    : undefined
const refuseCorrection = (issues: ValidationIssue[]) =>
  issues.some((i) => i.path === 'reason')
    ? new AppError('reason_required', 'Give a reason for the correction (1-500 characters).')
    : refuseMarks(issues)

async function actorOf(c: Context<AppEnv>, fallback: string): Promise<RollcallActor> {
  const { actorId } = auditContextOf(c)
  const name = (await findUserById(c.var.deps.db, actorId))?.name?.trim()
  return { userId: actorId, name: name || fallback }
}

/** The audit's view of a change: marks before and after by student (never the notes). */
const auditView = (change: RollcallChange) => ({
  before: { status: change.statusBefore, marks: change.before },
  after: { status: change.status, marks: change.after },
})

export function hostelRollcallRoutes() {
  const r = new Hono<AppEnv>()

  r.get('/hostel/rollcalls', permission(VIEW), validate('query', rollcallSummaryQuery), async (c) => {
    const night = c.req.valid('query').night ?? nightOf(c.var.deps.clock.now())
    const list = await authorizeList(c, VIEW)
    const body = await withSchoolFor(c, async (scope): Promise<ApiRollcallSummary> => {
      await requireHostelOn(scope)
      const buildingIds = 'buildingIds' in list ? list.buildingIds : undefined
      return {
        night,
        rollcallBy: await rollcallByOn(scope),
        buildings: await summarizeNight(scope, night, buildingIds),
      }
    })
    return c.json(body)
  })

  r.get('/hostel/rollcalls/:buildingId/:night', permission(VIEW), validate('param', rollcallParams), async (c) => {
    const { buildingId, night } = c.req.valid('param')
    const body = await withSchoolFor(c, async (scope) => {
      await requireHostelOn(scope)
      const principal = await authorize(c, VIEW, { buildingId })
      // Whole-school readers (not a warden, held on their own buildings only) see the office's view.
      const read = can(principal, VIEW) ? readRollcallForOffice : readRollcall
      return read(scope, c.var.deps.clock.now(), buildingId, night)
    })
    return c.json(body)
  })

  r.put(
    '/hostel/rollcalls/:buildingId/:night',
    permission(TAKE),
    idempotent(),
    validate('param', rollcallParams),
    validate('json', rollcallMarksBody, { refuse: refuseMarks }),
    async (c) => {
      const { buildingId, night } = c.req.valid('param')
      const input = c.req.valid('json')
      const { clock, jobs } = c.var.deps
      const actor = await actorOf(c, 'Warden')
      const { body, queued, ids } = await withSchoolFor(c, async (scope) => {
        await requireHostelOn(scope)
        // The warden's own buildings only (403 for anyone removed from it since, a replay included).
        await authorize(c, TAKE, { buildingId })
        const change = await writeWardenMarks(scope, clock, buildingId, night, input, actor)
        if (!change.replayed) {
          await audit(
            scope,
            auditContextOf(c),
            'hostel_rollcall.mark',
            { type: 'hostel_rollcall', id: change.rollcallId },
            auditView(change).before,
            {
              ...auditView(change).after,
              night,
              buildingId,
              clientId: input.clientId,
              recordedAt: input.recordedAt ?? null,
              stale: change.stale,
            },
          )
        }
        const ids = change.status === 'submitted' ? await noticeHostelAbsences(scope, clock, change.rollcallId) : []
        const queued = await queueStaffPush(scope, jobs.enqueue, ids)
        const body: ApiRollcallWrite = {
          ...(await readRollcall(scope, clock.now(), buildingId, night)),
          replayed: change.replayed,
          stale: change.stale,
        }
        await completeIdempotentIn(c, scope.tx, 200, body)
        return { body, queued, ids }
      })
      await pushAfter(c, queued, ids)
      return c.json(body)
    },
  )

  r.post(
    '/hostel/rollcalls/:buildingId/:night/correct',
    permission(CORRECT),
    idempotent(),
    validate('param', rollcallParams),
    validate('json', rollcallCorrectBody, { refuse: refuseCorrection }),
    async (c) => {
      const { buildingId, night } = c.req.valid('param')
      const input = c.req.valid('json')
      const { clock, jobs } = c.var.deps
      const actor = await actorOf(c, 'Admin')
      const { body, queued, ids } = await withSchoolFor(c, async (scope) => {
        await requireHostelOn(scope)
        await authorize(c, CORRECT, { buildingId })
        const change = await correctMarks(scope, clock, buildingId, night, input, actor)
        await audit(
          scope,
          auditContextOf(c),
          'hostel_rollcall.correct',
          { type: 'hostel_rollcall', id: change.rollcallId },
          auditView(change).before,
          {
            ...auditView(change).after,
            night,
            buildingId,
            reason: input.reason.trim(),
          },
        )
        const ids = await noticeHostelAbsences(scope, clock, change.rollcallId)
        const queued = await queueStaffPush(scope, jobs.enqueue, ids)
        const body = await readRollcallForOffice(scope, clock.now(), buildingId, night)
        await completeIdempotentIn(c, scope.tx, 200, body)
        return { body, queued, ids }
      })
      await pushAfter(c, queued, ids)
      return c.json(body)
    },
  )

  r.put(
    '/hostel/rollcall-settings',
    permission(CORRECT, { scope: 'school-only' }),
    idempotent(),
    validate('json', rollcallSettingsBody),
    async (c) => {
      const { rollcallBy } = c.req.valid('json')
      const body = await withSchoolFor(c, async (scope): Promise<ApiRollcallSettings> => {
        await requireHostelOn(scope)
        await authorize(c, CORRECT)
        const before = await setRollcallBy(scope, rollcallBy)
        await audit(
          scope,
          auditContextOf(c),
          'hostel_rollcall.settings',
          { type: 'school', id: scope.schoolId },
          { rollcallBy: before },
          { rollcallBy },
        )
        const result = { rollcallBy }
        await completeIdempotentIn(c, scope.tx, 200, result)
        return result
      })
      return c.json(body)
    },
  )

  return r
}
