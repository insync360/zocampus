// "Take attendance" on /staff/attendance (teacher feedback, Dec 2026): which of today's registers the button opens.
// The rules moved to shared/staff-today.ts (native app Phase 2) so the app uses the same ones; the web URL stays here.
import type { TodayRegister } from '@shared/staff-today'

export {
  registerState,
  takeAttendanceTarget,
  todayRegisters,
  type RegisterState,
  type TakeAttendanceTarget,
  type TodayRegister,
  type TodayRegistersInput,
} from '@shared/staff-today'

/** The mark screen for today's register (no date: MarkAttendance opens today). */
export const takeRegisterUrl = (r: Pick<TodayRegister, 'sectionId' | 'period'>) =>
  `/staff/attendance/mark/${r.sectionId}${r.period ? `?period=${r.period}` : ''}`
