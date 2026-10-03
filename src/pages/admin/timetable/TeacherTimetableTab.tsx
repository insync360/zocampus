import { Fragment } from 'react'
import { cn } from '@/lib/utils'
import { formatDayMonth, formatTime } from '@/lib/format'
import {
  getCurrentPeriod,
  getHoliday,
  getSubstitution,
  getTeacherTimetable,
  getTeachersAway,
  getTimetableTeachers,
  getTodayPeriods,
  PERIOD_NORM,
  sectionLabel,
  subjectShort,
  TODAY_ISO,
} from '@/mock'
import { useLiveData } from '@/store'
import { EmptyState, StatusPill } from '@/components/app'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { DAY_NAMES, dateInWeek, gridShape, isoOf, teacherName, weekStart } from './plan'

interface TeacherTimetableTabProps {
  teacherId: string
  onTeacher: (id: string) => void
  onOpenClass: (sectionId: string) => void
}

/** A teacher's week: their periods (with cover they take this week), free periods highlighted. */
export function TeacherTimetableTab({ teacherId, onTeacher, onOpenClass }: TeacherTimetableTabProps) {
  useLiveData()
  const teachers = getTimetableTeachers()
  const teacher = teachers.find((t) => t.id === teacherId) ?? teachers[0]
  if (!teacher) {
    return <EmptyState module="aca" title="No teachers yet" description="Teaching staff appear here once they're added in Staff." />
  }
  return <TeacherWeek teacher={teacher} teachers={teachers} onTeacher={onTeacher} onOpenClass={onOpenClass} />
}

