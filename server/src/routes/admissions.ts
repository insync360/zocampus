// Admissions leads on real data (native app Phase 4, lane A1). The contract is shared/admissions-field.ts; the rules
// are src/admissions/leads.ts. Every route needs the school's Admissions module on (409 module_unavailable).
//
//   GET   /admissions/leads              office (admissions.leads.work) or field   a page of leads, newest first; a
//                                                                                    field person's own only
//   GET   /admissions/leads/:id          office or field (own)                     one lead
//   POST  /admissions/leads              office or field                           add a lead (audited); 409
//                                                                                    duplicate_lead for the same family
//                                                                                    this year (a Lost one reopens)
//   PATCH /admissions/leads/:id          office or field (own)                     change it (audited); the field
//                                                                                    moves stages only as fieldMayMove
//   POST  /admissions/leads/:id/notes    office or field (own)                     add a note
//   POST  /admissions/leads/assign       admissions.leads.assign                   owner for many (audited each)
//   GET   /admissions/assignees          admissions.leads.assign                   who can own leads
//   PUT   /admissions/staff/:id/field    admissions.field.manage                   the "Admissions visits" switch
//                                                                                    (audited)
//
// "Office or field" routes are gated signed_in and decide in the handler, since either of two actions lets one in:
// can(admissions.leads.work) for the office, can(admissions.field.visit) on the caller's own staff record for the
// field (a sales executive, or anyone whose switch is on). Anyone else is 403. The visit routes (lane A2) live in
// routes/admissions-visits.ts and mount beside these. Lane A2 also: GET /leads/:id gives a field person a read-only
// view of a lead they visited but don't own, and an assign tells each new field owner once ("New families to visit").
import type { Context } from 'hono'
import { Hono } from 'hono'
import { assignBody, leadCreateBody, leadNoteBody, leadPatchBody, staffFieldBody } from '@shared/admissions-field'
import {
  addNote,
  assignees,
  assignLeads,
  createLead,
  leadActorOf,
  leadAuditView,
  listLeads,
  ownerChanges,
  requireAdmissionsOn,
  setStaffField,
  updateLead,
  visibleLead,
  type LeadActor,
} from '../admissions/leads'
import { noticeLeadsAssigned } from '../admissions/notify'
import { visitedLead } from '../admissions/visit-reads'
import { audit, auditContextOf } from '../audit/audit'
import { principalOf } from '../auth/principal'
import { decodeCursor } from '../http/cursor'
import { completeIdempotentIn, idempotent } from '../http/idempotency'
import { authorize, permission, withSchoolFor } from '../http/permission'
import type { AppEnv } from '../http/types'
import { validate } from '../http/validate'
import { queueStaffPush } from '../hr/notify'
import { AppError } from '../lib/errors'
import { byId, leadListQuery } from './admissions-schemas'
import { pushAfter } from './hr-leave'

/** The caller as a lead worker: office, field, or 403. */
async function leadActor(c: Context<AppEnv>): Promise<LeadActor> {
  const principal = await principalOf(c)
  const actor = leadActorOf(principal)
  if (!actor.office && !actor.field) throw new AppError('forbidden', "You don't have permission to do that.")
  // A field person's reach is their own staff record: record the check the permission gate would otherwise ask for.
  if (actor.field && principal.staffId) await authorize(c, 'admissions.field.visit', { staffId: principal.staffId })
  return actor
}

