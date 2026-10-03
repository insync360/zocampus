import { useNavigate } from 'react-router-dom'
import { Printer } from 'lucide-react'
import { useT } from '@/i18n'
import { cn } from '@/lib/utils'
import { formatDate, formatTime, weekdayName } from '@/lib/format'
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
import { LoadGate } from '@/data/LoadGate'
import { useSectionTimetableLoader } from '@/data/timetable/loaders'

/** The section's week: Mon–Sat columns × 8 periods, lunch as a shaded row, today highlighted, the current period marked "Now". */
export function TimetableTab({ child }: { child: Student }) {
  const loader = useSectionTimetableLoader(child.sectionId)
  return (
    <LoadGate loader={loader}>
      <TimetableWeek child={child} />
    </LoadGate>
  )
}

function TimetableWeek({ child }: { child: Student }) {
  const t = useT('parentLearn')
  const c = useT('common')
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
  // Rooms are stored as "Room 204"; the word is translated, the number kept.
  const roomLabel = (room: string) => {
    const m = /^Room\s+(\S+)$/.exec(room)
    return m ? t('room', { room: m[1] }) : room
  }

  if (slots.length === 0) {
    return <EmptyState module="aca" title={t('timetable.empty.title')} description={t('timetable.empty.description')} />
  }

  const cls = sectionLabel(child.sectionId)
  const weekOf = formatDate(days[0].date)

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-ink3">
          {section
            ? t('timetable.header', { class: cls, room: roomLabel(section.room), date: weekOf })
            : t('timetable.headerNoRoom', { class: cls, date: weekOf })}
        </p>
        <Button variant="outline" onClick={() => navigate(`/print/timetable/${child.sectionId}`)}>
          <Printer />
          {c('print')}
        </Button>
      </div>

      <div className="overflow-x-auto rounded-card border border-line bg-paper">
        <table className="w-full min-w-[880px] table-fixed border-collapse text-sm">
          <caption className="sr-only">{t('timetable.caption', { class: cls })}</caption>
          <colgroup>
            <col className="w-36" />
            {days.map((d) => (
              <col key={d.day} />
            ))}
          </colgroup>
          <thead>
            <tr>
              <th scope="col" className="h-12 border-b border-line px-3 text-left text-xs font-semibold text-ink3">
                {c('period')}
              </th>
              {days.map((d) => (
                <th key={d.day} scope="col" className={cn('border-b border-l border-line px-3 text-left', d.isToday && 'bg-role-tint')}>
                  <span className={cn('block text-sm font-bold', d.isToday ? 'text-role' : 'text-ink')}>{weekdayName(d.day)}</span>
                  <span className="block text-xs font-medium text-ink3">
                    {d.date.getDate()} {d.isToday && `· ${c('today')}`}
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
                  const room = slot ? roomLabel(slot.room) : undefined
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
                            <span className="min-w-0 font-semibold text-ink">{subjectShort(slot.subjectId)}</span>
                            {isNow && <span className="shrink-0 rounded-full bg-role px-1.5 text-[10px] leading-4 font-bold text-white">{c('now')}</span>}
                          </span>
                          <span className="block truncate text-xs text-ink2" title={teacher}>
                            {teacher}
                          </span>
                          <span className="block truncate text-xs text-ink3" title={room}>
                            {room}
                          </span>
                        </>
                      ) : (
                        <span className="text-xs text-ink3">{t('timetable.free')}</span>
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
        {t('timetable.note', { time: formatTime(NOW_TIME) })}
        {now === 'lunch' && ` ${t('timetable.lunchTime')}`}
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
              <span className="block text-sm font-bold text-ink2">{c('lunch')}</span>
              <span className="block text-xs font-medium text-ink3">
                {formatTime(lunchBreak.startTime)}–{formatTime(lunchBreak.endTime)}
              </span>
            </th>
            <td colSpan={6} className={cn('border-b border-l border-line bg-paper2 px-3 text-center text-xs font-semibold tracking-wide text-ink3 uppercase', now === 'lunch' && 'text-role')}>
              {t('timetable.lunchBreak')}
              {now === 'lunch' ? ` · ${c('now')}` : ''}
            </td>
          </tr>
        )}
      </>
    )
  }
}
