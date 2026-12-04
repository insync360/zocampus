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
import { useMyHrLoader } from '@/data/hr/loaders'
import { useMyPayslipsLoader } from '@/data/payroll/loaders'
import NonTeachingToday from './NonTeachingToday'
import TeacherToday from './TeacherToday'
import PrincipalToday from './principal/PrincipalToday'

/** /staff is shared: teachers get their Today page, the principal gets Principal Today and non-teaching staff get theirs. */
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
  if (role === 'staff') return <NonTeachingTodayLoaded />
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

/**
 * Non-teaching staff: today's check-in and this year's days, and their own leave, load first. Payslips load alongside
 * without holding the page: the payslip card shows once they are in, and stays away if they can't be loaded.
 */
function NonTeachingTodayLoaded() {
  const staffId = useSession((s) => s.currentUser?.id ?? '')
  const loader = combineLoaders(useMyStaffDaysLoader(staffId || undefined), useMyHrLoader())
  const payslips = useMyPayslipsLoader()
  return (
    <LoadGate loader={loader}>
      <NonTeachingToday payslipsReady={payslips.status === 'success'} />
    </LoadGate>
  )
}