export function admissionsRoutes() {
  const r = new Hono<AppEnv>()

  r.get('/admissions/leads', permission('signed_in'), validate('query', leadListQuery), async (c) => {
    const q = c.req.valid('query')
    const actor = await leadActor(c)
    const { cursor, ...filter } = q
    const page = await withSchoolFor(c, async (scope) => {
      await requireAdmissionsOn(scope)
      return listLeads(scope, actor, { ...filter, ...(cursor ? { cursor: decodeCursor(cursor) } : {}) })
    })
    return c.json(page)
  })

  r.get('/admissions/leads/:id', permission('signed_in'), validate('param', byId), async (c) => {
    const { id } = c.req.valid('param')
    const actor = await leadActor(c)
    const lead = await withSchoolFor(c, async (scope) => {
      await requireAdmissionsOn(scope)
      try {
        return await visibleLead(scope, actor, id)
      } catch (error) {
        // A field person who visited someone else's lead sees it read-only (lane A2, review M6); nothing else of it.
        if (error instanceof AppError && error.code === 'not_found' && actor.field && !actor.office) {
          return visitedLead(scope, actor.staffId, id)
        }
        throw error
      }
    })
    return c.json(lead)
  })

  r.post('/admissions/leads', permission('signed_in'), idempotent(), validate('json', leadCreateBody), async (c) => {
    const input = c.req.valid('json')
    const actor = await leadActor(c)
    const { clock } = c.var.deps
    const ctx = auditContextOf(c)
    const lead = await withSchoolFor(c, async (scope) => {
      await requireAdmissionsOn(scope)
      const { lead, reopened, before } = await createLead(scope, clock, actor, input)
      await audit(
        scope,
        ctx,
        reopened ? 'admission_lead.reopen' : 'admission_lead.create',
        { type: 'admission_lead', id: lead.id },
        before,
        leadAuditView(lead),
      )
      await completeIdempotentIn(c, scope.tx, 201, lead)
      return lead
    })
    return c.json(lead, 201)
  })

  r.patch(
    '/admissions/leads/:id',
    permission('signed_in'),
    idempotent(),
    validate('param', byId),
    validate('json', leadPatchBody),
    async (c) => {
      const { id } = c.req.valid('param')
      const patch = c.req.valid('json')
      const actor = await leadActor(c)
      const { clock } = c.var.deps
      const ctx = auditContextOf(c)
      const after = await withSchoolFor(c, async (scope) => {
        await requireAdmissionsOn(scope)
        const { before, after } = await updateLead(scope, clock, actor, id, patch)
        await audit(
          scope,
          ctx,
          before.stage !== after.stage ? 'admission_lead.stage' : 'admission_lead.update',
          { type: 'admission_lead', id },
          leadAuditView(before),
          leadAuditView(after),
        )
        await completeIdempotentIn(c, scope.tx, 200, after)
        return after
      })
      return c.json(after)
    },
  )

  r.post(
    '/admissions/leads/:id/notes',
    permission('signed_in'),
    idempotent(),
    validate('param', byId),
    validate('json', leadNoteBody),
    async (c) => {
      const { id } = c.req.valid('param')
      const { text } = c.req.valid('json')
      const actor = await leadActor(c)
      const { clock } = c.var.deps
      const lead = await withSchoolFor(c, async (scope) => {
        await requireAdmissionsOn(scope)
        const lead = await addNote(scope, clock, actor, id, text)
        await completeIdempotentIn(c, scope.tx, 201, lead)
        return lead
      })
      return c.json(lead, 201)
    },
  )

  r.post(
    '/admissions/leads/assign',
    permission('admissions.leads.assign', { scope: 'school-only' }),
    idempotent(),
    validate('json', assignBody),
    async (c) => {
      const { leadIds, ownerId } = c.req.valid('json')
      const { clock, jobs } = c.var.deps
      const ctx = auditContextOf(c)
      const {
        body: leads,
        queued,
        ids,
      } = await withSchoolFor(c, async (scope) => {
        await requireAdmissionsOn(scope)
        const changes = await assignLeads(scope, clock, leadIds, ownerId)
        // A lead already theirs: nothing changed, nothing to audit (review M2).
        for (const { before, after } of ownerChanges(changes)) {
          await audit(
            scope,
            ctx,
            'admission_lead.assign',
            { type: 'admission_lead', id: after.id },
            { ownerId: before.ownerId },
            { ownerId: after.ownerId },
          )
        }
        // The new owner hears once per call ("New families to visit: N"), field people only (lane A2).
        const ids = await noticeLeadsAssigned(scope, clock, changes, c.var.requestId)
        const queued = await queueStaffPush(scope, jobs.enqueue, ids)
        const body = { leads: changes.map((ch) => ch.after) }
        await completeIdempotentIn(c, scope.tx, 200, body)
        return { body, queued, ids }
      })
      await pushAfter(c, queued, ids)
      return c.json(leads)
    },
  )

  r.get('/admissions/assignees', permission('admissions.leads.assign', { scope: 'school-only' }), async (c) => {
    const list = await withSchoolFor(c, async (scope) => {
      await requireAdmissionsOn(scope)
      return assignees(scope)
    })
    return c.json(list)
  })

  r.put(
    '/admissions/staff/:id/field',
    permission('admissions.field.manage', { scope: 'school-only' }),
    idempotent(),
    validate('param', byId),
    validate('json', staffFieldBody),
    async (c) => {
      const { id } = c.req.valid('param')
      const { on } = c.req.valid('json')
      const { clock } = c.var.deps
      const ctx = auditContextOf(c)
      const result = await withSchoolFor(c, async (scope) => {
        await requireAdmissionsOn(scope)
        const { before, unassignedIds, ...result } = await setStaffField(scope, clock, id, on)
        const unassigned = unassignedIds.length
        await audit(scope, ctx, 'staff.admissions_field', { type: 'staff', id }, before, {
          on: result.on,
          unassigned,
        })
        // Each lead sent back to Unassigned gets its own entry, so its history shows who had it (review I3).
        for (const leadId of unassignedIds) {
          await audit(
            scope,
            ctx,
            'admission_lead.assign',
            { type: 'admission_lead', id: leadId },
            { ownerId: id },
            { ownerId: null, reason: 'field_switch_off' },
          )
        }
        const body = { staffId: id, ...result, unassigned }
        await completeIdempotentIn(c, scope.tx, 200, body)
        return body
      })
      return c.json(result)
    },
  )

  return r
}
