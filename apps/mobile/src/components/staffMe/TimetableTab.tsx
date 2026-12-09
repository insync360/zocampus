import { StyleSheet, View } from 'react-native'
import { formatDate, formatTime, parseISODate, weekdayName } from '@shared/format'
import { addDaysIso, mondayOf, type TeacherTimetable } from '@shared/timetable'
import { useT } from '../../i18n'
import { usePrefs } from '../../store/prefs'
import { Card, EmptyState, Text } from '../../ui'
import { Pill } from '../Pill'

const DAYS = [1, 2, 3, 4, 5, 6] as const
const weekdayOf = (iso: string) => new Date(`${iso}T00:00:00Z`).getUTCDay()

interface Lesson {
  period: number
  time: string
  section: string
  subject: string
  room: string | null
  cover: string | null
}

/** The teacher's own week, Monday to Saturday, with the lessons they cover; today's day is marked. */
export function TimetableTab({ data, today }: { data: TeacherTimetable; today: string }) {
  const me = useT('me')
  const lang = usePrefs((s) => s.language)
  const monday = mondayOf(today)
  const sectionOf = (id: string) => {
    const s = data.sections.find((x) => x.id === id)
    return s ? `${s.className}-${s.sectionName}` : id
  }
  const subjectOf = (id: string) => {
    const s = data.subjects.find((x) => x.id === id)
    return s ? (s.shortName ?? s.name) : id
  }
  const timeOf = (period: number) => {
    const bell = data.bells.find((b) => b.period === period)
    return bell ? `${formatTime(bell.startTime)}–${formatTime(bell.endTime)}` : ''
  }

  const byDay = new Map<number, Lesson[]>()
  const add = (day: number, lesson: Lesson) => byDay.set(day, [...(byDay.get(day) ?? []), lesson])
  for (const s of data.slots) {
    add(s.day, {
      period: s.period,
      time: s.startTime ? `${formatTime(s.startTime)}–${formatTime(s.endTime)}` : timeOf(s.period),
      section: sectionOf(s.sectionId),
      subject: subjectOf(s.subjectId),
      room: s.room,
      cover: null,
    })
  }
  // The cover they give this week: dated, so it lands on its own day.
  for (const sub of data.substitutions) {
    if (sub.substituteId !== data.teacherId || sub.date < monday || sub.date > addDaysIso(monday, 6)) continue
    const day = weekdayOf(sub.date)
    const away = data.teachers.find((t) => t.id === sub.absentTeacherId)?.name ?? ''
    add(day, {
      period: sub.period,
      time: timeOf(sub.period),
      section: sectionOf(sub.sectionId),
      subject: subjectOf(sub.subjectId),
      room: null,
      cover: away,
    })
  }

  const count = data.slots.length
  if (count === 0) return <EmptyState title={me('tt.empty.title')} description={me('tt.empty.desc')} />
  return (
    <View style={{ gap: 12 }}>
      <Text variant="caption" tone="ink3">
        {me('native.staff.me.tt.week', { date: formatDate(parseISODate(monday), { lang }) })}
      </Text>
      {DAYS.map((day) => {
        const lessons = (byDay.get(day) ?? []).sort((a, b) => a.period - b.period)
        const date = addDaysIso(monday, day - 1)
        const isToday = date === today
        return (
          <Card key={day} style={{ gap: 8 }}>
            <View style={styles.between}>
              <Text variant="body" weight="bold" accessibilityRole="header">
                {`${weekdayName(day, 'long', lang)}, ${parseISODate(date).getDate()}`}
              </Text>
              {isToday ? <Pill tone="good">{me('native.staff.me.tt.today')}</Pill> : null}
            </View>
            {lessons.length === 0 ? (
              <Text variant="caption" tone="ink3">
                {me('native.staff.me.tt.noDay')}
              </Text>
            ) : (
              lessons.map((l, i) => (
                <View key={`${l.period}-${i}`} style={{ gap: 2 }}>
                  <Text variant="body" weight="semibold">
                    {`${me('native.staff.me.tt.period', { n: l.period })} · ${l.section} · ${l.subject}`}
                  </Text>
                  <Text variant="caption" tone="ink3">
                    {[l.time, l.room].filter(Boolean).join(' · ')}
                  </Text>
                  {l.cover !== null ? (
                    <Text variant="caption" tone="warn">
                      {me('native.staff.me.tt.cover', { name: l.cover })}
                    </Text>
                  ) : null}
                </View>
              ))
            )}
          </Card>
        )
      })}
    </View>
  )
}

const styles = StyleSheet.create({
  between: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
})
