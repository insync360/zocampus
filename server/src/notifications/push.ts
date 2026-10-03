// Pushing notifications to people's devices (Prompt 15; COM-2). Every push goes through the one message gateway as
// the "push" channel, so the school's test mode (the UAT whitelist), its channels and the message log all apply, and
// nothing here can reach a push service itself (messaging-boundary.test.ts).
//
// pushNotifications(deps, schoolId, ids):
//   1. reads the items not pushed yet and their people's live devices (src/auth/push-recipients.ts: only devices whose
//      session is still live), in one transaction;
//   2. renders each item in its person's language (shared/notifications.ts renderPush) and dispatches one push per
//      item per device: title, one sentence and the app path, nothing else;
//   3. marks the items pushed (a retried job never pushes them again) and deletes the subscriptions the push service
//      said are gone (SendResult.gone: 404 or 410).
// Between 2 and 3 a crash could push an item twice; the push carries the item's id as its tag, so the device shows
// it once.
import { sql } from 'drizzle-orm'
import { isNotificationKey, pushLanguageOf, renderPush, type NotificationKey } from '@shared/notifications'
import type { MessagePurpose } from '@shared/uat'
import { liveDevicesOf, type LiveDevice } from '../auth/push-recipients'
import type { Database } from '../db/pool'
import { withSchool } from '../db/school-scope'
import type { Clock } from '../lib/clock'
import type { MessageGateway, OutboundMessage } from '../messaging'

export interface PushDeps {
  db: Database
  clock: Clock
  gateway: MessageGateway
}

/** The message_log purpose of each kind of notification. */
const PURPOSE: Record<NotificationKey, MessagePurpose> = {
  'notice.absent': 'absent_alert',
}

export type PushOutcome = {
  /** Items handed to the gateway (each to all of its person's devices, maybe none). */
  items: number
  /** Pushes, one per item per device. */
  messages: number
  delivered: number
  suppressed: number
  failed: number
  /** Dead subscriptions deleted. */
  removed: number
}

const NOTHING: PushOutcome = { items: 0, messages: 0, delivered: 0, suppressed: 0, failed: 0, removed: 0 }

export async function pushNotifications(
  deps: PushDeps,
  schoolId: string,
  ids: readonly string[],
): Promise<PushOutcome> {
  if (!ids.length) return NOTHING
  const now = deps.clock.now()
  const { pending, devices } = await withSchool(deps.db, schoolId, async (scope) => {
    const { rows } = await scope.tx.execute<{
      id: string
      user_id: string
      title_key: string
      title_vars: Record<string, unknown> | null
      link: string
      language: string
    }>(sql`
      SELECT id, user_id, title_key, title_vars, link, language FROM notifications
       WHERE id = ANY(${sql.param([...ids])}::uuid[]) AND pushed_at IS NULL
       ORDER BY created_at, id`)
    const users = [...new Set(rows.map((r) => r.user_id))]
    return { pending: rows, devices: await liveDevicesOf(scope, users, now) }
  })
  if (!pending.length) return NOTHING

  const byUser = new Map<string, LiveDevice[]>()
  for (const d of devices) byUser.set(d.userId, [...(byUser.get(d.userId) ?? []), d])
  const messages: OutboundMessage[] = []
  for (const item of pending) {
    if (!isNotificationKey(item.title_key)) continue
    const vars = Object.fromEntries(
      Object.entries(item.title_vars ?? {}).filter((e): e is [string, string] => typeof e[1] === 'string'),
    )
    const text = renderPush(item.title_key, vars, pushLanguageOf(item.language))
    for (const device of byUser.get(item.user_id) ?? []) {
      messages.push({
        channel: 'push',
        to: device.id,
        recipient: { phone: device.phone, email: device.email },
        purpose: PURPOSE[item.title_key],
        title: text.title,
        text: text.body,
        link: item.link,
        tag: item.id,
        push: { endpoint: device.endpoint, p256dh: device.p256dh, auth: device.auth },
      })
    }
  }

  const result = messages.length
    ? await deps.gateway.dispatch(messages, { scope: { schools: [schoolId] } })
    : { delivered: 0, suppressed: 0, failed: 0, gone: [] as string[] }

  const removed = await withSchool(deps.db, schoolId, async ({ tx }) => {
    await tx.execute(sql`
      UPDATE notifications SET pushed_at = ${now.toISOString()}::timestamptz
       WHERE id = ANY(${sql.param(pending.map((p) => p.id))}::uuid[]) AND pushed_at IS NULL`)
    if (!result.gone.length) return 0
    const deleted = await tx.execute(
      sql`DELETE FROM push_subscriptions WHERE id = ANY(${sql.param(result.gone)}::uuid[])`,
    )
    return deleted.rowCount ?? 0
  })
  return {
    items: pending.length,
    messages: messages.length,
    delivered: result.delivered,
    suppressed: result.suppressed,
    failed: result.failed,
    removed,
  }
}
