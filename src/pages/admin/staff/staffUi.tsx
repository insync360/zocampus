import type { StatusKey } from '@/lib/design'
import { parseISODate } from '@/lib/format'
import { leaveBalanceSummary, sectionLabel, subjectShort, TODAY, type EmploymentStatus, type Staff } from '@/mock'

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

/** Subject and section chips (neutral: they identify, they don't signal). */
export function TeachesChips({ staff, max }: { staff: Staff; max?: number }) {
  const chips = [...staff.subjectIds.map((id) => ({ key: id, label: subjectShort(id), kind: 'subject' })), ...staff.sectionIds.map((id) => ({ key: id, label: sectionLabel(id), kind: 'section' }))]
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
