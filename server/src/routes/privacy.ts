// Privacy, the guardian's side (Prompt 35; PRD CMP-1, CMP-2). Contract: shared/privacy.ts. The school's side is
// routes/privacy-school.ts.
//
//   GET  /privacy/contact                     signed_in     the school's grievance officer (Help), for everyone
//   GET  /privacy/me                          privacy.own   the notice version, the choices and what is still to answer
//   PUT  /privacy/me/consents                 privacy.own   answers the consent questions (agree, decline, withdraw)
//   GET  /privacy/me/requests                 privacy.own   the parent's own requests
//   POST /privacy/me/requests                 privacy.own   raises one: see, correct or erase data, or a complaint
//   POST /privacy/me/requests/:id/withdraw    privacy.own   takes an open request back
//   POST /privacy/me/requests/:id/export-link privacy.own   a five-minute link to the export of a "see my data" request
//
// WHO IS ASKING is the signed-in parent, and nobody else: the account's phone finds their guardian records, and those
// find their children (any status: a parent may ask about a child who has left). A request, an answer or a link for
// anyone else's child or guardian record is the same 404 as one that doesn't exist. privacy.own is a parent's action
// alone (shared/permissions.ts), so no staff role reaches these routes.
//
// A request's text is the parent's own words: it is never logged or audited (the audit entry has the kind and length).
import type { Context } from 'hono'
import { Hono } from 'hono'
import { type MyPrivacy, type PrivacyRequest } from '@shared/privacy'
import { CURRENT_NOTICE_VERSION, currentNotice, noticeByVersion } from '@shared/privacy-notice'
import { audit, auditContextOf } from '../audit/audit'
import { signedIn } from '../auth/middleware'
import { findUserById } from '../auth/users'
import type { SchoolScope } from '../db/school-scope'
import { clientIp } from '../http/client-ip'
import { completeIdempotentIn, idempotent } from '../http/idempotency'
import { authorizeList, permission, withSchoolFor } from '../http/permission'
import { rateLimit } from '../http/rate-limit'
import type { AppEnv } from '../http/types'
import { validate } from '../http/validate'
import { JobQueueNotRunningError } from '../jobs/enqueue'
import { AppError } from '../lib/errors'
import { keyedHash } from '../lib/keyed-hash'
import {
  childrenOfGuardians,
  consentsOfPerson,
  guardiansByPhone,
  recordAnswers,
  schoolPurposes,
  type GuardianRow,
} from '../privacy/consents'
import { createExport, exportById, exportLink, runExport } from '../privacy/exports'
import { attachExport, listRequests, oneRequest, raiseRequest, requestRow, withdrawRequest } from '../privacy/requests'
import { grievanceOfficer, privacySettings } from '../privacy/settings'
import { byId, consentAnswersBody, exportLinkBody, raiseRequestBody } from './privacy-schemas'
import { readSchool } from './students'

const ANSWER_LIMIT = rateLimit({ name: 'privacy-consents', limit: 30, windowSeconds: 3600, by: 'user' })
const RAISE_LIMIT = rateLimit({ name: 'privacy-requests', limit: 10, windowSeconds: 3600, by: 'user' })
const LINK_LIMIT = rateLimit({ name: 'privacy-links', limit: 30, windowSeconds: 3600, by: 'user' })

const notFound = () => new AppError('not_found', 'No such request.')

/** The signed-in parent: their account and their guardian records at this school. */
async function parentOf(c: Context<AppEnv>): Promise<{ userId: string; name: string; phone: string }> {
  // The gate's own check (a parent's scope is their own children; the record checks below are stricter).
  await authorizeList(c, 'privacy.own')
  const session = signedIn(c)
  const account = await findUserById(c.var.deps.db, session.userId)
  if (!account?.phone) throw new AppError('forbidden', "You don't have permission to do that.")
  return { userId: account.id, name: account.name, phone: account.phone }
}

async function myGuardians(scope: SchoolScope, phone: string): Promise<GuardianRow[]> {
  const rows = await guardiansByPhone(scope, phone)
  if (!rows.length) throw new AppError('forbidden', "You don't have permission to do that.")
  return rows
}

async function myPrivacy(scope: SchoolScope, phone: string): Promise<MyPrivacy> {
  const guardians = await myGuardians(scope, phone)
  const purposes = await schoolPurposes(scope)
  const state = await consentsOfPerson(scope, guardians, purposes)
  const settings = await privacySettings(scope)
  const notice = currentNotice()
  return {
    notice: { version: notice.version, status: notice.status },
    purposes,
    mine: state.mine,
    children: state.children.map((c) => ({
      studentId: c.studentId,
      name: c.name,
      consents: c.consents,
      effect: c.effect,
    })),
    pending: state.pending,
    officer: settings.officer,
    responseTargetDays: settings.responseTargetDays,
  }
}

