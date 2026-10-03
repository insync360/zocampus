// Staff records (Prompt 9; PRD CORE-3). The contract is shared/people.ts.
//
//   GET   /staff                                   hr.view   Page<ApiStaff>: paginated, filtered, sorted on the server
//   GET   /staff/:id                               hr.view   ApiStaff (basicPayPaise only with salaries)
//   POST  /staff                                   hr.edit   201 ApiStaff (audited); whole-school roles only
//   PATCH /staff/:id                               hr.edit   ApiStaff (audited)
//   GET   /staff/:id/documents                     hr.view   ApiDocument[]
//   POST  /staff/:id/documents                     hr.edit   201 DocumentUploadTicket
//   POST  /staff/:id/documents/:docId/complete     hr.edit   ApiDocument (audited)
//   GET   /staff/:id/documents/:docId/download     hr.view   DocumentLink
//
// A role whose scope is its own record (non-teaching staff, if a school gives them hr.view) sees only that record.
// Pay is a field rule (salaries) both ways: hidden from roles without it, and they can't set it either.
import { Hono } from 'hono'
import { canSeeField, type FieldKey, type Principal } from '@shared/permissions'
import type { ApiStaff } from '@shared/people'
import { audit, auditContextOf } from '../audit/audit'
import { principalOf } from '../auth/principal'
import type { SchoolScope } from '../db/school-scope'
import { completeIdempotentIn, idempotent } from '../http/idempotency'
import { authorize, authorizeList, hideFields, permission, withSchoolFor } from '../http/permission'
import type { AppEnv } from '../http/types'
import { validate } from '../http/validate'
import { AppError } from '../lib/errors'
import { STAFF_DOCUMENTS } from '../people/documents'
import { createStaff, getStaffMember, listStaff, updateStaff } from '../people/staff'
import { byId, newStaffBody, staffListQuery, staffPatch } from './people-schemas'
import { mountDocuments } from './student-file'
import { readSchool } from './students'

/** Response properties guarded by a field rule. */
export const STAFF_FIELDS: Record<string, FieldKey> = { basicPayPaise: 'salaries' }

const show = (principal: Principal, member: ApiStaff) => hideFields(principal, member, STAFF_FIELDS)

async function loadStaff(scope: SchoolScope, id: string): Promise<ApiStaff> {
  const member = await getStaffMember(scope, id)
  if (!member) throw new AppError('not_found', 'No such staff member.')
  return member
}

/** Only a role that can see pay may set it. */
function checkPay(principal: Principal, input: { basicPayPaise?: number | null }) {
  if (input.basicPayPaise !== undefined && !canSeeField(principal, 'salaries')) {
    throw new AppError('forbidden', "You don't have permission to set pay.")
  }
}

/** Audited fields: the record without derived parts. */
const auditFields = ({ classTeacherOf: _c, createdAt: _t, id: _i, ...rest }: ApiStaff) => rest

export function staffRoutes() {
  const r = new Hono<AppEnv>()

  r.get('/staff', permission('hr.view'), validate('query', staffListQuery), async (c) => {
    const query = c.req.valid('query')
    const listScope = await authorizeList(c, 'hr.view')
    const principal = await principalOf(c)
    const page = await readSchool(c, (scope) =>
      listStaff(scope, {
        ...query,
        status: query.status ?? 'current',
        // Anyone not school-wide sees their own record only.
        scope: 'all' in listScope ? { all: true } : { staffId: principal.staffId },
      }),
    )
    return c.json(hideFields(principal, page, STAFF_FIELDS))
  })

  r.get('/staff/:id', permission('hr.view'), validate('param', byId), async (c) => {
    const { id } = c.req.valid('param')
    // Scope first: a role limited to its own record learns nothing about another id.
    const principal = await authorize(c, 'hr.view', { staffId: id })
    return c.json(show(principal, await readSchool(c, (scope) => loadStaff(scope, id))))
  })

  r.post(
    '/staff',
    permission('hr.edit', { scope: 'school-only' }),
    idempotent(),
    validate('json', newStaffBody),
    async (c) => {
      const input = c.req.valid('json')
      const principal = await principalOf(c)
      checkPay(principal, input)
      const { clock } = c.var.deps
      const body = await withSchoolFor(c, async (scope) => {
        const id = await createStaff(scope, clock, input)
        const member = await loadStaff(scope, id)
        await audit(scope, auditContextOf(c), 'staff.create', { type: 'staff', id }, null, auditFields(member))
        const shown = show(principal, member)
        await completeIdempotentIn(c, scope.tx, 201, shown)
        return shown
      })
      return c.json(body, 201)
    },
  )

  r.patch(
    '/staff/:id',
    permission('hr.edit'),
    idempotent(),
    validate('param', byId),
    validate('json', staffPatch),
    async (c) => {
      const { id } = c.req.valid('param')
      const changes = c.req.valid('json')
      const body = await withSchoolFor(c, async (scope) => {
        const principal = await authorize(c, 'hr.edit', { staffId: id })
        checkPay(principal, changes)
        const before = await loadStaff(scope, id)
        await updateStaff(scope, id, changes)
        const after = await loadStaff(scope, id)
        await audit(
          scope,
          auditContextOf(c),
          'staff.update',
          { type: 'staff', id },
          auditFields(before),
          auditFields(after),
        )
        const shown = show(principal, after)
        await completeIdempotentIn(c, scope.tx, 200, shown)
        return shown
      })
      return c.json(body)
    },
  )

  mountDocuments(r, {
    base: '/staff/:id/documents',
    owner: STAFF_DOCUMENTS,
    view: 'hr.view',
    edit: 'hr.edit',
    check: async (c, scope, action, id) => {
      await authorize(c, action, { staffId: id })
      if (!(await getStaffMember(scope, id))) throw new AppError('not_found', 'No such staff member.')
    },
  })

  return r
}
