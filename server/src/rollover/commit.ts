// The rollover's commit (Prompt 34; PRD CORE-6): one school, one transaction, all or nothing.
//
// SAFETY, in the order it happens:
//   1. Locks. The school's rollover lock (one commit at a time), then every advisory lock the work below takes
//      (student numbering, fee accounts, leave types), and only THEN both years' rows FOR UPDATE. Every table of a
//      year is guarded by a trigger that takes a KEY SHARE lock on the year's row (migration 0033), so from here until
//      the commit no other transaction can add to or change either year: a payment, a withdrawal or a mark either
//      committed before this point, and is read below, or waits and is then refused because the year is archived.
//      Advisory locks first, row locks second: a writer holding one of those advisory locks is never waiting on us.
//   2. Already done? A commit that finds the school already rolled over into the year it was asked for writes
//      nothing and answers with what the first one did: running it twice does nothing the second time.
//   3. The plan, worked out again from the records as they are now (the same function the dry run used), and compared
//      with the hash of the plan the person reviewed: any difference refuses the commit (409 plan_changed).
//   4. The pre-flight checks, again: any blocker, or a warning the person didn't tick, refuses it.
//   5. The writes. Nothing of the old year is rewritten: its enrolments are closed (status and last day), its fee
//      accounts and ledger are not touched at all. Dues and credit arrive in the new year as opening-balance entries on
//      the new accounts, each tied to the account it came from (rollover_fee_carries).
//   6. The year turns: the old year archived, the new one current. Last, so every write above is still allowed.
import { sql } from 'drizzle-orm'
import type { ApiRolloverCommit, ApiRolloverPreflight, ApiRolloverSummary, PlanStudent } from '@shared/rollover'
import type { SchoolScope } from '../db/school-scope'
import { generateAccounts, lockAccounts } from '../fees/accounts'
import { ensureLeaveTypes } from '../hr/common'
import { carryBoarders } from '../hostel/rollover'
import { vacateLeavers } from '../hostel/vacate-hook'
import type { Clock } from '../lib/clock'
import { AppError } from '../lib/errors'
import { uuidv7 } from '../lib/uuid'
import { lockSeries } from '../people/common'
import { insertRows, lockRollover, realCurrentYear, yearAfter, type YearRow } from './common'
import { loadPlan, type LoadedPlan } from './plan'
import { preflight, reviewedHash } from './preflight'
import { runOf, type RolloverActor } from './prepare'

export interface CommitInput {
  planHash: string
  confirm: string
  acknowledged: readonly string[]
}

export interface CommitResult extends ApiRolloverCommit {
  fromYearId: string
  toYearId: string
  runId: string
}

const blocked = (message: string, preflight: ApiRolloverPreflight, unacknowledged: string[] = []) =>
  new AppError('rollover_blocked', message, {
    details: { blockers: preflight.blockers, warnings: preflight.warnings, unacknowledged },
  })

