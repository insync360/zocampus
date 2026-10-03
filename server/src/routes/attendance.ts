// Student attendance registers (Prompt 13; PRD ATT-1, ATT-2, ATT-3). The contract is shared/attendance.ts.
//
//   GET  /attendance/registers/open             attendance.view   a register to mark or show: roster, the register if
//                                                                  submitted, the morning's marks, where each starts
//   GET  /attendance/registers                  attendance.view   Page<ApiRegisterSummary> between two dates, newest
//                                                                  first (history, Teacher Today's pills)
//   GET  /attendance/registers/:id              attendance.view   ApiRegister with marks and corrections
//   POST /attendance/registers                  attendance.edit   submit: 201 ApiRegister (audited); 409 if someone
//                                                                  already submitted it; a resend of the same
//                                                                  submission gets the register back
//   POST /attendance/registers/:id/corrections  attendance.edit   correct with a reason: ApiRegister (audited)
//
// Scope: a teacher (own sections) marks and reads every register of her class-teacher sections. Elsewhere she marks
// and corrects the period registers of periods she takes that day (her lessons by the timetable, or her cover:
// src/attendance/teaching.ts), reads the period registers of sections she teaches, and reads and corrects the
// registers she submitted; the morning register is the class teacher's only. A scoped role gets 403 for a section or
// register outside its scope whether or not it exists; whole-school roles get 404 for a missing one.
// Writes are idempotent (the Idempotency-Key is also kept on the register, so a phone's late resend still finds it)
// and audited in the write's transaction.
import type { Context } from 'hono'
import { Hono } from 'hono'
import { can, type Action, type PermissionRecord, type RecordState } from '@shared/permissions'
import { audit, auditContextOf } from '../audit/audit'
import { principalOf } from '../auth/principal'
import { findUserById } from '../auth/users'
import type { SchoolScope } from '../db/school-scope'
import { completeIdempotentIn, idempotent } from '../http/idempotency'
import { authorize, authorizeList, permission, withSchoolFor, type ListScope } from '../http/permission'
import type { AppEnv } from '../http/types'
import { validate } from '../http/validate'
import type { Clock } from '../lib/clock'
import { AppError } from '../lib/errors'
import { approvedLeave, type ApprovedLeaveSource } from '../attendance/leave'
import { isDemoSchool, takesPeriod, taughtSectionIds } from '../attendance/teaching'
import { attendanceActor, correctRegister, registerAuditView, submitRegister } from '../attendance/register-writes'
import { correctionNeedsAlert, enqueueRegisterAlert, submissionNeedsAlert } from '../attendance/absences'
import {
  getRegister,
  listRegisters,
  openRegister,
  registerAt,
  registerRef,
  registerSection,
  type RegisterFilter,
  type RegisterRef,
  type RegisterSectionInfo,
} from '../attendance/registers'
import { readSchool } from './students'
import {
  byRegisterId,
  correctRegisterBody,
  openRegisterQuery,
  registerListQuery,
  submitRegisterBody,
} from './attendance-schemas'

/** A register's place: its section, date and period, and who submitted it if it was. */
interface Slot {
  sectionId: string
  date: string
  period: number | null
  submittedByStaffId?: string | null
}

/**
 * What a register is for the scope check. Its section, for whole-school roles and a class teacher. For a teacher
 * outside her class-teacher sections, her own record when the register is hers: one she submitted, or a period she
 * takes that day (her lesson by the timetable, or her cover; `src/attendance/teaching.ts`). The morning register is
 * the class teacher's only.
 */
async function slotRecord(
  c: Context<AppEnv>,
  scope: SchoolScope,
  action: Action,
  slot: Slot,
): Promise<PermissionRecord> {
  const bySection: PermissionRecord = { sectionId: slot.sectionId }
  const principal = await principalOf(c)
  if (can(principal, action, bySection) || !principal.staffId || principal.scope !== 'own_sections') return bySection
  const mine: PermissionRecord = { staffId: principal.staffId }
  if (slot.submittedByStaffId && slot.submittedByStaffId === principal.staffId) return mine
  if (slot.period === null) return bySection
  const how = await takesPeriod(scope, principal.staffId, slot.sectionId, slot.date, slot.period)
  // A cover is for its date. A lesson is marked on its day: the timetable has no history, so it can't say who taught
  // an earlier week's period (the demo runs on the mock's fixed date). Reading stays open, below.
  if (how === 'cover') return mine
  if (how === 'lesson') {
    const today = c.var.deps.clock.todayIST()
    if (action !== 'attendance.edit' || slot.date === today || (await isDemoSchool(scope))) return mine
  }
  // Reading: any period register of a section she teaches (the history lists them).
  if (action === 'attendance.view' && (await taughtSectionIds(scope, principal.staffId)).includes(slot.sectionId)) {
    return mine
  }
  return bySection
}

