// Admissions visits, photos and the scoreboard (native app Phase 4, lane A2). The contract is
// shared/admissions-field.ts; the rules are src/admissions/visits.ts, photos.ts and scoreboard.ts. Every route needs the
// school's Admissions module on (409 module_unavailable).
//
//   POST /admissions/visits/upload       field (or switched off with visits queued)  a signed PUT link for the photo
//   POST /admissions/visits              field; see visitAccess                      record a visit (Idempotency-Key:
//                                                                                     the outbox id); 201, or 200 for
//                                                                                     a visit already recorded
//   GET  /admissions/leads/:id/visits    office or field                             a lead's visits, newest first
//   GET  /admissions/visits              office or field (own)                       one IST day's visits, in order
//   GET  /admissions/visits/:id/photo    admissions.visits.view                      a 5-minute link (audited)
//   GET  /admissions/scoreboard          admissions.scoreboard.view                  ScoreRow[] for a date range
//
// "Field" routes are gated signed_in and decide in the handler, as the lead routes do: the switch-off rule lets a
// person without admissions.field.visit still send a visit captured before their switch went off (403
// field_access_removed otherwise; forbidden for someone who never recorded visits) and read their own past visits. Coordinates go only to admissions.visits.view (never front office) and to the
// person who recorded the visit. Request bodies are never logged (they hold a family's phone and place).
import type { Context } from 'hono'
import { Hono } from 'hono'
import { visitBody, visitUploadBody } from '@shared/admissions-field'
import { can, type Principal } from '@shared/permissions'
import { leadActorOf, requireAdmissionsOn } from '../admissions/leads'
import { requestVisitPhotoUpload, visitPhotoLink } from '../admissions/photos'
import { scoreboard } from '../admissions/scoreboard'
import { leadVisits, listVisits, type VisitViewer } from '../admissions/visit-reads'
import { fieldOffAt, recordVisit, uploadAccess, type Visitor } from '../admissions/visits'
import { audit, auditContextOf } from '../audit/audit'
import { principalOf } from '../auth/principal'
import type { SchoolScope } from '../db/school-scope'
import { completeIdempotentIn, idempotent } from '../http/idempotency'
import { authorize, permission, withSchoolFor } from '../http/permission'
import type { AppEnv } from '../http/types'
import { validate, type ValidationIssue } from '../http/validate'
import { AppError, pgCodeOf } from '../lib/errors'
import { byId, scoreboardQuery, visitListQuery } from './admissions-schemas'

const forbidden = () => new AppError('forbidden', "You don't have permission to do that.")

/** A photo named without the parent's consent: 422 consent_required, not the usual 400. */
function consentRefusal(issues: ValidationIssue[]): AppError | undefined {
  if (!issues.some((i) => i.path === 'visit.photoUploadId' && i.code === 'custom')) return undefined
  return new AppError(
    'consent_required',
    'A photo needs the parent’s consent. Record their consent, or leave it out.',
    {
      details: issues,
    },
  )
}

/** The caller with a staff record, as someone who may record visits; their reach checked as the gate would. */
async function visitorPrincipal(c: Context<AppEnv>): Promise<Principal & { staffId: string }> {
  const principal = await principalOf(c)
  if (!principal.staffId) throw forbidden()
  const actor = leadActorOf(principal)
  if (actor.field) await authorize(c, 'admissions.field.visit', { staffId: principal.staffId })
  return principal as Principal & { staffId: string }
}

async function visitorIn(scope: SchoolScope, principal: Principal & { staffId: string }): Promise<Visitor> {
  return {
    userId: principal.userId,
    staffId: principal.staffId,
    fieldNow: leadActorOf(principal).field,
    offAt: await fieldOffAt(scope, principal.staffId),
  }
}

/**
 * Who is reading visits: the office, a field person, or someone whose switch went off (their own past visits,
 * read-only); anyone else 403. Runs inside the school transaction (the switch-off stamp is read there).
 */
async function viewerIn(c: Context<AppEnv>, scope: SchoolScope): Promise<VisitViewer> {
  const principal = await principalOf(c)
  const actor = leadActorOf(principal)
  if (actor.field && principal.staffId) await authorize(c, 'admissions.field.visit', { staffId: principal.staffId })
  const pastField =
    !actor.office && !actor.field && principal.staffId !== null
      ? (await fieldOffAt(scope, principal.staffId)) !== null
      : false
  if (!actor.office && !actor.field && !pastField) throw forbidden()
  return {
    staffId: principal.staffId,
    office: actor.office,
    viewPlaces: can(principal, 'admissions.visits.view'),
    field: actor.field,
    pastField,
  }
}

