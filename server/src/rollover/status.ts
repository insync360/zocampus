// What the rollover wizard reads and the one thing it saves before the commit (Prompt 34; PRD CORE-6): where the
// school stands, the dry run, and the office's exceptions. Reads write nothing.
import { sql } from 'drizzle-orm'
import {
  nextClass,
  nextYearOf,
  rolloverOpensOn,
  type ApiRolloverPlan,
  type ApiRolloverStatus,
  type ApiRolloverSummary,
  type RolloverDecision,
} from '@shared/rollover'
import type { SchoolScope } from '../db/school-scope'
import type { Clock } from '../lib/clock'
import { AppError } from '../lib/errors'
import { isPracticeSchool, lockRollover, realCurrentYear, toApiYear, yearAfter } from './common'
import { loadPlan } from './plan'
import { preflight, reviewedHash } from './preflight'
import { runOf, schoolClasses, type RolloverActor } from './prepare'

export async function rolloverStatus(scope: SchoolScope, clock: Clock): Promise<ApiRolloverStatus> {
  const { tx } = scope
  const today = clock.todayIST()
  const from = await realCurrentYear(scope)
  const { rows: lastRows } = await tx.execute<{
    from_label: string
    to_label: string
    committed_at: Date | string
    committed_by_name: string
    summary: ApiRolloverSummary
  }>(sql`
    SELECT f.label AS from_label, t.label AS to_label, r.committed_at, r.committed_by_name, r.summary
      FROM rollover_runs r
      JOIN academic_years f ON f.school_id = r.school_id AND f.id = r.from_year_id
      JOIN academic_years t ON t.school_id = r.school_id AND t.id = r.to_year_id
     WHERE r.status = 'committed' ORDER BY r.committed_at DESC LIMIT 1`)
  const last = lastRows[0]
    ? {
        fromYear: lastRows[0].from_label,
        toYear: lastRows[0].to_label,
        committedAt: new Date(lastRows[0].committed_at).toISOString(),
        committedByName: lastRows[0].committed_by_name,
        summary: lastRows[0].summary,
      }
    : null
  if (!from) return { fromYear: null, toYear: null, status: 'none', opensOn: null, today, prepared: null, last }

  const to = await yearAfter(scope, from)
  const run = await runOf(scope, from.id)
  const next = nextYearOf({ label: from.label, startsOn: from.starts_on })
  let prepared: ApiRolloverStatus['prepared'] = null
  if (to && run) {
    const { rows } = await tx.execute<{ sections: number; lessons: number; structures: number; routes: number }>(sql`
      SELECT (SELECT count(*)::int FROM sections WHERE academic_year_id = ${to.id}) AS sections,
             (SELECT count(*)::int FROM timetable_slots WHERE academic_year_id = ${to.id}) AS lessons,
             (SELECT count(DISTINCT class_id)::int FROM fee_structures WHERE academic_year_id = ${to.id}) AS structures,
             (SELECT count(*)::int FROM route_fees WHERE academic_year_id = ${to.id}) AS routes`)
    prepared = {
      sections: rows[0]?.sections ?? 0,
      timetableLessons: rows[0]?.lessons ?? 0,
      feeStructures: rows[0]?.structures ?? 0,
      routeFees: rows[0]?.routes ?? 0,
    }
  }
  return {
    fromYear: toApiYear(from, from),
    toYear: { id: to?.id ?? null, label: next.label, startsOn: next.startsOn, endsOn: next.endsOn },
    status: run ? run.status : 'none',
    opensOn: (await isPracticeSchool(scope)) ? null : rolloverOpensOn({ endsOn: from.ends_on }),
    today,
    prepared,
    last,
  }
}

/** The dry run: the plan, what it carries, and the checks. Writes nothing. 409 until the next year is made ready. */
export async function rolloverPlan(scope: SchoolScope, clock: Clock): Promise<ApiRolloverPlan> {
  const from = await realCurrentYear(scope)
  const to = from ? await yearAfter(scope, from) : null
  const run = from ? await runOf(scope, from.id) : null
  if (!from || !to || !run || run.status !== 'draft') {
    throw new AppError('conflict', 'Make the next year ready first.', { details: { reason: 'not_prepared' } })
  }
  const loaded = await loadPlan(scope, clock, from, to, run.id)
  const { plan } = loaded
  const checks = await preflight(scope, clock, from, to, loaded)
  const carryOf = new Map<string, number>()
  for (const c of plan.carries) carryOf.set(c.studentId, (carryOf.get(c.studentId) ?? 0) + c.amountPaise)
  const leaveTypes = new Map<string, { staff: number; halfDays: number }>()
  for (const l of loaded.leave) {
    const was = leaveTypes.get(l.typeCode) ?? { staff: 0, halfDays: 0 }
    leaveTypes.set(l.typeCode, { staff: was.staff + 1, halfDays: was.halfDays + l.carryHalfDays })
  }
  const continuing = plan.totals.promote + plan.totals.detain + plan.totals.placed
  const carryOnly = plan.carries.filter((c) => c.carryOnly).length
  return {
    fromYear: from.label,
    toYear: to.label,
    planHash: reviewedHash(loaded.planHash, checks),
    classes: plan.classes,
    students: plan.students.map(({ enrolmentId: _e, fromClassId, toClassId, ...s }) => ({
      ...s,
      fromClassName: loaded.className.get(fromClassId) ?? '?',
      toClassName: toClassId ? (loaded.className.get(toClassId) ?? '?') : null,
      carryPaise: carryOf.get(s.studentId) ?? 0,
    })),
    sections: loaded.toSections
      .map((s) => ({ id: s.id, label: s.label, className: s.className }))
      .sort((a, b) => a.label.localeCompare(b.label, 'en', { numeric: true })),
    totals: plan.totals,
    fees: {
      accounts: continuing + carryOnly,
      carryOnlyAccounts: carryOnly,
      classes: plan.feeClasses.map((c) => ({
        className: c.className,
        accounts: c.accounts,
        hasStructure: loaded.structures.has(c.classId),
        annualPaise: loaded.structures.get(c.classId)?.annualPaise ?? null,
      })),
      riders: loaded.riders,
    },
    leave: {
      staff: new Set(loaded.leave.map((l) => l.staffId)).size,
      types: [...leaveTypes]
        .map(([typeCode, t]) => ({ typeCode, ...t }))
        .sort((a, b) => a.typeCode.localeCompare(b.typeCode)),
    },
    preflight: checks,
  }
}

