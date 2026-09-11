import { useNavigate } from 'react-router-dom'
import { Printer } from 'lucide-react'
import { cn } from '@/lib/utils'
import { formatDate, formatTime } from '@/lib/format'
import {
  bellSchedule,
  getCurrentPeriod,
  getSection,
  getSectionTimetable,
  getStaff,
  lunchBreak,
  NOW_TIME,
  sectionLabel,
  subjectShort,
  TODAY,
  type Student,
} from '@/mock'
import { EmptyState } from '@/components/app'
import { Button } from '@/components/ui/button'

const DAY_NAMES = ['', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']

/** The section's week: Mon–Sat columns × 8 periods, lunch as a shaded row, today highlighted, the current period marked "Now". */
export function TimetableTab({ child }: { child: Student }) {
  const navigate = useNavigate()
  const slots = getSectionTimetable(child.sectionId)
  const section = getSection(child.sectionId)
  const today = TODAY.getDay() // 0 = Sunday
  const now = today === 0 ? undefined : getCurrentPeriod()

  const days = [1, 2, 3, 4, 5, 6].map((day) => {
    const date = new Date(TODAY)
    date.setDate(TODAY.getDate() + (day - (today || 7)))
    return { day, date, isToday: day === today }
  })
  const slotAt = (day: number, period: number) => slots.find((s) => s.day === day && s.period === period)

  if (slots.length === 0) {
    return <EmptyState module="aca" title="Timetable not published yet" description="The school office publishes the timetable before the week starts." />
  }

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-ink3">
          Class {sectionLabel(child.sectionId)}
          {section ? ` · ${section.room}` : ''} · Week of {formatDate(days[0].date)}
        </p>
        <Button variant="outline" onClick={() => navigate(`/print/timetable/${child.sectionId}`)}>
          <Printer />
          Print
        </Button>
      </div>

      <div className="overflow-x-auto rounded-card border border-line bg-paper">
        <table className="w-full min-w-[880px] table-fixed border-collapse text-sm">
          <caption className="sr-only">Weekly timetable for class {sectionLabel(child.sectionId)}</caption>
          <colgroup>
            <col className="w-36" />
            {days.map((d) => (
              <col key={d.day} />
            ))}
          </colgroup>
          <thead>
            <tr>
              <th scope="col" className="h-12 border-b border-line px-3 text-left text-xs font-semibold text-ink3">
                Period
              </th>
              {days.map((d) => (
                <th key={d.day} scope="col" className={cn('border-b border-l border-line px-3 text-left', d.isToday && 'bg-role-tint')}>
                  <span className={cn('block text-sm font-bold', d.isToday ? 'text-role' : 'text-ink')}>{DAY_NAMES[d.day]}</span>
                  <span className="block text-xs font-medium text-ink3">
                    {d.date.getDate()} {d.isToday && '· Today'}
                  </span>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {bellSchedule.map((b) => (
              <PeriodRows key={b.period} period={b.period} start={b.startTime} end={b.endTime}>
                {days.map((d) => {
                  const slot = slotAt(d.day, b.period)
                  const isNow = d.isToday && now === b.period
                  const teacher = slot ? getStaff(slot.teacherId)?.name : undefined
                  return (
                    <td
                      key={d.day}
                      aria-current={isNow ? 'time' : undefined}
                      className={cn(
                        'border-b border-l border-line px-3 py-2 align-top',
                        d.isToday && 'bg-role-tint/60',
                        isNow && 'ring-2 ring-role ring-inset',
                      )}
                    >
                      {slot ? (
                        <>
                          <span className="flex items-start justify-between gap-1">
                            <span className="font-semibold text-ink">{subjectShort(slot.subjectId)}</span>
                            {isNow && <span className="rounded-full bg-role px-1.5 text-[10px] leading-4 font-bold text-white">Now</span>}
                          </span>
                          <span className="block truncate text-xs text-ink2" title={teacher}>
                            {teacher}
                          </span>
                          <span className="block truncate text-xs text-ink3">{slot.room}</span>
                        </>
                      ) : (
                        <span className="text-xs text-ink3">Free</span>
                      )}
                    </td>
                  )
                })}
              </PeriodRows>
            ))}
          </tbody>
        </table>
      </div>
      <p className="text-xs text-ink3">
        Today's column is highlighted. "Now" marks the period in progress at {formatTime(NOW_TIME)}.
        {now === 'lunch' && ' It is lunch time.'}
      </p>
    </div>
  )

  function PeriodRows({ period, start, end, children }: { period: number; start: string; end: string; children: React.ReactNode }) {
    return (
      <>
        <tr>
          <th scope="row" className="border-b border-line px-3 py-2 text-left align-top">
            <span className="block text-sm font-bold text-ink">P{period}</span>
            <span className="block text-xs font-medium text-ink3">
              {formatTime(start)}–{formatTime(end)}
            </span>
          </th>
          {children}
        </tr>
        {period === lunchBreak.afterPeriod && (
          <tr>
            <th scope="row" className="border-b border-line bg-paper2 px-3 py-2 text-left">
              <span className="block text-sm font-bold text-ink2">Lunch</span>
              <span className="block text-xs font-medium text-ink3">
                {formatTime(lunchBreak.startTime)}–{formatTime(lunchBreak.endTime)}
              </span>
            </th>
            <td colSpan={6} className={cn('border-b border-l border-line bg-paper2 px-3 text-center text-xs font-semibold tracking-wide text-ink3 uppercase', now === 'lunch' && 'text-role')}>
              Lunch break{now === 'lunch' ? ' · Now' : ''}
            </td>
          </tr>
        )}
      </>
    )
  }
}
