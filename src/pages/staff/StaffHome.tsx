import { useSession } from '@/store'
import PlaceholderPage from '@/pages/PlaceholderPage'
import TeacherToday from './TeacherToday'
import PrincipalToday from './principal/PrincipalToday'

/** /staff is shared: teachers get their Today page and the principal gets Principal Today. Non-teaching staff keep a placeholder for now. */
export default function StaffHome() {
  const role = useSession((s) => s.currentRole)
  if (role === 'teacher') return <TeacherToday />
  if (role === 'principal') return <PrincipalToday />
  return <PlaceholderPage />
}