export async function commitRollover(
  scope: SchoolScope,
  clock: Clock,
  input: CommitInput,
  actor: RolloverActor,
): Promise<CommitResult> {
  const { tx } = scope
  // 1. Locks: advisory first, the years' rows second (see the header).
  await lockRollover(scope)
  await lockSeries(scope, 'people.students')
  await lockSeries(scope, 'fees.accounts')
  await lockSeries(scope, 'leave-types')
  // Fee accounts the new year already has (a year set up ahead of time has few, if any) get an opening balance
  // below: their own locks, like every writer to an account's ledger, so a collection that has read one of them
  // finishes first. Above a few hundred the lock table is at stake (each is held to the commit); the year rows'
  // locks below still stop any NEW entry from then on.
  const { rows: ahead } = await tx.execute<{ id: string }>(sql`
    SELECT a.id FROM fee_accounts a
      JOIN academic_years c ON c.school_id = a.school_id AND c.is_current
      JOIN academic_years y ON y.school_id = a.school_id AND y.id = a.academic_year_id
           AND y.starts_on = (c.starts_on + interval '1 year')::date
     LIMIT 501`)
  if (ahead.length <= 500) {
    await lockAccounts(
      scope,
      ahead.map((a) => a.id),
    )
  }
  const from = await realCurrentYear(scope, true)
  if (!from) throw new AppError('conflict', 'Set up the current academic year first.')

  // 2. Already rolled over into the year asked for: nothing to do.
  const { rows: done } = await tx.execute<{
    id: string
    from_year_id: string
    from_label: string
    summary: ApiRolloverSummary
  }>(sql`
    SELECT r.id, r.from_year_id, y.label AS from_label, r.summary
      FROM rollover_runs r JOIN academic_years y ON y.school_id = r.school_id AND y.id = r.from_year_id
     WHERE r.to_year_id = ${from.id} AND r.status = 'committed'`)
  if (done[0] && input.confirm === from.label) {
    return {
      committed: false,
      fromYear: done[0].from_label,
      toYear: from.label,
      summary: done[0].summary,
      fromYearId: done[0].from_year_id,
      toYearId: from.id,
      runId: done[0].id,
    }
  }

  const to = await yearAfter(scope, from, true)
  const run = await runOf(scope, from.id)
  if (!to || !run || run.to_year_id !== to.id) {
    throw new AppError('conflict', 'Make the next year ready before committing the rollover.', {
      details: { reason: 'not_prepared' },
    })
  }
  if (input.confirm !== to.label) {
    throw new AppError('bad_request', `Type ${to.label} to confirm the rollover into it.`)
  }

  // 3. The plan as the records stand now, against the one that was reviewed.
  // (The hash covers the checks too: a warning ticked for 2 leave requests is not a tick for 7.)
  const loaded = await loadPlan(scope, clock, from, to, run.id)
  const checks = await preflight(scope, clock, from, to, loaded)
  const planHash = reviewedHash(loaded.planHash, checks)
  if (planHash !== input.planHash) {
    throw new AppError(
      'plan_changed',
      'The school’s records changed after this plan was drawn up. Review the plan again before committing.',
      { details: { planHash } },
    )
  }

  // 4. The checks, under the locks.
  if (checks.blockers.length) {
    throw blocked(`The rollover can’t go ahead yet: ${checks.blockers[0]!.title}.`, checks)
  }
  const unacknowledged = checks.warnings.map((w) => w.code).filter((code) => !input.acknowledged.includes(code))
  if (unacknowledged.length) {
    throw blocked('Tick every warning to say you have read it, then commit.', checks, unacknowledged)
  }

  // 5. The writes.
  const summary = await applyPlan(scope, clock, from, to, run.id, loaded, actor)

  await tx.execute(sql`
    UPDATE rollover_runs
       SET status = 'committed', plan_hash = ${planHash}, summary = ${JSON.stringify(summary)}::jsonb,
           acknowledged = ${sql.param(checks.warnings.map((w) => w.code))}::text[], committed_by = ${actor.userId}::uuid,
           committed_by_name = ${actor.name}, committed_at = ${clock.now().toISOString()}::timestamptz
     WHERE id = ${run.id}`)

  // 6. The year turns: the old one archived (and never current again), then the new one current.
  await tx.execute(sql`
    UPDATE academic_years SET is_current = false, archived_at = ${clock.now().toISOString()}::timestamptz
     WHERE id = ${from.id}`)
  await tx.execute(sql`UPDATE academic_years SET is_current = true WHERE id = ${to.id}`)

  return {
    committed: true,
    fromYear: from.label,
    toYear: to.label,
    summary,
    fromYearId: from.id,
    toYearId: to.id,
    runId: run.id,
  }
}

