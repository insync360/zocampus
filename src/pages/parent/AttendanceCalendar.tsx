import { useState } from 'react'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import { cn } from '@/lib/utils'
import type { StatusKey } from '@/lib/design'
import { formatDate, formatMonthYear, formatTime, parseISODate, weekdayName } from '@/lib/format'
import { DAY_META as SHARED_DAY_META, dayKindOf, type DayDot, type DayKind } from '@shared/attendance-office'
import { getDailyAttendance, getHoliday, getStudentLeaves, type AttendanceRecord, type StudentLeaveRequest } from '@/mock'
import { attendanceToday } from '@/data/attendance/today'
import { useT, type CommonKey } from '@/i18n'
import { EmptyState, StatusPill } from '@/components/app'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useLeaveReasonLabel } from '@/components/parent/ApplyLeavePanel'

export type { DayKind }

/**
 * Dot colours: status colours, blue (Students) for approved leave, grey for holidays. Half day is a half-filled green dot.
 * The English labels stay for screens that import them; parent screens print useDayLabel() instead.
 */
const DOT_CLASS: Record<DayDot, string> = {
  good: 'bg-good',
  bad: 'bg-bad',
  warn: 'bg-warn',
  leave: 'bg-stu',
  halfday: 'bg-[linear-gradient(90deg,var(--color-good)_50%,transparent_50%)] ring-1 ring-good ring-inset',
  holiday: 'bg-ink3/40',
}
const ENGLISH_LABEL: Record<DayKind, string> = {
  present: 'Present', // i18n-ignore: translated by useDayLabel
  absent: 'Absent', // i18n-ignore
  late: 'Late', // i18n-ignore
  leave: 'Approved leave', // i18n-ignore
  halfday: 'Half day', // i18n-ignore
  holiday: 'Holiday', // i18n-ignore
}
// The pill and dot colours are shared/attendance-office.ts's DAY_META (the app prints the same ones); the web adds its
// Tailwind class for each dot.
export const DAY_META = Object.fromEntries(
  (Object.keys(SHARED_DAY_META) as DayKind[]).map((k) => [
    k,
    { label: ENGLISH_LABEL[k], pill: SHARED_DAY_META[k].pill, dot: DOT_CLASS[SHARED_DAY_META[k].dot] },
  ]),
) as Record<DayKind, { label: string; pill: StatusKey; dot: string }>

/** English labels kept for other importers; parent screens print useLeaveStatusLabel() instead. */
export const LEAVE_STATUS: Record<StudentLeaveRequest['status'], { label: string; pill: StatusKey }> = {
  pending: { label: 'Waiting for class teacher', pill: 'neutral' }, // i18n-ignore: translated by useLeaveStatusLabel
  approved: { label: 'Approved', pill: 'good' }, // i18n-ignore
  rejected: { label: 'Declined', pill: 'bad' }, // i18n-ignore
}

const COMMON_DAY: Record<Exclude<DayKind, 'leave'>, CommonKey> = {
  present: 'att.present',
  absent: 'att.absent',
  late: 'att.late',
  halfday: 'att.halfDay',
  holiday: 'att.holiday',
}

/** DAY_META labels in the active language. */
export function useDayLabel() {
  const t = useT('parentCore')
  const c = useT('common')
  return (kind: DayKind) => (kind === 'leave' ? t('day.approvedLeave') : c(COMMON_DAY[kind]))
}

/** LEAVE_STATUS labels in the active language. */
export function useLeaveStatusLabel() {
  const t = useT('parentCore')
  const c = useT('common')
  return (status: StudentLeaveRequest['status']) =>
    status === 'pending' ? t('leave.waitingForTeacher') : status === 'approved' ? c('status.approved') : c('status.declined')
}

/** The leave request (not declined) that covers a date, if any. */
export function leaveCovering(leaves: StudentLeaveRequest[], iso: string) {
  return leaves.find((l) => l.status !== 'rejected' && l.from <= iso && iso <= l.to)
}

/** An absence covered by an approved leave shows as approved leave. */
export function kindOf(record: AttendanceRecord, leave?: StudentLeaveRequest): DayKind {
  return record.status === 'holiday' ? 'holiday' : dayKindOf(record.status, leave)
}

/** "2026-09" shifted by n months. */
export function shiftMonth(month: string, n: number): string {
  const [y, m] = month.split('-').map(Number)
  const d = new Date(y, m - 1 + n, 1)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
}

