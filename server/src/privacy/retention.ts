// The retention schedule and its nightly job (Prompt 35; PRD CMP-3: "a retention schedule per school").
//
// The schedule is data: shared/privacy.ts RETENTION_CATEGORIES says what each category is, where it lives and why it
// is kept; retention_rules holds the periods a school chose. THE DEFAULT IS TO KEEP: neither the prompt nor the PRD
// gives a period for anything, so nothing is deleted until a school's leaders set one, and only for the three
// categories the job can clear (students who left, in-app notifications, import spreadsheets). Fee, payroll and exam
// records and the audit log have no period to set: School OS can't delete them at a real school, and this job never
// tries (it sets no purge flag and names none of those tables).
//
// The job (privacy-retention, nightly) works each school in its own transactions; a dry run reports the same counts
// and changes nothing. A real run writes one retention_runs row and one audit entry (actor 'system') with what went.
import { sql } from 'drizzle-orm'
import {
  RETENTION_CATEGORIES,
  isAutoCategory,
  retentionCutoff,
  type AutoRetentionCategory,
  type RetentionRule,
  type RetentionRunResult,
  type RetentionSchedule,
} from '@shared/privacy'
import { auditLog } from '../db/core-schema'
import type { Database } from '../db/pool'
import { withSchool, type SchoolScope } from '../db/school-scope'
import type { Clock } from '../lib/clock'
import { AppError } from '../lib/errors'
import type { Logger } from '../lib/logger'
import { uuidv7 } from '../lib/uuid'
import type { FileStore } from '../storage/files'
import { deleteErasureFiles, eraseStudentRows, prepareErasure } from './erasure'
import { expireExports } from './exports'

type RuleRow = {
  category: AutoRetentionCategory
  months: number | null
  note: string | null
  updated_by_name: string
  updated_at: Date | string
}

async function ruleRows({ tx }: SchoolScope): Promise<RuleRow[]> {
  const { rows } = await tx.execute<RuleRow>(
    sql`SELECT category, months, note, updated_by_name, updated_at FROM retention_rules`,
  )
  return rows
}

export async function retentionSchedule(scope: SchoolScope): Promise<RetentionSchedule> {
  const saved = new Map((await ruleRows(scope)).map((r) => [r.category as string, r]))
  const rules: RetentionRule[] = RETENTION_CATEGORIES.map((c) => {
    const row = saved.get(c.key)
    return {
      category: c.key,
      label: c.label,
      where: c.where,
      auto: c.auto,
      counts: c.counts,
      months: c.auto ? (row?.months ?? null) : null,
      basis: c.basis,
      schoolNote: c.auto ? (row?.note ?? null) : null,
      updatedByName: row?.updated_by_name ?? null,
      updatedAt: row ? new Date(row.updated_at).toISOString() : null,
    }
  })
  const { rows } = await scope.tx.execute<{ result: RetentionRunResult }>(
    sql`SELECT result FROM retention_runs ORDER BY ran_at DESC, id DESC LIMIT 1`,
  )
  return { rules, lastRun: rows[0] ? { ...rows[0].result, by: 'job' } : null }
}

export interface RuleInput {
  category: string
  months: number | null
  note?: string | null
}

/** Saves the school's periods. Returns the periods before and after (for the audit entry). */
export async function saveRetention(
  scope: SchoolScope,
  rules: readonly RuleInput[],
  by: { userId: string; name: string },
): Promise<{ before: Record<string, number | null>; after: Record<string, number | null> }> {
  const periods = async () =>
    Object.fromEntries((await ruleRows(scope)).map((r) => [r.category, r.months])) as Record<string, number | null>
  const before = await periods()
  for (const rule of rules) {
    if (!isAutoCategory(rule.category)) {
      const message = 'That category is always kept: it has no period to set.'
      throw new AppError('validation_failed', message, { details: [{ path: 'rules', message, code: 'custom' }] })
    }
    await scope.tx.execute(sql`
      INSERT INTO retention_rules (school_id, category, months, note, updated_by, updated_by_name)
      VALUES (${scope.schoolId}::uuid, ${rule.category}, ${rule.months}, ${rule.note?.trim() || null},
              ${by.userId}::uuid, ${by.name})
      ON CONFLICT (school_id, category) DO UPDATE
        SET months = excluded.months, note = excluded.note, updated_by = excluded.updated_by,
            updated_by_name = excluded.updated_by_name`)
  }
  return { before, after: await periods() }
}

export interface RetentionDeps {
  db: Database
  files: FileStore
  clock: Clock
  log: Logger
}

const FINISHED_IMPORT = sql`b.status NOT IN ('uploading', 'inspecting', 'validating', 'committing')`

/**
 * One school's run. `dryRun`: the same counts, nothing changed. Each student, and each other category, is its own
 * transaction, so a failure part-way leaves whole units done and the next night picks up the rest.
 */
