// The absent alert's view of the registers (Prompt 15 over Prompt 13): the AbsenceSource the absent-alert job reads
// (src/notifications/absence-source.ts), and when a register write should enqueue the alert.
//
// A register exists only once it is submitted (there are no drafts), so any register found is a submitted one. Only
// 'absent' counts: a student on approved leave ('leave'), late or on a half day is accounted for, and their parents
// aren't alerted.
import { sql } from 'drizzle-orm'
import type { MarkChange, MarkStatus } from '@shared/attendance'
import type { SchoolScope } from '../db/school-scope'
import type { AppDeps } from '../http/types'
import type { Logger } from '../lib/logger'
import type { AbsenceSource } from '../notifications/absence-source'
import { enqueueAbsentAlert } from '../notifications/absent-alert'
import { JobQueueNotRunningError } from '../jobs/enqueue'

export const registerAbsenceSource: AbsenceSource = {
  async absentStudents({ tx }: SchoolScope, registerId: string) {
    const { rows } = await tx.execute<{ register_date: string }>(
      sql`SELECT register_date::text AS register_date FROM attendance_registers WHERE id = ${registerId}`,
    )
    const register = rows[0]
    if (!register) return null
    const { rows: absent } = await tx.execute<{ student_id: string }>(
      sql`SELECT student_id FROM attendance_marks WHERE register_id = ${registerId} AND status = 'absent'
           ORDER BY student_id`,
    )
    return { date: register.register_date, studentIds: absent.map((r) => r.student_id) }
  },
}

/** A new register with anyone absent alerts their parents. */
export function submissionNeedsAlert(marks: readonly { status: MarkStatus }[]): boolean {
  return marks.some((m) => m.status === 'absent')
}

/** A correction alerts only when it newly marks someone absent (the job's daily dedupe skips anyone already told). */
export function correctionNeedsAlert(changes: readonly MarkChange[]): boolean {
  return changes.some((c) => c.to === 'absent' && c.from !== 'absent')
}

/**
 * Enqueues the absent alert for a register in the write's own transaction, so the job exists only if the register
 * commits. If the job queue isn't running (it starts in the background and retries while the database is down), the
 * register is still saved: the alert is skipped and logged, never a reason to lose a teacher's register.
 */
export async function enqueueRegisterAlert(
  deps: Pick<AppDeps, 'jobs'>,
  log: Logger,
  scope: SchoolScope,
  registerId: string,
): Promise<void> {
  try {
    await enqueueAbsentAlert(deps.jobs.enqueue, scope, registerId)
  } catch (error) {
    if (!(error instanceof JobQueueNotRunningError)) throw error
    log.warn({ registerId, school_id: scope.schoolId }, 'absent alert not queued: the job queue is not running')
  }
}
