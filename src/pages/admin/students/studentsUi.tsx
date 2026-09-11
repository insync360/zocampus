import type { ReactNode } from 'react'
import { cn } from '@/lib/utils'
import type { StatusKey } from '@/lib/design'
import type { AttendanceStatus, FeeStatus } from '@/mock'
import { useSession } from '@/store'
import { Label } from '@/components/ui/label'

export const FEE_STATUS: Record<FeeStatus, { label: string; variant: StatusKey; order: number }> = {
  paid: { label: 'Paid', variant: 'good', order: 0 },
  due: { label: 'Due', variant: 'warn', order: 1 },
  overdue: { label: 'Overdue', variant: 'bad', order: 2 },
}

/** ≥ 90% good, 75–90% attention, below 75% action (same bands as the parent portal). */
export const attendanceVariant = (pct: number): StatusKey => (pct >= 90 ? 'good' : pct >= 75 ? 'warn' : 'bad')

/** Good news is good, things to watch are attention, discipline and safety incidents need action; the rest are neutral. */
const CATEGORY_VARIANT: Record<string, StatusKey> = {
  Positive: 'good',
  Achievement: 'good',
  'Needs attention': 'warn',
  Health: 'warn',
  Discipline: 'bad',
  Safety: 'bad',
}
export const categoryVariant = (label: string): StatusKey => CATEGORY_VARIANT[label] ?? 'neutral'

export const ATTENDANCE_OPTIONS: { value: AttendanceStatus; label: string }[] = [
  { value: 'present', label: 'Present' },
  { value: 'absent', label: 'Absent' },
  { value: 'late', label: 'Late' },
  { value: 'halfday', label: 'Half day' },
  { value: 'leave', label: 'Leave' },
]
export const attendanceLabel = (s: AttendanceStatus) => ATTENDANCE_OPTIONS.find((o) => o.value === s)?.label ?? 'Holiday'

export const profileUrl = (id: string, tab?: string) => `/admin/students/${id}${tab ? `?tab=${tab}` : ''}`

/** Name of the signed-in console user, for audit notes ("Corrected by …"). */
export function useStaffName() {
  return useSession((s) => s.currentUser?.name ?? 'Office')
}

/** Form field: label, control, optional hint and inline error. */
export function Field({ label, htmlFor, error, hint, children, className }: { label: string; htmlFor?: string; error?: string; hint?: string; children: ReactNode; className?: string }) {
  return (
    <div className={cn('flex min-w-0 flex-col gap-1.5', className)}>
      <Label htmlFor={htmlFor} className="text-ink2">
        {label}
      </Label>
      {children}
      {error ? <p className="text-xs font-medium text-bad">{error}</p> : hint ? <p className="text-xs text-ink3">{hint}</p> : null}
    </div>
  )
}
