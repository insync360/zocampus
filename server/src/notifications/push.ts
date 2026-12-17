// Pushing notifications to people's devices (Prompt 15; COM-2). Every push goes through the one message gateway as
// the "push" channel, so the school's test mode (the UAT whitelist), its channels and the message log all apply, and
// nothing here can reach a push service itself (messaging-boundary.test.ts).
//
// pushNotifications(deps, schoolId, ids):
//   1. claims the items not pushed yet (sets pushed_at in one UPDATE ... RETURNING, so two runs at once never both
//      push an item) and reads their people's live devices, browsers and installed apps (src/auth/push-recipients.ts:
//      only devices whose session is still live);
//   2. renders each item in its person's language (shared/notifications.ts renderPush) and dispatches one push per
//      item per device: title, one sentence and the app path, nothing else;
//   3. deletes the subscriptions and app devices the push service said are gone (SendResult.gone: 404 or 410, or FCM's
//      UNREGISTERED), each from its own table, and releases the items
//      a delivery failed for transiently (a timeout, network error, 429 or 5xx), then throws PushRetryError so the job
//      is retried and only those items are pushed again. A push the service refused for good (another 4xx, e.g. a 403
//      after a VAPID key rotation) is logged as failed and not retried. If the dispatch itself fails, every claim is
//      released. A crash between the claim and the dispatch loses that run's pushes (the items stay in the bell):
//      chosen over the risk of pushing twice.
// A retried item may reach a device that already has it; the push carries the item's id as its tag, so the device
// shows it once.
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

