// Making the next year ready (Prompt 34; PRD CORE-6): the first step of the rollover, and safe to run at any time.
// It only ever ADDS to the year after the current one, which nobody is in yet, and adds nothing that is already
// there, so running it twice does nothing the second time and it never touches what the office has since set up:
//
//   - the year itself (1 April to 31 March after the current one), not current;
//   - its sections: every section of this year again (same class, name, room and class teacher), plus the section a
//     class moves into when it is promoted (9-B's students go to 10-B, so 10-B is made if the school has no 10-B);
//   - the timetable's settings (periods, bells, working days) and, when asked, this year's lessons and subject
//     teachers for the sections that have none yet;
//   - the year's fee setup that isn't per class: route fees, one-time heads, the concession rules and the late-fee
//     rule (each only when the new year has none). Fee structures are per class and are the accountant's to set: the
//     plan says which classes still need one, and copyFeeStructures copies this year's for those.
//
// It also opens the school's rollover (rollover_runs, a draft), which the decisions and the commit belong to.
import { sql } from 'drizzle-orm'
import { nextClass, nextYearOf, plusOneYear, type PlanClass } from '@shared/rollover'
import type { SchoolScope } from '../db/school-scope'
import { latestStructures, writeStructureVersion, type FeeActor } from '../fees/setup'
import { copyCategories } from '../hostel/fee-categories'
import type { Clock } from '../lib/clock'
import { AppError } from '../lib/errors'
import { uuidv7 } from '../lib/uuid'
import { insertRows, lockRollover, realCurrentYear, yearAfter, type YearRow } from './common'

export interface RolloverActor {
  userId: string
  name: string
}

export interface PrepareResult {
  fromYear: string
  toYear: string
  yearCreated: boolean
  sectionsAdded: number
  timetableLessonsAdded: number
  subjectTeachersAdded: number
  routeFeesAdded: number
  oneTimeHeadsAdded: number
  concessionRulesAdded: number
  lateFeeRuleAdded: boolean
}

export async function schoolClasses({ tx }: SchoolScope): Promise<PlanClass[]> {
  const { rows } = await tx.execute<{ id: string; name: string; sort_order: number }>(
    sql`SELECT id, name, sort_order FROM classes`,
  )
  return rows.map((r) => ({ id: r.id, name: r.name, sortOrder: Number(r.sort_order) }))
}

/** The school's rollover from `from`, or null before the next year has been made ready. */
export async function runOf(
  { tx }: SchoolScope,
  fromYearId: string,
): Promise<{ id: string; status: 'draft' | 'committed'; to_year_id: string } | null> {
  const { rows } = await tx.execute<{ id: string; status: 'draft' | 'committed'; to_year_id: string }>(
    sql`SELECT id, status, to_year_id FROM rollover_runs WHERE from_year_id = ${fromYearId}`,
  )
  return rows[0] ?? null
}

export async function prepareNextYear(
  scope: SchoolScope,
  clock: Clock,
  options: { copyTimetable: boolean },
  actor: RolloverActor,
): Promise<PrepareResult> {
  const { tx, schoolId } = scope
  await lockRollover(scope)
  const from = await realCurrentYear(scope)
  if (!from) throw new AppError('conflict', 'Set up the current academic year first.')
  const now = clock.now().getTime()

  let to = await yearAfter(scope, from)
  const yearCreated = !to
  if (!to) {
    const next = nextYearOf({ label: from.label, startsOn: from.starts_on })
    const id = uuidv7(now)
    await tx.execute(sql`
      INSERT INTO academic_years (id, school_id, label, starts_on, ends_on, is_current)
      VALUES (${id}::uuid, ${schoolId}::uuid, ${next.label}, ${next.startsOn}::date, ${next.endsOn}::date, false)`)
    to = { id, label: next.label, starts_on: next.startsOn, ends_on: next.endsOn, is_current: false, archived: false }
  }
  if (to.archived) throw new AppError('conflict', `${to.label} is already archived.`)

  const sectionsAdded = await addSections(scope, from, to, now)
  await tx.execute(sql`
    INSERT INTO timetable_settings (school_id, academic_year_id, periods_per_day, bells, lunch_after, lunch_starts,
                                    lunch_ends, working_days, updated_by)
    SELECT school_id, ${to.id}::uuid, periods_per_day, bells, lunch_after, lunch_starts, lunch_ends, working_days,
           ${actor.userId}::uuid
      FROM timetable_settings WHERE academic_year_id = ${from.id}
    ON CONFLICT (school_id, academic_year_id) DO NOTHING`)
  const timetable = options.copyTimetable
    ? await copyTimetable(scope, from, to, now)
    : { lessons: 0, subjectTeachers: 0 }
  const fees = await copyYearFeeSetup(scope, from, to, now, actor)
  // Hostel (Task 7): the hostel fee categories, like route fees (only when the new year has none).
  await copyCategories(scope, from.id, to.id, new Date(now))

  await tx.execute(sql`
    INSERT INTO rollover_runs (id, school_id, from_year_id, to_year_id, status, prepared_by, prepared_by_name)
    VALUES (${uuidv7(now)}::uuid, ${schoolId}::uuid, ${from.id}::uuid, ${to.id}::uuid, 'draft', ${actor.userId}::uuid,
            ${actor.name})
    ON CONFLICT ON CONSTRAINT rollover_runs_one_per_year DO NOTHING`)

  return {
    fromYear: from.label,
    toYear: to.label,
    yearCreated,
    sectionsAdded,
    timetableLessonsAdded: timetable.lessons,
    subjectTeachersAdded: timetable.subjectTeachers,
    ...fees,
  }
}

