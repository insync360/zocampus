// Loads a seed school's staff leave and claims (Prompt 28), inside loadSchool's withSchool transaction. Ids derive
// from the seed's keys and every insert is "where missing", so a re-seed keeps what the school has done since (a
// decision, a cancellation, a payout); --reset and the demo reset load them again.
//
// Balances are loaded as the ledger the API would have written, never as a number:
//   - each person's grant for the year, for each type with a quota (shared/hr.ts entitlementHalfDays);
//   - each approved request's debit, with its days counted on the seed's own calendar (holidays and Sundays out);
//   - one adjustment per person and type, "Leave taken before School OS", sized so the balance comes out at the days
//     the seed says are left today (the mock's leave balances).
// So the demo school's tiles read what the mock's do, and every later request moves them through the same ledger.
import { entitlementHalfDays, leaveDays, type ApiLeaveType, type LeaveCalendar } from '@shared/hr'
import { DEFAULT_TIMETABLE_SETTINGS } from '@shared/timetable'
import type { z } from 'zod'
import { leaveBalanceEntries, leaveTypes, staffClaims, staffLeaveDays, staffLeaveRequests } from '../hr-schema'
import type { SchoolScope } from '../school-scope'
import { safeFileName } from '../../storage/files'
import type { seedDataSchema } from './data'

type Seed = z.output<typeof seedDataSchema>

const at = (date: string, time: string) => new Date(`${date}T${time}:00+05:30`)
const RECEIPT_TYPE: Record<string, string> = {
  pdf: 'application/pdf',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
}

