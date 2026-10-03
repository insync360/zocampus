// Parent queries (Prompt 23; PRD COM-6). Contract: shared/threads.ts.
//
//   GET   /queries                  communication.view              a parent's children's queries, or (a whole-school
//                                                                   role) every query, with the 24 h / 48 h pills
//   POST  /queries                  communication.edit              a parent raises one about their child: 201, Q-<n>
//   POST  /queries/:id/messages     communication.edit              the parent adds to their own query (not resolved)
//   POST  /queries/:id/replies      communication.queries.manage    the school replies (under the team's name); an open
//                                                                   query moves to in progress
//   PATCH /queries/:id              communication.queries.manage    status and/or assignee
//
// A parent reaches only their own children's queries (another family's is the same 404 as a missing one); the console
// needs a whole-school role. The guardian's phone goes to the console only, under the guardian_phones field rule.
// Query text is personal data: it is never logged or audited (the audit entry has the number, category and length).
import type { Context } from 'hono'
import { Hono } from 'hono'
import { can } from '@shared/permissions'
import type { ApiParentQuery } from '@shared/threads'
import { audit, auditContextOf } from '../audit/audit'
import { principalOf } from '../auth/principal'
import { findUserById } from '../auth/users'
import type { SchoolScope } from '../db/school-scope'
import { completeIdempotentIn, idempotent } from '../http/idempotency'
import { authorize, authorizeList, hideFields, permission, withSchoolFor } from '../http/permission'
import { rateLimit } from '../http/rate-limit'
import type { AppEnv } from '../http/types'
import { validate } from '../http/validate'
import { AppError } from '../lib/errors'
import { businessNow, guardianFor, staffById } from '../threads/context'
import {
  addQueryMessage,
  listQueries,
  markSchoolReply,
  queryRow,
  raiseQuery,
  schoolAuthor,
  touchQuery,
  updateQuery,
} from '../threads/queries'
import { byId, queryReplyBody, queryUpdateBody, raiseQueryBody } from './threads-schemas'

const SCHOOL_ONLY = { scope: 'school-only' } as const
const RAISE_LIMIT = rateLimit({ name: 'parent-queries', limit: 20, windowSeconds: 3600, by: 'user' })
/** A parent's follow-ups on their queries: a conversation's pace, apart from raising new ones. */
const FOLLOW_UP_LIMIT = rateLimit({ name: 'parent-query-messages', limit: 30, windowSeconds: 60, by: 'user' })

const notFound = () => new AppError('not_found', 'No such query.')

/** One query as the caller sees it (after a write). */
/**
 * One query as the caller sees it after a write, carrying only the message just written (none for a status change):
 * the client adds it to the conversation it has, and the response kept for idempotent replays holds no second copy of
 * the whole conversation.
 */
async function oneQuery(scope: SchoolScope, id: string, now: Date, messageId: string | null): Promise<ApiParentQuery> {
  const [query] = await listQueries(scope, { ids: [id] }, now)
  if (!query) throw notFound()
  return { ...query, messages: query.messages.filter((m) => m.id === messageId) }
}

/** What a parent may see of a query: everything but the guardian's phone (the console's field). */
const forParent = ({ guardianPhone: _phone, ...q }: ApiParentQuery): ApiParentQuery => q

async function parentPhone(c: Context<AppEnv>, userId: string): Promise<string> {
  const phone = (await findUserById(c.var.deps.db, userId))?.phone
  if (!phone) throw new AppError('forbidden', "You don't have permission to do that.")
  return phone
}