/** The one unique index a visit write can hit in a race: the same photo named by two visits at once. */
function photoTaken(error: unknown): boolean {
  return (
    pgCodeOf(error) === '23505' &&
    String(
      (error as { constraint?: unknown }).constraint ??
        (error as { cause?: { constraint?: unknown } }).cause?.constraint ??
        '',
    ).includes('admission_visits_photo_uidx')
  )
}

export function admissionsVisitRoutes() {
  const r = new Hono<AppEnv>()

  r.post('/admissions/visits/upload', permission('signed_in'), validate('json', visitUploadBody), async (c) => {
    const input = c.req.valid('json')
    const { clock, files } = c.var.deps
    const principal = await visitorPrincipal(c)
    // Nothing is written: the ticket is a link bound to this visitor, the type and the size.
    const ticket = await withSchoolFor(c, async (scope) => {
      await requireAdmissionsOn(scope)
      uploadAccess(await visitorIn(scope, principal))
      return requestVisitPhotoUpload(scope.schoolId, principal.staffId, input, { clock, files })
    })
    return c.json(ticket, 201)
  })

  r.post(
    '/admissions/visits',
    permission('signed_in'),
    idempotent(),
    validate('json', visitBody, { refuse: consentRefusal }),
    async (c) => {
      const input = c.req.valid('json')
      const { clock, files } = c.var.deps
      const ctx = auditContextOf(c)
      const principal = await visitorPrincipal(c)
      const deviceId = c.var.session?.deviceId ?? null
      try {
        const { result, status } = await withSchoolFor(c, async (scope) => {
          await requireAdmissionsOn(scope)
          const visitor = await visitorIn(scope, principal)
          const { result, replay } = await recordVisit(scope, { clock, files }, ctx, visitor, input, deviceId)
          const status = replay ? (200 as const) : (201 as const)
          await completeIdempotentIn(c, scope.tx, status, result)
          return { result, status }
        })
        return c.json(result, status)
      } catch (error) {
        if (photoTaken(error)) throw new AppError('conflict', 'That photo belongs to another visit.')
        throw error
      }
    },
  )

  r.get('/admissions/leads/:id/visits', permission('signed_in'), validate('param', byId), async (c) => {
    const { id } = c.req.valid('param')
    const visits = await withSchoolFor(c, async (scope) => {
      await requireAdmissionsOn(scope)
      return leadVisits(scope, await viewerIn(c, scope), id)
    })
    return c.json(visits)
  })

  r.get('/admissions/visits', permission('signed_in'), validate('query', visitListQuery), async (c) => {
    const q = c.req.valid('query')
    const date = q.date ?? c.var.deps.clock.todayIST()
    const visits = await withSchoolFor(c, async (scope) => {
      await requireAdmissionsOn(scope)
      return listVisits(scope, await viewerIn(c, scope), { ...(q.personId ? { personId: q.personId } : {}), date })
    })
    return c.json(visits)
  })

  r.get(
    '/admissions/visits/:id/photo',
    permission('admissions.visits.view', { scope: 'school-only' }),
    validate('param', byId),
    async (c) => {
      const { id } = c.req.valid('param')
      const { files } = c.var.deps
      const ctx = auditContextOf(c)
      const link = await withSchoolFor(c, async (scope) => {
        await requireAdmissionsOn(scope)
        const link = await visitPhotoLink(scope, id, files)
        // Seeing a child's photo is recorded, like opening any other personal file.
        await audit(scope, ctx, 'admission_visit.photo_viewed', { type: 'admission_visit', id }, null, { viewed: true })
        return link
      })
      return c.json(link)
    },
  )

  r.get(
    '/admissions/scoreboard',
    permission('admissions.scoreboard.view', { scope: 'school-only' }),
    validate('query', scoreboardQuery),
    async (c) => {
      const range = c.req.valid('query')
      const today = c.var.deps.clock.todayIST()
      const rows = await withSchoolFor(c, async (scope) => {
        await requireAdmissionsOn(scope)
        return scoreboard(scope, range, today)
      })
      return c.json(rows)
    },
  )

  return r
}