/** The message_log purpose of each kind of notification that is pushed. A kind without one is in-app only. */
const PURPOSE: Partial<Record<NotificationKey, MessagePurpose>> = {
  'notice.absent': 'absent_alert',
  // Prompt 22: a circular's bell item goes to the person's devices too.
  'notice.circular': 'circular',
  // Prompt 24: new homework to the class's parents, and a nudge to a teacher.
  'notice.homework': 'homework',
  'notice.syllabusNudge': 'syllabus_nudge',
  // Prompt 23: a new message in a parent ↔ teacher thread, to the other side's devices.
  'notice.message': 'message',
  // Prompt 26: an exam's results are out for the person's child.
  'notice.results': 'results',
  // Prompt 20: a fee reminder to the child's guardians.
  'notice.feeReminder': 'fee_reminder',
  // Prompt 19: an online fee payment received, failed or held for the office, to the student's family.
  'notice.feePaid': 'fee_payment',
  'notice.feePaymentFailed': 'fee_payment',
  'notice.feePaymentHeld': 'fee_payment',
  // Prompt 28: a staff leave request or claim for the people who decide it, and its outcome for the person who asked.
  'notice.leave': 'staff_leave',
  'notice.leaveApproved': 'staff_leave',
  'notice.leaveRejected': 'staff_leave',
  'notice.leaveCancelled': 'staff_leave',
  'notice.claim': 'staff_claim',
  'notice.claimApproved': 'staff_claim',
  'notice.claimRejected': 'staff_claim',
  'notice.claimPaid': 'staff_claim',
  // Prompt 29: a month's payslip is ready, for the person it is for.
  'notice.payslip': 'payslip',
  // Prompt 33: support access asked for or opened, to the school's admins; a ticket answered, to its raiser.
  'notice.supportRequest': 'support_access',
  'notice.supportBreakGlass': 'support_access',
  'notice.ticketReply': 'support_ticket',
  'notice.ticketResolved': 'support_ticket',
  // Phase 4: leads assigned to a field person, to their app ("New families to visit").
  'notice.admissionsAssigned': 'admissions_assigned',
  // Launch fix: a child's leave request decided by the class teacher, to the family's devices.
  'notice.studentLeaveApproved': 'student_leave',
  'notice.studentLeaveDeclined': 'student_leave',
  // Hostel: a boarder marked absent at the night roll call, to the family's devices.
  'notice.hostelAbsent': 'hostel_absent',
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

/** Some pushes failed for a reason other than a dead subscription: those items are left to push again. */
export class PushRetryError extends Error {
  override name = 'PushRetryError'
}

const NOTHING: PushOutcome = { items: 0, messages: 0, delivered: 0, suppressed: 0, failed: 0, removed: 0 }

export async function pushNotifications(
  deps: PushDeps,
  schoolId: string,
  ids: readonly string[],
): Promise<PushOutcome> {
  if (!ids.length) return NOTHING
  const now = deps.clock.now()
  const at = now.toISOString()
  const { pending, devices } = await withSchool(deps.db, schoolId, async (scope) => {
    const { rows } = await scope.tx.execute<{
      id: string
      user_id: string
      title_key: string
      title_vars: Record<string, unknown> | null
      link: string
      language: string
    }>(sql`
      UPDATE notifications SET pushed_at = ${at}::timestamptz
       WHERE id = ANY(${sql.param([...ids])}::uuid[]) AND pushed_at IS NULL
       RETURNING id, user_id, title_key, title_vars, link, language`)
    const users = [...new Set(rows.map((r) => r.user_id))]
    return { pending: rows, devices: await liveDevicesOf(scope, users, now) }
  })
  if (!pending.length) return NOTHING
  /** Puts claimed items back to "not pushed" (only this run's claims). */
  const release = (itemIds: string[]) =>
    withSchool(deps.db, schoolId, ({ tx }) =>
      tx.execute(sql`
        UPDATE notifications SET pushed_at = NULL
         WHERE id = ANY(${sql.param(itemIds)}::uuid[]) AND pushed_at = ${at}::timestamptz`),
    )

  const byUser = new Map<string, LiveDevice[]>()
  for (const d of devices) byUser.set(d.userId, [...(byUser.get(d.userId) ?? []), d])
  const messages: OutboundMessage[] = []
  for (const item of pending) {
    if (!isNotificationKey(item.title_key)) continue
    const purpose = PURPOSE[item.title_key]
    if (!purpose) continue
    const vars = Object.fromEntries(
      Object.entries(item.title_vars ?? {}).filter((e): e is [string, string] => typeof e[1] === 'string'),
    )
    const text = renderPush(item.title_key, vars, pushLanguageOf(item.language))
    for (const device of byUser.get(item.user_id) ?? []) {
      messages.push({
        channel: 'push',
        to: device.id,
        recipient: { phone: device.phone, email: device.email },
        purpose,
        title: text.title,
        text: text.body,
        link: item.link,
        tag: item.id,
        // A browser's subscription, or an app install's FCM token: the gateway routes each to its own transport.
        ...(device.kind === 'fcm'
          ? { fcm: { token: device.fcmToken } }
          : { push: { endpoint: device.endpoint, p256dh: device.p256dh, auth: device.auth } }),
      })
    }
  }

  let result: {
    delivered: number
    suppressed: number
    failed: number
    gone: string[]
    failures: { tag?: string; transient: boolean }[]
  }
  try {
    result = messages.length
      ? await deps.gateway.dispatch(messages, { scope: { schools: [schoolId] } })
      : { delivered: 0, suppressed: 0, failed: 0, gone: [], failures: [] }
  } catch (error) {
    await release(pending.map((p) => p.id))
    throw error
  }

  // Only transient failures are tried again; a push service refusing for good (a 4xx) would refuse every retry too.
  const retry = [
    ...new Set(
      result.failures
        .filter((f) => f.transient)
        .map((f) => f.tag)
        .filter((t): t is string => Boolean(t)),
    ),
  ]
  const removed = await withSchool(deps.db, schoolId, async ({ tx }) => {
    if (!result.gone.length) return 0
    // Each gone address is deleted from the table its device came from.
    const appDevices = new Set(devices.filter((d) => d.kind === 'fcm').map((d) => d.id))
    const goneApp = result.gone.filter((id) => appDevices.has(id))
    const goneWeb = result.gone.filter((id) => !appDevices.has(id))
    const web = goneWeb.length
      ? await tx.execute(sql`DELETE FROM push_subscriptions WHERE id = ANY(${sql.param(goneWeb)}::uuid[])`)
      : undefined
    const app = goneApp.length
      ? await tx.execute(sql`DELETE FROM push_devices WHERE id = ANY(${sql.param(goneApp)}::uuid[])`)
      : undefined
    return (web?.rowCount ?? 0) + (app?.rowCount ?? 0)
  })
  if (retry.length) {
    await release(retry)
    throw new PushRetryError(`${result.failures.length} push(es) failed; ${retry.length} item(s) left to push again`)
  }
  return {
    items: pending.length,
    messages: messages.length,
    delivered: result.delivered,
    suppressed: result.suppressed,
    failed: result.failed,
    removed,
  }
}