/** This year's sections again in the new year, and the section each class with students moves into. */
async function addSections(scope: SchoolScope, from: YearRow, to: YearRow, now: number): Promise<number> {
  const { tx, schoolId } = scope
  const classes = await schoolClasses(scope)
  const { rows: current } = await tx.execute<{
    class_id: string
    name: string
    room: string | null
    class_teacher_id: string | null
    students: number
  }>(sql`
    SELECT s.class_id, s.name, s.room,
           -- A class teacher who has left is not carried over (the timetable copy leaves them out too).
           (SELECT st.id FROM staff st WHERE st.school_id = s.school_id AND st.id = s.class_teacher_id
               AND st.status <> 'left') AS class_teacher_id,
           (SELECT count(*)::int FROM enrolments e WHERE e.section_id = s.id AND e.status = 'active') AS students
      FROM sections s WHERE s.academic_year_id = ${from.id}`)
  const { rows: existing } = await tx.execute<{ class_id: string; name: string }>(
    sql`SELECT class_id, name FROM sections WHERE academic_year_id = ${to.id}`,
  )
  const have = new Set(existing.map((s) => `${s.class_id}|${s.name}`))
  const rows: Record<string, unknown>[] = []
  const add = (classId: string, name: string, room: string | null, teacherId: string | null) => {
    const key = `${classId}|${name}`
    if (have.has(key)) return
    have.add(key)
    rows.push({
      id: uuidv7(now),
      school_id: schoolId,
      academic_year_id: to.id,
      class_id: classId,
      name,
      room,
      class_teacher_id: teacherId,
    })
  }
  // The same sections first (they keep their room and class teacher), then the ones promotions need.
  for (const s of current) add(s.class_id, s.name, s.room, s.class_teacher_id)
  for (const s of current) {
    const next = s.students > 0 ? nextClass(classes, s.class_id) : null
    if (next) add(next.id, s.name, null, null)
  }
  await insertRows(
    scope,
    'sections',
    [
      ['id', 'uuid'],
      ['school_id', 'uuid'],
      ['academic_year_id', 'uuid'],
      ['class_id', 'uuid'],
      ['name', 'text'],
      ['room', 'text'],
      ['class_teacher_id', 'uuid'],
    ],
    rows,
  )
  return rows.length
}

/**
 * This year's lessons and subject teachers, for the new year's sections of the same class and name that have none.
 * A teacher who has left is not carried over: their lessons stay empty for the office to fill.
 */