export function queryRoutes() {
  const r = new Hono<AppEnv>()

  r.get('/queries', permission('communication.view'), async (c) => {
    const list = await authorizeList(c, 'communication.view')
    const principal = await principalOf(c)
    const { clock } = c.var.deps
    const body = await withSchoolFor(c, async (scope) => {
      const now = await businessNow(scope, clock)
      if ('childIds' in list) return (await listQueries(scope, { childIds: list.childIds }, now)).map(forParent)
      // The console: a role that answers queries for the school (admin, principal). Anyone else (a teacher, the
      // counsellor, non-teaching staff) has no queries list: parents' tickets aren't theirs to read.
      if ('all' in list && can(principal, 'communication.queries.manage')) return listQueries(scope, { all: true }, now)
      return []
    })
    return c.json(hideFields(principal, body, { guardianPhone: 'guardian_phones' }))
  })

  r.post(
    '/queries',
    permission('communication.edit'),
    RAISE_LIMIT,
    idempotent(),
    validate('json', raiseQueryBody),
    async (c) => {
      const input = c.req.valid('json')
      const principal = await principalOf(c)
      if (principal.role !== 'parent') throw new AppError('forbidden', 'Queries are raised by parents.')
      await authorize(c, 'communication.edit', { studentId: input.studentId })
      const phone = await parentPhone(c, principal.userId)
      const { clock } = c.var.deps
      const body = await withSchoolFor(c, async (scope) => {
        const guardian = await guardianFor(scope, phone, input.studentId)
        if (!guardian) throw new AppError('forbidden', "You don't have permission to do that.")
        const now = await businessNow(scope, clock)
        const raised = await raiseQuery(scope, { ...input, guardian, userId: principal.userId, now })
        await audit(scope, auditContextOf(c), 'query.raised', { type: 'parent_query', id: raised.id }, null, {
          ref: `Q-${raised.number}`,
          category: input.category,
          studentId: input.studentId,
          length: input.text.length,
        })
        const query = forParent(await oneQuery(scope, raised.id, now, raised.messageId))
        await completeIdempotentIn(c, scope.tx, 201, query)
        return query
      })
      return c.json(body, 201)
    },
  )

  r.post(
    '/queries/:id/messages',
    permission('communication.edit'),
    FOLLOW_UP_LIMIT,
    idempotent(),
    validate('param', byId),
    validate('json', queryReplyBody),
    async (c) => {
      const { id } = c.req.valid('param')
      const { text } = c.req.valid('json')
      const principal = await principalOf(c)
      if (principal.role !== 'parent') throw notFound()
      const phone = await parentPhone(c, principal.userId)
      const { clock } = c.var.deps
      const body = await withSchoolFor(c, async (scope) => {
        const row = await queryRow(scope, id, { childIds: principal.childIds, lock: true })
        if (!row) throw notFound()
        await authorize(c, 'communication.edit', { studentId: row.student_id })
        if (row.status === 'resolved') throw new AppError('conflict', 'This query is resolved. Raise a new one.')
        const guardian = await guardianFor(scope, phone, row.student_id)
        if (!guardian) throw new AppError('forbidden', "You don't have permission to do that.")
        const now = await businessNow(scope, clock)
        const messageId = await addQueryMessage(scope, {
          queryId: id,
          sender: 'parent',
          authorName: guardian.name,
          userId: principal.userId,
          text,
          now,
        })
        await touchQuery(scope, id, now)
        await audit(scope, auditContextOf(c), 'query.parent_message', { type: 'parent_query', id }, null, {
          ref: `Q-${row.number}`,
          length: text.length,
        })
        const query = forParent(await oneQuery(scope, id, now, messageId))
        await completeIdempotentIn(c, scope.tx, 201, query)
        return query
      })
      return c.json(body, 201)
    },
  )

  r.post(
    '/queries/:id/replies',
    permission('communication.queries.manage', SCHOOL_ONLY),
    idempotent(),
    validate('param', byId),
    validate('json', queryReplyBody),
    async (c) => {
      const { id } = c.req.valid('param')
      const { text } = c.req.valid('json')
      const principal = await principalOf(c)
      const { clock } = c.var.deps
      const body = await withSchoolFor(c, async (scope) => {
        const row = await queryRow(scope, id, { lock: true })
        if (!row) throw notFound()
        const now = await businessNow(scope, clock)
        const author = schoolAuthor(row)
        const messageId = await addQueryMessage(scope, {
          queryId: id,
          sender: 'school',
          authorName: author,
          userId: principal.userId,
          text,
          now,
        })
        await markSchoolReply(scope, id, now)
        await audit(
          scope,
          auditContextOf(c),
          'query.replied',
          { type: 'parent_query', id },
          { status: row.status },
          {
            status: row.status === 'open' ? 'in_progress' : row.status,
            ref: `Q-${row.number}`,
            author,
            length: text.length,
          },
        )
        const query = hideFields(principal, await oneQuery(scope, id, now, messageId), {
          guardianPhone: 'guardian_phones',
        })
        await completeIdempotentIn(c, scope.tx, 201, query)
        return query
      })
      return c.json(body, 201)
    },
  )

  r.patch(
    '/queries/:id',
    permission('communication.queries.manage', SCHOOL_ONLY),
    idempotent(),
    validate('param', byId),
    validate('json', queryUpdateBody),
    async (c) => {
      const { id } = c.req.valid('param')
      const change = c.req.valid('json')
      const principal = await principalOf(c)
      const { clock } = c.var.deps
      const body = await withSchoolFor(c, async (scope) => {
        const row = await queryRow(scope, id, { lock: true })
        if (!row) throw notFound()
        if (change.assigneeStaffId) {
          // A new assignee must be on the staff; null clears it.
          const staff = (await staffById(scope, [change.assigneeStaffId])).get(change.assigneeStaffId)
          if (!staff?.active) throw new AppError('bad_request', 'Choose a member of staff.')
        }
        const now = await businessNow(scope, clock)
        await updateQuery(scope, row, change, now)
        await audit(
          scope,
          auditContextOf(c),
          'query.updated',
          { type: 'parent_query', id },
          { status: row.status, assigneeStaffId: row.assignee_staff_id },
          {
            status: change.status ?? row.status,
            assigneeStaffId: change.assigneeStaffId === undefined ? row.assignee_staff_id : change.assigneeStaffId,
          },
        )
        const query = hideFields(principal, await oneQuery(scope, id, now, null), { guardianPhone: 'guardian_phones' })
        await completeIdempotentIn(c, scope.tx, 200, query)
        return query
      })
      return c.json(body)
    },
  )

  return r
}
