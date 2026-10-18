// Privacy, the school's side (Prompt 35; PRD CMP-1..CMP-3): Settings → Privacy. The whole school only (school-only
// scope): the admin and the principal (privacy.manage, privacy.erase are fixed to them, shared/permissions.ts).
//
//   GET  /privacy/consents                    privacy.manage  each student's guardians and what they answered
//   POST /privacy/paper-forms                 privacy.manage  a signed upload link for a paper consent form
//   POST /privacy/consents/paper              privacy.manage  records a paper form's answers (the uploaded form is required)
//   GET  /privacy/requests                    privacy.manage  the requests queue (?status=open|closed)
//   POST /privacy/requests                    privacy.manage  logs a request a guardian made at the office
//   PATCH /privacy/requests/:id               privacy.manage  moves it on, with the answer the parent sees
//   POST /privacy/requests/:id/export         privacy.manage  prepares the family's export for a "see my data" request
//   POST /privacy/requests/:id/export-link    privacy.manage  a five-minute link to it (audited)
//   GET  /privacy/requests/:id/erasure        privacy.manage  what an erasure would delete and keep
//   POST /privacy/requests/:id/erasure/review privacy.manage  step 1: the reviewer confirms the plan
//   POST /privacy/requests/:id/erasure/run    privacy.erase   step 2: ANOTHER person runs it, typing the admission no
//   GET  /privacy/settings, PUT               privacy.manage  the grievance officer and the school's response target
//   GET  /privacy/retention, PUT              privacy.manage  the retention schedule
//   GET  /privacy/retention/preview           privacy.manage  a dry run: what tonight's job would delete
//   GET  /privacy/exports, POST               privacy.manage  a student's or the whole school's export
//   POST /privacy/exports/:id/link            privacy.manage  a five-minute link to one (audited)
//
// Erasure can't cross schools: every statement runs in the session's own school (withSchool, row-level security), on a
// request that belongs to it.
import type { Context } from 'hono'
import { sql } from 'drizzle-orm'
import { Hono } from 'hono'
import { canSeeField } from '@shared/permissions'
import type { ErasurePlan, PaperConsentInput } from '@shared/privacy'
import { CURRENT_NOTICE_VERSION } from '@shared/privacy-notice'
import { audit, auditContextOf } from '../audit/audit'
import { signedIn } from '../auth/middleware'
import { principalOf } from '../auth/principal'
import { findUserById } from '../auth/users'
import { withSchool, type SchoolScope } from '../db/school-scope'
import { completeIdempotentIn, idempotent } from '../http/idempotency'
import { permission, withSchoolFor } from '../http/permission'
import type { AppEnv } from '../http/types'
import { validate } from '../http/validate'
import { AppError } from '../lib/errors'
import { uuidv7 } from '../lib/uuid'
import { childrenOfGuardians, consentOverview, guardianPerson, recordAnswers } from '../privacy/consents'
import { deleteErasureFiles, eraseStudentRows, prepareErasure } from '../privacy/erasure'
import { createExport, exportById, exportLink, listSchoolExports } from '../privacy/exports'
import {
  attachExport,
  decideRequest,
  listRequests,
  oneRequest,
  raiseRequest,
  requestRow,
  type RequestRow,
} from '../privacy/requests'
import { retentionSchedule, runRetention, saveRetention, confirmRetention } from '../privacy/retention'
import { privacySettings, savePrivacySettings } from '../privacy/settings'
import { UPLOAD_LINK_SECONDS, consentFormKey } from '../storage/files'
import { exportAfter, queueExport } from './privacy'
import {
  byId,
  consentListQuery,
  decideRequestBody,
  erasureRunBody,
  exportLinkBody,
  paperConsentBody,
  paperFormBody,
  privacySettingsBody,
  requestListQuery,
  retentionBody,
  retentionConfirmBody,
  schoolExportBody,
  schoolRaiseRequestBody,
} from './privacy-schemas'
import { readSchool } from './students'
import { assertUploadedType } from '../storage/sniff'

const SCHOOL_ONLY = { scope: 'school-only' } as const

const notFound = () => new AppError('not_found', 'No such request.')

