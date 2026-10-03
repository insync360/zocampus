// Telling the other side about a new message (Prompt 23; COM-6), through Prompt 15's path: a bell item per person
// (notifications, notice.message, dedupe key message:<id>) written in the message's own transaction, then a push to
// their live devices through the one message gateway (src/notifications/push.ts), from the message-push job (or, when
// the job queue isn't running, right after the commit).
//
// The item names who wrote (the teacher's name, or the parent's) and links to the thread; it never carries the message:
// a push leaves the app, and the message is personal data.
//
//   parent wrote → the teacher's account (their staff record's)
//   teacher wrote → every account of the child's guardians (the family sees the thread), in each one's language
import { sql } from 'drizzle-orm'
import { pushLanguageOf } from '@shared/notifications'
import { threadLink, type ThreadSide } from '@shared/threads'
import { staffAccounts } from '../auth/circular-accounts'
import { parentAccountsByPhone } from '../auth/push-recipients'
import type { Database } from '../db/pool'
import { withSchool, type SchoolScope } from '../db/school-scope'
import { JobQueueNotRunningError, type SchoolEnqueue } from '../jobs/enqueue'
import type { Clock } from '../lib/clock'
import { uuidv7 } from '../lib/uuid'
import type { MessageGateway } from '../messaging'
import { pushNotifications, type PushOutcome } from '../notifications/push'
import { guardianLanguages, guardianPhonesOf } from './context'

export interface NewMessage {
  threadId: string
  messageId: string
  /** Who wrote it. */
  from: ThreadSide
  studentId: string
  staffId: string
  /** The writer's name, as the other side sees it. */
  authorName: string
}

/** What happens to the push: the job will send it, or the caller sends it after the commit ('inline'). */
export type PushStep = 'queued' | 'inline' | 'none'

/**
 * In the message's transaction: a bell item for each person on the other side, and the job that pushes them. Returns
 * how many people it reached in the app and what happens to the push.
 */
export async function notifyNewMessage(
  scope: SchoolScope,
  deps: { clock: Clock; enqueue: SchoolEnqueue },
  message: NewMessage,
): Promise<{ notified: number; push: PushStep }> {
  const people: { userId: string; language: string }[] =
    message.from === 'parent'
      ? (await staffAccounts(scope, [message.staffId])).map((a) => ({ userId: a.userId, language: 'en' }))
      : await (async () => {
          const phones = await guardianPhonesOf(scope, message.studentId)
          const languages = await guardianLanguages(scope, phones)
          return (await parentAccountsByPhone(scope, phones)).map((a) => ({
            userId: a.userId,
            language: languages.get(a.phone) ?? 'en',
          }))
        })()
  const unique = [...new Map(people.map((p) => [p.userId, p])).values()]
  if (!unique.length) return { notified: 0, push: 'none' }
  const now = deps.clock.now()
  const to: ThreadSide = message.from === 'parent' ? 'staff' : 'parent'
  const rows = unique.map(
    (p) => sql`(${uuidv7(now.getTime())}::uuid, ${scope.schoolId}::uuid, ${p.userId}::uuid, 'notice.message',
                ${JSON.stringify({ name: message.authorName })}::jsonb,
                ${JSON.stringify({ threadId: message.threadId, messageId: message.messageId })}::jsonb,
                ${threadLink(to)}, 'com', ${pushLanguageOf(p.language)}, ${`message:${message.messageId}`},
                ${now.toISOString()}::timestamptz)`,
  )
  await scope.tx.execute(sql`
    INSERT INTO notifications (id, school_id, user_id, title_key, title_vars, params, link, module, language,
                               dedupe_key, created_at)
    VALUES ${sql.join(rows, sql`, `)}
    ON CONFLICT (school_id, user_id, dedupe_key) WHERE dedupe_key IS NOT NULL DO NOTHING`)
  try {
    await deps.enqueue(scope, 'message-push', { messageId: message.messageId })
    return { notified: unique.length, push: 'queued' }
  } catch (error) {
    if (error instanceof JobQueueNotRunningError) return { notified: unique.length, push: 'inline' }
    throw error
  }
}

export interface MessagePushDeps {
  db: Database
  clock: Clock
  gateway: MessageGateway
}

/** The message-push job (and the inline fallback): pushes the message's bell items not pushed yet. */
export async function pushMessage(deps: MessagePushDeps, schoolId: string, messageId: string): Promise<PushOutcome> {
  const ids = await withSchool(deps.db, schoolId, async ({ tx }) => {
    const { rows } = await tx.execute<{ id: string }>(sql`
      SELECT id FROM notifications WHERE dedupe_key = ${`message:${messageId}`} AND pushed_at IS NULL`)
    return rows.map((r) => r.id)
  })
  return pushNotifications(deps, schoolId, ids)
}
