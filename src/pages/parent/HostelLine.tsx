import { BedDouble } from 'lucide-react'
import { useT } from '@/i18n'
import { useSession } from '@/store'
import { useDataSource } from '@/data/source'
import { hostelLineStudentId, useChildHostelLine } from '@/data/hostel/rollcall-hooks'
import { usePeopleCache } from '@/store/peopleCache'

/**
 * The child card's hostel line (Hostel, Task 12): "Hostel: Boys Block A, room 104, bed B" for a current boarder, from
 * GET /hostel/children/:studentId (the parent's own child only). Nothing shows for a day scholar, with Hostel off,
 * or while it loads; a failed read shows nothing either (the line is extra, never in the way).
 */
export function HostelLine({ studentId }: { studentId: string }) {
  const t = useT('parentCore')
  const hostelOn = useSession((s) => s.activeModules.hos)
  const fromApi = useDataSource() === 'api'
  // Subscribe to the id bridge so the line asks again once the child's API id arrives.
  usePeopleCache((s) => s.apiId[studentId])
  const line = useChildHostelLine(hostelLineStudentId(studentId), hostelOn && fromApi).data?.hostel
  if (!line) return null
  return (
    <p className="mt-1 flex items-center gap-1.5 text-sm text-ink2">
      <BedDouble className="size-4 shrink-0 text-hos" aria-hidden />
      <span className="min-w-0 truncate">{t('home.hostel', { building: line.buildingName, room: line.roomNumber, bed: line.bedLabel })}</span>
    </p>
  )
}
