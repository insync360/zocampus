import { useSession } from '@/store'
import PlaceholderPage from '@/pages/PlaceholderPage'
import TeacherToday from './TeacherToday'

/** /staff is shared: teachers get their Today page; the principal and non-teaching staff keep placeholders for now. */
export default function StaffHome() {
  const role = useSession((s) => s.currentRole)
  return role === 'teacher' ? <TeacherToday /> : <PlaceholderPage />
}
