// Checks a restored database before anyone relies on it (Prompt 37: the restore drill; docs/runbooks/restore.md).
//
// Two connections to the RESTORED database: `owner` sees every row (migrator, whose policy on each school table is
// USING (true); locally the superuser), and `app` is app_user, the role the API runs as. Optionally `source`, the
// database the copy was taken from (production during a drill, or the local database that was dumped), as
// migrator or the superuser, read-only.
//
// The checks, each pass or fail with a plain-language detail:
//   migrations          every migration this release ships is applied, and none was changed (the API's readiness rule)
//   row-level security  every table with a school_id column has RLS enabled and forced
//   isolation probe     as app_user, no school set sees nothing, a school sees its own students and none of another
//                       school's rows
//   ledger up to T      the fee ledger is append-only, so its entries created up to the restore point T must be
//                       exactly the source's entries up to T (count, sum of amounts, newest time), per school
//   audit log up to T   the same for the append-only audit log
//   reversals           every reversing ledger entry points at an entry of the same account
//   recovery point      the copy's newest write up to T (ledger, audit log, attendance) is within maxDataLossMinutes
//                       of the source's newest write up to T (needs the source)
//   row counts          per school and table, the copy against the source: equal when the source has not moved
//                       on since T (a local dump), otherwise reported (a live source keeps changing)
import type pg from 'pg'
import { appliedMigrations, compareMigrations, type Migration } from '../../db/migrator'

export interface CheckResult {
  name: string
  ok: boolean
  detail: string
}

export interface VerifyOptions {
  owner: pg.Pool
  app: pg.Pool
  source?: pg.Pool
  migrations: Migration[]
  /** The restore point T. Defaults to the newest write found in the copy. */
  restorePoint?: Date
  /** The PRD's recovery point objective: at most 5 minutes of lost data. */
  maxDataLossMinutes?: number
  /** Require every table's count to equal the source's (true for a dump of a database nobody was writing to). */
  exactCounts?: boolean
}

export interface VerifyReport {
  ok: boolean
  checks: CheckResult[]
  /** Per school and table (only tables with rows anywhere), from the copy. */
  counts: Record<string, Record<string, number>>
  restorePoint: string
  newestWrite: string | null
}

/** How long before T the append-only tables are compared up to (see check 6). */
export const COMMIT_MARGIN_MS = 2 * 60_000

/** School data that must always sit behind RLS, whatever else the copy says. */
const MUST_BE_GUARDED = [
  'students',
  'guardians',
  'staff',
  'attendance_marks',
  'ledger_entries',
  'fee_accounts',
  'audit_log',
]

const pass = (name: string, detail: string): CheckResult => ({ name, ok: true, detail })
const fail = (name: string, detail: string): CheckResult => ({ name, ok: false, detail })

/** Tables with a school_id column in the current schema (search_path). */
async function schoolTables(pool: pg.Pool): Promise<string[]> {
  const { rows } = await pool.query<{ table_name: string }>(
    `SELECT c.relname AS table_name
       FROM pg_class c
       JOIN pg_namespace n ON n.oid = c.relnamespace AND n.nspname = current_schema()
       JOIN pg_attribute a ON a.attrelid = c.oid AND a.attname = 'school_id' AND NOT a.attisdropped
      WHERE c.relkind IN ('r', 'p')
      ORDER BY 1`,
  )
  return rows.map((r) => r.table_name)
}

const ident = (name: string) => {
  if (!/^[a-z_][a-z0-9_]*$/.test(name)) throw new Error(`unexpected table name ${name}`)
  return `"${name}"`
}

async function countsBySchool(pool: pg.Pool, tables: string[]): Promise<Record<string, Record<string, number>>> {
  const out: Record<string, Record<string, number>> = {}
  for (const table of tables) {
    const { rows } = await pool.query<{ school_id: string; n: string }>(
      `SELECT school_id::text AS school_id, count(*) AS n FROM ${ident(table)} GROUP BY school_id`,
    )
    for (const row of rows) (out[row.school_id] ??= {})[table] = Number(row.n)
  }
  return out
}

interface Fingerprint {
  n: number
  total: string
  newest: string | null
}

