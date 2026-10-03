import { getTodayPeriods } from '@/mock'
import { parseISODate } from '@/lib/format'
import { useSession } from '@/store'
import PlaceholderPage from '@/pages/PlaceholderPage'
import { LoadGate } from '@/data/LoadGate'
import { usePrefetchRegisters, useTodayRegistersLoader } from '@/data/attendance/loaders'
import { useMyStaffDaysLoader } from '@/data/attendance/office-loaders'
import { combineLoaders } from '@/data/loader'
import { attendanceToday } from '@/data/attendance/today'
import { useMyTimetableLoader } from '@/data/timetable/loaders'
import TeacherToday from './TeacherToday'
import PrincipalToday from './principal/PrincipalToday'

/** /staff is shared: teachers get their Today page and the principal gets Principal Today. Non-teaching staff keep a placeholder for now. */
export default function StaffHome() {
  const role = useSession((s) => s.currentRole)
  // Teacher Today's periods (and the day's cover) come from the API in a real session.
  const timetable = useMyTimetableLoader()
  if (role === 'teacher')
    return (
      <LoadGate loader={timetable}>
        <TeacherTodayLoaded />
      </LoadGate>
    )
  if (role === 'principal') return <PrincipalToday />
  return <PlaceholderPage />
}

/** Prompt 13: today's attendance registers (the period pills and the unmarked-period reminders) load first. */
function TeacherTodayLoaded() {
  const teacherId = useSession((s) => s.currentUser?.id ?? '')
  // Prompt 14: her own check-in today (and this year's days) from the API.
  const loader = combineLoaders(useTodayRegistersLoader(), useMyStaffDaysLoader(teacherId || undefined))
  // So a register opened after the phone loses the network still opens (and its submission waits on the phone).
  // The same periods Teacher Today lists, for the same day.
  const today = attendanceToday()
  usePrefetchRegisters(today, getTodayPeriods(teacherId, parseISODate(today)), loader.status === 'success')
  return (
    <LoadGate loader={loader}>
      <TeacherToday />
    </LoadGate>
  )
}
