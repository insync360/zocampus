// Parent ↔ teacher messages (Prompt 23; PRD COM-6). Contract: shared/threads.ts.
//
//   GET  /threads                    communication.view   the caller's threads (a parent's children's, or a teacher's
//                                                         own), each side's unread count, and whether messaging is open
//   POST /threads/messages           communication.edit   a parent writes to a child's teacher (starts the thread if
//                                                         needed): 201 the thread
//   POST /threads/:id/messages       communication.edit   either side writes in a thread they are a party to: 201
//   POST /threads/:id/read           communication.view   the caller's side opened it (its unread count goes to 0)
//
// Who: a parent reaches only their own children's threads, and writes only to a child's class teacher or a teacher of
// the child's section; a staff member reaches only the threads they are the teacher in (the school's admins don't read
// other people's conversations). Another family's or teacher's thread is the same 404 as one that doesn't exist.
// When: messages go only within messaging hours (school days, 9 AM to 5 PM IST, by the school's clock: the demo's fixed
// day for the demo school): 409 messaging_closed otherwise.
// Personal data: a message's text is never logged or audited; the audit entry has the thread, the side and the length.
import type { Context } from 'hono'
import { Hono } from 'hono'
import type { ThreadsPage } from '@shared/threads'
import { audit, auditContextOf } from '../audit/audit'
import { signedIn } from '../auth/middleware'
import { principalOf } from '../auth/principal'
import { findUserById } from '../auth/users'
import { completeIdempotentIn, idempotent } from '../http/idempotency'
import { authorize, authorizeList, permission, withSchoolFor } from '../http/permission'
import { rateLimit } from '../http/rate-limit'
import type { AppEnv } from '../http/types'
import { validate } from '../http/validate'
import { AppError } from '../lib/errors'
import { businessNow, guardianFor, messagingOpen, staffById, teachesStudent } from '../threads/context'
import { notifyNewMessage, pushMessage, type PushStep } from '../threads/notify'
import {
  addMessage,
  markThreadRead,
  parentThreads,
  readThread,
  staffThreads,
  threadFor,
  threadForPair,
  type Reader,
} from '../threads/threads'
import { byId, newThreadMessageBody, threadMessageBody } from './threads-schemas'
import type { SchoolScope } from '../db/school-scope'

/** Messages a person may send a minute (a typo's resend is fine; a script isn't). */
const SEND_LIMIT = rateLimit({ name: 'thread-messages', limit: 30, windowSeconds: 60, by: 'user' })

/** The caller's side: a parent (their children) or a staff member (their own record); null for neither. */
async function readerOf(c: Context<AppEnv>): Promise<Reader | null> {
  const principal = await principalOf(c)
  if (principal.role === 'parent') return { side: 'parent', childIds: principal.childIds }
  return principal.staffId ? { side: 'staff', staffId: principal.staffId } : null
}

const closed = () => new AppError('messaging_closed', 'Messages can be sent between 9 AM and 5 PM on school days.')

/** After the commit: when the job queue isn't running, push the message's bell items here (never fails the request). */
async function pushIfInline(c: Context<AppEnv>, step: PushStep, messageId: string) {
  if (step !== 'inline') return
  const { db, clock, messaging } = c.var.deps
  try {
    await pushMessage({ db, clock, gateway: messaging.gateway }, signedIn(c).schoolId, messageId)
  } catch (error) {
    c.var.log.error({ err: error, messageId }, 'message push failed (the message is in the app)')
  }
}

async function auditMessage(
  scope: SchoolScope,
  c: Context<AppEnv>,
  thread: { id: string; studentId: string; staffId: string },
  message: { id: string; from: 'parent' | 'staff'; length: number; notified: number },
) {
  // Metadata only: the text is personal data and never goes into the audit log.
  await audit(scope, auditContextOf(c), 'thread.message_sent', { type: 'message_thread', id: thread.id }, null, {
    messageId: message.id,
    from: message.from,
    studentId: thread.studentId,
    staffId: thread.staffId,
    length: message.length,
    notified: message.notified,
  })
}