// Postgres keeps microseconds and a JS Date milliseconds: "up to T" includes the whole millisecond T names, or the
// newest rows (the ones T was read from) would fall outside it.
async function fingerprint(pool: pg.Pool, table: 'ledger_entries' | 'audit_log', upTo: Date) {
  const sum = table === 'ledger_entries' ? 'coalesce(sum(amount_paise), 0)::text' : "'-'"
  const time = table === 'ledger_entries' ? 'created_at' : 'occurred_at'
  const { rows } = await pool.query<{ school_id: string | null; n: string; total: string; newest: Date | null }>(
    `SELECT school_id::text AS school_id, count(*) AS n, ${sum} AS total, max(${time}) AS newest
       FROM ${table} WHERE ${time} < $1::timestamptz + interval '1 millisecond' GROUP BY school_id`,
    [upTo],
  )
  const out = new Map<string, Fingerprint>()
  for (const r of rows) {
    out.set(r.school_id ?? '(platform)', { n: Number(r.n), total: r.total, newest: r.newest?.toISOString() ?? null })
  }
  return out
}

function compareFingerprints(name: string, copy: Map<string, Fingerprint>, source: Map<string, Fingerprint>) {
  const differences: string[] = []
  for (const key of new Set([...copy.keys(), ...source.keys()])) {
    const a = copy.get(key)
    const b = source.get(key)
    if (!a || !b || a.n !== b.n || a.total !== b.total || a.newest !== b.newest) {
      differences.push(
        `${key}: copy ${a ? `${a.n} rows, ${a.total}` : 'none'} / source ${b ? `${b.n} rows, ${b.total}` : 'none'}`,
      )
    }
  }
  const rows = [...copy.values()].reduce((s, f) => s + f.n, 0)
  return differences.length
    ? fail(name, `differs from the source for ${differences.length} school(s): ${differences.slice(0, 3).join('; ')}`)
    : pass(name, `${rows} rows in ${copy.size} school(s), identical to the source`)
}

/** The newest write a database holds (at or before `upTo`), across the tables that are written all day. */
async function newestWrite(pool: pg.Pool, upTo?: Date): Promise<Date | null> {
  const bound = upTo ? `< $1::timestamptz + interval '1 millisecond'` : 'IS NOT NULL'
  const { rows } = await pool.query<{ newest: Date | null }>(
    `SELECT greatest((SELECT max(created_at) FROM ledger_entries WHERE created_at ${bound}),
                     (SELECT max(occurred_at) FROM audit_log WHERE occurred_at ${bound}),
                     (SELECT max(submitted_at) FROM attendance_registers WHERE submitted_at ${bound})) AS newest`,
    upTo ? [upTo] : [],
  )
  return rows[0]?.newest ?? null
}

/** Schools with students, most first: the isolation probe needs schools that have rows to leak. */
async function schoolsWithStudents(pool: pg.Pool): Promise<string[]> {
  const { rows } = await pool.query<{ id: string }>(
    'SELECT school_id::text AS id FROM students GROUP BY school_id ORDER BY count(*) DESC, school_id',
  )
  return rows.map((r) => r.id)
}

