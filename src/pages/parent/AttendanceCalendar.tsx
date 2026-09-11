import { useState } from 'react'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import { cn } from '@/lib/utils'
import type { StatusKey } from '@/lib/design'
import { formatDate, formatMonthYear, formatTime, parseISODate } from '@/lib/format'
import { getDailyAttendance, getHoliday, getStudentLeaves, TODAY_ISO, type AttendanceRecord, type StudentLeaveRequest } from '@/mock'
import { EmptyState, StatusPill } from '@/components/app'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'

export type DayKind = 'present' | 'absent' | 'late' | 'halfday' | 'leave' | 'holiday'

/** Dot colours: status colours, blue (Students) for approved leave, grey for holidays. Half day is a half-filled green dot. */
export const DAY_META: Record<DayKind, { label: string; pill: StatusKey; dot: string }> = {
  present: { label: 'Present', pill: 'good', dot: 'bg-good' },
  absent: { label: 'Absent', pill: 'bad', dot: 'bg-bad' },
  late: { label: 'Late', pill: 'warn', dot: 'bg-warn' },
  leave: { label: 'Approved leave', pill: 'neutral', dot: 'bg-stu' },
  halfday: { label: 'Half day', pill: 'warn', dot: 'bg-[linear-gradient(90deg,var(--color-good)_50%,transparent_50%)] ring-1 ring-good ring-inset' },
  holiday: { label: 'Holiday', pill: 'neutral', dot: 'bg-ink3/40' },
}

export const LEAVE_STATUS: Record<StudentLeaveRequest['status'], { label: string; pill: StatusKey }> = {
  pending: { label: 'Waiting for class teacher', pill: 'neutral' },
  approved: { label: 'Approved', pill: 'good' },
  rejected: { label: 'Declined', pill: 'bad' },
}

/** The leave request (not declined) that covers a date, if any. */
export function leaveCovering(leaves: StudentLeaveRequest[], iso: string) {
  return leaves.find((l) => l.status !== 'rejected' && l.from <= iso && iso <= l.to)
}

/** An absence covered by an approved leave shows as approved leave. */
export function kindOf(record: AttendanceRecord, leave?: StudentLeaveRequest): DayKind {
  if ((record.status === 'absent' || record.status === 'leave') && leave?.status === 'approved') return 'leave'
  return record.status
}

/** "2026-09" shifted by n months. */
export function shiftMonth(month: string, n: number): string {
  const [y, m] = month.split('-').map(Number)
  const d = new Date(y, m - 1 + n, 1)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
}

const WEEK = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']
const LEGEND: DayKind[] = ['present', 'absent', 'late', 'leave', 'halfday', 'holiday']

interface AttendanceCalendarProps {
  studentId: string
  firstName: string
  /** "2026-09" */
  month: string
  minMonth: string
  maxMonth: string
  onMonthChange: (month: string) => void
  /** Opens the leave panel for a past absence with no reason. */
  onAddReason: (iso: string) => void
}