/** Monday first (0 = Sunday in weekdayName). */
const WEEK = [1, 2, 3, 4, 5, 6, 0]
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
  const t = useT('parentCore')
  const dayLabel = useDayLabel()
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
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-line px-4 py-2.5">
        <div className="flex items-center gap-1">
          <Button variant="ghost" size="icon-sm" aria-label={t('cal.prevMonth')} disabled={month <= minMonth} onClick={() => onMonthChange(shiftMonth(month, -1))}>
            <ChevronLeft />
          </Button>
          <h2 className="min-w-40 text-center text-base font-bold text-ink" aria-live="polite">
            {formatMonthYear(month)}
          </h2>
          <Button variant="ghost" size="icon-sm" aria-label={t('cal.nextMonth')} disabled={month >= maxMonth} onClick={() => onMonthChange(shiftMonth(month, 1))}>
            <ChevronRight />
          </Button>
        </div>
        {month !== maxMonth && (
          <Button variant="outline" size="sm" onClick={() => onMonthChange(maxMonth)}>
            {t('cal.thisMonth')}
          </Button>
        )}
      </header>

      {records.length === 0 ? (
        <EmptyState
          compact
          module="att"
          title={t('cal.emptyTitle')}
          description={t('cal.emptyDesc', { name: firstName, month: formatMonthYear(month) })}
          action={{ label: t('cal.goTo', { month: formatMonthYear(maxMonth) }), onClick: () => onMonthChange(maxMonth) }}
        />
      ) : (
        <div className="p-4">
          <div className="grid grid-cols-7 gap-1.5" aria-label={t('cal.gridLabel', { month: formatMonthYear(month) })}>
            {WEEK.map((d) => (
              <div key={d} className="pb-1 text-center text-xs font-semibold text-ink3">
                {weekdayName(d)}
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
          <ul className="mt-4 flex flex-wrap gap-x-4 gap-y-2 border-t border-line pt-3 text-xs text-ink2" aria-label={t('cal.legend')}>
            {LEGEND.map((k) => (
              <li key={k} className="flex items-center gap-1.5">
                <span aria-hidden className={cn('size-2.5 shrink-0 rounded-full', DAY_META[k].dot)} />
                {dayLabel(k)}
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
  const t = useT('parentCore')
  const dayLabel = useDayLabel()
  const leaveStatusLabel = useLeaveStatusLabel()
  const reasonLabel = useLeaveReasonLabel()
  const d = parseISODate(iso)
  const sunday = d.getDay() === 0
  const today = attendanceToday()
  const future = iso > today
  const isToday = iso === today
  const kind: DayKind | undefined = future ? undefined : record ? kindOf(record, leave) : holiday ? 'holiday' : undefined
  const base = 'flex h-16 flex-col items-center justify-center gap-1.5 rounded-control text-sm tabular-nums'

  // Weekends, future days and days with no register: number only.
  if (!kind) {
    return (
      <div
        className={cn(base, sunday && 'bg-paper2/70', future || sunday ? 'text-ink3/70' : 'text-ink3', isToday && 'ring-2 ring-role ring-inset')}
        aria-label={`${formatDate(d)}, ${future ? t('cal.upcoming') : sunday ? weekdayName(0, 'long') : t('cal.noRegister')}`}
      >
        <span>{d.getDate()}</span>
        <span className="size-2.5" />
      </div>
    )
  }

  const meta = DAY_META[kind]
  const label = dayLabel(kind)
  const tip = [
    formatDate(d),
    kind === 'leave' && leave ? `${label}: ${reasonLabel(leave.reason)}` : label,
    kind === 'holiday' ? holiday : undefined,
    record?.markedAt ? t('cal.markedLower', { time: formatTime(record.markedAt) }) : undefined,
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
            {label}
          </StatusPill>
          {record?.markedAt && <span className="text-xs text-ink3">{t('cal.marked', { time: formatTime(record.markedAt) })}</span>}
        </div>
        {kind === 'holiday' && holiday && <p className="mt-2 text-sm text-ink2">{t('cal.holidayClosed', { holiday })}</p>}
        {leave ? (
          <div className="mt-3 rounded-control bg-paper2 p-3 text-sm">
            <p className="font-semibold text-ink">{reasonLabel(leave.reason)}</p>
            {leave.note && <p className="text-ink2">{leave.note}</p>}
            <p className="mt-1 text-xs text-ink3">{t('cal.leaveRequest', { status: leaveStatusLabel(leave.status) })}</p>
          </div>
        ) : (
          kind === 'absent' && (
            <div className="mt-3">
              <p className="text-sm text-ink3">{t('cal.noReason')}</p>
              <Button size="sm" variant="outline" className="mt-2 w-full" onClick={onAddReason}>
                {t('cal.addReason')}
              </Button>
            </div>
          )
        )}
      </PopoverContent>
    </Popover>
  )
}
