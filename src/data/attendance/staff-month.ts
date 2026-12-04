// A staff member's month at a glance (the non-teaching staff's Today): days recorded, and how many were present, late,
// on leave or absent. Holidays are not working days, so they are left out. A half day counts as half a day present.
import type { AttendanceStatus } from '@/mock/types'

export interface StaffMonthSummary {
  /** Working days with a record this month. */
  days: number
  present: number
  late: number
  leave: number
  absent: number
}

/** `month` is "YYYY-MM"; records from other months are ignored. */
export function staffMonthSummary(records: readonly { date: string; status: AttendanceStatus }[], month: string): StaffMonthSummary {
  const summary: StaffMonthSummary = { days: 0, present: 0, late: 0, leave: 0, absent: 0 }
  for (const r of records) {
    if (!r.date.startsWith(`${month}-`) || r.status === 'holiday') continue
    summary.days += 1
    if (r.status === 'present') summary.present += 1
    else if (r.status === 'halfday') summary.present += 0.5
    else if (r.status === 'late') summary.late += 1
    else if (r.status === 'leave') summary.leave += 1
    else if (r.status === 'absent') summary.absent += 1
  }
  return summary
}
