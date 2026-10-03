// The daily late-fee job (Prompt 18; PRD FEE-6): a recurring pg-boss job (src/jobs/index.ts, 00:30 IST) that runs
// runLateFees for every school whose current year has an active late-fee rule. The schools come from
// late_fee_schools() (migration 0022: ids only, a SECURITY DEFINER function app_user may call); each school is worked
// in its own withSchool transaction, so one school's failure never touches another's ledger. A school that fails is
// logged and the job fails at the end, so pg-boss retries it: running again is safe (the ledger's unique key on
// account, instalment and period means a period is charged once, whatever runs twice).
import { sql } from 'drizzle-orm'
import type { Database } from '../db/pool'
import { withSchool } from '../db/school-scope'
import type { Clock } from '../lib/clock'
import type { Logger } from '../lib/logger'
import { auditJobRun, runLateFeesInChunks } from './late-fees'

/** How the job's entries name who made them. */
export const LATE_FEE_JOB_ACTOR = { userId: null, name: 'Late fee job' } as const

export async function runLateFeeJob(deps: {
  db: Database
  clock: Clock
  log: Logger
}): Promise<Record<string, number>> {
  const { db, clock, log } = deps
  const now = clock.now()
  const today = clock.todayIST()
  const { rows } = await db.execute<{ id: string }>(sql`SELECT id FROM late_fee_schools()`)
  let charged = 0
  let failed = 0
  for (const { id } of rows) {
    try {
      // In chunks of accounts, each its own transaction with its own audit entry.
      const run = await runLateFeesInChunks(
        (fn) => withSchool(db, id, fn),
        { today, actor: LATE_FEE_JOB_ACTOR, now },
        auditJobRun,
      )
      charged += run.charged
      if (run.unreadable) {
        log.warn({ school_id: id, unreadable: run.unreadable }, 'late fees: accounts whose ledger could not be read')
      }
    } catch (error) {
      failed++
      log.error({ err: error, school_id: id }, 'late fees: the school’s run failed')
    }
  }
  if (failed) throw new Error(`late fees: ${failed} of ${rows.length} schools failed (pg-boss will retry)`)
  return { schools: rows.length, charged }
}
