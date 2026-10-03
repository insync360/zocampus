import { parseISODate as parse } from '@/lib/format'
import { attendancePctOf, getApprovedLeave, getDailyAttendance, getHoliday, getMonthRoster, type AttendanceStatus, type Student } from '@/mock'
import { attendanceToday } from '@/data/attendance/today'

export type Code = 'P' | 'A' | 'L' | 'H' | 'HD' | 'LV'

export const CODE: Record<AttendanceStatus, Code> = { present: 'P', absent: 'A', late: 'L', holiday: 'H', halfday: 'HD', leave: 'LV' }

/** Cell tints: the codes that matter stand out, on screen and on paper. */
export const CELL: Record<Code, string> = {
  P: 'text-ink2',
  A: 'bg-bad/[0.1] font-bold text-ink',
  L: 'bg-warn/[0.1] font-semibold text-ink',
  HD: 'bg-warn/[0.06] font-semibold text-ink',
  LV: 'bg-stu/[0.08] font-semibold text-ink',
  H: 'bg-paper2 text-ink3',
}

export const LEGEND: [Code, string][] = [
  ['P', 'Present'],
  ['A', 'Absent'],
  ['L', 'Late'],
  ['HD', 'Half day'],
  ['LV', 'Leave'],
  ['H', 'Holiday'],
]

export const isSunday = (iso: string) => parse(iso).getDay() === 0

export interface RegisterRow {
  student: Student
  codes: (Code | '')[]
  /** Days present, counting a half day as 0.5. */
  present: number
  absent: number
  /** 0–100, or null when the student has no records that month. */
  pct: number | null
}

/**
 * A section's monthly register: students × days from the daily view (each day's latest register, as parents see it),
 * with holidays and Sundays marked. Shared by the console's Monthly register tab and /print/register/:sectionId/:month.
 */
export function buildRegisterGrid(sectionId: string, month: string) {
  // The month's roster (Prompt 14: from the API in a signed-in session, so a student who left mid-month stays).
  const roster = getMonthRoster(sectionId, month)
  const today = attendanceToday()
  const [y, m] = month.split('-').map(Number)
  const days = Array.from({ length: new Date(y, m, 0).getDate() }, (_, i) => `${month}-${String(i + 1).padStart(2, '0')}`)

  const grid: RegisterRow[] = roster.map((s) => {
    const byDate = new Map(getDailyAttendance(s.id, month).map((r) => [r.date, r]))
    const codes = days.map((iso): Code | '' => {
      const r = byDate.get(iso)
      if (r) return (r.status === 'absent' || r.status === 'leave') && getApprovedLeave(s.id, iso) ? 'LV' : CODE[r.status]
      if (iso > today || isSunday(iso)) return ''
      return getHoliday(iso) ? 'H' : ''
    })
    const records = [...byDate.values()]
    return {
      student: s,
      codes,
      present: codes.filter((c) => c === 'P' || c === 'L').length + codes.filter((c) => c === 'HD').length * 0.5,
      absent: codes.filter((c) => c === 'A' || c === 'LV').length,
      pct: records.length ? attendancePctOf(records) : null,
    }
  })

  const daily = days.map((_, i) => grid.reduce((n, g) => n + (g.codes[i] === 'P' || g.codes[i] === 'L' || g.codes[i] === 'HD' ? 1 : 0), 0))
  const schoolDay = days.map((_, i) => grid.some((g) => g.codes[i] && g.codes[i] !== 'H'))
  return { roster, days, grid, daily, schoolDay }
}
