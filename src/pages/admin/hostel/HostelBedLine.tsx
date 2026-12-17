// Task 9: where a student sleeps, on the console's student profile and in the students list's Boarders filter. Both
// read the hostel API only when the school's Hostel module is on and the role may see it (hostel.view).
import { useMemo } from 'react'
import { Link } from 'react-router-dom'
import { useCan } from '@/lib/permissions'
import { useSession } from '@/store/session'
import { useDataSource } from '@/data/source'
import { apiIdOf } from '@/data/people/read'
import { useHostelLayout, useStudentAllotments } from '@/data/hostel/hooks'
import { boardersOf } from '@/data/hostel/view'

/** Whether this session reads Hostel: an API session, the module on, and hostel.view. */
export function useHostelVisible(): boolean {
  const on = useSession((s) => s.activeModules.hos !== false)
  const can = useCan('hostel.view')
  return useDataSource() === 'api' && on && can
}

/** "Hostel  Boys Block A · Ground floor · Room 101 · Bed A" for a boarder now; nothing otherwise. */
export function HostelBedLine({ studentId }: { studentId: string }) {
  const visible = useHostelVisible()
  const apiId = apiIdOf(studentId)
  const stays = useStudentAllotments(apiId, visible)
  const current = stays.data?.allotments.find((a) => a.to === null)
  if (!visible || !current) return null
  return (
    <p className="mt-1.5 flex flex-wrap gap-1.5 text-sm">
      <span className="text-ink3">Hostel</span>
      <Link to="/admin/hostel?tab=boarders" className="font-semibold text-ink underline-offset-2 hover:underline">
        {current.buildingName} · {current.floorName} · Room {current.roomNumber} · Bed {current.bedLabel}
      </Link>
    </p>
  )
}

/** The API ids of everyone in a bed now, or null when this session doesn't read Hostel (or it hasn't loaded). */
export function useBoarderIds(): Set<string> | null {
  const visible = useHostelVisible()
  const layout = useHostelLayout(visible)
  return useMemo(() => (visible && layout.data ? new Set(boardersOf(layout.data).map((b) => b.studentId)) : null), [visible, layout.data])
}
