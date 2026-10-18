// The student lifecycle (Prompt 34; PRD CORE-5). The contract is shared/student-lifecycle.ts.
//
//   GET  /students/:id/lifecycle      students.view + scope          the student's history: events, every year's
//                                                                    enrolments, certificates issued
//   POST /students/:id/withdraw       students.lifecycle.manage      the student leaves (201; audited); optionally the
//                                                                    transfer certificate in the same write
//   POST /students/:id/reinstate      students.lifecycle.manage      a student who left comes back, into a section of
//                                                                    this year (201; audited)
//   POST /students/:id/certificates   students.certificates.issue    the transfer certificate, from the gapless series
//                                                                    (201; 200 with the one already issued; audited)
//   GET  /certificates/:id            students.certificates.view     a certificate as issued (the print page)
//
// The writes are the office's (whole-school roles only), idempotent and audited in the write's transaction. A change
// of section stays PUT /students/:id/enrolment and an admission POST /students (src/routes/students.ts); both write
// their event too. The database enforces the state machine whoever asks (migration 0033).
import { Hono } from 'hono'
import { can } from '@shared/permissions'
import { rupeesOfPaise } from '@shared/fee-ledger'
import type { ApiCertificate } from '@shared/student-lifecycle'
import { audit, auditContextOf } from '../audit/audit'
import { completeIdempotentIn, idempotent } from '../http/idempotency'
import { permission, withSchoolFor } from '../http/permission'
import type { AppEnv } from '../http/types'
import { validate } from '../http/validate'
import { AppError } from '../lib/errors'
import { issueTransferCertificate, readCertificate } from '../lifecycle/certificates'
import { readLifecycle } from '../lifecycle/events'
import { leaveSchool, reinstateStudent } from '../lifecycle/transitions'
import { getStudent } from '../people/students'
import { certificateBody, reinstateBody, withdrawBody } from './lifecycle-schemas'
import { byId } from './people-schemas'
import { checkStudent, lifecycleActorFor, readSchool, show } from './students'

const SCHOOL_ONLY = { scope: 'school-only' } as const

/** A certificate for the audit log: what was issued, never the personal details it carries. */
const certificateView = (c: ApiCertificate) => ({
  certificateNo: c.certificateNo,
  kind: c.kind,
  issuedOn: c.issuedOn,
  leftOn: c.data.leftOn,
  lastClass: c.data.lastClass,
  ...(c.data.duesPaise > 0 ? { issuedWithDues: rupeesOfPaise(c.data.duesPaise) } : {}),
})