export interface DecisionInput {
  studentId: string
  action: RolloverDecision
  toSectionId?: string | null
  note?: string
}

/**
 * Saves the office's exceptions for these students: detained, leaving, or promoted into another section than the
 * usual one. "Promote" with no section puts a student back on the usual path (their exception is removed). Returns
 * how many students' decisions changed.
 */
export async function saveDecisions(
  scope: SchoolScope,
  clock: Clock,
  decisions: readonly DecisionInput[],
  actor: RolloverActor,
): Promise<{ changed: number; runId: string }> {
  const { tx, schoolId } = scope
  await lockRollover(scope)
  const from = await realCurrentYear(scope)
  const to = from ? await yearAfter(scope, from) : null
  const run = from ? await runOf(scope, from.id) : null
  if (!from || !to || !run || run.status !== 'draft') {
    throw new AppError('conflict', 'Make the next year ready first.', { details: { reason: 'not_prepared' } })
  }
  const ids = [...new Set(decisions.map((d) => d.studentId))]
  if (ids.length !== decisions.length) throw new AppError('bad_request', 'A student is named twice.')
  const { rows: enrolled } = await tx.execute<{ student_id: string }>(sql`
    SELECT e.student_id FROM enrolments e JOIN students s ON s.school_id = e.school_id AND s.id = e.student_id
     WHERE e.academic_year_id = ${from.id} AND e.status = 'active' AND s.status = 'active'
       AND e.student_id = ANY(${sql.param(ids)}::uuid[])`)
  const known = new Set(enrolled.map((e) => e.student_id))
  if (ids.some((id) => !known.has(id))) {
    throw new AppError('bad_request', `Every student must have a class in ${from.label}.`)
  }
  // A chosen section must be one of the new year's, of the class the student is going to (the plan would otherwise
  // quietly ignore it): the same class for someone detained, the next class for someone promoted.
  const chosen = decisions.filter((d) => d.action !== 'leave' && d.toSectionId)
  if (chosen.length) {
    const classes = await schoolClasses(scope)
    const { rows: targets } = await tx.execute<{ id: string; class_id: string }>(sql`
      SELECT id, class_id FROM sections WHERE academic_year_id = ${to.id}
         AND id = ANY(${sql.param(chosen.map((d) => d.toSectionId))}::uuid[])`)
    const classOfTarget = new Map(targets.map((s) => [s.id, s.class_id]))
    const { rows: places } = await tx.execute<{ student_id: string; class_id: string }>(sql`
      SELECT e.student_id, s.class_id FROM enrolments e JOIN sections s ON s.school_id = e.school_id AND s.id = e.section_id
       WHERE e.academic_year_id = ${from.id} AND e.status = 'active'
         AND e.student_id = ANY(${sql.param(chosen.map((d) => d.studentId))}::uuid[])`)
    const classOfStudent = new Map(places.map((p) => [p.student_id, p.class_id]))
    for (const d of chosen) {
      const target = classOfTarget.get(d.toSectionId!)
      if (!target) throw new AppError('bad_request', `Choose a section of ${to.label}.`)
      const here = classOfStudent.get(d.studentId)!
      const wanted = d.action === 'detain' ? here : nextClass(classes, here)?.id
      if (target !== wanted) {
        throw new AppError(
          'bad_request',
          d.action === 'detain'
            ? 'A detained student stays in the same class: choose one of its sections.'
            : 'Choose a section of the class the student is promoted to.',
        )
      }
    }
  }
  let changed = 0
  for (const d of decisions) {
    const toSectionId = d.action === 'leave' ? null : (d.toSectionId ?? null)
    if (d.action === 'promote' && !toSectionId) {
      const result = await tx.execute(
        sql`DELETE FROM rollover_decisions WHERE run_id = ${run.id} AND student_id = ${d.studentId}`,
      )
      changed += result.rowCount ?? 0
      continue
    }
    const result = await tx.execute(sql`
      INSERT INTO rollover_decisions (school_id, run_id, student_id, action, to_section_id, note, decided_by,
                                      decided_by_name, decided_at)
      VALUES (${schoolId}::uuid, ${run.id}::uuid, ${d.studentId}::uuid, ${d.action}, ${toSectionId}::uuid,
              ${d.note?.trim() || null}, ${actor.userId}::uuid, ${actor.name}, ${clock.now().toISOString()}::timestamptz)
      ON CONFLICT (school_id, run_id, student_id) DO UPDATE
        SET action = excluded.action, to_section_id = excluded.to_section_id, note = excluded.note,
            decided_by = excluded.decided_by, decided_by_name = excluded.decided_by_name,
            decided_at = excluded.decided_at
      WHERE (rollover_decisions.action, rollover_decisions.to_section_id, rollover_decisions.note)
            IS DISTINCT FROM (excluded.action, excluded.to_section_id, excluded.note)`)
    changed += result.rowCount ?? 0
  }
  return { changed, runId: run.id }
}