/** Queues the export's job in the transaction; 'inline' when the queue isn't running (it then runs after the commit). */
export async function queueExport(
  c: Context<AppEnv>,
  scope: SchoolScope,
  exportId: string,
): Promise<'queued' | 'inline'> {
  try {
    await c.var.deps.jobs.enqueue(scope, 'privacy-export', { exportId })
    return 'queued'
  } catch (error) {
    if (error instanceof JobQueueNotRunningError) return 'inline'
    throw error
  }
}

/** The inline fallback. Never throws: the export's own row says when it failed, and the person can ask again. */
export async function exportAfter(c: Context<AppEnv>, queued: 'queued' | 'inline' | null, exportId: string | null) {
  if (queued !== 'inline' || !exportId) return
  const { db, files, clock } = c.var.deps
  await runExport({ db, files, clock, log: c.var.log }, signedIn(c).schoolId, exportId).catch((error: unknown) =>
    c.var.log.error({ err: error }, 'privacy export failed'),
  )
}

/** A parent sees a request without the names of the staff who worked on it beyond what the school wrote back. */
const forParent = (r: PrivacyRequest): PrivacyRequest => ({
  ...r,
  handledByName: null,
  erasure: r.erasure ? { ...r.erasure, reviewedByName: null, executedByName: null } : null,
})

