import { useSession } from '@/store'
import PlaceholderPage from '@/pages/PlaceholderPage'
import { LoadGate } from '@/data/LoadGate'
import { useTodayRegistersLoader } from '@/data/attendance/loaders'
import TeacherToday from './TeacherToday'
import PrincipalToday from './principal/PrincipalToday'

/** /staff is shared: teachers get their Today page and the principal gets Principal Today. Non-teaching staff keep a placeholder for now. */
export default function StaffHome() {
  const role = useSession((s) => s.currentRole)
  if (role === 'teacher') return <TeacherTodayLoaded />
  if (role === 'principal') return <PrincipalToday />
  return <PlaceholderPage />
}

/** Prompt 13: today's attendance registers (the period pills and the unmarked-period reminders) load first. */
function TeacherTodayLoaded() {
  const loader = useTodayRegistersLoader()
  return (
    <LoadGate loader={loader}>
      <TeacherToday />
    </LoadGate>
  )
}
