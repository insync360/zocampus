// Whether a person's figure may be printed (Prompt 27). In an API session a student's attendance % and fee status,
// and a staff member's attendance %, are the server's; when there is none (no register day yet, no fee account, or
// the school's permission table hides it from this role) the screen prints "—", never 0% or "Due".
//
// In the mock (the dev switcher) the fields are absent and every figure is known.

/** The dash a screen prints for a figure it doesn't have. */
export const NO_FIGURE = '—'

/** There is an attendance percentage to print for this student or staff member. */
export const attendanceKnown = (p: { attendanceDays?: number }): boolean => p.attendanceDays === undefined || p.attendanceDays > 0

/** "94%", or "—" when there is no figure. */
export const attendanceText = (p: { attendancePct: number; attendanceDays?: number }): string =>
  attendanceKnown(p) ? `${p.attendancePct}%` : NO_FIGURE

/** There is a fee status to print for this student. */
export const feeStatusKnown = (s: { feeKnown?: boolean }): boolean => s.feeKnown !== false

/** There is a leave balance to print for this staff member (staff leave arrives with Prompt 28). */
export const leaveKnown = (s: { leaveKnown?: boolean }): boolean => s.leaveKnown !== false