async function copyTimetable(
  scope: SchoolScope,
  from: YearRow,
  to: YearRow,
  now: number,
): Promise<{ lessons: number; subjectTeachers: number }> {
  const { tx, schoolId } = scope
  // A section pair: this year's and the new year's with the same class and name, where the new one is still empty.
  const pairs = sql`
    SELECT o.id AS old_id, n.id AS new_id
      FROM sections o
      JOIN sections n ON n.school_id = o.school_id AND n.class_id = o.class_id AND n.name = o.name
           AND n.academic_year_id = ${to.id}
     WHERE o.academic_year_id = ${from.id}`
  const { rows: teachers } = await tx.execute<{ n: number }>(sql`
    WITH pairs AS (${pairs}), added AS (
      INSERT INTO subject_teachers (school_id, section_id, subject_id, teacher_id)
      SELECT t.school_id, p.new_id, t.subject_id, t.teacher_id
        FROM subject_teachers t
        JOIN pairs p ON p.old_id = t.section_id
        JOIN staff st ON st.school_id = t.school_id AND st.id = t.teacher_id AND st.status <> 'left'
       WHERE NOT EXISTS (SELECT 1 FROM subject_teachers x WHERE x.section_id = p.new_id)
      ON CONFLICT (school_id, section_id, subject_id) DO NOTHING
      RETURNING 1)
    SELECT count(*)::int AS n FROM added`)
  const { rows: lessons } = await tx.execute<{
    section_id: string
    day: number
    period: number
    subject_id: string
    teacher_id: string
    room: string | null
  }>(sql`
    WITH pairs AS (${pairs})
    SELECT p.new_id AS section_id, t.day, t.period, t.subject_id, t.teacher_id, t.room
      FROM timetable_slots t
      JOIN pairs p ON p.old_id = t.section_id
      JOIN staff st ON st.school_id = t.school_id AND st.id = t.teacher_id AND st.status <> 'left'
     WHERE t.academic_year_id = ${from.id}
       AND NOT EXISTS (SELECT 1 FROM timetable_slots x WHERE x.academic_year_id = ${to.id} AND x.section_id = p.new_id)
       -- Never where the teacher already has a lesson in the new year: the copy adds no clash.
       AND NOT EXISTS (SELECT 1 FROM timetable_slots x WHERE x.academic_year_id = ${to.id}
                          AND x.teacher_id = t.teacher_id AND x.day = t.day AND x.period = t.period)`)
  await insertRows(
    scope,
    'timetable_slots',
    [
      ['id', 'uuid'],
      ['school_id', 'uuid'],
      ['academic_year_id', 'uuid'],
      ['section_id', 'uuid'],
      ['day', 'smallint'],
      ['period', 'smallint'],
      ['subject_id', 'uuid'],
      ['teacher_id', 'uuid'],
      ['room', 'text'],
    ],
    lessons.map((l) => ({ id: uuidv7(now), school_id: schoolId, academic_year_id: to.id, ...l })),
  )
  return { lessons: lessons.length, subjectTeachers: teachers[0]?.n ?? 0 }
}