export async function verifyRestore(options: VerifyOptions): Promise<VerifyReport> {
  const { owner, app, source, migrations } = options
  const checks: CheckResult[] = []

  // 1. Migrations.
  const status = compareMigrations(migrations, await appliedMigrations(owner))
  checks.push(
    status.pending.length || status.changed.length
      ? fail(
          'migrations',
          `${status.pending.length} missing (${status.pending.slice(0, 3).join(', ') || '-'}), ` +
            `${status.changed.length} changed (${status.changed.slice(0, 3).join(', ') || '-'})`,
        )
      : pass('migrations', `all ${migrations.length} applied and unchanged`),
  )

  // 2. Row-level security: on every table that has a row-level policy (a few school_id tables, such as sessions, are
  // read before any school is known and have none by design: the leak suite's NOT_SCHOOL_TABLES), and always on the
  // tables that hold the most sensitive school data.
  const tables = await schoolTables(owner)
  const { rows: rls } = await owner.query<{ relname: string; on: boolean; forced: boolean; policies: string }>(
    `SELECT c.relname, c.relrowsecurity AS on, c.relforcerowsecurity AS forced,
            (SELECT count(*) FROM pg_policy p WHERE p.polrelid = c.oid) AS policies
       FROM pg_class c WHERE c.relnamespace = current_schema()::regnamespace AND c.relname = ANY($1)`,
    [tables],
  )
  const guarded = rls.filter((t) => Number(t.policies) > 0 || MUST_BE_GUARDED.includes(t.relname))
  const unprotected = guarded.filter((t) => !t.on || !t.forced).map((t) => t.relname)
  const missing = MUST_BE_GUARDED.filter((name) => !rls.some((t) => t.relname === name))
  let sourceGuarded: number | undefined
  if (source) {
    const { rows } = await source.query<{ n: string }>(
      `SELECT count(DISTINCT polrelid) AS n FROM pg_policy p JOIN pg_class c ON c.oid = p.polrelid
        WHERE c.relnamespace = current_schema()::regnamespace AND c.relname = ANY($1)`,
      [tables],
    )
    sourceGuarded = Number(rows[0]!.n)
  }
  const copyGuarded = rls.filter((t) => Number(t.policies) > 0).length
  if (unprotected.length || missing.length) {
    checks.push(
      fail(
        'row-level security',
        [
          unprotected.length ? `not enabled and forced on ${unprotected.length}: ${unprotected.join(', ')}` : '',
          missing.length ? `tables missing: ${missing.join(', ')}` : '',
        ]
          .filter(Boolean)
          .join('; '),
      ),
    )
  } else if (sourceGuarded !== undefined && sourceGuarded > copyGuarded) {
    checks.push(
      fail('row-level security', `${copyGuarded} school tables have policies; the source has ${sourceGuarded}`),
    )
  } else {
    checks.push(pass('row-level security', `enabled and forced on all ${guarded.length} tables with policies`))
  }

  // 3. The isolation probe, as the API's own role, between two schools that have students: nothing without a school,
  // nothing of school B from school A, and (the positive control) school A's own students, so policies that deny
  // everything don't pass for working ones.
  const schools = await schoolsWithStudents(owner)
  let client: pg.PoolClient | undefined
  try {
    client = await app.connect()
    const leaks: string[] = []
    const probeTables = ['students', 'guardians', 'attendance_marks', 'ledger_entries', 'staff', 'audit_log'].filter(
      (t) => tables.includes(t),
    )
    await client.query('BEGIN READ ONLY')
    for (const table of probeTables) {
      const { rows } = await client.query<{ n: string }>(`SELECT count(*) AS n FROM ${ident(table)}`)
      if (Number(rows[0]!.n) !== 0) leaks.push(`${table} with no school set: ${rows[0]!.n}`)
    }
    let own = 0
    if (schools.length >= 1) {
      await client.query(`SELECT set_config('app.school_id', $1, true)`, [schools[0]!])
      const { rows } = await client.query<{ n: string }>('SELECT count(*) AS n FROM students')
      own = Number(rows[0]!.n)
      if (own === 0) leaks.push(`school ${schools[0]} sees none of its own students (RLS denies everything?)`)
    }
    if (schools.length >= 2) {
      const [a, b] = [schools[0]!, schools[1]!]
      for (const table of probeTables) {
        const { rows } = await client.query<{ n: string }>(
          `SELECT count(*) AS n FROM ${ident(table)} WHERE school_id = $1`,
          [b],
        )
        if (Number(rows[0]!.n) !== 0) leaks.push(`${table}: school ${a} sees ${rows[0]!.n} of ${b}'s`)
      }
    }
    await client.query('ROLLBACK')
    checks.push(
      leaks.length
        ? fail('isolation probe', leaks.join('; '))
        : pass(
            'isolation probe',
            schools.length >= 2
              ? `as app_user: no rows without a school, none across schools (${probeTables.length} tables), ` +
                  `${own} own students seen`
              : `as app_user: no rows without a school; fewer than two schools with students, so nothing to cross`,
          ),
    )
  } catch (error) {
    await client?.query('ROLLBACK').catch(() => {})
    checks.push(fail('isolation probe', `could not run as app_user: ${(error as Error).message}`))
  } finally {
    client?.release()
  }

  // 4. The restore point T and the recovery point. T is the time the copy was restored to (the drill passes the
  // latest restorable time it read before the restore, a lower bound). Data lost = the source's newest write at or
  // before T minus the copy's newest write: zero when the copy has everything up to T, however quiet the database
  // was. Without a source there is nothing to measure it against.
  const newest = await newestWrite(owner)
  const restorePoint = options.restorePoint ?? newest ?? new Date()
  const maxLoss = options.maxDataLossMinutes ?? 5
  if (source) {
    const sourceNewest = await newestWrite(source, restorePoint)
    const copyNewest = await newestWrite(owner, restorePoint)
    const lostMinutes =
      sourceNewest && copyNewest
        ? Math.max(0, (sourceNewest.getTime() - copyNewest.getTime()) / 60_000)
        : sourceNewest
          ? Number.POSITIVE_INFINITY
          : 0
    checks.push(
      lostMinutes <= maxLoss
        ? pass(
            'recovery point',
            `the copy's newest write up to T (${copyNewest?.toISOString() ?? 'none'}) is ${lostMinutes.toFixed(1)} min ` +
              `behind the source's`,
          )
        : fail(
            'recovery point',
            `the copy is ${Number.isFinite(lostMinutes) ? lostMinutes.toFixed(1) : 'entirely'} min behind the ` +
              `source's newest write up to T (allowed ${maxLoss})`,
          ),
    )
  }

  // 5. Reversals stay inside their account.
  const { rows: stray } = await owner.query<{ n: string }>(
    `SELECT count(*) AS n FROM ledger_entries r
       LEFT JOIN ledger_entries o ON o.id = r.reverses_entry_id AND o.school_id = r.school_id
      WHERE r.reverses_entry_id IS NOT NULL AND (o.id IS NULL OR o.account_id <> r.account_id)`,
  )
  checks.push(
    Number(stray[0]!.n)
      ? fail('reversals', `${stray[0]!.n} reversing entries point at a missing entry or another account`)
      : pass('reversals', 'every reversing entry points at an entry of the same account'),
  )

  // 6. Against the source. The ledger and the audit log are compared up to T minus a margin: a row is stamped with
  // its transaction's start (now()), so a transaction that began just before T and committed after the copy's real
  // restore point is in the source, stamped before T, but not in the copy. No write transaction runs anywhere near
  // this long (statements stop at 30 s).
  const counts = await countsBySchool(owner, tables)
  const settled = new Date(restorePoint.getTime() - COMMIT_MARGIN_MS)
  if (source) {
    checks.push(
      compareFingerprints(
        'ledger up to T',
        await fingerprint(owner, 'ledger_entries', settled),
        await fingerprint(source, 'ledger_entries', settled),
      ),
    )
    checks.push(
      compareFingerprints(
        'audit log up to T',
        await fingerprint(owner, 'audit_log', settled),
        await fingerprint(source, 'audit_log', settled),
      ),
    )
    const sourceCounts = await countsBySchool(source, tables)
    const differences: string[] = []
    for (const school of new Set([...Object.keys(counts), ...Object.keys(sourceCounts)])) {
      for (const table of tables) {
        const a = counts[school]?.[table] ?? 0
        const b = sourceCounts[school]?.[table] ?? 0
        if (a !== b) differences.push(`${table} @ ${school.slice(0, 8)}: copy ${a}, source ${b}`)
      }
    }
    const total = Object.values(counts).reduce((s, t) => s + Object.values(t).reduce((x, y) => x + y, 0), 0)
    if (!differences.length) checks.push(pass('row counts', `${total} rows in ${tables.length} tables, as the source`))
    else if (options.exactCounts) {
      checks.push(fail('row counts', `${differences.length} differ: ${differences.slice(0, 4).join('; ')}`))
    } else {
      checks.push(
        pass(
          'row counts',
          `${differences.length} differ from the live source (it moved on since T); first: ${differences[0]}`,
        ),
      )
    }
  }

  return {
    ok: checks.every((c) => c.ok),
    checks,
    counts,
    restorePoint: restorePoint.toISOString(),
    newestWrite: newest?.toISOString() ?? null,
  }
}

export function formatReport(report: VerifyReport): string {
  const lines = report.checks.map((c) => `${c.ok ? 'PASS' : 'FAIL'}  ${c.name.padEnd(20)} ${c.detail}`)
  lines.push(
    report.ok ? 'The restored database passed every check.' : 'The restored database FAILED a check: do not use it.',
  )
  return lines.join('\n')
}
