// Working a payroll month out (Prompt 29; PRD HR-4): who is paid, each person's structure in that month, their loss of
// pay from approved leave without pay and staff attendance on the school's calendar, the claims set for the month,
// the adjustments and loan instalments waiting, and what earlier locked months now need settling. Everything here
// READS; the pure rules are shared/payroll.ts. calculateRun writes the result, lockRun works it out again and refuses
// to lock anything that no longer matches (src/payroll/runs.ts).
//
// Repositories take a SchoolScope (withSchool); the routes decide who may call them.
import { createHash } from 'node:crypto'
import { sql } from 'drizzle-orm'
import { formatINR } from '@shared/format'
import { workingDaysInMonth, type LeaveCalendar } from '@shared/hr'
import type { StaffDayStatus } from '@shared/attendance-office'
import { DEFAULT_TIMETABLE_SETTINGS } from '@shared/timetable'
import {
  addMonths,
  computePayslip,
  daysInMonth,
  fullEarnings,
  lopTrueUpPaise,
  monthEnd,
  monthLabel,
  monthLop,
  monthOf,
  monthStart,
  TRUEUP_LOOKBACK_MONTHS,
  type ApiNotOnPayroll,
  type ComputedPayslip,
  type MonthLop,
  type PayrollException,
  type PayslipInput,
} from '@shared/payroll'
import type { SchoolScope } from '../db/school-scope'
import { claimsForPayroll } from '../hr/claims'
import {
  holidaysBetween,
  HR_STAFF_COLUMNS,
  toHrStaff,
  workingDaysOf,
  yearContaining,
  type HrStaffRow,
} from '../hr/common'
import { bankSnapshots } from './bank'
import { componentsOf, structureFor, structureRows, templatesOf } from './structures'

export interface BankSnapshot {
  bankName: string
  ifsc: string
  holderName: string
  last4: string
  sealed: string
  /** A keyed hash of the number: the same account saved again keeps it. */
  fingerprint: string
}

export interface ComputedRow {
  staff: HrStaffRow
  templateName: string | null
  lop: MonthLop
  slip: ComputedPayslip
  /** The structure's fixed monthly earnings before pro-rating: what a later run settles this month from. */
  fullEarnings: number[]
  exceptions: PayrollException[]
  bank: BankSnapshot | null
}

export interface ComputedRun {
  month: string
  monthDays: number
  workingDays: number
  /** The school's working weekdays this month was counted on. */
  workingWeekdays: number[]
  asOf: string
  rows: ComputedRow[]
  notOnPayroll: ApiNotOnPayroll[]
  headcount: number
  grossPaise: number
  deductionsPaise: number
  netPaise: number
  /** sha256 of everything a payslip pays, takes or is paid to: what locking compares. */
  digest: string
}