/** The signed-in staff member, as the records name them. */
async function actorOf(c: Context<AppEnv>): Promise<{ userId: string; name: string }> {
  const session = signedIn(c)
  const account = await findUserById(c.var.deps.db, session.userId)
  return { userId: session.userId, name: account?.name?.trim() || 'School staff' }
}

/** Whether a fresh plan affects the same people and keeps the same kinds of record as the reviewed one. */
function sameErasure(reviewed: ErasurePlan | null, now: ErasurePlan): boolean {
  if (!reviewed) return false
  const people = (p: ErasurePlan) =>
    p.guardians
      .map((g) => `${g.id}:${g.action}`)
      .sort()
      .join(',')
  const kinds = (list: { key: string }[]) =>
    list
      .map((x) => x.key)
      .sort()
      .join(',')
  return (
    reviewed.student.id === now.student.id &&
    people(reviewed) === people(now) &&
    kinds(reviewed.kept) === kinds(now.kept)
  )
}

async function erasureRequest(
  scope: SchoolScope,
  id: string,
  lock: boolean,
): Promise<RequestRow & { student_id: string }> {
  const row = await requestRow(scope, id, { lock })
  if (!row) throw notFound()
  if (row.kind !== 'erasure') throw new AppError('conflict', 'This is not an erasure request.')
  if (row.closed_at !== null || !row.student_id) throw new AppError('conflict', 'This request is already closed.')
  return row as RequestRow & { student_id: string }
}