async function applyPlan(
  scope: SchoolScope,
  clock: Clock,
  from: YearRow,
  to: YearRow,
  runId: string,
  loaded: LoadedPlan,
  actor: RolloverActor,
): Promise<ApiRolloverSummary> {
  const { tx, schoolId } = scope
  const { plan } = loaded
  const now = clock.now()
  const nowMs = now.getTime()
  // Old places end and new ones begin on the turnover day (an enrolment's end is the first day off the register, so
  // nobody is in two classes or in none); the old year's last day in class is the day before.
  const { turnOn, lastDay, feeDay } = loaded.dates

  // ── Students ───────────────────────────────────────────────────────────────────────────────────────────────────────
  const moving = plan.students.filter((s) => s.action === 'promote' || s.action === 'detain')
  const newEnrolment = new Map<string, string>(moving.map((s) => [s.studentId, uuidv7(nowMs)]))
  // A student the office already placed in the new year keeps that place: the event names it.
  const placedIds = plan.students.filter((s) => s.action === 'placed').map((s) => s.studentId)
  if (placedIds.length) {
    const { rows } = await tx.execute<{ id: string; student_id: string }>(sql`
      SELECT id, student_id FROM enrolments
       WHERE academic_year_id = ${to.id} AND status = 'active' AND student_id = ANY(${sql.param(placedIds)}::uuid[])`)
    for (const r of rows) newEnrolment.set(r.student_id, r.id)
  }

  // This year's places close as completed (a student who leaves at the year's end completed it too: that they left is
  // their status and their event). The status and the last day are all that changes on them.
  const closing = plan.students.map((s) => s.enrolmentId)
  if (closing.length) {
    await tx.execute(sql`
      UPDATE enrolments SET status = 'completed', ends_on = GREATEST(starts_on, ${turnOn}::date)
       WHERE id = ANY(${sql.param(closing)}::uuid[]) AND status = 'active'`)
  }

  // A place still open for someone who has already left (their status says so) closes with the year too.
  await tx.execute(sql`
    UPDATE enrolments e
       SET status = CASE s.status WHEN 'graduated' THEN 'completed' ELSE 'withdrawn' END,
           ends_on = GREATEST(e.starts_on, ${turnOn}::date)
      FROM students s
     WHERE s.school_id = e.school_id AND s.id = e.student_id AND s.status <> 'active'
       AND e.academic_year_id = ${from.id} AND e.status = 'active'`)

  // A student admitted after the turnover day (a rollover run some days into the new year) was never in a class
  // before the day they joined: their new place starts then, not on the year's first day.
  const { rows: lateJoiners } = closing.length
    ? await tx.execute<{ student_id: string; starts_on: string }>(sql`
        SELECT student_id, starts_on::text AS starts_on FROM enrolments
         WHERE id = ANY(${sql.param(closing)}::uuid[]) AND starts_on > ${turnOn}::date`)
    : { rows: [] }
  const joinedOn = new Map(lateJoiners.map((r) => [r.student_id, r.starts_on]))

  await insertRows(
    scope,
    'enrolments',
    [
      ['id', 'uuid'],
      ['school_id', 'uuid'],
      ['student_id', 'uuid'],
      ['academic_year_id', 'uuid'],
      ['section_id', 'uuid'],
      ['roll_no', 'smallint'],
      ['status', 'text'],
      ['starts_on', 'date'],
    ],
    moving.map((s) => ({
      id: newEnrolment.get(s.studentId),
      school_id: schoolId,
      student_id: s.studentId,
      academic_year_id: to.id,
      section_id: s.toSectionId,
      roll_no: s.rollNo,
      status: 'active',
      starts_on: joinedOn.get(s.studentId) ?? turnOn,
    })),
  )

  // Leavers and graduates stop being active. Their events go in below, in this same transaction (the database
  // checks at commit that every change of status has one).
  for (const [status, action] of [
    ['withdrawn', 'leave'],
    ['graduated', 'graduate'],
  ] as const) {
    const ids = plan.students.filter((s) => s.action === action).map((s) => s.studentId)
    if (!ids.length) continue
    await tx.execute(
      sql`UPDATE students SET status = ${status} WHERE id = ANY(${sql.param(ids)}::uuid[]) AND status = 'active'`,
    )
    // A boarder who leaves or graduates loses their hostel bed on the year's last day (Hostel, audited), as
    // leaveSchool does for a withdrawal during the year.
    await vacateLeavers(scope, ids, lastDay, { userId: actor.userId })
  }

  const eventOf = (s: PlanStudent): Record<string, unknown> => {
    const base = {
      id: uuidv7(nowMs),
      school_id: schoolId,
      student_id: s.studentId,
      from_status: 'active',
      from_enrolment_id: s.enrolmentId,
      rollover_run_id: runId,
      txid: 0,
      created_by: actor.userId,
      created_by_name: actor.name,
      created_at: now.toISOString(),
    }
    if (s.action === 'leave') {
      return {
        ...base,
        kind: 'withdrawn',
        effective_on: lastDay,
        to_status: 'withdrawn',
        academic_year_id: from.id,
        to_enrolment_id: null,
        reason_code: 'year_end',
        note: `Left at the end of ${from.label}`,
      }
    }
    if (s.action === 'graduate') {
      return {
        ...base,
        kind: 'graduated',
        effective_on: lastDay,
        to_status: 'graduated',
        academic_year_id: from.id,
        to_enrolment_id: null,
        reason_code: null,
        note: null,
      }
    }
    return {
      ...base,
      // A student placed by the office in the same class again was detained; in another class, promoted.
      kind: s.action === 'detain' || (s.action === 'placed' && s.toClassId === s.fromClassId) ? 'detained' : 'promoted',
      effective_on: turnOn,
      to_status: 'active',
      academic_year_id: to.id,
      to_enrolment_id: newEnrolment.get(s.studentId) ?? null,
      reason_code: null,
      note: null,
    }
  }
  await insertRows(
    scope,
    'student_lifecycle_events',
    [
      ['id', 'uuid'],
      ['school_id', 'uuid'],
      ['student_id', 'uuid'],
      ['kind', 'text'],
      ['effective_on', 'date'],
      ['from_status', 'text'],
      ['to_status', 'text'],
      ['academic_year_id', 'uuid'],
      ['from_enrolment_id', 'uuid'],
      ['to_enrolment_id', 'uuid'],
      ['reason_code', 'text'],
      ['note', 'text'],
      ['rollover_run_id', 'uuid'],
      ['txid', 'bigint'],
      ['created_by', 'uuid'],
      ['created_by_name', 'text'],
      ['created_at', 'timestamptz'],
    ],
    plan.students.map(eventOf),
  )

  // ── Transport: a rider keeps their route when the new year has it ─────────────────────────────────────────────────
  const continuing = plan.students
    .filter((s) => s.action === 'promote' || s.action === 'detain' || s.action === 'placed')
    .map((s) => s.studentId)
  let riders = 0
  if (continuing.length) {
    const { rows } = await tx.execute<{ n: number }>(sql`
      WITH added AS (
        INSERT INTO student_routes (school_id, academic_year_id, student_id, route_fee_id)
        SELECT sr.school_id, ${to.id}::uuid, sr.student_id, n.id
          FROM student_routes sr
          JOIN route_fees o ON o.school_id = sr.school_id AND o.id = sr.route_fee_id
          JOIN route_fees n ON n.school_id = o.school_id AND n.academic_year_id = ${to.id} AND n.route_key = o.route_key
         WHERE sr.academic_year_id = ${from.id} AND sr.student_id = ANY(${sql.param(continuing)}::uuid[])
        ON CONFLICT (school_id, academic_year_id, student_id) DO NOTHING
        RETURNING 1)
      SELECT count(*)::int AS n FROM added`)
    riders = rows[0]?.n ?? 0
  }
  // Hostel (Task 7): a continuing boarder keeps their bed. Last year's stay ends on the new year's first day and a new
  // one starts there, so the accounts generated next charge each of them this year's hostel fee, once.
  await carryBoarders(scope, continuing, turnOn, { userId: actor.userId, now })

  // ── Fees ───────────────────────────────────────────────────────────────────────────────────────────────────────────
  // An account in the new year for everyone with a class there, from their class's structure (the pre-flight made
  // sure each class has one), exactly as Fees → Generate fee accounts makes them.
  const generated = await generateAccounts(scope, {
    year: { id: to.id, label: to.label, startsOn: to.starts_on },
    effectiveOn: feeDay,
    now,
    actor,
  })
  if (generated.missingStructure.length) {
    throw new AppError('conflict', `Class ${generated.missingStructure[0]} has no fee structure for ${to.label}.`)
  }

  // Someone who isn't coming back but has a balance gets an account that holds only what is brought forward, so it
  // can still be collected (or the credit paid back) at the counter.
  const { rows: accountRows } = await tx.execute<{ id: string; student_id: string }>(
    sql`SELECT id, student_id FROM fee_accounts WHERE academic_year_id = ${to.id}`,
  )
  const accountOf = new Map(accountRows.map((a) => [a.student_id, a.id]))
  const bare: Record<string, unknown>[] = []
  for (const c of plan.carries) {
    if (accountOf.has(c.studentId)) continue
    const structure = loaded.structures.get(c.classId)
    if (!structure) throw new AppError('conflict', `A class has no fee structure for ${to.label}.`)
    const id = uuidv7(nowMs)
    accountOf.set(c.studentId, id)
    bare.push({
      id,
      school_id: schoolId,
      student_id: c.studentId,
      academic_year_id: to.id,
      structure_id: structure.id,
      created_by: actor.userId,
      created_by_name: actor.name,
    })
  }
  await insertRows(
    scope,
    'fee_accounts',
    [
      ['id', 'uuid'],
      ['school_id', 'uuid'],
      ['student_id', 'uuid'],
      ['academic_year_id', 'uuid'],
      ['structure_id', 'uuid'],
      ['created_by', 'uuid'],
      ['created_by_name', 'text'],
    ],
    bare,
  )

  // Every balance of the old year, to the paisa, as one opening-balance entry on the new account. The old account
  // and its ledger are not written to.
  const entries: Record<string, unknown>[] = []
  const carries: Record<string, unknown>[] = []
  for (const c of plan.carries) {
    const toAccountId = accountOf.get(c.studentId)!
    const entryId = uuidv7(nowMs)
    entries.push({
      id: entryId,
      school_id: schoolId,
      account_id: toAccountId,
      entry_type: 'opening_balance',
      amount_paise: c.amountPaise,
      effective_on: feeDay,
      description:
        c.amountPaise > 0 ? `Balance brought forward from ${from.label}` : `Credit brought forward from ${from.label}`,
      created_by: actor.userId,
      created_by_name: actor.name,
    })
    carries.push({
      id: uuidv7(nowMs),
      school_id: schoolId,
      run_id: runId,
      student_id: c.studentId,
      from_account_id: c.fromAccountId,
      to_account_id: toAccountId,
      amount_paise: c.amountPaise,
      ledger_entry_id: entryId,
    })
  }
  await insertRows(
    scope,
    'ledger_entries',
    [
      ['id', 'uuid'],
      ['school_id', 'uuid'],
      ['account_id', 'uuid'],
      ['entry_type', 'text'],
      ['amount_paise', 'bigint'],
      ['effective_on', 'date'],
      ['description', 'text'],
      ['created_by', 'uuid'],
      ['created_by_name', 'text'],
    ],
    entries,
  )
  await insertRows(
    scope,
    'rollover_fee_carries',
    [
      ['id', 'uuid'],
      ['school_id', 'uuid'],
      ['run_id', 'uuid'],
      ['student_id', 'uuid'],
      ['from_account_id', 'uuid'],
      ['to_account_id', 'uuid'],
      ['amount_paise', 'bigint'],
      ['ledger_entry_id', 'uuid'],
    ],
    carries,
  )

  // ── Leave ──────────────────────────────────────────────────────────────────────────────────────────────────────────
  // Carried balances as entries in the new year's leave ledger; one per person and type, ever (its unique index).
  let leaveEntries = 0
  if (loaded.leave.length) {
    const types = await ensureLeaveTypes(scope, clock)
    const typeId = new Map(types.map((t) => [t.code, t.id]))
    const rows = loaded.leave.map((l) => {
      const leaveTypeId = typeId.get(l.typeCode)
      // The plan was drawn up from these very types under the same locks: a code without a row is a bug, not a skip.
      if (!leaveTypeId) throw new Error(`rollover: leave type ${l.typeCode} has no row to carry forward under`)
      return {
        id: uuidv7(nowMs),
        school_id: schoolId,
        staff_id: l.staffId,
        leave_type_id: leaveTypeId,
        academic_year_id: to.id,
        kind: 'carry_forward',
        half_days: l.carryHalfDays,
        reason: `Carried forward from ${from.label}`,
        created_by: actor.userId,
        created_by_name: actor.name,
        created_at: now.toISOString(),
      }
    })
    // One carry-forward per person and type, ever (the ledger's unique index): the count is what really went in.
    const { rows: added } = await tx.execute<{ n: number }>(sql`
      WITH added AS (
        INSERT INTO leave_balance_entries (id, school_id, staff_id, leave_type_id, academic_year_id, kind, half_days,
                                           reason, created_by, created_by_name, created_at)
        SELECT id, school_id, staff_id, leave_type_id, academic_year_id, kind, half_days, reason, created_by,
               created_by_name, created_at
          FROM jsonb_to_recordset(${JSON.stringify(rows)}::jsonb) AS x(
                 id uuid, school_id uuid, staff_id uuid, leave_type_id uuid, academic_year_id uuid, kind text,
                 half_days smallint, reason text, created_by uuid, created_by_name text, created_at timestamptz)
        ON CONFLICT (school_id, staff_id, leave_type_id, academic_year_id, kind)
          WHERE kind IN ('grant', 'carry_forward') DO NOTHING
        RETURNING 1)
      SELECT count(*)::int AS n FROM added`)
    leaveEntries = added[0]?.n ?? 0
    if (leaveEntries !== rows.length) {
      throw new Error(`rollover: ${rows.length} leave balances to carry, ${leaveEntries} went in`)
    }
  }

  return {
    students: plan.totals.students,
    promoted: plan.totals.promote,
    detained: plan.totals.detain,
    graduated: plan.totals.graduate,
    left: plan.totals.leave,
    placed: plan.totals.placed,
    feeAccounts: generated.created + bare.length,
    carriedAccounts: plan.carries.length,
    duesPaise: plan.totals.duesPaise,
    creditPaise: plan.totals.creditPaise,
    riders,
    leaveEntries,
    leaveHalfDays: loaded.leave.reduce((sum, l) => sum + l.carryHalfDays, 0),
    ...(generated.hostelUncharged ? { hostelUncharged: generated.hostelUncharged } : {}),
  }
}
