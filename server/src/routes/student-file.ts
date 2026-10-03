// The student file (Prompt 9; PRD CORE-2): office notes, the health record and documents. The contract is
// shared/people.ts.
//
//   GET  /students/:id/notes                       students.notes.view      ApiStudentNote[], newest first
//   POST /students/:id/notes                       students.notes.edit      201 ApiStudentNote (audited; text redacted)
//   GET  /students/:id/health                      students.view            ApiStudentHealth (health_notes field rule)
//   PUT  /students/:id/health                      students.edit            + health_notes; ApiStudentHealth (audited)
//   GET  /students/:id/documents                   students.documents.view  ApiDocument[]
//   POST /students/:id/documents                   students.documents.edit  201 DocumentUploadTicket
//   POST /students/:id/documents/:docId/complete   students.documents.edit  ApiDocument (audited)
//   GET  /students/:id/documents/:docId/download   students.documents.view  DocumentLink (short-lived signed GET)
//
// Notes and documents have their own fixed actions (shared/permissions.ts), narrower than students.view: notes for
// the office, the principal and the counsellor; documents for the office, the principal and, for their own children
// only, parents (the record's scope still applies). Teachers get neither.
import type { Context } from 'hono'
import { Hono } from 'hono'
import { canSeeField, type Action, type FieldKey } from '@shared/permissions'
import { audit, auditContextOf } from '../audit/audit'
import { signedIn } from '../auth/middleware'
import { findUserById } from '../auth/users'
import type { SchoolScope } from '../db/school-scope'
import { completeIdempotentIn, idempotent } from '../http/idempotency'
import { authorize, hideFields, permission, withSchoolFor } from '../http/permission'
import type { AppEnv } from '../http/types'
import { validate } from '../http/validate'
import { AppError } from '../lib/errors'
import {
  completeUpload,
  downloadLink,
  listDocuments,
  requestUpload,
  STUDENT_DOCUMENTS,
  type DocumentOwner,
} from '../people/documents'
import { addNote, getHealth, listNotes, saveHealth } from '../people/student-file'
import { studentRef } from '../people/students'
import { byDocument, byId, documentBody, documentCompleteBody, healthBody, newNoteBody } from './people-schemas'
import { checkStudent, readSchool } from './students'

/** Health properties are health notes; the emergency contact's number is a phone too. */
export const HEALTH_FIELDS: Record<string, FieldKey> = {
  bloodGroup: 'health_notes',
  allergies: 'health_notes',
  measurements: 'health_notes',
  emergencyContact: 'health_notes',
  updatedAt: 'health_notes',
  phone: 'guardian_phones',
}

export function studentFileRoutes() {
  const r = new Hono<AppEnv>()

  r.get('/students/:id/notes', permission('students.notes.view'), validate('param', byId), async (c) => {
    const { id } = c.req.valid('param')
    return c.json(
      await readSchool(c, async (scope) => {
        await checkStudent(c, scope, 'students.notes.view', id)
        return listNotes(scope, id)
      }),
    )
  })

  r.post(
    '/students/:id/notes',
    permission('students.notes.edit'),
    idempotent(),
    validate('param', byId),
    validate('json', newNoteBody),
    async (c) => {
      const { id } = c.req.valid('param')
      const input = c.req.valid('json')
      const { clock, db } = c.var.deps
      const today = clock.todayIST()
      const date = input.date ?? today
      if (date > today) throw new AppError('bad_request', 'A note can’t be dated in the future.')
      const session = signedIn(c)
      const byName = (await findUserById(db, session.userId))?.name ?? 'School office'
      const body = await withSchoolFor(c, async (scope) => {
        await checkStudent(c, scope, 'students.notes.edit', id)
        const note = await addNote(scope, clock, { ...input, date, studentId: id, userId: session.userId, byName })
        await audit(scope, auditContextOf(c), 'student_note.create', { type: 'student_note', id: note.id }, null, {
          studentId: id,
          kind: note.kind,
          category: note.category,
          date: note.date,
          note: note.text,
        })
        await completeIdempotentIn(c, scope.tx, 201, note)
        return note
      })
      return c.json(body, 201)
    },
  )

  r.get('/students/:id/health', permission('students.view'), validate('param', byId), async (c) => {
    const { id } = c.req.valid('param')
    const { principal, health } = await readSchool(c, async (scope) => ({
      principal: await checkStudent(c, scope, 'students.view', id),
      health: await getHealth(scope, id),
    }))
    return c.json(hideFields(principal, health, HEALTH_FIELDS))
  })

  r.put(
    '/students/:id/health',
    permission('students.edit'),
    idempotent(),
    validate('param', byId),
    validate('json', healthBody),
    async (c) => {
      const { id } = c.req.valid('param')
      const input = c.req.valid('json')
      const body = await withSchoolFor(c, async (scope) => {
        const principal = await checkStudent(c, scope, 'students.edit', id)
        // Changing what you may not see is refused.
        if (!canSeeField(principal, 'health_notes'))
          throw new AppError('forbidden', "You don't have permission to do that.")
        // Setting or clearing the emergency number is a phone change (guardian_phones); leaving it out keeps it.
        if (input.emergencyContact?.phone !== undefined && !canSeeField(principal, 'guardian_phones')) {
          throw new AppError('forbidden', "You don't have permission to do that.")
        }
        const { updatedAt: _b, ...before } = await getHealth(scope, id)
        await saveHealth(scope, id, input)
        const after = await getHealth(scope, id)
        const { updatedAt: _a, ...afterFields } = after
        // The whole record under one key: the audit log says the health record changed, never what it says.
        await audit(
          scope,
          auditContextOf(c),
          'student_health.update',
          { type: 'student_health', id },
          { health: before },
          {
            health: afterFields,
          },
        )
        const shown = hideFields(principal, after, HEALTH_FIELDS)
        await completeIdempotentIn(c, scope.tx, 200, shown)
        return shown
      })
      return c.json(body)
    },
  )

  mountDocuments(r, {
    base: '/students/:id/documents',
    owner: STUDENT_DOCUMENTS,
    view: 'students.documents.view',
    edit: 'students.documents.edit',
    check: async (c, scope, action, id) => {
      const ref = await studentRef(scope, id)
      await authorize(c, action, { studentId: id, sectionId: ref?.sectionId ?? null })
      if (!ref) throw new AppError('not_found', 'No such student.')
    },
  })

  return r
}