export function privacyRoutes() {
  const r = new Hono<AppEnv>()

  r.get('/privacy/contact', permission('signed_in'), async (c) =>
    c.json({ officer: await readSchool(c, grievanceOfficer) }),
  )

  r.get('/privacy/me', permission('privacy.own'), async (c) => {
    const me = await parentOf(c)
    return c.json(await readSchool(c, (scope) => myPrivacy(scope, me.phone)))
  })

  r.put(
    '/privacy/me/consents',
    permission('privacy.own'),
    ANSWER_LIMIT,
    idempotent(),
    validate('json', consentAnswersBody),
    async (c) => {
      const input = c.req.valid('json')
      const me = await parentOf(c)
      const { clock, config } = c.var.deps
      // Only the notice in force can be agreed to: an old tab can't record consent to wording nobody is shown now.
      if (input.noticeVersion !== CURRENT_NOTICE_VERSION || !noticeByVersion(input.noticeVersion)) {
        throw new AppError('conflict', 'The privacy notice has changed. Reload and read it again.')
      }
      const ipHash = keyedHash(config.ipHashSecret, `consent:${clientIp(c, config.trustedProxyHops)}`)
      const body = await withSchoolFor(c, async (scope) => {
        const guardians = await myGuardians(scope, me.phone)
        const recorded = await recordAnswers(scope, guardians, input.answers, {
          method: 'app',
          noticeVersion: input.noticeVersion,
          language: input.language,
          recordedBy: me.userId,
          recordedByName: me.name,
          decidedAt: clock.now(),
          ipHash,
        })
        if (recorded.length) {
          await audit(scope, auditContextOf(c), 'consent.recorded', { type: 'guardian', id: guardians[0]!.id }, null, {
            method: 'app',
            noticeVersion: input.noticeVersion,
            answers: recorded.map((a) => ({ purpose: a.purpose, studentId: a.studentId, decision: a.decision })),
          })
        }
        const mine = await myPrivacy(scope, me.phone)
        await completeIdempotentIn(c, scope.tx, 200, mine)
        return mine
      })
      return c.json(body)
    },
  )

  r.get('/privacy/me/requests', permission('privacy.own'), async (c) => {
    const me = await parentOf(c)
    const today = c.var.deps.clock.todayIST()
    const body = await readSchool(c, async (scope) => {
      const guardians = await myGuardians(scope, me.phone)
      const requests = await listRequests(scope, { guardianIds: guardians.map((g) => g.id) }, today)
      return { requests: requests.map(forParent) }
    })
    return c.json(body)
  })

  r.post(
    '/privacy/me/requests',
    permission('privacy.own'),
    RAISE_LIMIT,
    idempotent(),
    validate('json', raiseRequestBody),
    async (c) => {
      const input = c.req.valid('json')
      const me = await parentOf(c)
      const { clock } = c.var.deps
      const now = clock.now()
      if (input.kind === 'erasure' && !input.studentId) {
        throw new AppError('validation_failed', 'Choose the child.', {
          details: [{ path: 'studentId', message: 'Choose the child.', code: 'custom' }],
        })
      }
      if ((input.kind === 'correction' || input.kind === 'grievance') && !input.details) {
        const message =
          input.kind === 'correction' ? 'Say what is wrong and what it should be.' : 'Describe the complaint.'
        throw new AppError('validation_failed', message, { details: [{ path: 'details', message, code: 'custom' }] })
      }
      const { request, queued, exportId } = await withSchoolFor(c, async (scope) => {
        const guardians = await myGuardians(scope, me.phone)
        const links = await childrenOfGuardians(
          scope,
          guardians.map((g) => g.id),
        )
        // Their own child only: anyone else's is refused whether or not the id exists.
        const link = input.studentId ? links.find((l) => l.studentId === input.studentId) : undefined
        if (input.studentId && !link) throw new AppError('forbidden', "You don't have permission to do that.")
        const guardianId = link?.guardianId ?? guardians[0]!.id
        const settings = await privacySettings(scope)
        const raised = await raiseRequest(scope, {
          kind: input.kind,
          guardianId,
          studentId: input.studentId ?? null,
          details: input.details || null,
          via: 'app',
          by: { userId: me.userId, name: me.name },
          now,
          targetDays: settings.responseTargetDays,
        })
        await audit(scope, auditContextOf(c), 'privacy.request_raised', { type: 'data_request', id: raised.id }, null, {
          ref: `DR-${raised.number}`,
          kind: input.kind,
          via: 'app',
          studentId: input.studentId ?? null,
          length: input.details?.length ?? 0,
        })
        // A request to see data is answered by the export itself: it is prepared at once, for the family alone.
        let exportId: string | null = null
        let queued: 'queued' | 'inline' | null = null
        if (input.kind === 'access') {
          exportId = await createExport(scope, {
            scope: 'family',
            guardianId,
            by: { userId: me.userId, name: me.name },
            now,
          })
          await attachExport(scope, raised.id, exportId)
          queued = await queueExport(c, scope, exportId)
        }
        const request = forParent(await oneRequest(scope, raised.id, clock.todayIST()))
        await completeIdempotentIn(c, scope.tx, 201, request)
        return { request, queued, exportId }
      })
      await exportAfter(c, queued, exportId)
      return c.json(request, 201)
    },
  )

  r.post(
    '/privacy/me/requests/:id/withdraw',
    permission('privacy.own'),
    idempotent(),
    validate('param', byId),
    async (c) => {
      const { id } = c.req.valid('param')
      const me = await parentOf(c)
      const { clock } = c.var.deps
      const body = await withSchoolFor(c, async (scope) => {
        const guardians = await myGuardians(scope, me.phone)
        const row = await requestRow(scope, id, { lock: true })
        if (!row || !row.guardian_id || !guardians.some((g) => g.id === row.guardian_id)) throw notFound()
        await withdrawRequest(scope, row, clock.now())
        await audit(
          scope,
          auditContextOf(c),
          'privacy.request_withdrawn',
          { type: 'data_request', id },
          { status: row.status },
          { status: 'withdrawn' },
        )
        const request = forParent(await oneRequest(scope, id, clock.todayIST()))
        await completeIdempotentIn(c, scope.tx, 200, request)
        return request
      })
      return c.json(body)
    },
  )

  r.post(
    '/privacy/me/requests/:id/export-link',
    permission('privacy.own'),
    LINK_LIMIT,
    validate('param', byId),
    validate('json', exportLinkBody),
    async (c) => {
      const { id } = c.req.valid('param')
      const { part = 0 } = c.req.valid('json')
      const me = await parentOf(c)
      const { clock, files } = c.var.deps
      const body = await withSchoolFor(c, async (scope) => {
        const guardians = await myGuardians(scope, me.phone)
        const row = await requestRow(scope, id)
        if (!row || !row.guardian_id || !guardians.some((g) => g.id === row.guardian_id)) throw notFound()
        const exported = row.export_id ? await exportById(scope, row.export_id) : null
        // The export must be the family's own (never a student or school export attached by mistake).
        if (!exported || exported.scope !== 'family' || exported.guardian_id !== row.guardian_id) {
          throw new AppError('not_found', 'There is no export for this request.')
        }
        const link = await exportLink(scope, files, exported, part, clock.now())
        if (!link) throw new AppError('conflict', 'The export is not ready, or it has expired. Raise a new request.')
        await audit(
          scope,
          auditContextOf(c),
          'privacy.export_link',
          { type: 'privacy_export', id: exported.id },
          null,
          {
            ref: `DR-${row.number}`,
            file: link.name,
            by: 'guardian',
          },
        )
        // No idempotency key on this route: a link is for now, nothing of it is stored, and a retry gets a fresh one
        // (and its own audit entry).
        return { url: link.url, expiresAt: link.expiresAt }
      })
      return c.json(body)
    },
  )

  return r
}
