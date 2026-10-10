// "Your payslip is ready" (Prompt 29; PRD HR-6): one bell item per person whose payslip a run published, written in the
// publish's own transaction and pushed through Prompt 15's sender, so the one message gateway (channel push: the UAT
// whitelist, the school's channels, message_log) applies and nothing here can reach a provider itself. The notice
// carries the month and nothing else: never an amount (a push can be read on a locked screen).
import { MY_PAYSLIPS_LINK, monthLabel } from '@shared/payroll'
import { staffAccounts } from '../auth/circular-accounts'
import type { SchoolScope } from '../db/school-scope'
import { writeNotices } from '../hr/notify'
import { JobQueueNotRunningError, type SchoolEnqueue } from '../jobs/enqueue'
import type { Clock } from '../lib/clock'

/** The bell items for a published run's staff (those with an account). One per person per run: a replay adds none. */
export async function noticePayslipsReady(
  scope: SchoolScope,
  clock: Clock,
  run: { id: string | null; month: string },
  staffIds: readonly string[],
): Promise<string[]> {
  const accounts = await staffAccounts(scope, staffIds)
  return writeNotices(
    scope,
    clock,
    accounts.map((a) => ({
      userId: a.userId,
      key: 'notice.payslip' as const,
      vars: { month: run.month, monthName: monthLabel(run.month) },
      params: { runId: run.id ?? '' },
      link: MY_PAYSLIPS_LINK,
      dedupe: `payslip:${run.id}`,
    })),
  )
}

/** The staff-notice-push job takes at most this many items. */
const JOB_IDS = 50

/** Queues the pushes in the scope's transaction, 50 to a job. 'inline': the queue isn't running, push after commit. */
export async function queuePayrollPush(
  scope: SchoolScope,
  enqueue: SchoolEnqueue,
  notificationIds: readonly string[],
): Promise<'queued' | 'inline' | 'none'> {
  if (!notificationIds.length) return 'none'
  try {
    for (let i = 0; i < notificationIds.length; i += JOB_IDS) {
      await enqueue(scope, 'staff-notice-push', { notificationIds: notificationIds.slice(i, i + JOB_IDS) })
    }
    return 'queued'
  } catch (error) {
    if (error instanceof JobQueueNotRunningError) return 'inline'
    throw error
  }
}
