// Students, guardians and enrolments (Prompt 9; PRD CORE-2). The contract is shared/people.ts.
//
//   GET   /sections                     students.view   this year's sections in the caller's scope
//   GET   /students                     students.view   Page<ApiStudent>: paginated, filtered and sorted on the server;
//                                                       a teacher sees her sections, a parent her children
//   GET   /students/:id                 students.view   ApiStudent
//   POST  /students                     students.edit   student + guardians + enrolment, 201 ApiStudent (audited)
//   PATCH /students/:id                 students.edit   ApiStudent (audited)
//   PUT   /students/:id/enrolment       students.edit   move to another section of this year (audited)
//   PATCH /guardians/:id                students.edit   the guardian (audited); relation changes every link
//
// Scope is checked against the record before anything is answered: a scoped role gets 403 for a student outside its
// scope whether or not the id exists; whole-school roles get 404 for a missing one. Guardian phones and emails go
// only to roles with guardian_phones (hideFields). Writes are idempotent and audited in the write's transaction.
import type { Context } from 'hono'
import { Hono } from 'hono'
import { can, canSeeField, type Action, type FieldKey, type Principal } from '@shared/permissions'
import type { ApiStudent } from '@shared/people'
import { audit, auditContextOf } from '../audit/audit'
import { principalOf } from '../auth/principal'
import { findUserById } from '../auth/users'
import { lifecycleActor, type LifecycleActor } from '../lifecycle/events'
import { withSchool, type SchoolScope } from '../db/school-scope'
import { completeIdempotentIn, idempotent } from '../http/idempotency'
import {
  authorize,
  authorizeList,
  hideFields,
  permission,
  schoolIdOf,
  withSchoolFor,
  type ListScope,
} from '../http/permission'
import type { AppEnv } from '../http/types'
import { validate } from '../http/validate'
import { AppError } from '../lib/errors'
import {
  changeEnrolment,
  createStudent,
  guardianWithLinks,
  studentSnapshot,
  updateGuardian,
  updateStudent,
} from '../people/student-writes'
import { getStudent, listSections, listStudents, studentRef, type StudentFilterScope } from '../people/students'
import { byId, enrolmentBody, guardianPatch, newStudentBody, studentListQuery, studentPatch } from './people-schemas'

/** Response properties guarded by a field rule (guardian contact details). */
export const STUDENT_FIELDS: Record<string, FieldKey> = { phone: 'guardian_phones', email: 'guardian_phones' }

export function studentFilter(scope: ListScope): StudentFilterScope {
  if ('all' in scope) return { all: true }
  if ('sectionIds' in scope) return { sectionIds: scope.sectionIds }
  if ('childIds' in scope) return { childIds: scope.childIds }
  return { none: true }
}

/**
 * Inside a transaction: finds the student, checks `action` against them (403 for a scoped role either way), and 404s
 * a missing one for whole-school roles. Returns the principal.
 */
export async function checkStudent(
  c: Context<AppEnv>,
  scope: SchoolScope,
  action: Action,
  id: string,
): Promise<Principal> {
  const ref = await studentRef(scope, id)
  const principal = await authorize(c, action, { studentId: id, sectionId: ref?.sectionId ?? null })
  if (!ref) throw new AppError('not_found', 'No such student.')
  return principal
}

/** The person writing, as the lifecycle's history names them (their account's name read before the transaction opens). */
export async function lifecycleActorFor(c: Context<AppEnv>): Promise<(scope: SchoolScope) => Promise<LifecycleActor>> {
  const ctx = auditContextOf(c)
  const accountName = (await findUserById(c.var.deps.db, ctx.actorId))?.name ?? null
  return (scope) => lifecycleActor(scope, ctx.actorId, accountName)
}

/**
 * A read in the session's school (no write, so no scope-commit check needed beyond the gate's), or, for a support
 * view (Prompt 33), in its grant's school: read-only in the database, and only on routes its allowlist names.
 */
export function readSchool<T>(c: Context<AppEnv>, fn: (scope: SchoolScope) => Promise<T>): Promise<T> {
  return withSchool(c.var.deps.db, schoolIdOf(c), fn)
}

/** The links' relation for the audit diff, when they agree (one child, or siblings linked the same way). */
function relationOf(links: { relation: string }[]): { relation?: string } {
  const values = [...new Set(links.map((l) => l.relation))]
  return values.length === 1 ? { relation: values[0]! } : {}
}

/**
 * A student as this caller may see them: guardian contact details by field rule, and the date of the latest office
 * note only for roles that may read notes (students.notes.view), since even the date says something about the file.
 */
export function show<T extends ApiStudent>(principal: Principal, student: T): T {
  const visible = can(principal, 'students.notes.view') ? student : { ...student, lastNoteOn: null }
  return hideFields(principal, visible, STUDENT_FIELDS)
}

async function loadStudent(scope: SchoolScope, id: string): Promise<ApiStudent> {
  const student = await getStudent(scope, id)
  if (!student) throw new AppError('not_found', 'No such student.')
  return student
}