export function privacySchoolRoutes() {
  const r = new Hono<AppEnv>()

  // ── Consents ──────────────────────────────────────────────────────────────────────────────────────────────────────

  r.get(
    '/privacy/consents',
    permission('privacy.manage', SCHOOL_ONLY),
    validate('query', consentListQuery),
    async (c) => {
      const q = c.req.valid('query')
      return c.json(
        await readSchool(c, (scope) =>
          consentOverview(scope, {
            q: q.q,
            filter: q.filter ?? 'all',
            includeLeft: q.includeLeft === 'true',
            page: q.page ?? 1,
            pageSize: q.pageSize ?? 25,
          }),
        ),
      )
    },
  )

  r.post(
    '/privacy/paper-forms',
    permission('privacy.manage', SCHOOL_ONLY),
    idempotent(),
    validate('json', paperFormBody),
    async (c) => {
      const input = c.req.valid('json')
      const { files, clock } = c.var.deps
      const uploadId = uuidv7(clock.now().getTime())
      const link = await files.presignPut({
        key: consentFormKey(signedIn(c).schoolId, uploadId, input.fileName),
        contentType: input.contentType,
        sizeBytes: input.sizeBytes,
        expiresInSeconds: UPLOAD_LINK_SECONDS,
      })
      return c.json({ uploadId, url: link.url, headers: link.headers, expiresAt: link.expiresAt.toISOString() }, 201)
    },
  )

  r.post(
    '/privacy/consents/paper',
    permission('privacy.manage', SCHOOL_ONLY),
    idempotent(),
    validate('json', paperConsentBody),
    async (c) => {
      const input: PaperConsentInput = c.req.valid('json')
      const { files, clock } = c.var.deps
      const actor = await actorOf(c)
      if (input.signedOn > clock.todayIST()) {
        const message = 'The form can’t be signed in the future.'
        throw new AppError('validation_failed', message, { details: [{ path: 'signedOn', message, code: 'custom' }] })
      }
      // The form itself must be in the store, as uploaded: a paper consent with no paper is not recorded.
      const key = consentFormKey(signedIn(c).schoolId, input.form.uploadId, input.form.fileName)
      const stored = await files.head(key)
      if (!stored || stored.sizeBytes !== input.form.sizeBytes || stored.contentType !== input.form.contentType) {
        throw new AppError('conflict', 'Upload the signed form first.')
      }
      await assertUploadedType(files, key, input.form.contentType)
      const body = await withSchoolFor(c, async (scope) => {
        const guardians = await guardianPerson(scope, input.guardianId)
        if (!guardians.length) throw new AppError('not_found', 'No such guardian.')
        const recorded = await recordAnswers(scope, guardians, input.answers, {
          method: 'paper',
          noticeVersion: CURRENT_NOTICE_VERSION,
          language: guardians[0]!.language,
          recordedBy: actor.userId,
          recordedByName: actor.name,
          decidedAt: clock.now(),
          form: {
            key,
            name: input.form.fileName,
            type: input.form.contentType,
            size: input.form.sizeBytes,
            signedOn: input.signedOn,
          },
        })
        await audit(
          scope,
          auditContextOf(c),
          'consent.paper_recorded',
          { type: 'guardian', id: input.guardianId },
          null,
          {
            method: 'paper',
            signedOn: input.signedOn,
            noticeVersion: CURRENT_NOTICE_VERSION,
            form: input.form.fileName,
            answers: recorded.map((a) => ({ purpose: a.purpose, studentId: a.studentId, decision: a.decision })),
          },
        )
        const result = { recorded: recorded.length }
        await completeIdempotentIn(c, scope.tx, 201, result)
        return result
      })
      return c.json(body, 201)
    },
  )

  // ── Requests ──────────────────────────────────────────────────────────────────────────────────────────────────────

  r.get(
    '/privacy/requests',
    permission('privacy.manage', SCHOOL_ONLY),
    validate('query', requestListQuery),
    async (c) => {
      const { status } = c.req.valid('query')
      const today = c.var.deps.clock.todayIST()
      return c.json({ requests: await readSchool(c, (scope) => listRequests(scope, { status }, today)) })
    },
  )

  r.post(
    '/privacy/requests',
    permission('privacy.manage', SCHOOL_ONLY),
    idempotent(),
    validate('json', schoolRaiseRequestBody),
    async (c) => {
      const input = c.req.valid('json')
      const actor = await actorOf(c)
      const { clock } = c.var.deps
      const now = clock.now()
      if (input.kind === 'erasure' && !input.studentId) {
        throw new AppError('validation_failed', 'Choose the student.', {
          details: [{ path: 'studentId', message: 'Choose the student.', code: 'custom' }],
        })
      }
      const { request, queued, exportId } = await withSchoolFor(c, async (scope) => {
        const guardians = await guardianPerson(scope, input.guardianId)
        if (!guardians.length) throw new AppError('not_found', 'No such guardian.')
        const links = await childrenOfGuardians(
          scope,
          guardians.map((g) => g.id),
        )
        const link = input.studentId ? links.find((l) => l.studentId === input.studentId) : undefined
        // A request is by a guardian about their own child: the office can't log one across families.
        if (input.studentId && !link) {
          const message = 'That student is not this guardian’s child.'
          throw new AppError('validation_failed', message, {
            details: [{ path: 'studentId', message, code: 'custom' }],
          })
        }
        const settings = await privacySettings(scope)
        const raised = await raiseRequest(scope, {
          kind: input.kind,
          guardianId: link?.guardianId ?? input.guardianId,
          studentId: input.studentId ?? null,
          details: input.details || null,
          via: 'school',
          by: actor,
          now,
          targetDays: settings.responseTargetDays,
        })
        await audit(scope, auditContextOf(c), 'privacy.request_raised', { type: 'data_request', id: raised.id }, null, {
          ref: `DR-${raised.number}`,
          kind: input.kind,
          via: 'school',
          guardianId: input.guardianId,
          studentId: input.studentId ?? null,
          length: input.details?.length ?? 0,
        })
        let exportId: string | null = null
        let queued: 'queued' | 'inline' | null = null
        if (input.kind === 'access') {
          exportId = await createExport(scope, {
            scope: 'family',
            guardianId: link?.guardianId ?? input.guardianId,
            by: actor,
            now,
          })
          await attachExport(scope, raised.id, exportId)
          queued = await queueExport(c, scope, exportId)
        }
        const request = await oneRequest(scope, raised.id, clock.todayIST())
        await completeIdempotentIn(c, scope.tx, 201, request)
        return { request, queued, exportId }
      })
      await exportAfter(c, queued, exportId)
      return c.json(request, 201)
    },
  )

  r.patch(
    '/privacy/requests/:id',
    permission('privacy.manage', SCHOOL_ONLY),
    idempotent(),
    validate('param', byId),
    validate('json', decideRequestBody),
    async (c) => {
      const { id } = c.req.valid('param')
      const input = c.req.valid('json')
      const actor = await actorOf(c)
      const { clock } = c.var.deps
      const body = await withSchoolFor(c, async (scope) => {
        const row = await requestRow(scope, id, { lock: true })
        if (!row) throw notFound()
        await decideRequest(scope, row, {
          status: input.status,
          response: input.response ?? null,
          by: actor,
          now: clock.now(),
        })
        // The answer is the school's words to the parent: its length is audited, not its text.
        await audit(
          scope,
          auditContextOf(c),
          'privacy.request_updated',
          { type: 'data_request', id },
          { status: row.status },
          { status: input.status, ref: `DR-${row.number}`, kind: row.kind, answerLength: input.response?.length ?? 0 },
        )
        const request = await oneRequest(scope, id, clock.todayIST())
        await completeIdempotentIn(c, scope.tx, 200, request)
        return request
      })
      return c.json(body)
    },
  )

  r.post(
    '/privacy/requests/:id/export',
    permission('privacy.manage', SCHOOL_ONLY),
    idempotent(),
    validate('param', byId),
    async (c) => {
      const { id } = c.req.valid('param')
      const actor = await actorOf(c)
      const { clock } = c.var.deps
      const { request, queued, exportId } = await withSchoolFor(c, async (scope) => {
        const row = await requestRow(scope, id, { lock: true })
        if (!row) throw notFound()
        if (row.kind !== 'access') throw new AppError('conflict', 'Only a request to see data has an export.')
        if (row.closed_at !== null && row.status !== 'completed')
          throw new AppError('conflict', 'This request is closed.')
        if (!row.guardian_id) throw new AppError('conflict', 'The guardian who asked is no longer on record.')
        const current = row.export_id ? await exportById(scope, row.export_id) : null
        if (current && (current.status === 'queued' || current.status === 'running')) {
          throw new AppError('conflict', 'The export is already being prepared.')
        }
        const exportId = await createExport(scope, {
          scope: 'family',
          guardianId: row.guardian_id,
          by: actor,
          now: clock.now(),
        })
        // A completed request keeps its status; only the export it points at is new.
        await scope.tx.execute(sql`UPDATE data_requests SET export_id = ${exportId}::uuid WHERE id = ${id}::uuid`)
        await audit(
          scope,
          auditContextOf(c),
          'privacy.export_requested',
          { type: 'privacy_export', id: exportId },
          null,
          {
            scope: 'family',
            ref: `DR-${row.number}`,
          },
        )
        const queued = await queueExport(c, scope, exportId)
        const request = await oneRequest(scope, id, clock.todayIST())
        await completeIdempotentIn(c, scope.tx, 201, request)
        return { request, queued, exportId }
      })
      await exportAfter(c, queued, exportId)
      return c.json(request, 201)
    },
  )

  r.post(
    '/privacy/requests/:id/export-link',
    permission('privacy.manage', SCHOOL_ONLY),
    validate('param', byId),
    validate('json', exportLinkBody),
    async (c) => {
      const { id } = c.req.valid('param')
      const { part = 0 } = c.req.valid('json')
      const { clock, files } = c.var.deps
      const body = await withSchoolFor(c, async (scope) => {
        const row = await requestRow(scope, id)
        if (!row) throw notFound()
        const exported = row.export_id ? await exportById(scope, row.export_id) : null
        if (!exported || exported.scope !== 'family')
          throw new AppError('not_found', 'There is no export for this request.')
        const link = await exportLink(scope, files, exported, part, clock.now())
        if (!link) throw new AppError('conflict', 'The export is not ready, or it has expired. Prepare it again.')
        await audit(
          scope,
          auditContextOf(c),
          'privacy.export_link',
          { type: 'privacy_export', id: exported.id },
          null,
          {
            ref: `DR-${row.number}`,
            file: link.name,
            by: 'school',
          },
        )
        return { url: link.url, expiresAt: link.expiresAt }
      })
      return c.json(body)
    },
  )

  // ── Erasure: review, then run, by two people ──────────────────────────────────────────────────────────────────────

  r.get(
    '/privacy/requests/:id/erasure',
    permission('privacy.manage', SCHOOL_ONLY),
    validate('param', byId),
    async (c) => {
      const { id } = c.req.valid('param')
      const { files } = c.var.deps
      const actor = await actorOf(c)
      const plan: ErasurePlan = await readSchool(c, async (scope) => {
        const row = await erasureRequest(scope, id, false)
        const prepared = (await prepareErasure(scope, files, row.student_id, id)).plan
        return { ...prepared, reviewedByYou: row.reviewed_by === actor.userId }
      })
      return c.json(plan)
    },
  )

  r.post(
    '/privacy/requests/:id/erasure/review',
    permission('privacy.manage', SCHOOL_ONLY),
    idempotent(),
    validate('param', byId),
    async (c) => {
      const { id } = c.req.valid('param')
      const actor = await actorOf(c)
      const { clock, files } = c.var.deps
      const body = await withSchoolFor(c, async (scope) => {
        const row = await erasureRequest(scope, id, true)
        const { plan } = await prepareErasure(scope, files, row.student_id, id)
        if (plan.blockers.length) throw new AppError('conflict', plan.blockers[0]!)
        await scope.tx.execute(sql`
          UPDATE data_requests
             SET status = 'in_progress', erasure_plan = ${JSON.stringify(plan)}::jsonb,
                 reviewed_by = ${actor.userId}::uuid, reviewed_by_name = ${actor.name},
                 reviewed_at = ${clock.now().toISOString()}::timestamptz
           WHERE id = ${id}::uuid`)
        await audit(scope, auditContextOf(c), 'privacy.erasure_reviewed', { type: 'data_request', id }, null, {
          ref: `DR-${row.number}`,
          studentId: row.student_id,
          deletes: Object.fromEntries(plan.deletes.map((d) => [d.key, d.count])),
          kept: Object.fromEntries(plan.kept.map((k) => [k.key, k.count])),
        })
        const request = await oneRequest(scope, id, clock.todayIST())
        await completeIdempotentIn(c, scope.tx, 200, request)
        return request
      })
      return c.json(body)
    },
  )

  r.post(
    '/privacy/requests/:id/erasure/run',
    permission('privacy.erase', SCHOOL_ONLY),
    idempotent({ inProgressTimeoutMs: 10 * 60_000 }),
    validate('param', byId),
    validate('json', erasureRunBody),
    async (c) => {
      const { id } = c.req.valid('param')
      const { confirm } = c.req.valid('json')
      const actor = await actorOf(c)
      const { clock, files, db } = c.var.deps
      const schoolId = signedIn(c).schoolId
      // Every check, in a transaction of its own, before anything is removed.
      const check = async (scope: SchoolScope) => {
        const row = await erasureRequest(scope, id, true)
        if (!row.reviewed_by) throw new AppError('conflict', 'This request has not been reviewed yet.')
        if (row.reviewed_by === actor.userId) {
          throw new AppError(
            'forbidden',
            'The person who reviewed an erasure can’t also run it. Ask the other approver.',
          )
        }
        const prepared = await prepareErasure(scope, files, row.student_id, id)
        if (prepared.plan.blockers.length) throw new AppError('conflict', prepared.plan.blockers[0]!)
        if (confirm.toLowerCase() !== prepared.plan.student.admissionNo.toLowerCase()) {
          const message = 'Type the student’s admission number exactly to confirm.'
          throw new AppError('validation_failed', message, { details: [{ path: 'confirm', message, code: 'custom' }] })
        }
        // What runs is what was reviewed: if who or what is affected has changed since (a sibling left, so a guardian
        // would now go too; a record became permanent), the reviewer looks again first. That holds for a run that is
        // carried on after it stopped, too.
        if (!sameErasure(row.erasure_plan, prepared.plan)) {
          throw new AppError('conflict', 'The records have changed since the review. Review the erasure again.')
        }
        return { row, prepared }
      }
      // The mark that the erasure has begun, committed before the first file goes: from here the parent can't
      // withdraw the request and nobody can reject it, so files are never removed under a request that then closes.
      const first = await withSchool(db, schoolId, async (scope) => {
        const checked = await check(scope)
        await scope.tx.execute(sql`
          UPDATE data_requests SET erasure_started_at = coalesce(erasure_started_at, ${clock.now().toISOString()}::timestamptz)
           WHERE id = ${id}::uuid`)
        return checked
      })
      // Files first: a record that is gone never leaves a file behind it. If the rows then fail, running again is safe.
      const filesRemoved = await deleteErasureFiles(files, first.prepared.fileKeys).catch(async (error: unknown) => {
        // The file store refused. If every file is still there, nothing has begun after all: the mark comes off, so
        // the request can be withdrawn, rejected or run again like any other.
        const present = await Promise.all(first.prepared.fileKeys.map((key) => files.head(key).catch(() => null)))
        if (present.every(Boolean)) {
          await withSchool(db, schoolId, ({ tx }) =>
            tx.execute(
              sql`UPDATE data_requests SET erasure_started_at = NULL WHERE id = ${id}::uuid AND closed_at IS NULL`,
            ),
          ).catch(() => undefined)
        }
        throw error
      })
      const body = await withSchoolFor(c, async (scope) => {
        const { row } = await check(scope)
        const now = clock.now()
        const outcome = await eraseStudentRows(scope, files, row.student_id, {
          request: { id, by: actor },
          now,
          filesRemoved,
        })
        await scope.tx.execute(
          sql`UPDATE data_requests SET outcome = ${JSON.stringify(outcome)}::jsonb WHERE id = ${id}::uuid`,
        )
        await audit(scope, auditContextOf(c), 'privacy.student_erased', { type: 'student', id: row.student_id }, null, {
          ref: `DR-${row.number}`,
          reviewedBy: row.reviewed_by_name,
          deleted: outcome.deleted,
          files: outcome.files,
          kept: Object.fromEntries(outcome.kept.map((k) => [k.key, k.count])),
        })
        const request = await oneRequest(scope, id, clock.todayIST())
        await completeIdempotentIn(c, scope.tx, 200, request)
        return request
      })
      return c.json(body)
    },
  )

  // ── Settings and the retention schedule ───────────────────────────────────────────────────────────────────────────

  r.get('/privacy/settings', permission('privacy.manage', SCHOOL_ONLY), async (c) =>
    c.json(await readSchool(c, privacySettings)),
  )

  r.put(
    '/privacy/settings',
    permission('privacy.manage', SCHOOL_ONLY),
    idempotent(),
    validate('json', privacySettingsBody),
    async (c) => {
      const input = c.req.valid('json')
      const actor = await actorOf(c)
      const body = await withSchoolFor(c, async (scope) => {
        const { before, after } = await savePrivacySettings(scope, input, actor)
        await audit(
          scope,
          auditContextOf(c),
          'privacy.settings_changed',
          { type: 'privacy_settings', key: 'privacy' },
          { ...before },
          { ...after },
        )
        await completeIdempotentIn(c, scope.tx, 200, after)
        return after
      })
      return c.json(body)
    },
  )

  // A period that erases students' records waits for a second leader (not the one who set it) before the job acts.
  r.post(
    '/privacy/retention/confirm',
    permission('privacy.erase', SCHOOL_ONLY),
    idempotent(),
    validate('json', retentionConfirmBody),
    async (c) => {
      const { category, months } = c.req.valid('json')
      const actor = await actorOf(c)
      const { clock } = c.var.deps
      const body = await withSchoolFor(c, async (scope) => {
        await confirmRetention(scope, { category, months }, actor, clock.now())
        await audit(
          scope,
          auditContextOf(c),
          'privacy.retention_confirmed',
          { type: 'retention_schedule', key: `retention:${category}` },
          null,
          { category, months },
        )
        const schedule = await retentionSchedule(scope)
        await completeIdempotentIn(c, scope.tx, 200, schedule)
        return schedule
      })
      return c.json(body)
    },
  )

  r.get('/privacy/retention', permission('privacy.manage', SCHOOL_ONLY), async (c) =>
    c.json(await readSchool(c, retentionSchedule)),
  )

  r.put(
    '/privacy/retention',
    permission('privacy.manage', SCHOOL_ONLY),
    idempotent(),
    validate('json', retentionBody),
    async (c) => {
      const { rules } = c.req.valid('json')
      const actor = await actorOf(c)
      const body = await withSchoolFor(c, async (scope) => {
        const { before, after } = await saveRetention(scope, rules, actor)
        await audit(
          scope,
          auditContextOf(c),
          'privacy.retention_changed',
          { type: 'retention_schedule', key: 'retention' },
          before,
          after,
        )
        const schedule = await retentionSchedule(scope)
        await completeIdempotentIn(c, scope.tx, 200, schedule)
        return schedule
      })
      return c.json(body)
    },
  )

  // A dry run: the counts tonight's job would act on. It reads only (no file and no row is touched).
  r.get('/privacy/retention/preview', permission('privacy.manage', SCHOOL_ONLY), async (c) => {
    const { db, files, clock } = c.var.deps
    return c.json(await runRetention({ db, files, clock, log: c.var.log }, signedIn(c).schoolId, { dryRun: true }))
  })

  // ── Exports for the school ────────────────────────────────────────────────────────────────────────────────────────

  r.get('/privacy/exports', permission('privacy.manage', SCHOOL_ONLY), async (c) =>
    c.json({ exports: await readSchool(c, listSchoolExports) }),
  )

  r.post(
    '/privacy/exports',
    permission('privacy.manage', SCHOOL_ONLY),
    idempotent(),
    validate('json', schoolExportBody),
    async (c) => {
      const input = c.req.valid('json')
      const actor = await actorOf(c)
      const principal = await principalOf(c)
      const { clock } = c.var.deps
      // The whole school's data includes pay and fee records: only someone the school lets see both may take it out.
      if (input.scope === 'school' && !(canSeeField(principal, 'salaries') && canSeeField(principal, 'fee_dues'))) {
        throw new AppError(
          'forbidden',
          'A whole-school export includes pay and fee records. Ask someone who may see both (Settings → Roles & permissions).',
        )
      }
      const { exportId, queued } = await withSchoolFor(c, async (scope) => {
        const studentId = input.scope === 'student' ? input.studentId : null
        if (studentId) {
          const { rows } = await scope.tx.execute(sql`SELECT 1 FROM students WHERE id = ${studentId}::uuid`)
          if (!rows.length) throw new AppError('not_found', 'No such student.')
        }
        const { rows: busy } = await scope.tx.execute(sql`
          SELECT 1 FROM privacy_exports
           WHERE scope = ${input.scope} AND status IN ('queued', 'running')
             AND student_id IS NOT DISTINCT FROM ${studentId}::uuid`)
        if (busy.length) throw new AppError('conflict', 'That export is already being prepared.')
        const exportId = await createExport(scope, { scope: input.scope, studentId, by: actor, now: clock.now() })
        await audit(
          scope,
          auditContextOf(c),
          'privacy.export_requested',
          { type: 'privacy_export', id: exportId },
          null,
          {
            scope: input.scope,
            studentId,
          },
        )
        const queued = await queueExport(c, scope, exportId)
        const body = { id: exportId }
        await completeIdempotentIn(c, scope.tx, 201, body)
        return { exportId, queued }
      })
      await exportAfter(c, queued, exportId)
      return c.json({ id: exportId }, 201)
    },
  )

  r.post(
    '/privacy/exports/:id/link',
    permission('privacy.manage', SCHOOL_ONLY),
    validate('param', byId),
    validate('json', exportLinkBody),
    async (c) => {
      const { id } = c.req.valid('param')
      const { part = 0 } = c.req.valid('json')
      const principal = await principalOf(c)
      const { clock, files } = c.var.deps
      const body = await withSchoolFor(c, async (scope) => {
        const exported = await exportById(scope, id)
        if (!exported || exported.scope === 'family') throw new AppError('not_found', 'No such export.')
        if (
          exported.scope === 'school' &&
          !(canSeeField(principal, 'salaries') && canSeeField(principal, 'fee_dues'))
        ) {
          throw new AppError('forbidden', 'A whole-school export includes pay and fee records.')
        }
        const link = await exportLink(scope, files, exported, part, clock.now())
        if (!link) throw new AppError('conflict', 'The export is not ready, or it has expired. Prepare it again.')
        await audit(scope, auditContextOf(c), 'privacy.export_link', { type: 'privacy_export', id }, null, {
          scope: exported.scope,
          file: link.name,
          by: 'school',
        })
        return { url: link.url, expiresAt: link.expiresAt }
      })
      return c.json(body)
    },
  )

  return r
}