export interface DocumentRoutesConfig {
  base: string
  owner: DocumentOwner
  view: Action
  edit: Action
  /** Checks the action against the owner (403 out of scope, 404 missing), inside the transaction. */
  check: (c: Context<AppEnv>, scope: SchoolScope, action: Action, ownerId: string) => Promise<void>
}

/** The four document endpoints for an owner (students or staff). */
export function mountDocuments(r: Hono<AppEnv>, config: DocumentRoutesConfig) {
  const { base, owner, view, edit, check } = config

  r.get(base, permission(view), validate('param', byId), async (c) => {
    const { id } = c.req.valid('param')
    return c.json(
      await readSchool(c, async (scope) => {
        await check(c, scope, view, id)
        return listDocuments(scope, owner, id)
      }),
    )
  })

  r.post(base, permission(edit), idempotent(), validate('param', byId), validate('json', documentBody), async (c) => {
    const { id } = c.req.valid('param')
    const input = c.req.valid('json')
    const { clock, files } = c.var.deps
    const body = await withSchoolFor(c, async (scope) => {
      await check(c, scope, edit, id)
      const ticket = await requestUpload(scope, owner, id, input, { clock, files })
      await completeIdempotentIn(c, scope.tx, 201, ticket)
      return ticket
    })
    return c.json(body, 201)
  })

  r.post(
    `${base}/:docId/complete`,
    permission(edit),
    idempotent(),
    validate('param', byDocument),
    validate('json', documentCompleteBody),
    async (c) => {
      const { id, docId } = c.req.valid('param')
      const input = c.req.valid('json')
      const { clock, files } = c.var.deps
      const body = await withSchoolFor(c, async (scope) => {
        await check(c, scope, edit, id)
        const { before, after } = await completeUpload(scope, owner, id, docId, input, { clock, files })
        const fields = (d: typeof before) => ({
          docType: d.docType,
          fileName: d.fileName,
          contentType: d.contentType,
          sizeBytes: d.sizeBytes,
          uploadedAt: d.uploadedAt,
        })
        await audit(
          scope,
          auditContextOf(c),
          `${owner.entity}.upload`,
          { type: owner.entity, id: docId },
          fields(before),
          {
            ...fields(after),
            ownerId: id,
          },
        )
        await completeIdempotentIn(c, scope.tx, 200, after)
        return after
      })
      return c.json(body)
    },
  )

  r.get(`${base}/:docId/download`, permission(view), validate('param', byDocument), async (c) => {
    const { id, docId } = c.req.valid('param')
    const { files } = c.var.deps
    return c.json(
      await readSchool(c, async (scope) => {
        await check(c, scope, view, id)
        return downloadLink(scope, owner, id, docId, files)
      }),
    )
  })
}
