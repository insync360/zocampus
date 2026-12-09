// Today's registers for a teacher (the web's TakeAttendance useTodayRegisters, over the API): her own class's morning
// register and each period she teaches today, with whether each is marked. Teacher Today and the Attendance tab read
// the same hook, so both agree. The rules are shared/staff-today.ts.
import type { ApiRegisterSummary } from '@shared/attendance'
import { teacherPeriodsOn, todayRegisters, type TeacherPeriod, type TodayRegister } from '@shared/staff-today'
import type { TeacherTimetable } from '@shared/timetable'
import { weekdayOf } from '@shared/timetable'
import { holidayDates } from '../calendar'
import {
  registerTarget,
  useMySections,
  useMyTimetable,
  usePendingWrites,
  useRegisters,
  useUpcomingEvents,
} from './attendance'

export interface Labels {
  /** "10-A" */
  section: (id: string) => string
  /** "Maths" */
  subject: (id: string) => string
  /** A colleague's name (for "Sub for …"). */
  teacher: (id: string) => string
}

export function labelsFrom(
  timetable: TeacherTimetable | undefined,
  sections: readonly { id: string; label: string }[] | undefined,
): Labels {
  const sectionLabel = new Map<string, string>()
  for (const s of timetable?.sections ?? []) sectionLabel.set(s.id, `${s.className}-${s.sectionName}`)
  for (const s of sections ?? []) sectionLabel.set(s.id, s.label)
  const subjects = new Map((timetable?.subjects ?? []).map((s) => [s.id, s.shortName || s.name]))
  const teachers = new Map((timetable?.teachers ?? []).map((t) => [t.id, t.name]))
  return {
    section: (id) => sectionLabel.get(id) ?? '—',
    subject: (id) => subjects.get(id) ?? '',
    teacher: (id) => teachers.get(id) ?? '',
  }
}

/** A register summary for a section and period (null: the morning register) on a date. */
export function findRegister(
  list: readonly ApiRegisterSummary[] | undefined,
  sectionId: string,
  date: string,
  period: number | null | undefined,
) {
  return list?.find((r) => r.section.id === sectionId && r.date === date && r.period === (period ?? null))
}

export interface TodayRegistersState {
  status: 'pending' | 'error' | 'success'
  error: unknown
  refetch: () => void
  registers: TodayRegister[]
  periods: TeacherPeriod[]
  summaries: ApiRegisterSummary[]
  /** Saved on this phone, not sent yet: "sectionId:date:period|morning". */
  waiting: Set<string>
  labels: Labels
  timetable: TeacherTimetable | undefined
  schoolDay: boolean
}

export function useTodayRegisters(today: string | undefined, enabled = true): TodayRegistersState {
  const timetable = useMyTimetable(today, enabled)
  const sections = useMySections(enabled)
  const registers = useRegisters(today, today, enabled)
  const calendar = useUpcomingEvents(today)
  const pending = usePendingWrites()
  const waiting = new Set(pending.filter((i) => i.kind === 'register').map((i) => i.target))
  const labels = labelsFrom(timetable.data, sections.data)
  const holiday = today ? holidayDates(calendar.data ?? []).has(today) : false
  const schoolDay = Boolean(today) && weekdayOf(today!) !== 0 && !holiday
  const periods = timetable.data && today ? teacherPeriodsOn(timetable.data, today) : []
  const own = (sections.data ?? []).map((s) => s.id)
  const fallback = [...new Set([...(timetable.data?.slots ?? []).map((s) => s.sectionId), ...own])]
  const summaries = registers.data ?? []
  const list = today
    ? todayRegisters({
        schoolDay,
        ownSectionIds: own,
        fallbackSectionIds: fallback,
        periods: periods.map((p) => ({
          sectionId: p.sectionId,
          period: p.period,
          startTime: p.startTime,
          subjectId: p.subjectId,
        })),
        isMarked: (sectionId, period) =>
          Boolean(findRegister(summaries, sectionId, today, period)) ||
          waiting.has(registerTarget(sectionId, today, period)),
      })
    : []
  const queries = [timetable, sections, registers]
  const status = queries.some((q) => q.status === 'error')
    ? 'error'
    : queries.every((q) => q.status === 'success')
      ? 'success'
      : 'pending'
  return {
    status,
    error: queries.find((q) => q.error)?.error ?? null,
    refetch: () => queries.forEach((q) => void q.refetch()),
    registers: list,
    periods,
    summaries,
    waiting,
    labels,
    timetable: timetable.data,
    schoolDay,
  }
}
