// Times the year rollover on a local database and ROLLS EVERYTHING BACK (Prompt 34's performance check):
//
//   npx tsx --env-file-if-exists=../.env src/rollover/bench-cli.ts [extra students]     (from server/)
//
// In one transaction on the demo school: adds `extra` made-up students (default 1,840, so the school has 2,000),
// spread over this year's sections, each with a fee account; then makes the next year ready, copies the fee
// structures, draws up the plan and commits it, timing each step; then throws, so the transaction rolls back and the
// database is exactly as it was. Development only: refuses to run with NODE_ENV=production.
import { sql } from 'drizzle-orm'
import pg from 'pg'
import { createDatabase } from '../db/pool'
import { withSchool } from '../db/school-scope'
import { schoolIdFor } from '../db/seed/load'
import { generateAccounts } from '../fees/accounts'
import { feeYear } from '../fees/setup'
import { systemClock } from '../lib/clock'
import { commitRollover } from './commit'
import { copyFeeStructures, prepareNextYear } from './prepare'
import { rolloverPlan } from './status'

class RolledBack extends Error {}

async function main() {
  if (process.env.NODE_ENV === 'production') throw new Error('rollover bench: never in production')
  const url = process.env.DATABASE_URL
  if (!url) throw new Error('rollover bench: DATABASE_URL is not set')
  const extra = Number(process.argv[2] ?? 1_840)
  const pool = new pg.Pool({ connectionString: url, max: 2 })
  const db = createDatabase(pool)
  const schoolId = schoolIdFor('aarambh')
  const timings: Record<string, number> = {}
  const timed = async <T>(name: string, fn: () => Promise<T>): Promise<T> => {
    const started = performance.now()
    const result = await fn()
    timings[name] = Math.round(performance.now() - started)
    return result
  }
  try {
    const { rows } = await pool.query<{ user_id: string }>(
      `SELECT ur.user_id FROM user_roles ur WHERE ur.school_id = $1 AND ur.role = 'admin' LIMIT 1`,
      [schoolId],
    )
    // user_roles is read through RLS: ask inside the school.
    const adminId =
      rows[0]?.user_id ??
      (await withSchool(db, schoolId, async ({ tx }) => {
        const found = await tx.execute<{ user_id: string }>(
          sql`SELECT user_id FROM user_roles WHERE role = 'admin' LIMIT 1`,
        )
        return found.rows[0]?.user_id
      }))
    if (!adminId) throw new Error('rollover bench: the demo school has no admin (run npm run db:seed first)')
    const actor = { userId: adminId, name: 'Rollover Bench' }
    await withSchool(
      db,
      schoolId,
      async (scope) => {
        const { tx } = scope
        await timed('add students', async () => {
          await tx.execute(sql`
            WITH made AS (
              INSERT INTO students (id, school_id, admission_no, first_name, last_name, dob, gender)
              SELECT gen_random_uuid(), ${schoolId}::uuid, 'BENCH-' || g, 'Bench', 'Student ' || g, '2015-06-01', 'M'
                FROM generate_series(1, ${extra}::int) g
              RETURNING id, admission_no),
            numbered AS (SELECT id, row_number() OVER (ORDER BY admission_no) AS n FROM made),
            secs AS (
              SELECT s.id, s.academic_year_id, row_number() OVER (ORDER BY s.id) AS n, count(*) OVER () AS total
                FROM sections s WHERE s.academic_year_id = (SELECT id FROM academic_years WHERE is_current))
            INSERT INTO enrolments (id, school_id, student_id, academic_year_id, section_id, roll_no, status, starts_on)
            SELECT gen_random_uuid(), ${schoolId}::uuid, numbered.id, secs.academic_year_id, secs.id,
                   (100 + numbered.n)::smallint, 'active', '2026-04-01'
              FROM numbered JOIN secs ON secs.n = 1 + (numbered.n % secs.total)`)
          const year = (await feeYear(scope))!
          await generateAccounts(scope, { year, effectiveOn: '2026-06-01', actor })
        })
        const { rows: size } = await tx.execute<{ students: number; entries: number }>(sql`
          SELECT (SELECT count(*)::int FROM enrolments e JOIN academic_years y ON y.id = e.academic_year_id AND y.is_current
                   WHERE e.status = 'active') AS students,
                 (SELECT count(*)::int FROM ledger_entries) AS entries`)
        await timed('make ready', () => prepareNextYear(scope, systemClock, { copyTimetable: true }, actor))
        await timed('copy fee structures', () => copyFeeStructures(scope, actor))
        const plan = await timed('dry run', () => rolloverPlan(scope, systemClock))
        if (plan.preflight.blockers.length) {
          throw new Error(`rollover bench: blocked: ${plan.preflight.blockers.map((b) => b.title).join('; ')}`)
        }
        const done = await timed('commit', () =>
          commitRollover(
            scope,
            systemClock,
            {
              planHash: plan.planHash,
              confirm: plan.toYear,
              acknowledged: plan.preflight.warnings.map((w) => w.code),
            },
            actor,
          ),
        )
        const { rows: after } = await tx.execute<{ entries: number }>(
          sql`SELECT count(*)::int AS entries FROM ledger_entries`,
        )
        console.log(
          JSON.stringify(
            {
              students: size[0]?.students,
              ledgerEntriesBefore: size[0]?.entries,
              ledgerEntriesAfter: after[0]?.entries,
              summary: done.summary,
              ms: timings,
            },
            null,
            2,
          ),
        )
        throw new RolledBack()
      },
      { userId: adminId, role: 'admin' },
    )
  } catch (error) {
    if (!(error instanceof RolledBack)) throw error
    console.log('rolled back: the database is as it was')
  } finally {
    await pool.end()
  }
}

main().catch((error: unknown) => {
  console.error(error)
  process.exitCode = 1
})