const slotOf = (ref: RegisterRef): Slot => ({
  sectionId: ref.sectionId,
  date: ref.date,
  period: ref.period,
  submittedByStaffId: ref.submittedByStaffId,
})

/** Checks `action` on a register slot of a section (403 for a scoped role either way), then 404s a missing section. */
async function checkSection(
  c: Context<AppEnv>,
  scope: SchoolScope,
  action: Action,
  slot: Slot,
): Promise<RegisterSectionInfo> {
  const section = await registerSection(scope, slot.sectionId)
  await authorize(c, action, await slotRecord(c, scope, action, slot))
  if (!section) throw new AppError('not_found', 'No such section.')
  return section
}

/**
 * Checks `action` on a register (403 for a scoped role either way), then 404s a missing one. `state` (corrections):
 * the register's state for can(), so a locked one is corrected only by a role that may also approve.
 */
async function checkRegister(
  c: Context<AppEnv>,
  scope: SchoolScope,
  action: Action,
  id: string,
  state?: (ref: RegisterRef) => Promise<RecordState>,
): Promise<RegisterRef> {
  const ref = await registerRef(scope, id)
  if (!ref) {
    // Whole-school roles learn it's missing; a scoped role gets the same 403 as for a register it can't see.
    await authorize(c, action, { sectionId: null })
    throw new AppError('not_found', 'No such register.')
  }
  const record = await slotRecord(c, scope, action, slotOf(ref))
  await authorize(c, action, state ? { ...record, state: await state(ref) } : record)
  return ref
}

/**
 * A register from an earlier day is locked (ATT-3, as the app's "Edit today only"): a teacher corrects only today's;
 * the admin, who may also approve attendance, corrects any. Today is the IST date of the injected clock. The demo school
 * runs on the mock's fixed date (10 September 2026), so its registers are never "earlier".
 */
async function correctionState(scope: SchoolScope, clock: Clock, ref: RegisterRef): Promise<RecordState> {
  if (ref.date >= clock.todayIST()) return 'open'
  return (await isDemoSchool(scope)) ? 'open' : 'locked'
}

/** Whether the caller may mark this slot (a whole-school role, its class teacher, or her period that day). */
async function mayMark(c: Context<AppEnv>, scope: SchoolScope, slot: Slot): Promise<boolean> {
  return can(await principalOf(c), 'attendance.edit', await slotRecord(c, scope, 'attendance.edit', slot))
}

/** The name on the signed-in person's account (for someone with no staff record here). */
async function accountNameOf(c: Context<AppEnv>): Promise<string> {
  return (await findUserById(c.var.deps.db, auditContextOf(c).actorId))?.name ?? ''
}

async function registerFilter(c: Context<AppEnv>, db: SchoolScope, scope: ListScope): Promise<RegisterFilter> {
  if ('all' in scope) return { all: true }
  const principal = await principalOf(c)
  if ('sectionIds' in scope) {
    // Her class-teacher sections, the registers she submitted, and the period registers of sections she teaches.
    const taught = principal.staffId ? await taughtSectionIds(db, principal.staffId) : []
    return { sectionIds: scope.sectionIds, staffId: principal.staffId, taughtSectionIds: taught }
  }
  if ('staffId' in scope) return { sectionIds: [], staffId: scope.staffId }
  // Parents see attendance through their children's days (Prompt 14), not registers.
  return { none: true }
}

