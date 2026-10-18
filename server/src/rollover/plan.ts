// The rollover's plan, read from the school's records as they are (Prompt 34; PRD CORE-6). The dry run and the commit
// both call loadPlan: the dry run shows what it returns and writes nothing; the commit calls it again under its locks
// and applies exactly that, refusing when its hash is no longer the one the person reviewed.
import { createHash } from 'node:crypto'
import { sql } from 'drizzle-orm'
import { carryForwardHalfDays } from '@shared/hr'
import {
  buildPlan,
  planFingerprint,
  type PlanDecisionInput,
  type PlanLeaveCarry,
  type PlanSection,
  turnoverDay,
  type RolloverPlan,
} from '@shared/rollover'
import type { SchoolScope } from '../db/school-scope'
import { latestStructures } from '../fees/setup'
import { balancesFor } from '../hr/balances'
import { currentHrStaff, leaveTypesOf } from '../hr/common'
import type { Clock } from '../lib/clock'
import { isPracticeSchool, type YearRow } from './common'

/** The day before an ISO date. */
function dayBefore(date: string): string {
  const d = new Date(`${date}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() - 1)
  return d.toISOString().slice(0, 10)
}
import { schoolClasses } from './prepare'

export interface LoadedPlan {
  plan: RolloverPlan
  leave: PlanLeaveCarry[]
  planHash: string
  /** The new year's sections, for labels and for choosing another one for a student. */
  toSections: (PlanSection & { label: string; className: string })[]
  /** The new year's fee structure per class (its id and what a year costs), where there is one. */
  structures: Map<string, { id: string; annualPaise: number }>
  /** Bus riders whose route goes on in the new year (and who have none there yet). */
  riders: number
  /** The class names by id. */
  className: Map<string, string>
  dates: RolloverDates
}

/** The days the commit writes (part of the plan: a commit on another day is another plan). */
export interface RolloverDates {
  /** Old places end and new ones begin on it (an enrolment's end is exclusive). */
  turnOn: string
  /** The last day of the old places: the day before. Leavers' and graduates' events carry it. */
  lastDay: string
  /** The day the new accounts' charges and opening balances count from: the turnover, or today when later. */
  feeDay: string
}

export async function loadPlan(
  scope: SchoolScope,
  clock: Clock,
  from: YearRow,
  to: YearRow,
  runId: string,
): Promise<LoadedPlan> {
  const { tx } = scope
  const today = clock.todayIST()
  const turnOn = turnoverDay({ startsOn: to.starts_on }, today, await isPracticeSchool(scope))
  const dates: RolloverDates = { turnOn, lastDay: dayBefore(turnOn), feeDay: today > turnOn ? today : turnOn }
  const classes = await schoolClasses(scope)
  const className = new Map(classes.map((c) => [c.id, c.name]))
  const { rows: sections } = await tx.execute<{ id: string; class_id: string; name: string; year_id: string }>(sql`
    SELECT id, class_id, name, academic_year_id AS year_id FROM sections
     WHERE academic_year_id IN (${from.id}, ${to.id})`)
  const pick = (yearId: string): PlanSection[] =>
    sections.filter((s) => s.year_id === yearId).map((s) => ({ id: s.id, classId: s.class_id, name: s.name }))
  const fromSections = pick(from.id)
  const toSections = pick(to.id)

  const { rows: students } = await tx.execute<{
    student_id: string
    admission_no: string
    first_name: string
    last_name: string | null
    enrolment_id: string
    section_id: string
  }>(sql`
    SELECT e.student_id, s.admission_no, s.first_name, s.last_name, e.id AS enrolment_id, e.section_id
      FROM enrolments e JOIN students s ON s.school_id = e.school_id AND s.id = e.student_id
     WHERE e.academic_year_id = ${from.id} AND e.status = 'active' AND s.status = 'active'`)
  const { rows: placedRows } = await tx.execute<{ student_id: string; section_id: string; roll_no: number | null }>(sql`
    SELECT student_id, section_id, roll_no FROM enrolments
     WHERE academic_year_id = ${to.id} AND status = 'active'`)
  const takenRolls = new Map<string, number>()
  for (const p of placedRows) {
    takenRolls.set(p.section_id, Math.max(takenRolls.get(p.section_id) ?? 0, p.roll_no ?? 0))
  }
  const { rows: decisions } = await tx.execute<{
    student_id: string
    action: PlanDecisionInput['action']
    to_section_id: string | null
  }>(sql`SELECT student_id, action, to_section_id FROM rollover_decisions WHERE run_id = ${runId}`)
  // A balance is the sum of the account's ledger (there is no balance column anywhere): every account of the year.
  const { rows: balances } = await tx.execute<{
    student_id: string
    account_id: string
    class_id: string
    balance: string
  }>(sql`
    SELECT a.student_id, a.id AS account_id, f.class_id,
           coalesce((SELECT sum(l.amount_paise) FROM ledger_entries l
                      WHERE l.school_id = a.school_id AND l.account_id = a.id), 0)::text AS balance
      FROM fee_accounts a
      JOIN fee_structures f ON f.school_id = a.school_id AND f.id = a.structure_id
     WHERE a.academic_year_id = ${from.id}
       -- Never twice: an account the rollover has already carried stays carried.
       AND NOT EXISTS (SELECT 1 FROM rollover_fee_carries c WHERE c.school_id = a.school_id AND c.from_account_id = a.id)`)

  const plan = buildPlan({
    classes,
    fromSections,
    toSections,
    students: students.map((s) => ({
      studentId: s.student_id,
      admissionNo: s.admission_no,
      firstName: s.first_name,
      lastName: s.last_name,
      enrolmentId: s.enrolment_id,
      sectionId: s.section_id,
    })),
    placed: new Map(placedRows.map((p) => [p.student_id, p.section_id])),
    takenRolls,
    decisions: decisions.map((d) => ({ studentId: d.student_id, action: d.action, toSectionId: d.to_section_id })),
    balances: balances.map((b) => ({
      studentId: b.student_id,
      accountId: b.account_id,
      classId: b.class_id,
      balancePaise: Number(b.balance),
    })),
  })

  const leave = await leaveCarries(scope, from, to)
  const structures = new Map<string, { id: string; annualPaise: number }>()
  for (const [classId, s] of await latestStructures(scope, to.id)) {
    structures.set(classId, { id: s.id, annualPaise: s.heads.reduce((sum, h) => sum + h.amountPaise, 0) })
  }
  const continuing = plan.students
    .filter((s) => s.action === 'promote' || s.action === 'detain' || s.action === 'placed')
    .map((s) => s.studentId)
  const { rows: riders } = continuing.length
    ? await tx.execute<{ n: number }>(sql`
        SELECT count(*)::int AS n
          FROM student_routes sr
          JOIN route_fees o ON o.school_id = sr.school_id AND o.id = sr.route_fee_id
          JOIN route_fees n ON n.school_id = o.school_id AND n.academic_year_id = ${to.id} AND n.route_key = o.route_key
         WHERE sr.academic_year_id = ${from.id} AND sr.student_id = ANY(${sql.param(continuing)}::uuid[])
           AND NOT EXISTS (SELECT 1 FROM student_routes x WHERE x.school_id = sr.school_id
                              AND x.academic_year_id = ${to.id} AND x.student_id = sr.student_id)`)
    : { rows: [{ n: 0 }] }

  // Everything else the commit's writes depend on: the dates, the fee structure version each class's accounts are
  // opened from (so every amount charged), the sibling rule and the route fees behind them, the riders carried, and
  // the places still open for people who have already left (closed with the year).
  const { rows: setup } = await tx.execute<{ sibling: string | null; routes: string | null; stray: number }>(sql`
    SELECT (SELECT id::text FROM concession_rules WHERE academic_year_id = ${to.id} AND rule_key = 'sibling'
             ORDER BY version DESC LIMIT 1) AS sibling,
           (SELECT md5(string_agg(id::text || ':' || amount_paise, ',' ORDER BY id)) FROM route_fees
             WHERE academic_year_id = ${to.id}) AS routes,
           (SELECT count(*)::int FROM enrolments e JOIN students s ON s.school_id = e.school_id AND s.id = e.student_id
             WHERE e.academic_year_id = ${from.id} AND e.status = 'active' AND s.status <> 'active') AS stray`)
  const extras = [
    `turn=${dates.turnOn}`,
    `fees=${dates.feeDay}`,
    `riders=${riders[0]?.n ?? 0}`,
    `sibling=${setup[0]?.sibling ?? ''}`,
    `routes=${setup[0]?.routes ?? ''}`,
    `stray=${setup[0]?.stray ?? 0}`,
    ...plan.feeClasses.map((c) => `structure:${c.classId}=${structures.get(c.classId)?.id ?? ''}`),
  ]
  const fingerprint = planFingerprint({ from: from.label, to: to.label }, plan, leave, extras)
  return {
    className,
    dates,
    plan,
    leave,
    planHash: createHash('sha256').update(fingerprint).digest('hex'),
    toSections: toSections.map((s) => ({
      ...s,
      className: className.get(s.classId) ?? '?',
      label: `${className.get(s.classId) ?? '?'}-${s.name}`,
    })),
    structures,
    riders: riders[0]?.n ?? 0,
  }
}

/**
 * What each person carries into the new year: their closing balance of every leave type that carries forward, up to
 * the type's cap (shared/hr.ts carryForwardHalfDays). People who have left carry nothing; a type the new year already
 * holds a carry-forward entry for is skipped (posted once: the ledger's unique index).
 */
async function leaveCarries(scope: SchoolScope, from: YearRow, to: YearRow): Promise<PlanLeaveCarry[]> {
  const types = (await leaveTypesOf(scope)).filter((t) => t.quotaHalfDays !== null && t.carryForwardMaxHalfDays > 0)
  if (!types.length) return []
  const staff = await currentHrStaff(scope)
  const balances = await balancesFor(
    scope,
    { id: from.id, label: from.label, startsOn: from.starts_on, endsOn: from.ends_on },
    types,
    staff,
  )
  const typeOf = new Map(types.map((t) => [t.code, t]))
  const { rows: posted } = await scope.tx.execute<{ staff_id: string; code: string }>(sql`
    SELECT e.staff_id, t.code FROM leave_balance_entries e
      JOIN leave_types t ON t.school_id = e.school_id AND t.id = e.leave_type_id
     WHERE e.academic_year_id = ${to.id} AND e.kind = 'carry_forward'`)
  const already = new Set(posted.map((r) => `${r.staff_id}|${r.code}`))
  const out: PlanLeaveCarry[] = []
  for (const b of balances) {
    const type = typeOf.get(b.typeCode)!
    const carryHalfDays = carryForwardHalfDays(b.availableHalfDays, type)
    if (carryHalfDays > 0 && !already.has(`${b.staffId}|${b.typeCode}`)) {
      out.push({
        staffId: b.staffId,
        leaveTypeId: type.id ?? '',
        typeCode: b.typeCode,
        closingHalfDays: b.availableHalfDays,
        carryHalfDays,
      })
    }
  }
  return out.sort((a, b) => a.staffId.localeCompare(b.staffId) || a.typeCode.localeCompare(b.typeCode))
}