const money = (paise: number) => formatINR(paise / 100)
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`

/** The school's working weekdays and holidays for a month (the academic year's settings; Monday to Saturday before). */
async function calendarOfMonth(scope: SchoolScope, month: string): Promise<LeaveCalendar> {
  const year = await yearContaining(scope, monthStart(month))
  return {
    workingDays: year ? await workingDaysOf(scope, year.id) : [...DEFAULT_TIMETABLE_SETTINGS.workingDays],
    holidays: await holidaysBetween(scope, monthStart(month), monthEnd(month)),
  }
}

const byStaffAndMonth = <T extends { staff_id: string; date: string }>(rows: readonly T[]) => {
  const map = new Map<string, T[]>()
  for (const r of rows) {
    const key = `${r.staff_id}|${monthOf(r.date)}`
    const list = map.get(key)
    if (list) list.push(r)
    else map.set(key, [r])
  }
  return (staffId: string, month: string) => map.get(`${staffId}|${month}`) ?? []
}

/**
 * The month as it stands on `asOf` (the school's day). Reads only: nothing is written, so it also serves the preview of
 * a month that has not been run.
 */
export async function computeRun(scope: SchoolScope, month: string, asOf: string): Promise<ComputedRun> {
  const { tx } = scope
  const first = monthStart(month)
  const last = monthEnd(month)
  const monthDays = daysInMonth(month)
  const earliest = addMonths(month, -TRUEUP_LOOKBACK_MONTHS)

  // Everyone on the staff at some point in the month; and anyone gone before it who may still be owed something: a
  // payslip in a locked month this run looks back at (its loss of pay may have changed since), or an adjustment
  // waiting. They get a payslip only if there is something to pay (below).
  const { rows: staff } = await tx.execute<HrStaffRow>(sql`
    SELECT ${HR_STAFF_COLUMNS} FROM staff st
     WHERE st.joining_date <= ${last}::date
       AND ((st.last_working_day IS NULL OR st.last_working_day >= ${first}::date)
            OR EXISTS (SELECT 1 FROM payslips p JOIN payroll_runs r ON r.school_id = p.school_id AND r.id = p.run_id
                        WHERE p.school_id = st.school_id AND p.staff_id = st.id AND r.origin = 'run'
                          AND r.status IN ('locked', 'published') AND r.month >= ${earliest} AND r.month < ${month})
            OR EXISTS (SELECT 1 FROM payroll_adjustments a
                        WHERE a.school_id = st.school_id AND a.staff_id = st.id AND a.status = 'pending'))
     ORDER BY st.name, st.id`)
  const onStaffInMonth = (person: HrStaffRow) => person.last_working_day === null || person.last_working_day >= first
  const { templates, versions } = await templatesOf(scope)
  const structures = await structureRows(scope)
  const banks = await bankSnapshots(scope)
  const calendars = new Map<string, LeaveCalendar>()
  for (let m = earliest; m <= month; m = addMonths(m, 1)) calendars.set(m, await calendarOfMonth(scope, m))
  // A locked month is settled on the working week it was calculated on: changing the school's working days later
  // never rewrites what a locked month lost. (Its holidays are today's: one declared afterwards does give the day back.)
  const { rows: lockedWeeks } = await tx.execute<{ month: string; working_weekdays: number[] | null }>(sql`
    SELECT month, working_weekdays FROM payroll_runs
     WHERE status IN ('locked', 'published') AND month >= ${earliest} AND month < ${month}`)
  for (const w of lockedWeeks) {
    if (w.working_weekdays) {
      calendars.set(w.month, { ...calendars.get(w.month)!, workingDays: w.working_weekdays.map(Number) })
    }
  }

  // Approved leave days and recorded attendance, from the earliest month a settlement may look at to this month's end.
  const { rows: leave } = await tx.execute<{ staff_id: string; date: string; half_days: number; paid: boolean }>(sql`
    SELECT staff_id, leave_date::text AS date, half_days, paid FROM staff_leave_days
     WHERE leave_date BETWEEN ${monthStart(earliest)}::date AND ${last}::date`)
  const { rows: marked } = await tx.execute<{ staff_id: string; date: string; status: StaffDayStatus }>(sql`
    SELECT staff_id, attendance_date::text AS date, status FROM staff_attendance
     WHERE attendance_date BETWEEN ${monthStart(earliest)}::date AND ${last}::date`)
  const leaveOf = byStaffAndMonth(leave)
  const markedOf = byStaffAndMonth(marked)
  const lopOf = (person: HrStaffRow, m: string) =>
    monthLop({
      month: m,
      calendar: calendars.get(m)!,
      joiningDate: person.joining_date,
      lastWorkingDay: person.last_working_day,
      leaveDays: leaveOf(person.id, m).map((d) => ({ date: d.date, halfDays: Number(d.half_days), paid: d.paid })),
      attendance: markedOf(person.id, m),
      asOf,
    })

  const { rows: pending } = await tx.execute<{ staff_id: string; n: number }>(sql`
    SELECT staff_id, count(*)::int AS n FROM staff_leave_requests
     WHERE status = 'pending' AND from_date <= ${last}::date AND to_date >= ${first}::date GROUP BY staff_id`)
  const pendingLeave = new Map(pending.map((r) => [r.staff_id, Number(r.n)]))

  const claims = await claimsForPayroll(scope, month)
  const { rows: adjustments } = await tx.execute<{
    id: string
    staff_id: string
    kind: 'earning' | 'deduction'
    label: string
    amount_paise: string | number
  }>(sql`SELECT id, staff_id, kind, label, amount_paise FROM payroll_adjustments
          WHERE status = 'pending' ORDER BY created_at, id`)
  // What each active loan still owes: its principal less its lines in locked runs.
  const { rows: loans } = await tx.execute<{
    id: string
    staff_id: string
    description: string
    principal_paise: string | number
    instalment_paise: string | number
    recovered: string | number
  }>(sql`
    SELECT ln.id, ln.staff_id, ln.description, ln.principal_paise, ln.instalment_paise,
           coalesce((SELECT sum(l.amount_paise) FROM payslip_lines l
                       JOIN payroll_runs r ON r.school_id = l.school_id AND r.id = l.run_id
                      WHERE l.school_id = ln.school_id AND l.loan_id = ln.id
                        AND r.status IN ('locked', 'published')), 0) AS recovered
      FROM staff_loans ln
     WHERE ln.status = 'active' AND ln.start_month <= ${month} ORDER BY ln.created_at, ln.id`)

  // Earlier months this school ran here and locked: each person's payslip (its pro-rated lines' monthly amounts, the
  // loss of pay it settled) and what later locked runs have settled for it since.
  const { rows: earlier } = await tx.execute<{
    staff_id: string
    month: string
    month_days: number
    not_employed_half_days: number
    lop_half_days: number
    full: (string | number)[]
    settled: string | number
  }>(sql`
    SELECT p.staff_id, p.month, p.month_days, p.not_employed_half_days, p.lop_half_days, p.full_earnings AS full,
           coalesce((SELECT sum(t.half_days) FROM payslip_lines t
                       JOIN payslips tp ON tp.school_id = t.school_id AND tp.id = t.payslip_id
                       JOIN payroll_runs tr ON tr.school_id = t.school_id AND tr.id = t.run_id
                      WHERE t.school_id = p.school_id AND tp.staff_id = p.staff_id AND t.for_month = p.month
                        AND tr.status IN ('locked', 'published')), 0) AS settled
      FROM payslips p JOIN payroll_runs r ON r.school_id = p.school_id AND r.id = p.run_id
     WHERE r.origin = 'run' AND r.status IN ('locked', 'published') AND r.month >= ${earliest} AND r.month < ${month}
     ORDER BY p.month`)

  const rows: ComputedRow[] = []
  const notOnPayroll: ComputedRun['notOnPayroll'] = []
  for (const person of staff) {
    const onStaff = onStaffInMonth(person)
    const structure = structureFor(structures, person.id, month).current
    if (!structure) {
      if (onStaff) notOnPayroll.push({ staff: toHrStaff(person), reason: 'no_structure' })
      continue
    }
    const lop = lopOf(person, month)
    let trueUps: PayslipInput['trueUps'][number][] = []
    for (const e of earlier.filter((x) => x.staff_id === person.id)) {
      // Unpaid half days of that month: days lost, and days not on the staff (a joining date or last working day
      // corrected since moves pay too). What the locked payslip left unpaid, plus what later runs have settled.
      const then = lopOf(person, e.month)
      const now = then.lopHalfDays + then.notEmployedHalfDays
      const accounted = Number(e.lop_half_days) + Number(e.not_employed_half_days) + Number(e.settled)
      if (now === accounted) continue
      const full = e.full.map((v) => ({ fullPaise: Number(v) }))
      const amountPaise = lopTrueUpPaise(full, Number(e.month_days), 0, accounted, now)
      // A change in days that changes no rupee (pay already at zero) is still recorded with the next change.
      if (amountPaise !== 0) trueUps.push({ forMonth: e.month, halfDays: now - accounted, amountPaise })
    }
    // Someone who has left repays no instalment from a settlement: what a loan still owes is the office's to recover.
    const personLoans = loans
      .filter((l) => onStaff && l.staff_id === person.id)
      .map((l) => ({
        id: l.id,
        label: l.description,
        instalmentPaise: Number(l.instalment_paise),
        outstandingPaise: Math.max(0, Number(l.principal_paise) - Number(l.recovered)),
      }))
    const input = (ups: typeof trueUps): PayslipInput => ({
      monthDays,
      notEmployedHalfDays: lop.notEmployedHalfDays,
      lopHalfDays: lop.lopHalfDays,
      basicPaise: structure.basicPayPaise,
      components: componentsOf(structure, versions, month),
      tdsMonthlyPaise: structure.tdsMonthlyPaise,
      claims: claims
        .filter((c) => c.staff.id === person.id)
        .map((c) => ({ id: c.id, number: c.number, amountPaise: c.amountPaise })),
      adjustments: adjustments
        .filter((a) => a.staff_id === person.id)
        .map((a) => ({ id: a.id, kind: a.kind, label: a.label, amountPaise: Number(a.amount_paise) })),
      loans: personLoans,
      trueUps: ups,
    })
    let slip = computePayslip(input(trueUps))
    if (!onStaff) {
      // Gone before this month. Everything owed either way is netted, never part of it: a payslip when the net is
      // nothing or more (it records every line, so each is settled once), and otherwise no payslip and the whole
      // shortfall reported, in every run until it is settled: by recording what was recovered outside payroll as an
      // adjustment, after which the lines net to nothing and a payslip records them.
      if (!slip.lines.length) continue
      if (slip.netPaise < 0) {
        notOnPayroll.push({ staff: toHrStaff(person), reason: 'recovery_due', amountPaise: -slip.netPaise })
        continue
      }
    }
    // Someone on the staff: pay to recover for an earlier month is taken only when this month's pay covers it.
    // Otherwise it waits, whole, for a run that can (it is worked out again each time: never taken twice).
    const waiting = onStaff && slip.netPaise < 0 ? trueUps.filter((t) => t.amountPaise < 0) : []
    if (waiting.length) {
      trueUps = trueUps.filter((t) => t.amountPaise >= 0)
      slip = computePayslip(input(trueUps))
    }
    const bank = banks.get(person.id) ?? null
    const exceptions: PayrollException[] = []
    for (const t of waiting) {
      exceptions.push({
        code: 'lop_trueup',
        detail: `${money(-t.amountPaise)} to recover for ${monthLabel(t.forMonth)} waits: this month's pay doesn't cover it.`,
      })
    }
    if (!bank) exceptions.push({ code: 'bank_missing', detail: 'No bank account on file: pay by cheque or cash.' })
    if (lop.openDays.length) {
      exceptions.push({
        code: 'attendance_open',
        detail: `${plural(lop.openDays.length, 'working day has', 'working days have')} no attendance record (paid in full).`,
      })
    }
    if (pendingLeave.has(person.id)) {
      exceptions.push({
        code: 'leave_pending',
        detail: `${plural(pendingLeave.get(person.id)!, 'leave request is', 'leave requests are')} waiting for a decision.`,
      })
    }
    for (const line of slip.lines) {
      if (line.code === 'loan') {
        const loan = personLoans.find((l) => l.id === line.loanId)!
        exceptions.push({
          code: 'loan',
          detail: `${line.label}: ${money(line.amountPaise)} now, ${money(loan.outstandingPaise - line.amountPaise)} left after it.`,
        })
      } else if (line.code === 'adjustment') {
        exceptions.push({
          code: 'adjustment',
          detail: `${line.label}: ${line.kind === 'earning' ? '+' : '−'}${money(line.amountPaise)}.`,
        })
      } else if (line.code === 'lop_trueup') {
        exceptions.push({
          code: 'lop_trueup',
          detail: `${line.label}: ${line.kind === 'earning' ? '+' : '−'}${money(line.amountPaise)} (${monthLabel(line.forMonth!)} is locked).`,
        })
      }
    }
    if (slip.netPaise < 0) {
      exceptions.push({
        code: 'negative_net',
        detail: `Deductions exceed pay by ${money(-slip.netPaise)}. Change the deductions before locking.`,
      })
    }
    rows.push({
      staff: person,
      templateName: templates.find((t) => t.id === structure.templateId)?.name ?? null,
      lop,
      slip,
      fullEarnings: fullEarnings(structure.basicPayPaise, componentsOf(structure, versions, month)).map(
        (e) => e.fullPaise,
      ),
      exceptions,
      bank,
    })
  }

  const total = (pick: (row: ComputedRow) => number) => rows.reduce((sum, row) => sum + pick(row), 0)
  return {
    month,
    monthDays,
    workingDays: workingDaysInMonth(month, calendars.get(month)!),
    workingWeekdays: [...calendars.get(month)!.workingDays],
    asOf,
    rows,
    notOnPayroll,
    headcount: rows.length,
    grossPaise: total((r) => r.slip.grossPaise),
    deductionsPaise: total((r) => r.slip.deductionsPaise),
    netPaise: total((r) => r.slip.netPaise),
    digest: digestOf(month, rows, notOnPayroll),
  }
}

/**
 * What locking compares: every person paid, their days, every line (what, how much, which claim, adjustment, loan or
 * month) and the account it goes to. Not the day it was worked out on or the notes for the reviewer.
 */
export function digestOf(
  month: string,
  rows: readonly ComputedRow[],
  notOnPayroll: readonly ApiNotOnPayroll[],
): string {
  const canonical = rows
    .map((r) => ({
      s: r.staff.id,
      p: r.slip.paidHalfDays,
      l: [r.lop.leaveHalfDays, r.lop.attendanceHalfDays, r.lop.notEmployedHalfDays],
      n: r.slip.netPaise,
      // The number's keyed hash too: an account changed to another ending in the same four digits is a different
      // account, and the same account saved again is not.
      b: r.bank ? [r.bank.bankName, r.bank.ifsc, r.bank.holderName, r.bank.last4, r.bank.fingerprint] : null,
      f: r.fullEarnings,
      x: r.slip.lines.map((line) => [
        line.kind,
        line.code,
        line.label,
        line.amountPaise,
        line.fullPaise ?? null,
        line.claimId ?? null,
        line.adjustmentId ?? null,
        line.loanId ?? null,
        line.forMonth ?? null,
        line.halfDays ?? null,
      ]),
    }))
    .sort((a, b) => a.s.localeCompare(b.s))
  // Who the run does not pay is part of what the approver was shown.
  const left = notOnPayroll.map((n) => [n.staff.id, n.reason, n.amountPaise ?? null]).sort()
  return createHash('sha256')
    .update(JSON.stringify([month, canonical, left]))
    .digest('hex')
}