export function attendanceRoutes() {
  const r = new Hono<AppEnv>()

  r.get(
    '/attendance/registers/open',
    permission('attendance.view'),
    validate('query', openRegisterQuery),
    async (c) => {
      const query = c.req.valid('query')
      const period = query.period ?? null
      const body = await readSchool(c, async (scope) => {
        // A submitted register is checked as a register (its section, or the caller's own submission); an unmarked one
        // as its section, which the caller must be able to mark.
        const existing = await registerAt(scope, query.sectionId, query.date, period)
        let section: RegisterSectionInfo | null
        if (existing) {
          await authorize(c, 'attendance.view', await slotRecord(c, scope, 'attendance.view', slotOf(existing)))
          section = await registerSection(scope, query.sectionId)
        } else {
          section = await checkSection(c, scope, 'attendance.view', {
            sectionId: query.sectionId,
            date: query.date,
            period,
          })
        }
        if (!section) throw new AppError('not_found', 'No such section.')
        // The morning register (who was absent or on leave) goes only to someone who may mark this register: a
        // teacher reading a period of a section she teaches, but not hers, doesn't see the class teacher's morning.
        const slot = { sectionId: query.sectionId, date: query.date, period }
        const withMorning = period === null || (await mayMark(c, scope, slot))
        // The family's own words (the leave note) go only to someone who may mark it, like the morning's marks; a
        // teacher reading another teacher's period sees that the student is on leave, and why, not the note.
        const leave: ApprovedLeaveSource = (await mayMark(c, scope, slot))
          ? approvedLeave
          : async (s, ids, d) => (await approvedLeave(s, ids, d)).map((l) => ({ ...l, note: null }))
        return openRegister(scope, section, query.date, period, leave, withMorning)
      })
      return c.json(body)
    },
  )

  r.get('/attendance/registers', permission('attendance.view'), validate('query', registerListQuery), async (c) => {
    const query = c.req.valid('query')
    const listScope = await authorizeList(c, 'attendance.view')
    const page = await readSchool(c, async (scope) =>
      listRegisters(scope, {
        from: query.from,
        to: query.to,
        sectionId: query.sectionId,
        filter: await registerFilter(c, scope, listScope),
        page: query.page,
        limit: query.limit,
      }),
    )
    return c.json(page)
  })

  r.get('/attendance/registers/:id', permission('attendance.view'), validate('param', byRegisterId), async (c) => {
    const { id } = c.req.valid('param')
    const register = await readSchool(c, async (scope) => {
      await checkRegister(c, scope, 'attendance.view', id)
      return getRegister(scope, id)
    })
    return c.json(register)
  })

  r.post(
    '/attendance/registers',
    permission('attendance.edit'),
    idempotent(),
    validate('json', submitRegisterBody),
    async (c) => {
      const input = c.req.valid('json')
      const { clock } = c.var.deps
      const key = c.var.idempotencyClaim?.key
      if (!key) throw new AppError('idempotency_key_required', 'Send an Idempotency-Key with every submission.')
      const accountName = await accountNameOf(c)
      const { register, created } = await withSchoolFor(c, async (scope) => {
        // A resend of her own submission finds its register even if her timetable or cover changed since.
        const existing = await registerAt(scope, input.sectionId, input.date, input.period)
        const section = await checkSection(c, scope, 'attendance.edit', {
          sectionId: input.sectionId,
          date: input.date,
          period: input.period,
          submittedByStaffId: existing?.submittedByStaffId ?? null,
        })
        const actor = await attendanceActor(scope, auditContextOf(c).actorId, accountName)
        const result = await submitRegister(scope, clock, actor, section, input, key)
        if (result.created) {
          await audit(
            scope,
            auditContextOf(c),
            'attendance.submit',
            { type: 'attendance_register', id: result.register.id },
            null,
            registerAuditView(result.register),
          )
          // Prompt 15 (ATT-8): the absent alert, in this transaction. A resend (created false) queues nothing again.
          if (submissionNeedsAlert(input.marks)) {
            await enqueueRegisterAlert(c.var.deps, c.var.log, scope, result.register.id)
          }
        }
        await completeIdempotentIn(c, scope.tx, result.created ? 201 : 200, result.register)
        return result
      })
      return c.json(register, created ? 201 : 200)
    },
  )

  r.post(
    '/attendance/registers/:id/corrections',
    permission('attendance.edit'),
    idempotent(),
    validate('param', byRegisterId),
    validate('json', correctRegisterBody),
    async (c) => {
      const { id } = c.req.valid('param')
      const input = c.req.valid('json')
      const { clock } = c.var.deps
      const accountName = await accountNameOf(c)
      const register = await withSchoolFor(c, async (scope) => {
        const ref = await checkRegister(c, scope, 'attendance.edit', id, (r) => correctionState(scope, clock, r))
        const actor = await attendanceActor(scope, auditContextOf(c).actorId, accountName)
        const result = await correctRegister(scope, clock, actor, ref, input)
        await audit(
          scope,
          auditContextOf(c),
          'attendance.correct',
          { type: 'attendance_register', id },
          { marks: Object.fromEntries(result.changes.map((ch) => [ch.studentId, ch.from])) },
          {
            marks: Object.fromEntries(result.changes.map((ch) => [ch.studentId, ch.to])),
            reason: input.reason,
            section: result.register.section.label,
            registerDate: result.register.date,
            period: result.register.period,
          },
        )
        // Prompt 15: someone newly marked absent gets the alert (the job's daily dedupe skips anyone already told).
        if (correctionNeedsAlert(result.changes)) await enqueueRegisterAlert(c.var.deps, c.var.log, scope, id)
        await completeIdempotentIn(c, scope.tx, 200, result.register)
        return result.register
      })
      return c.json(register)
    },
  )

  return r
}