export function threadRoutes() {
  const r = new Hono<AppEnv>()

  r.get('/threads', permission('communication.view'), async (c) => {
    // The list is the caller's own (their children's, or their own as the teacher), whatever their role's scope.
    await authorizeList(c, 'communication.view')
    const reader = await readerOf(c)
    const { clock } = c.var.deps
    const body = await withSchoolFor(c, async (scope): Promise<ThreadsPage> => {
      const now = await businessNow(scope, clock)
      const threads = !reader
        ? []
        : reader.side === 'parent'
          ? await parentThreads(scope, reader.childIds)
          : await staffThreads(scope, reader.staffId)
      return { threads, canMessageNow: await messagingOpen(scope, now) }
    })
    return c.json(body)
  })

  r.post(
    '/threads/messages',
    permission('communication.edit'),
    SEND_LIMIT,
    idempotent(),
    validate('json', newThreadMessageBody),
    async (c) => {
      const input = c.req.valid('json')
      const principal = await principalOf(c)
      if (principal.role !== 'parent') throw new AppError('forbidden', 'Only a parent starts a conversation.')
      // The child must be the parent's own (403 otherwise; no record of another family is read).
      await authorize(c, 'communication.edit', { studentId: input.studentId })
      const phone = (await findUserById(c.var.deps.db, principal.userId))?.phone
      if (!phone) throw new AppError('forbidden', "You don't have permission to do that.")
      const { clock, jobs } = c.var.deps
      const { body, push, messageId } = await withSchoolFor(c, async (scope) => {
        const now = await businessNow(scope, clock)
        if (!(await messagingOpen(scope, now))) throw closed()
        if (!(await teachesStudent(scope, input.staffId, input.studentId))) {
          throw new AppError('forbidden', "You can message your child's class teacher or subject teachers only.")
        }
        const guardian = await guardianFor(scope, phone, input.studentId)
        if (!guardian) throw new AppError('forbidden', "You don't have permission to do that.")
        const threadId = await threadForPair(scope, { ...input, guardianId: guardian.id, now })
        const messageId = await addMessage(scope, {
          threadId,
          from: 'parent',
          guardianId: guardian.id,
          staffId: null,
          userId: principal.userId,
          text: input.text,
          now,
        })
        const sent = await notifyNewMessage(
          scope,
          { clock, enqueue: jobs.enqueue },
          {
            threadId,
            messageId,
            from: 'parent',
            studentId: input.studentId,
            staffId: input.staffId,
            authorName: guardian.name,
          },
        )
        await auditMessage(
          scope,
          c,
          { id: threadId, ...input },
          {
            id: messageId,
            from: 'parent',
            length: input.text.length,
            notified: sent.notified,
          },
        )
        const thread = await readThread(scope, { side: 'parent', childIds: principal.childIds }, threadId, messageId)
        await completeIdempotentIn(c, scope.tx, 201, thread)
        return { body: thread, push: sent.push, messageId }
      })
      await pushIfInline(c, push, messageId)
      return c.json(body, 201)
    },
  )

  r.post(
    '/threads/:id/messages',
    permission('communication.edit'),
    SEND_LIMIT,
    idempotent(),
    validate('param', byId),
    validate('json', threadMessageBody),
    async (c) => {
      const { id } = c.req.valid('param')
      const { text } = c.req.valid('json')
      const reader = await readerOf(c)
      if (!reader) throw new AppError('not_found', 'No such conversation.')
      const principal = await principalOf(c)
      const phone = reader.side === 'parent' ? (await findUserById(c.var.deps.db, principal.userId))?.phone : null
      const { clock, jobs } = c.var.deps
      const { body, push, messageId } = await withSchoolFor(c, async (scope) => {
        const thread = await threadFor(scope, reader, id, true)
        if (!thread) throw new AppError('not_found', 'No such conversation.')
        // The scope check on the record (a parent: their child; a teacher: their own thread).
        await authorize(
          c,
          'communication.edit',
          reader.side === 'parent' ? { studentId: thread.studentId } : { staffId: thread.staffId },
        )
        const now = await businessNow(scope, clock)
        if (!(await messagingOpen(scope, now))) throw closed()
        let guardianId: string | null = null
        let authorName: string
        if (reader.side === 'parent') {
          if (!(await teachesStudent(scope, thread.staffId, thread.studentId))) {
            throw new AppError('forbidden', "You can message your child's class teacher or subject teachers only.")
          }
          const guardian = phone ? await guardianFor(scope, phone, thread.studentId) : null
          if (!guardian) throw new AppError('forbidden', "You don't have permission to do that.")
          guardianId = guardian.id
          authorName = guardian.name
        } else {
          authorName = (await staffById(scope, [thread.staffId])).get(thread.staffId)?.name ?? 'Teacher'
        }
        const messageId = await addMessage(scope, {
          threadId: thread.id,
          from: reader.side,
          guardianId,
          staffId: reader.side === 'staff' ? thread.staffId : null,
          userId: principal.userId,
          text,
          now,
        })
        const sent = await notifyNewMessage(
          scope,
          { clock, enqueue: jobs.enqueue },
          { threadId: thread.id, messageId, from: reader.side, ...thread, authorName },
        )
        await auditMessage(scope, c, thread, {
          id: messageId,
          from: reader.side,
          length: text.length,
          notified: sent.notified,
        })
        const fresh = await readThread(scope, reader, thread.id, messageId)
        await completeIdempotentIn(c, scope.tx, 201, fresh)
        return { body: fresh, push: sent.push, messageId }
      })
      await pushIfInline(c, push, messageId)
      return c.json(body, 201)
    },
  )

  r.post('/threads/:id/read', permission('communication.view'), idempotent(), validate('param', byId), async (c) => {
    const { id } = c.req.valid('param')
    // The caller's own thread only (threadFor filters by the session's children or staff record). Read receipts are
    // not audited, like the bell's and the circulars'.
    await authorizeList(c, 'communication.view')
    const reader = await readerOf(c)
    const { clock } = c.var.deps
    const body = await withSchoolFor(c, async (scope) => {
      const thread = reader ? await threadFor(scope, reader, id, true) : null
      if (!reader || !thread) throw new AppError('not_found', 'No such conversation.')
      await markThreadRead(scope, thread.id, reader.side, clock.now())
      const result = { id: thread.id, unread: 0 }
      await completeIdempotentIn(c, scope.tx, 200, result)
      return result
    })
    return c.json(body)
  })

  return r
}