/** The fee setup that belongs to the year, not to a class: each kind only when the new year has none of it yet. */
async function copyYearFeeSetup(
  scope: SchoolScope,
  from: YearRow,
  to: YearRow,
  now: number,
  actor: RolloverActor,
): Promise<Pick<PrepareResult, 'routeFeesAdded' | 'oneTimeHeadsAdded' | 'concessionRulesAdded' | 'lateFeeRuleAdded'>> {
  const { tx, schoolId } = scope
  const none = async (table: 'route_fees' | 'one_time_heads' | 'concession_rules' | 'late_fee_rules') => {
    const { rows } = await tx.execute<{ n: number }>(
      sql`SELECT count(*)::int AS n FROM ${sql.raw(table)} WHERE academic_year_id = ${to.id}`,
    )
    return (rows[0]?.n ?? 0) === 0
  }
  const base = { school_id: schoolId, academic_year_id: to.id }

  let routeFeesAdded = 0
  if (await none('route_fees')) {
    const { rows } = await tx.execute<Record<string, unknown>>(
      sql`SELECT route_key, name, area, amount_paise::text AS amount_paise FROM route_fees
           WHERE academic_year_id = ${from.id}`,
    )
    await insertRows(
      scope,
      'route_fees',
      [
        ['id', 'uuid'],
        ['school_id', 'uuid'],
        ['academic_year_id', 'uuid'],
        ['route_key', 'text'],
        ['name', 'text'],
        ['area', 'text'],
        ['amount_paise', 'bigint'],
      ],
      rows.map((r) => ({ id: uuidv7(now), ...base, ...r })),
    )
    routeFeesAdded = rows.length
  }

  let oneTimeHeadsAdded = 0
  if (await none('one_time_heads')) {
    const { rows } = await tx.execute<Record<string, unknown>>(
      sql`SELECT position, name, amount_paise::text AS amount_paise, refundable, note FROM one_time_heads
           WHERE academic_year_id = ${from.id}`,
    )
    await insertRows(
      scope,
      'one_time_heads',
      [
        ['id', 'uuid'],
        ['school_id', 'uuid'],
        ['academic_year_id', 'uuid'],
        ['position', 'smallint'],
        ['name', 'text'],
        ['amount_paise', 'bigint'],
        ['refundable', 'boolean'],
        ['note', 'text'],
      ],
      rows.map((r) => ({ id: uuidv7(now), ...base, ...r })),
    )
    oneTimeHeadsAdded = rows.length
  }

  let concessionRulesAdded = 0
  if (await none('concession_rules')) {
    // Each rule as it stands now (its latest version, on or off), as the new year's version 1.
    const { rows } = await tx.execute<Record<string, unknown>>(sql`
      SELECT DISTINCT ON (rule_key) rule_key, name, kind, percent_bp, amount_paise::text AS amount_paise,
             cap_paise::text AS cap_paise, applies_to, automatic, eligibility, approver_role, active
        FROM concession_rules WHERE academic_year_id = ${from.id}
       ORDER BY rule_key, version DESC`)
    await insertRows(
      scope,
      'concession_rules',
      [
        ['id', 'uuid'],
        ['school_id', 'uuid'],
        ['academic_year_id', 'uuid'],
        ['rule_key', 'text'],
        ['version', 'integer'],
        ['name', 'text'],
        ['kind', 'text'],
        ['percent_bp', 'integer'],
        ['amount_paise', 'bigint'],
        ['cap_paise', 'bigint'],
        ['applies_to', 'text'],
        ['automatic', 'text'],
        ['eligibility', 'text'],
        ['approver_role', 'text'],
        ['active', 'boolean'],
        ['created_by', 'uuid'],
        ['created_by_name', 'text'],
      ],
      rows.map((r) => ({
        id: uuidv7(now),
        ...base,
        ...r,
        version: 1,
        created_by: actor.userId,
        created_by_name: actor.name,
      })),
    )
    concessionRulesAdded = rows.length
  }

  let lateFeeRuleAdded = false
  if (await none('late_fee_rules')) {
    const { rows } = await tx.execute<Record<string, unknown>>(sql`
      SELECT kind, amount_paise::text AS amount_paise, percent_bp, per, grace_days, cap_paise::text AS cap_paise, active
        FROM late_fee_rules WHERE academic_year_id = ${from.id} ORDER BY version DESC LIMIT 1`)
    await insertRows(
      scope,
      'late_fee_rules',
      [
        ['id', 'uuid'],
        ['school_id', 'uuid'],
        ['academic_year_id', 'uuid'],
        ['version', 'integer'],
        ['kind', 'text'],
        ['amount_paise', 'bigint'],
        ['percent_bp', 'integer'],
        ['per', 'text'],
        ['grace_days', 'integer'],
        ['cap_paise', 'bigint'],
        ['active', 'boolean'],
        ['effective_from', 'date'],
        ['created_by', 'uuid'],
        ['created_by_name', 'text'],
      ],
      rows.map((r) => ({
        id: uuidv7(now),
        ...base,
        ...r,
        version: 1,
        // Nothing of the new year is late before it starts.
        effective_from: to.starts_on,
        created_by: actor.userId,
        created_by_name: actor.name,
      })),
    )
    lateFeeRuleAdded = rows.length > 0
  }
  return { routeFeesAdded, oneTimeHeadsAdded, concessionRulesAdded, lateFeeRuleAdded }
}

/**
 * Copies this year's fee structure into the new year for every class there that has none: the same heads and
 * amounts, each instalment due a year later, recorded as "copied from <this year>" like the Structure tab's own copy.
 * A class the office has already set up in the new year is left alone. Returns the classes copied.
 */
export async function copyFeeStructures(scope: SchoolScope, actor: FeeActor): Promise<string[]> {
  await lockRollover(scope)
  const from = await realCurrentYear(scope)
  const to = from ? await yearAfter(scope, from) : null
  if (!from || !to) throw new AppError('conflict', 'Make the next year ready first.')
  if (to.archived) throw new AppError('conflict', `${to.label} is already archived.`)
  const { rows: classes } = await scope.tx.execute<{ id: string; name: string }>(sql`
    SELECT c.id, c.name FROM classes c
     WHERE EXISTS (SELECT 1 FROM sections s WHERE s.class_id = c.id AND s.academic_year_id = ${to.id})
     ORDER BY c.sort_order, c.name`)
  const current = await latestStructures(scope, from.id)
  const next = await latestStructures(scope, to.id)
  const copied: string[] = []
  for (const c of classes) {
    const source = current.get(c.id)
    if (!source || next.has(c.id)) continue
    await writeStructureVersion(scope, {
      yearId: to.id,
      classId: c.id,
      baseVersion: null,
      heads: source.heads.map(({ name, category, amountPaise, frequency }) => ({
        name,
        category,
        amountPaise,
        frequency,
      })),
      instalments: source.instalments.map(({ seq, name, dueDate }) => ({ seq, name, dueDate: plusOneYear(dueDate) })),
      source: 'copy_previous_year',
      copiedFrom: from.label,
      actor,
    })
    copied.push(c.name)
  }
  return copied
}