export async function loadHr(
  { tx, schoolId }: SchoolScope,
  data: Pick<Seed, 'leaveTypes' | 'staffLeaveBalances' | 'staffLeaveRequests' | 'staffClaims' | 'staff' | 'holidays'>,
  ctx: {
    id: (kind: string, key: string) => string
    currentYear: { id: string; startsOn: string; endsOn: string }
  },
): Promise<void> {
  const { id } = ctx
  const year = ctx.currentYear
  const staffByKey = new Map(data.staff.map((s) => [s.key, s]))
  const staffName = (key: string | undefined, fallback: string) => (key && staffByKey.get(key)?.name) || fallback
  // The ids the school's types really have (the API may have written the defaults before this seed ran).
  const typeIds = new Map<string, string>()
  const typeId = (code: string) => {
    const found = typeIds.get(code)
    if (!found) throw new Error(`Seed leave data names leave type ${code}, which the school doesn't have`)
    return found
  }

  if (data.leaveTypes.length) {
    await tx
      .insert(leaveTypes)
      .values(
        data.leaveTypes.map((t) => ({
          id: id('leave-type', t.code),
          schoolId,
          code: t.code,
          name: t.name,
          paid: t.paid,
          quotaHalfDays: t.quotaHalfDays ?? null,
          carryForwardMaxHalfDays: t.carryForwardMaxHalfDays,
          sortOrder: t.sortOrder,
        })),
      )
      .onConflictDoNothing()
  }
  for (const row of await tx.select({ id: leaveTypes.id, code: leaveTypes.code }).from(leaveTypes)) {
    typeIds.set(row.code, row.id)
  }
  const types = new Map<string, Pick<ApiLeaveType, 'quotaHalfDays' | 'paid'>>(
    data.leaveTypes.map((t) => [t.code, { quotaHalfDays: t.quotaHalfDays ?? null, paid: t.paid }]),
  )
  const calendar: LeaveCalendar = {
    workingDays: DEFAULT_TIMETABLE_SETTINGS.workingDays,
    holidays: data.holidays.map((h) => ({ date: h.date, endDate: h.endDate ?? null })),
  }

  // Requests, with the days and the debit of each approved one.
  const used = new Map<string, number>()
  for (const r of data.staffLeaveRequests) {
    const type = types.get(r.typeCode)
    if (!type)
      throw new Error(`Seed leave request ${r.key} names leave type ${r.typeCode}, which the seed doesn't have`)
    const days = leaveDays({ from: r.firstDay, to: r.lastDay, halfDay: r.halfDay }, calendar)
    const halfDays = days.reduce((n, d) => n + d.halfDays, 0)
    if (r.status === 'approved' && halfDays === 0) {
      throw new Error(`Seed leave request ${r.key} is approved but has no working day (${r.firstDay} to ${r.lastDay})`)
    }
    const requestId = id('staff-leave', r.key)
    const decided = r.status !== 'pending'
    const inserted = await tx
      .insert(staffLeaveRequests)
      .values({
        id: requestId,
        schoolId,
        staffId: id('staff', r.staffKey),
        leaveTypeId: typeId(r.typeCode),
        academicYearId: year.id,
        fromDate: r.firstDay,
        toDate: r.halfDay ? r.firstDay : r.lastDay,
        halfDay: r.halfDay === true,
        halfDays,
        paid: type.paid,
        reason: r.reason,
        status: r.status,
        appliedBy: null,
        appliedAt: at(r.appliedOn, '08:00'),
        decidedBy: null,
        decidedByStaffId: decided && r.decidedByKey ? id('staff', r.decidedByKey) : null,
        decidedByName: decided ? staffName(r.decidedByKey, 'Principal') : null,
        decidedAt: decided ? at(r.appliedOn, '17:00') : null,
        decisionNote: null,
      })
      .onConflictDoNothing()
      .returning({ id: staffLeaveRequests.id })
    if (r.status !== 'approved') continue
    // What the seed's approved leave takes, whether or not this run adds it: the opening adjustment below is sized
    // from the seed alone, so a second run computes the same entries (and adds none).
    if (type.quotaHalfDays !== null) {
      used.set(`${r.staffKey}|${r.typeCode}`, (used.get(`${r.staffKey}|${r.typeCode}`) ?? 0) + halfDays)
    }
    // Only a request this run added gets its days and debit: one already there is the school's own by now.
    if (!inserted.length) continue
    // No "where missing" here: the request is new, so a day that is already taken is two seeded leaves on one day,
    // and the load fails rather than debit a day it didn't write.
    await tx.insert(staffLeaveDays).values(
      days.map((d) => ({
        schoolId,
        staffId: id('staff', r.staffKey),
        leaveDate: d.date,
        leaveRequestId: requestId,
        halfDays: d.halfDays,
        paid: type.paid,
      })),
    )
    if (type.quotaHalfDays !== null && halfDays > 0) {
      await tx
        .insert(leaveBalanceEntries)
        .values({
          id: id('leave-entry', `leave:${r.key}`),
          schoolId,
          staffId: id('staff', r.staffKey),
          leaveTypeId: typeId(r.typeCode),
          academicYearId: year.id,
          kind: 'leave',
          halfDays: -halfDays,
          leaveRequestId: requestId,
          createdBy: null,
          createdByName: staffName(r.decidedByKey, 'Principal'),
          createdAt: at(r.appliedOn, '17:00'),
        })
        .onConflictDoNothing()
    }
  }

  // Each person's grant, and the adjustment that brings the balance to what the seed says is left.
  const entries: (typeof leaveBalanceEntries.$inferInsert)[] = []
  for (const b of data.staffLeaveBalances) {
    const type = types.get(b.typeCode)
    const person = staffByKey.get(b.staffKey)
    if (!type || type.quotaHalfDays === null || !person) continue
    const grant = entitlementHalfDays(type, year, person.joiningDate)
    const base = {
      schoolId,
      staffId: id('staff', b.staffKey),
      leaveTypeId: typeId(b.typeCode),
      academicYearId: year.id,
      createdBy: null,
    }
    if (grant > 0) {
      entries.push({
        ...base,
        id: id('leave-entry', `grant:${b.staffKey}:${b.typeCode}`),
        kind: 'grant',
        halfDays: grant,
        createdByName: 'School OS',
        createdAt: at(year.startsOn, '00:00'),
      })
    }
    const opening = b.leftHalfDays - (grant - (used.get(`${b.staffKey}|${b.typeCode}`) ?? 0))
    if (opening !== 0) {
      entries.push({
        ...base,
        id: id('leave-entry', `opening:${b.staffKey}:${b.typeCode}`),
        kind: 'adjustment',
        halfDays: opening,
        reason: 'Leave taken before School OS',
        createdByName: 'School OS',
        createdAt: at(year.startsOn, '00:00'),
      })
    }
  }
  for (let i = 0; i < entries.length; i += 500) {
    await tx
      .insert(leaveBalanceEntries)
      .values(entries.slice(i, i + 500))
      .onConflictDoNothing()
  }

  if (data.staffClaims.length) {
    await tx
      .insert(staffClaims)
      .values(
        data.staffClaims.map((c) => {
          const decided = c.status !== 'submitted'
          const staffId = id('staff', c.staffKey)
          const extension = c.receiptName?.split('.').pop()?.toLowerCase() ?? ''
          const paid = c.status === 'paid'
          const payout = paid ? (c.payout ?? 'payroll') : (c.payout ?? null)
          const paidOn = paid ? (c.paidOn ?? c.submittedOn) : null
          return {
            id: id('staff-claim', String(c.number)),
            schoolId,
            claimNo: c.number,
            staffId,
            claimType: c.type,
            amountPaise: Math.round(c.amount * 100),
            expenseDate: c.expenseDate,
            description: c.description,
            // Under the school's claims prefix, like an upload's (the seed's upload id is the claim's own seed id).
            receiptKey: c.receiptName
              ? `schools/${schoolId}/claims/${staffId}/${id('staff-claim-receipt', String(c.number))}/${safeFileName(c.receiptName)}`
              : null,
            receiptName: c.receiptName ? safeFileName(c.receiptName) : null,
            receiptType: c.receiptName ? (RECEIPT_TYPE[extension] ?? 'application/pdf') : null,
            // The placeholder file the local seed writes for it is small; the size is nominal.
            receiptSize: c.receiptName ? 1024 : null,
            status: c.status,
            submittedBy: null,
            submittedAt: at(c.submittedOn, '09:00'),
            decidedBy: null,
            decidedByStaffId: decided && c.decidedByKey ? id('staff', c.decidedByKey) : null,
            decidedByName: decided ? staffName(c.decidedByKey, 'Principal') : null,
            decidedAt: decided ? at(c.submittedOn, '17:00') : null,
            decisionNote: c.note ?? null,
            payout,
            payrollMonth: payout === 'payroll' ? (c.payrollMonth ?? (paidOn ?? c.submittedOn).slice(0, 7)) : null,
            payoutSetBy: null,
            payoutSetByName: payout ? staffName(c.paidByKey, 'Accounts') : null,
            payoutSetAt: payout ? at(c.submittedOn, '17:30') : null,
            paidOn,
            paidReference: null,
            paidBy: null,
            paidByName: paid ? staffName(c.paidByKey, 'Accounts') : null,
            paidAt: paid && paidOn ? at(paidOn, '16:00') : null,
          }
        }),
      )
      .onConflictDoNothing()
  }
}
