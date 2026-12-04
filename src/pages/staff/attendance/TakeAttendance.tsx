import { useNavigate } from 'react-router-dom'
import { CalendarCheck, ChevronDown } from 'lucide-react'
import { formatTime, parseISODate } from '@/lib/format'
import { useT } from '@/i18n'
import { getHoliday, getPeriodRegister, getScopedSectionIds, getTodayPeriods, sectionLabel, sections, subjectShort } from '@/mock'
import { useDataSource } from '@/data/source'
import { attendanceToday, schoolNowTime } from '@/data/attendance/today'
import { takeAttendanceTarget, takeRegisterUrl, todayRegisters, type TodayRegister } from '@/data/attendance/due'
import { useTodayRegistersLoader } from '@/data/attendance/loaders'
import { useMyTimetableLoader } from '@/data/timetable/loaders'
import { combineLoaders } from '@/data/loader'
import { Skeleton } from '@/components/app'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'

/**
 * Today's registers for the teacher: the morning register of her own class and each period she teaches today (on a
 * school day), with whether each is marked. The same selectors Teacher Today reads, so both screens agree.
 */
function useTodayRegisters(teacherId: string, fallbackSectionIds: string[]): TodayRegister[] {
  const fromApi = useDataSource() === 'api'
  const todayIso = attendanceToday()
  const today = parseISODate(todayIso)
  // Her own class: the sections the API scopes her to in a signed-in session, the class she is class teacher of otherwise.
  const own = fromApi ? (getScopedSectionIds() ?? []) : sections.filter((s) => s.classTeacherId === teacherId).map((s) => s.id)
  return todayRegisters({
    schoolDay: today.getDay() !== 0 && !getHoliday(todayIso),
    ownSectionIds: own,
    fallbackSectionIds,
    periods: getTodayPeriods(teacherId, today).map((p) => ({ sectionId: p.sectionId, period: p.period, startTime: p.startTime, subjectId: p.subjectId })),
    isMarked: (sectionId, period) => Boolean(getPeriodRegister(sectionId, period)),
  })
}

/**
 * The card waits for today's timetable and registers on its own (a placeholder while they load) and hides if they
 * fail, so the rest of the attendance page never waits on them.
 */
export function TakeAttendanceCard(props: { teacherId: string; sectionIds: string[] }) {
  const loader = combineLoaders(useMyTimetableLoader(), useTodayRegistersLoader())
  if (loader.status === 'error') return null
  if (loader.status === 'pending') {
    return (
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-card border border-line bg-paper px-4 py-3" aria-busy="true">
        <Skeleton className="h-4 w-48" />
        <Skeleton className="h-control w-40" />
      </div>
    )
  }
  return <TakeAttendance {...props} />
}

/** "Take attendance" at the top of My classes: opens the one register due now, or lists today's registers to pick from. */
export function TakeAttendance({ teacherId, sectionIds }: { teacherId: string; sectionIds: string[] }) {
  const navigate = useNavigate()
  const t = useT('teacher')
  const c = useT('common')
  const registers = useTodayRegisters(teacherId, sectionIds)
  const target = takeAttendanceTarget(registers, schoolNowTime())
  const dueCount = target.kind === 'open' ? 1 : target.due.length

  const label = (r: TodayRegister) =>
    `${sectionLabel(r.sectionId)} · ${r.period ? `${c('periodN', { n: r.period })}${r.subjectId ? ` · ${subjectShort(r.subjectId)}` : ''}` : t('dailyRegister')}`

  const item = (r: TodayRegister, meta?: string) => (
    <DropdownMenuItem key={`${r.sectionId}:${r.period ?? 0}`} onSelect={() => navigate(takeRegisterUrl(r))}>
      <span className="min-w-0 flex-1 truncate">{label(r)}</span>
      {meta && <span className="shrink-0 text-xs text-ink3">{meta}</span>}
    </DropdownMenuItem>
  )

  const groups =
    target.kind === 'choose'
      ? [
          { key: 'due', title: t('takeAtt.due'), items: target.due.map((r) => item(r, r.startTime && formatTime(r.startTime))) },
          { key: 'later', title: t('takeAtt.later'), items: target.later.map((r) => item(r, r.startTime && t('takeAtt.startsAt', { time: formatTime(r.startTime) }))) },
          { key: 'marked', title: t('takeAtt.markedGroup'), items: target.marked.map((r) => item(r, t('history.marked'))) },
          { key: 'optional', title: t('takeAtt.offDayGroup'), items: target.optional.map((r) => item(r)) },
        ].filter((g) => g.items.length)
      : []

  return (
    <div className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-card border border-line bg-paper px-4 py-3">
      <p className="text-sm text-ink2" aria-live="polite">
        {dueCount ? t('takeAtt.dueCount', { count: dueCount }) : registers.some((r) => r.offDay) ? t('takeAtt.offDay') : t('takeAtt.noneDue')}
      </p>
      {target.kind === 'open' ? (
        <Button onClick={() => navigate(takeRegisterUrl(target.register))}>
          <CalendarCheck />
          {t('takeAtt.button')}
          <span className="sr-only">: {label(target.register)}</span>
        </Button>
      ) : (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button disabled={!groups.length}>
              <CalendarCheck />
              {t('takeAtt.button')}
              <ChevronDown />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-72">
            {groups.map((g, i) => (
              <DropdownMenuGroup key={g.key}>
                {i > 0 && <DropdownMenuSeparator />}
                <DropdownMenuLabel className="text-xs font-semibold text-ink3">{g.title}</DropdownMenuLabel>
                {g.items}
              </DropdownMenuGroup>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </div>
  )
}