export function studentLifecycleRoutes() {
  const r = new Hono<AppEnv>()

  r.get('/students/:id/lifecycle', permission('students.view'), validate('param', byId), async (c) => {
    const { id } = c.req.valid('param')
    const body = await readSchool(c, async (scope) => {
      const principal = await checkStudent(c, scope, 'students.view', id)
      const history = await readLifecycle(scope, id, { notes: can(principal, 'students.notes.view') })
      if (!history) throw new AppError('not_found', 'No such student.')
      // Certificates are the office's to read (the fixed action); others see the history without them.
      return can(principal, 'students.certificates.view') ? history : { ...history, certificates: [] }
    })
    return c.json(body)
  })

  r.post(
    '/students/:id/withdraw',
    permission('students.lifecycle.manage', SCHOOL_ONLY),
    idempotent(),
    validate('param', byId),
    validate('json', withdrawBody),
    async (c) => {
      const { id } = c.req.valid('param')
      const input = c.req.valid('json')
      const { clock } = c.var.deps
      const actorOf = await lifecycleActorFor(c)
      const body = await withSchoolFor(c, async (scope) => {
        const principal = await checkStudent(c, scope, 'students.lifecycle.manage', id)
        const actor = await actorOf(scope)
        const before = await getStudent(scope, id)
        const left = await leaveSchool(
          scope,
          clock,
          id,
          { to: 'withdrawn', effectiveOn: input.effectiveOn, reasonCode: input.reasonCode, note: input.note },
          actor,
        )
        await audit(
          scope,
          auditContextOf(c),
          'student.withdraw',
          { type: 'student', id },
          { status: 'active', sectionId: before?.enrolment?.sectionId ?? null },
          { status: 'withdrawn', sectionId: null, lastDay: left.effectiveOn, reason: input.reasonCode },
        )
        let certificate: ApiCertificate | null = null
        if (input.certificate) {
          if (!can(principal, 'students.certificates.issue')) {
            throw new AppError('forbidden', "You don't have permission to issue certificates.")
          }
          const issued = await issueTransferCertificate(scope, clock, id, input.certificate, actor)
          certificate = issued.certificate
          await audit(
            scope,
            auditContextOf(c),
            'student_certificate.issue',
            { type: 'student_certificate', id: certificate.id },
            null,
            { studentId: id, ...certificateView(certificate) },
          )
        }
        const student = await getStudent(scope, id)
        const result = { student: show(principal, student!), certificate }
        await completeIdempotentIn(c, scope.tx, 201, result)
        return result
      })
      return c.json(body, 201)
    },
  )

  r.post(
    '/students/:id/reinstate',
    permission('students.lifecycle.manage', SCHOOL_ONLY),
    idempotent(),
    validate('param', byId),
    validate('json', reinstateBody),
    async (c) => {
      const { id } = c.req.valid('param')
      const input = c.req.valid('json')
      const { clock } = c.var.deps
      const actorOf = await lifecycleActorFor(c)
      const body = await withSchoolFor(c, async (scope) => {
        const principal = await checkStudent(c, scope, 'students.lifecycle.manage', id)
        const before = await getStudent(scope, id)
        await reinstateStudent(scope, clock, id, input, await actorOf(scope))
        const student = (await getStudent(scope, id))!
        await audit(
          scope,
          auditContextOf(c),
          'student.reinstate',
          { type: 'student', id },
          { status: before?.status ?? null, sectionId: before?.enrolment?.sectionId ?? null },
          {
            status: student.status,
            sectionId: student.enrolment?.sectionId ?? null,
            rollNo: student.enrolment?.rollNo ?? null,
          },
        )
        const result = { student: show(principal, student) }
        await completeIdempotentIn(c, scope.tx, 201, result)
        return result
      })
      return c.json(body, 201)
    },
  )

  r.post(
    '/students/:id/certificates',
    permission('students.certificates.issue', SCHOOL_ONLY),
    idempotent(),
    validate('param', byId),
    validate('json', certificateBody),
    async (c) => {
      const { id } = c.req.valid('param')
      const input = c.req.valid('json')
      const { clock } = c.var.deps
      const actorOf = await lifecycleActorFor(c)
      const { status, body } = await withSchoolFor(c, async (scope) => {
        await checkStudent(c, scope, 'students.certificates.issue', id)
        const { certificate, issued } = await issueTransferCertificate(scope, clock, id, input, await actorOf(scope))
        if (issued) {
          await audit(
            scope,
            auditContextOf(c),
            'student_certificate.issue',
            { type: 'student_certificate', id: certificate.id },
            null,
            { studentId: id, ...certificateView(certificate) },
          )
        }
        const status = issued ? (201 as const) : (200 as const)
        await completeIdempotentIn(c, scope.tx, status, certificate)
        return { status, body: certificate }
      })
      return c.json(body, status)
    },
  )

  r.get(
    '/certificates/:id',
    permission('students.certificates.view', SCHOOL_ONLY),
    validate('param', byId),
    async (c) => {
      const { id } = c.req.valid('param')
      const certificate = await readSchool(c, (scope) => readCertificate(scope, id))
      if (!certificate) throw new AppError('not_found', 'No such certificate.')
      return c.json(certificate)
    },
  )

  return r
}