export async function runRetention(
  deps: RetentionDeps,
  schoolId: string,
  options: { dryRun: boolean },
): Promise<RetentionRunResult> {
  const { db, files, clock } = deps
  const now = clock.now()
  const today = clock.todayIST()
  const run = <T>(fn: (scope: SchoolScope) => Promise<T>) => withSchool(db, schoolId, fn)
  const rules = (await run(ruleRows)).filter((r): r is RuleRow & { months: number } => r.months !== null)
  const categories: RetentionRunResult['categories'] = []

  for (const rule of rules) {
    const cutoff = retentionCutoff(today, rule.months)
    let items = 0
    let records = 0
    if (rule.category === 'notifications') {
      const where = sql`notifications WHERE (created_at AT TIME ZONE 'Asia/Kolkata')::date < ${cutoff}::date`
      const n = await run(async ({ tx }) => {
        if (options.dryRun)
          return (await tx.execute<{ n: number }>(sql`SELECT count(*)::int AS n FROM ${where}`)).rows[0]!.n
        return (await tx.execute(sql`DELETE FROM ${where}`)).rowCount ?? 0
      })
      items = n
      records = n
    } else if (rule.category === 'import_files') {
      const batches = await run(async ({ tx }) => {
        const { rows } = await tx.execute<{ id: string; file_key: string; n: number }>(sql`
          SELECT b.id, b.file_key,
                 (SELECT count(*) FROM import_rows w WHERE w.school_id = b.school_id AND w.batch_id = b.id)::int AS n
            FROM import_batches b
           WHERE ${FINISHED_IMPORT}
             AND (coalesce(b.undone_at, b.committed_at, b.updated_at) AT TIME ZONE 'Asia/Kolkata')::date < ${cutoff}::date
             AND EXISTS (SELECT 1 FROM import_rows w WHERE w.school_id = b.school_id AND w.batch_id = b.id)
           ORDER BY b.id`)
        return rows
      })
      for (const batch of batches) {
        items++
        records += batch.n
        if (options.dryRun) continue
        await files.delete(batch.file_key)
        await run(({ tx }) => tx.execute(sql`DELETE FROM import_rows WHERE batch_id = ${batch.id}::uuid`))
      }
    } else {
      // Students who left before the cutoff: the day their last class ended, else the day the record last changed.
      const students = await run(async ({ tx }) => {
        const { rows } = await tx.execute<{ id: string }>(sql`
          SELECT s.id FROM students s
           WHERE s.status <> 'active' AND s.erased_at IS NULL
             AND coalesce((SELECT max(e.ends_on) FROM enrolments e
                            WHERE e.school_id = s.school_id AND e.student_id = s.id),
                          (s.updated_at AT TIME ZONE 'Asia/Kolkata')::date) < ${cutoff}::date
           ORDER BY s.id`)
        return rows
      })
      for (const { id } of students) {
        const prepared = await run((scope) => prepareErasure(scope, files, id, null))
        if (prepared.plan.blockers.length) continue
        items++
        records += prepared.plan.deletes.reduce((n, d) => n + d.count, 0)
        if (options.dryRun) continue
        const filesRemoved = await deleteErasureFiles(files, prepared.fileKeys)
        await run(async (scope) => {
          const outcome = await eraseStudentRows(scope, files, id, { request: null, now, filesRemoved })
          await scope.tx.insert(auditLog).values({
            id: uuidv7(),
            schoolId,
            actorType: 'system',
            actorId: null,
            action: 'privacy.student_erased',
            entityType: 'student',
            entityId: id,
            before: null,
            after: { by: 'retention schedule', months: rule.months, deleted: outcome.deleted, files: outcome.files },
          })
        })
      }
    }
    categories.push({ category: rule.category, months: rule.months, cutoff, items, records })
  }

  const expiredExports = await expireExports(db, files, schoolId, now, options.dryRun)
  const result: RetentionRunResult = { dryRun: options.dryRun, ranAt: now.toISOString(), categories, expiredExports }
  if (!options.dryRun) {
    await run(async ({ tx }) => {
      await tx.execute(sql`
        INSERT INTO retention_runs (id, school_id, ran_at, result)
        VALUES (${uuidv7(now.getTime())}::uuid, ${schoolId}::uuid, ${now.toISOString()}::timestamptz,
                ${JSON.stringify(result)}::jsonb)`)
      // Only a run that removed something is worth an audit entry every night.
      if (expiredExports > 0 || categories.some((c) => c.records > 0)) {
        await tx.insert(auditLog).values({
          id: uuidv7(),
          schoolId,
          actorType: 'system',
          actorId: null,
          action: 'privacy.retention_run',
          entityType: 'retention_schedule',
          entityKey: `retention:${today}`,
          before: null,
          after: {
            date: today,
            expiredExports,
            ...Object.fromEntries(categories.map((c) => [c.category, { items: c.items, records: c.records }])),
          },
        })
      }
    })
  }
  return result
}

/** The nightly job: every school that takes writes (retention_schools(), migration 0034), each on its own. */
export async function runRetentionJob(deps: RetentionDeps): Promise<Record<string, number>> {
  const { db, log } = deps
  const { rows } = await db.execute<{ id: string }>(sql`SELECT id FROM retention_schools()`)
  let records = 0
  let failed = 0
  for (const { id } of rows) {
    try {
      const result = await runRetention(deps, id, { dryRun: false })
      records += result.categories.reduce((n, c) => n + c.records, 0) + result.expiredExports
    } catch (error) {
      failed++
      log.error({ err: error, school_id: id }, 'retention: the school’s run failed')
    }
  }
  if (failed) throw new Error(`retention: ${failed} of ${rows.length} schools failed (pg-boss will retry)`)
  return { schools: rows.length, records }
}