export function AttendanceCalendar({ studentId, firstName, month, minMonth, maxMonth, onMonthChange, onAddReason }: AttendanceCalendarProps) {
  const [openIso, setOpenIso] = useState<string | null>(null)
  // One record per day: the latest register (a period absence overrides the morning register).
  const records = getDailyAttendance(studentId, month)
  const byDate = new Map(records.map((r) => [r.date, r]))
  const leaves = getStudentLeaves(studentId)

  const [y, m] = month.split('-').map(Number)
  const daysInMonth = new Date(y, m, 0).getDate()
  const offset = (new Date(y, m - 1, 1).getDay() + 6) % 7 // Monday first
  const cells: (string | null)[] = [
    ...Array<null>(offset).fill(null),
    ...Array.from({ length: daysInMonth }, (_, i) => `${month}-${String(i + 1).padStart(2, '0')}`),
  ]

  return (
    <section className="overflow-hidden rounded-card border border-line bg-paper">
      <header className="flex items-center justify-between gap-3 border-b border-line px-4 py-2.5">
        <div className="flex items-center gap-1">
          <Button variant="ghost" size="icon-sm" aria-label="Previous month" disabled={month <= minMonth} onClick={() => onMonthChange(shiftMonth(month, -1))}>
            <ChevronLeft />
          </Button>
          <h2 className="min-w-40 text-center text-base font-bold text-ink" aria-live="polite">
            {formatMonthYear(month)}
          </h2>
          <Button variant="ghost" size="icon-sm" aria-label="Next month" disabled={month >= maxMonth} onClick={() => onMonthChange(shiftMonth(month, 1))}>
            <ChevronRight />
          </Button>
        </div>
        {month !== maxMonth && (
          <Button variant="outline" size="sm" onClick={() => onMonthChange(maxMonth)}>
            This month
          </Button>
        )}
      </header>

      {records.length === 0 ? (
        <EmptyState
          compact
          module="att"
          title="No attendance recorded for this month"
          description={`${firstName}'s registers for ${formatMonthYear(month)} are not in the system.`}
          action={{ label: `Go to ${formatMonthYear(maxMonth)}`, onClick: () => onMonthChange(maxMonth) }}
        />
      ) : (
        <div className="p-4">
          <div className="grid grid-cols-7 gap-1.5" aria-label={`Attendance for ${formatMonthYear(month)}`}>
            {WEEK.map((d) => (
              <div key={d} className="pb-1 text-center text-xs font-semibold text-ink3">
                {d}
              </div>
            ))}
            {cells.map((iso, i) =>
              iso ? (
                <DayCell
                  key={iso}
                  iso={iso}
                  record={byDate.get(iso)}
                  leave={leaveCovering(leaves, iso)}
                  holiday={getHoliday(iso)}
                  open={openIso === iso}
                  onOpenChange={(o) => setOpenIso(o ? iso : null)}
                  onAddReason={() => {
                    setOpenIso(null)
                    onAddReason(iso)
                  }}
                />
              ) : (
                <div key={`blank-${i}`} aria-hidden />
              ),
            )}
          </div>
          <ul className="mt-4 flex flex-wrap gap-x-4 gap-y-2 border-t border-line pt-3 text-xs text-ink2" aria-label="Legend">
            {LEGEND.map((k) => (
              <li key={k} className="flex items-center gap-1.5">
                <span aria-hidden className={cn('size-2.5 rounded-full', DAY_META[k].dot)} />
                {DAY_META[k].label}
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  )
}

interface DayCellProps {
  iso: string
  record?: AttendanceRecord
  leave?: StudentLeaveRequest
  holiday?: string
  open: boolean
  onOpenChange: (open: boolean) => void
  onAddReason: () => void
}

function DayCell({ iso, record, leave, holiday, open, onOpenChange, onAddReason }: DayCellProps) {
  const d = parseISODate(iso)
  const sunday = d.getDay() === 0
  const future = iso > TODAY_ISO
  const isToday = iso === TODAY_ISO
  const kind: DayKind | undefined = future ? undefined : record ? kindOf(record, leave) : holiday ? 'holiday' : undefined
  const base = 'flex h-16 flex-col items-center justify-center gap-1.5 rounded-control text-sm tabular-nums'

  // Weekends, future days and days with no register: number only.
  if (!kind) {
    return (
      <div
        className={cn(base, sunday && 'bg-paper2/70', future || sunday ? 'text-ink3/70' : 'text-ink3', isToday && 'ring-2 ring-role ring-inset')}
        aria-label={`${formatDate(d)}${future ? ', upcoming' : sunday ? ', Sunday' : ', no register'}`}
      >
        <span>{d.getDate()}</span>
        <span className="size-2.5" />
      </div>
    )
  }

  const meta = DAY_META[kind]
  const tip = [
    formatDate(d),
    kind === 'leave' && leave ? `${meta.label}: ${leave.reason}` : meta.label,
    kind === 'holiday' ? holiday : undefined,
    record?.markedAt ? `marked ${formatTime(record.markedAt)}` : undefined,
  ]
    .filter(Boolean)
    .join(' · ')

  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <Tooltip>
        <TooltipTrigger asChild>
          <PopoverTrigger asChild>
            <button
              type="button"
              aria-label={tip}
              className={cn(
                base,
                'cursor-pointer font-semibold text-ink hover:bg-paper2',
                sunday && 'bg-paper2/70',
                open && 'bg-paper2',
                isToday && 'ring-2 ring-role ring-inset',
              )}
            >
              <span>{d.getDate()}</span>
              <span aria-hidden className={cn('size-2.5 rounded-full', meta.dot)} />
            </button>
          </PopoverTrigger>
        </TooltipTrigger>
        <TooltipContent>{tip}</TooltipContent>
      </Tooltip>
      <PopoverContent className="w-64 p-4" side="bottom">
        <p className="text-sm font-bold text-ink">{formatDate(d, { year: true })}</p>
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <StatusPill variant={meta.pill} size="sm">
            {meta.label}
          </StatusPill>
          {record?.markedAt && <span className="text-xs text-ink3">Marked {formatTime(record.markedAt)}</span>}
        </div>
        {kind === 'holiday' && holiday && <p className="mt-2 text-sm text-ink2">{holiday}. School closed.</p>}
        {leave ? (
          <div className="mt-3 rounded-control bg-paper2 p-3 text-sm">
            <p className="font-semibold text-ink">{leave.reason}</p>
            {leave.note && <p className="text-ink2">{leave.note}</p>}
            <p className="mt-1 text-xs text-ink3">Leave request · {LEAVE_STATUS[leave.status].label}</p>
          </div>
        ) : (
          kind === 'absent' && (
            <div className="mt-3">
              <p className="text-sm text-ink3">No reason recorded.</p>
              <Button size="sm" variant="outline" className="mt-2 w-full" onClick={onAddReason}>
                Add a reason
              </Button>
            </div>
          )
        )}
      </PopoverContent>
    </Popover>
  )
}
