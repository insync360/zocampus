// Telling the family about an online payment (Prompt 19): the bell items are written with the payment, in its
// transaction (src/payments/record.ts notifyFamily); this pushes them to the family's devices, only ever through the one
// message gateway (src/notifications/push.ts → src/messaging): the school's test mode, its channels and the message log
// all apply, and nothing here can reach a provider itself.
//
// queueFeePush puts the push on the fee-payment-push queue in the payment's transaction (it commits with it). When the
// job queue isn't running, the caller pushes after the commit instead (pushFeeNotifications), and a failure there is
// logged, never thrown: the payment is recorded whatever happens to its push.
import type { Database } from '../db/pool'
import type { SchoolScope } from '../db/school-scope'
import { JobQueueNotRunningError, type SchoolEnqueue } from '../jobs/enqueue'
import type { Clock } from '../lib/clock'
import type { Logger } from '../lib/logger'
import type { MessageGateway } from '../messaging'
import { pushNotifications } from '../notifications/push'

/** At most this many items a job (a family is a handful of accounts). */
const MAX_IDS = 50

/** Queues the push in the scope's transaction. 'inline': the queue isn't running, push after the commit. */
export async function queueFeePush(
  scope: SchoolScope,
  enqueue: SchoolEnqueue,
  notificationIds: readonly string[],
): Promise<'queued' | 'inline' | 'none'> {
  if (!notificationIds.length) return 'none'
  try {
    await enqueue(scope, 'fee-payment-push', { notificationIds: notificationIds.slice(0, MAX_IDS) })
    return 'queued'
  } catch (error) {
    if (error instanceof JobQueueNotRunningError) return 'inline'
    throw error
  }
}

export interface FeePushDeps {
  db: Database
  clock: Clock
  gateway: MessageGateway
  log: Logger
}

/** The inline fallback, after the payment's transaction committed. Never throws. */
export async function pushFeeNotifications(
  deps: FeePushDeps,
  schoolId: string,
  notificationIds: readonly string[],
): Promise<void> {
  if (!notificationIds.length) return
  try {
    await pushNotifications(deps, schoolId, notificationIds)
  } catch (error) {
    deps.log.warn({ err: error, school_id: schoolId }, 'fee payment push failed; the bell items stay')
  }
}
