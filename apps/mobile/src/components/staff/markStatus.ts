// How each mark looks and cycles on the phone, as the web's MarkAttendance phone layout: a tap cycles
// Present → Absent → Late; half day and leave come from a press and hold. The short codes are the web's.
import type { MarkStatus } from '@shared/attendance'
import { MARK_STATUSES } from '@shared/attendance'
import { colors, modules, status } from '../../theme'

export const STATUS_META: Record<MarkStatus, { short: string; color: string; tint: string }> = {
  present: { short: 'P', color: status.good.color, tint: status.good.tint },
  absent: { short: 'A', color: status.bad.color, tint: status.bad.tint },
  late: { short: 'L', color: status.warn.color, tint: status.warn.tint },
  halfday: { short: 'HD', color: status.warn.color, tint: colors.paper },
  leave: { short: 'LV', color: modules.students.color, tint: modules.students.tint },
}

/** What a tap cycles through. */
export const TAP_CYCLE: readonly MarkStatus[] = ['present', 'absent', 'late']

/** The next status for a tap: Present → Absent → Late → Present; from half day or leave, back to Present. */
export function nextOnTap(current: MarkStatus): MarkStatus {
  const i = TAP_CYCLE.indexOf(current)
  return TAP_CYCLE[(i + 1) % TAP_CYCLE.length]!
}

/** Every status, in the web's order (the press-and-hold sheet lists them all). */
export const ALL_STATUSES = MARK_STATUSES

/** The correction reasons, stored in English (the console's audit reads them) and shown translated. */
export const CORRECTION_REASONS = [
  { value: 'Marked wrongly', key: 'mark.reason.wrong' },
  { value: 'Student arrived late', key: 'mark.reason.late' },
  { value: 'Other', key: 'mark.reason.other' },
] as const

export const reasonKey = (value: string) => CORRECTION_REASONS.find((r) => r.value === value)?.key ?? null