function TeacherWeek({
  teacher,
  teachers,
  onTeacher,
  onOpenClass,
}: { teacher: ReturnType<typeof getTimetableTeachers>[number]; teachers: ReturnType<typeof getTimetableTeachers> } & Omit<TeacherTimetableTabProps, 'teacherId'>) {
  const { days, bells, lunchAfter, lunch } = gridShape()
  const monday = weekStart(0)
  const now = getCurrentPeriod()
  const base = getTeacherTimetable(teacher.id)
  const load = base.length
  const cols = days.map((day) => {
    const date = dateInWeek(monday, day)
    const iso = isoOf(date)
    return {
      day,
      date,
      iso,
      isToday: iso === TODAY_ISO,
      holiday: getHoliday(iso),
      away: getTeachersAway(iso).find((a) => a.teacher.id === teacher.id),
      periods: getTodayPeriods(teacher.id, date),
    }
  })
  const inGrid = base.filter((t) => days.includes(t.day) && bells.some((b) => b.period === t.period)).length
  const free = days.length * bells.length - inGrid
  const cover = cols.reduce((n, c) => n + c.periods.filter((p) => p.id.startsWith('sub-')).length, 0)

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-3">
        <Select value={teacher.id} onValueChange={onTeacher}>
          <SelectTrigger aria-label="Teacher" className="w-64 bg-paper">
            <span className="text-ink3">Teacher:</span>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {teachers.map((t) => (
              <SelectItem key={t.id} value={t.id}>
                {t.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <span className="text-sm text-ink2 tabular-nums">
          <span className="font-bold text-ink">{load}</span> periods a week · {free} free{cover ? ` · ${cover} cover this week` : ''}
        </span>
        {load > PERIOD_NORM ? (
          <StatusPill variant="warn">Over the norm of {PERIOD_NORM}</StatusPill>
        ) : (
          <span className="text-sm text-ink3">
            {PERIOD_NORM - load} below the norm of {PERIOD_NORM}
          </span>
        )}
      </div>

      {load === 0 && cover === 0 ? (
        <EmptyState
          module="aca"
          title={`No periods for ${teacher.name} yet`}
          description="Give them periods in a class timetable, or choose them as a subject teacher in Settings and use Auto-fill gaps."
          action={{ label: 'Open class timetable', onClick: () => onOpenClass('sec-10a') }}
        />
      ) : (
        <div className="overflow-x-auto rounded-card border border-line bg-paper">
          <table className="w-full min-w-[820px] table-fixed border-separate border-spacing-0 text-sm" aria-label={`${teacher.name}'s timetable, week of ${formatDayMonth(monday)}`}>
            <colgroup>
              <col className="w-20" />
              {cols.map((c) => (
                <col key={c.day} />
              ))}
            </colgroup>
            <thead>
              <tr className="bg-paper2">
                <th scope="col" className="h-12 px-3 text-left text-xs font-semibold text-ink3 shadow-[inset_0_-1px_0_var(--color-line)]">
                  Period
                </th>
                {cols.map((c) => (
                  <th key={c.day} scope="col" className={cn('px-2 text-left shadow-[inset_0_-1px_0_var(--color-line)]', c.isToday && 'bg-role-tint')}>
                    <span className={cn('block text-sm font-bold', c.isToday ? 'text-role' : 'text-ink')}>{DAY_NAMES[c.day]}</span>
                    <span className="block truncate text-xs font-medium text-ink3">
                      {formatDayMonth(c.date)}
                      {c.away ? ' · On leave' : c.isToday ? ' · Today' : c.holiday ? ` · ${c.holiday}` : ''}
                    </span>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {bells.map((b) => (
                <Fragment key={b.period}>
                  <tr>
                    <th scope="row" className="border-b border-line px-3 py-2 text-left align-top">
                      <span className="block text-sm font-bold text-ink">P{b.period}</span>
                      <span className="block text-xs font-medium text-ink3 tabular-nums">{formatTime(b.startTime)}</span>
                    </th>
                    {cols.map((c) => {
                      const isNow = c.isToday && now === b.period
                      const own = base.find((t) => t.day === c.day && t.period === b.period)
                      const slot = c.periods.find((p) => p.period === b.period)
                      let body
                      if (c.away) {
                        const sub = own ? getSubstitution(c.iso, own.sectionId, b.period) : undefined
                        body = own ? (
                          <span className="block rounded-control bg-paper2 px-2 py-1.5">
                            <span className="block text-xs font-bold text-ink3 line-through">
                              {sectionLabel(own.sectionId)} {subjectShort(own.subjectId)}
                            </span>
                            {sub ? (
                              <StatusPill variant="warn" size="sm">
                                Sub: {teacherName(sub.substituteId)}
                              </StatusPill>
                            ) : (
                              <StatusPill variant="bad" size="sm">
                                No cover
                              </StatusPill>
                            )}
                          </span>
                        ) : (
                          <span className="block px-2 py-1.5 text-xs text-ink3">On leave</span>
                        )
                      } else if (slot) {
                        const sub = slot.id.startsWith('sub-') ? getSubstitution(c.iso, slot.sectionId, b.period) : undefined
                        body = (
                          <button
                            type="button"
                            onClick={() => onOpenClass(slot.sectionId)}
                            className={cn('block w-full cursor-pointer rounded-control bg-aca-tint px-2 py-1.5 text-left hover:ring-1 hover:ring-aca/40', isNow && 'ring-2 ring-role')}
                            aria-label={`${sectionLabel(slot.sectionId)} ${subjectShort(slot.subjectId)}${sub ? `, covering for ${teacherName(sub.absentTeacherId)}` : ''}. Open the class timetable`}
                          >
                            <span className="flex items-start justify-between gap-1">
                              <span className="text-xs font-bold text-aca">{sectionLabel(slot.sectionId)}</span>
                              {isNow && <span className="rounded-full bg-role px-1.5 text-[10px] leading-4 font-bold text-white">Now</span>}
                            </span>
                            <span className="block truncate text-xs text-ink2">
                              {subjectShort(slot.subjectId)} · {slot.room}
                            </span>
                            {sub && (
                              <StatusPill variant="warn" size="sm">
                                Sub for {teacherName(sub.absentTeacherId).split(' ')[0]}
                              </StatusPill>
                            )}
                          </button>
                        )
                      } else if (c.holiday) {
                        body = <span className="block px-2 py-1.5 text-xs text-ink3">Holiday</span>
                      } else {
                        body = <span className="block rounded-control bg-good/[0.07] px-2 py-1.5 text-xs font-semibold text-good">Free</span>
                      }
                      return (
                        <td key={c.day} className={cn('border-b border-line p-1 align-top', c.isToday && 'bg-role-tint/40')}>
                          {body}
                        </td>
                      )
                    })}
                  </tr>
                  {b.period === lunchAfter && (
                    <tr>
                      <th scope="row" className="border-b border-line bg-paper2 px-3 py-1.5 text-left text-xs font-bold text-ink2">
                        Lunch
                      </th>
                      <td colSpan={cols.length} className="border-b border-line bg-paper2 px-3 py-1.5 text-xs font-semibold tracking-wide text-ink3 uppercase">
                        Lunch · {formatTime(lunch.startTime)}–{formatTime(lunch.endTime)}
                      </td>
                    </tr>
                  )}
                </Fragment>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="text-xs text-ink3">Free periods are highlighted in green. This week's cover shows as "Sub for …"; days on leave show who covers each period.</p>
    </div>
  )
}