export function studentRoutes() {
  const r = new Hono<AppEnv>()

  r.get('/sections', permission('students.view'), async (c) => {
    const filter = studentFilter(await authorizeList(c, 'students.view'))
    return c.json(await readSchool(c, (scope) => listSections(scope, filter)))
  })

  r.get('/students', permission('students.view'), validate('query', studentListQuery), async (c) => {
    const query = c.req.valid('query')
    const filter = studentFilter(await authorizeList(c, 'students.view'))
    const principal = await principalOf(c)
    const page = await readSchool(c, (scope) =>
      listStudents(scope, { ...query, scope: filter, searchPhones: canSeeField(principal, 'guardian_phones') }),
    )
    return c.json({ ...page, items: page.items.map((s) => show(principal, s)) })
  })

  r.get('/students/:id', permission('students.view'), validate('param', byId), async (c) => {
    const { id } = c.req.valid('param')
    const { principal, student } = await readSchool(c, async (scope) => ({
      principal: await checkStudent(c, scope, 'students.view', id),
      student: await loadStudent(scope, id),
    }))
    return c.json(show(principal, student))
  })

  r.post('/students', permission('students.edit'), idempotent(), validate('json', newStudentBody), async (c) => {
    const input = c.req.valid('json')
    const { clock } = c.var.deps
    const actorOf = await lifecycleActorFor(c)
    const body = await withSchoolFor(c, async (scope) => {
      const principal = await authorize(c, 'students.edit', { sectionId: input.sectionId })
      const id = await createStudent(scope, clock, input, await actorOf(scope))
      const student = await loadStudent(scope, id)
      await audit(scope, auditContextOf(c), 'student.create', { type: 'student', id }, null, {
        admissionNo: student.admissionNo,
        firstName: student.firstName,
        lastName: student.lastName,
        dob: student.dob,
        gender: student.gender,
        house: student.house,
        apaarId: student.apaarId,
        sectionId: student.enrolment?.sectionId ?? null,
        rollNo: student.enrolment?.rollNo ?? null,
        guardians: student.guardians.map((g) => ({ name: g.name, relation: g.relation, phone: g.phone })),
      })
      const shown = show(principal, student)
      await completeIdempotentIn(c, scope.tx, 201, shown)
      return shown
    })
    return c.json(body, 201)
  })

  r.patch(
    '/students/:id',
    permission('students.edit'),
    idempotent(),
    validate('param', byId),
    validate('json', studentPatch),
    async (c) => {
      const { id } = c.req.valid('param')
      const changes = c.req.valid('json')
      const { clock } = c.var.deps
      const actorOf = await lifecycleActorFor(c)
      const body = await withSchoolFor(c, async (scope) => {
        const principal = await checkStudent(c, scope, 'students.edit', id)
        const before = await studentSnapshot(scope, id)
        await updateStudent(scope, clock, id, changes, await actorOf(scope))
        const after = await studentSnapshot(scope, id)
        await audit(scope, auditContextOf(c), 'student.update', { type: 'student', id }, before, after)
        const shown = show(principal, await loadStudent(scope, id))
        await completeIdempotentIn(c, scope.tx, 200, shown)
        return shown
      })
      return c.json(body)
    },
  )

  r.put(
    '/students/:id/enrolment',
    permission('students.edit'),
    idempotent(),
    validate('param', byId),
    validate('json', enrolmentBody),
    async (c) => {
      const { id } = c.req.valid('param')
      const input = c.req.valid('json')
      const { clock } = c.var.deps
      const actorOf = await lifecycleActorFor(c)
      const body = await withSchoolFor(c, async (scope) => {
        const principal = await checkStudent(c, scope, 'students.edit', id)
        // The new section must be in scope too.
        await authorize(c, 'students.edit', { studentId: id, sectionId: input.sectionId })
        const change = await changeEnrolment(scope, clock, id, input, await actorOf(scope))
        await audit(
          scope,
          auditContextOf(c),
          'student.enrolment_change',
          { type: 'student', id },
          change.before,
          change.after,
        )
        const shown = show(principal, await loadStudent(scope, id))
        await completeIdempotentIn(c, scope.tx, 200, shown)
        return shown
      })
      return c.json(body)
    },
  )

  r.patch(
    '/guardians/:id',
    permission('students.edit'),
    idempotent(),
    validate('param', byId),
    validate('json', guardianPatch),
    async (c) => {
      const { id } = c.req.valid('param')
      const changes = c.req.valid('json')
      const body = await withSchoolFor(c, async (scope) => {
        const guardian = await guardianWithLinks(scope, id)
        const principal = await principalOf(c)
        // A guardian is in scope through any of their children.
        const links = guardian?.links ?? []
        const link = links.find((l) => can(principal, 'students.edit', l)) ?? links[0] ?? {}
        await authorize(c, 'students.edit', link)
        if (!guardian) throw new AppError('not_found', 'No such guardian.')
        // Contact details are behind guardian_phones: a role that can't see them can't change them either.
        if (
          (changes.phone !== undefined || changes.email !== undefined) &&
          !canSeeField(principal, 'guardian_phones')
        ) {
          throw new AppError('forbidden', "You don't have permission to change guardians' contact details.")
        }
        // relation is per link: it changes only the links to children in the caller's scope.
        const inScope = links.filter((l) => can(principal, 'students.edit', l))
        await updateGuardian(
          scope,
          id,
          changes,
          inScope.map((l) => l.studentId),
        )
        const after = (await guardianWithLinks(scope, id))!
        const afterInScope = after.links.filter((l) => inScope.some((x) => x.studentId === l.studentId))
        await audit(
          scope,
          auditContextOf(c),
          'guardian.update',
          { type: 'guardian', id },
          { ...guardian.fields, ...relationOf(inScope) },
          { ...after.fields, ...relationOf(afterInScope) },
        )
        const shown = hideFields(
          principal,
          { id, ...after.fields, relation: afterInScope[0]?.relation ?? null },
          STUDENT_FIELDS,
        )
        await completeIdempotentIn(c, scope.tx, 200, shown)
        return shown
      })
      return c.json(body)
    },
  )

  return r
}
