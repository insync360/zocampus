import type { StatusKey } from '@/lib/design'
import { parseISODate } from '@/lib/format'
import { leaveBalanceSummary, sectionLabel, subjectShort, TODAY, type EmploymentStatus, type Staff } from '@/mock'
import { useCan } from '@/lib/permissions'
import type { Loader } from '@/data/loader'
import { useSectionsStatus } from '@/data/people/loaders'
import { useAdminTimetableLoader } from '@/data/timetable/loaders'
import { isApiSource } from '@/data/source'
import { cachedTimetableTeacher } from '@/data/timetable/read'

export const staffUrl = (id: string, tab?: string) => `/admin/staff/${id}${tab ? `?tab=${tab}` : ''}`

export const EMPLOYMENT_STATUS: Record<EmploymentStatus, StatusKey> = {
  Active: 'good',
  'On probation': 'warn',
  'Notice period': 'bad',
}

/** "CL 8 · SL 10 · EL 11" from the leave balances (the API's ledger in a real session), or "—" until they are known. */
export const leaveCompact = (s: Staff) => leaveBalanceSummary(s.id)

/** Whole years from the joining date to today. */
export function yearsOfService(joiningDate: string) {
  const j = parseISODate(joiningDate)
  return TODAY.getFullYear() - j.getFullYear() - (TODAY.getMonth() < j.getMonth() || (TODAY.getMonth() === j.getMonth() && TODAY.getDate() < j.getDate()) ? 1 : 0)
}

/**
 * A section's or subject's name, or undefined while it isn't known. In a real school the ids are the API's UUIDs: the
 * '@/mock' lookups resolve them from the people cache (the sections) and the timetable cache (the subjects) once those
 * loads answer, and hand the id back before then. An id is never shown as a name.
 */
export const sectionName = (id: string): string | undefined => {
  const label = sectionLabel(id)
  return label && label !== id ? label : undefined
}
export const subjectName = (id: string): string | undefined => {
  const label = subjectShort(id)
  return label && label !== id ? label : undefined
}

/**
 * The loads behind those names on the staff list and profile, without holding up the page: the school's sections
 * (GET /sections needs students.view) and its timetable (GET /timetable needs academics.view). Each is asked for only
 * when the role may read it, so a role without them sends no refused request; its chips show what is known.
 */
export function useStaffNameLoads(): { sections: ReturnType<typeof useSectionsStatus>; timetable: Loader } {
  const sections = useSectionsStatus(useCan('students.view'))
  const timetable = useAdminTimetableLoader(useCan('academics.view'))
  return { sections, timetable }
}

export interface TeachesChip {
  key: string
  label: string
  kind: 'subject' | 'section'
}

/**
 * What someone teaches, named: their subjects, then their sections. In an API session the subjects also come from the
 * school's timetable (the subjects the timetable names them for: the API's staff record has none); ids not known yet
 * are left out until their names arrive.
 */
export function teachesChips(staff: Staff): TeachesChip[] {
  const subjectIds = [...new Set([...staff.subjectIds, ...(isApiSource() ? (cachedTimetableTeacher(staff.id)?.subjectIds ?? []) : [])])]
  const subjects = subjectIds.map((id) => ({ key: id, label: subjectName(id), kind: 'subject' as const }))
  const sections = [...new Set(staff.sectionIds)].map((id) => ({ key: id, label: sectionName(id), kind: 'section' as const }))
  const seen = new Set<string>()
  return [...subjects, ...sections].filter((c): c is TeachesChip => {
    if (c.label === undefined || seen.has(`${c.kind}:${c.label}`)) return false
    seen.add(`${c.kind}:${c.label}`)
    return true
  })
}

/** Subject and section chips (neutral: they identify, they don't signal). */
export function TeachesChips({ staff, max }: { staff: Staff; max?: number }) {
  const chips = teachesChips(staff)
  if (!chips.length) return <span className="text-ink3">—</span>
  const shown = max ? chips.slice(0, max) : chips
  return (
    <span className="flex flex-wrap gap-1">
      {shown.map((c) => (
        <span key={c.key} className={c.kind === 'subject' ? 'rounded-full bg-aca-tint px-2 py-0.5 text-xs font-semibold text-aca' : 'rounded-full bg-paper2 px-2 py-0.5 text-xs font-medium text-ink2 ring-1 ring-line ring-inset'}>
          {c.label}
        </span>
      ))}
      {max && chips.length > max && <span className="px-1 text-xs text-ink3">+{chips.length - max}</span>}
    </span>
  )
}
