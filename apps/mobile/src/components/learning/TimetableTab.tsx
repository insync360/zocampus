// The section's timetable for the selected child: a day picker (this week and next, Monday to Saturday) and that day's
// periods, with a "Now" marker on the period in progress. "Now" and "today" come from the school's clock in India
// (the server's date when GET /v1/me gave it), checked again every 30 seconds while the tab is open.
import { useEffect, useMemo, useState } from 'react'
import { Pressable, ScrollView, StyleSheet, View } from 'react-native'
import { formatDate, formatTime, parseISODate, weekdayName } from '@shared/format'
import { periodAt, weekRange, type SectionTimetable } from '@shared/timetable'
import type { Child } from '../../data/children'
import { useSectionTimetable, useToday } from '../../data/learning'
import { useMe } from '../../data/me'
import { useT } from '../../i18n'
import { dateOfDay, istNow } from '../../learning/rules'
import { usePrefs } from '../../store/prefs'
import { colors, radii, sizes } from '../../theme'
import { Card, EmptyState, Text, useRoleAccent } from '../../ui'
import { Loadable } from '../Loadable'
import { UpdatedAt } from '../UpdatedAt'
import { Pill } from './Pill'

export interface SchoolNow {
  date: string
  time: string
  /** 0 Sunday to 6 Saturday. */
  weekday: number
}

const DAYS = [1, 2, 3, 4, 5, 6] as const

/** The school's clock, refreshed every 30 seconds; the server's moment (GET /v1/me `now`) corrects a phone clock that is off. */
export function useSchoolNow(): SchoolNow {
  const me = useMe()
  const skew = me.data?.now && me.dataUpdatedAt ? Date.parse(me.data.now) - me.dataUpdatedAt : 0
  const [now, setNow] = useState(() => istNow(Date.now(), skew))
  useEffect(() => {
    setNow(istNow(Date.now(), skew))
    const timer = setInterval(() => setNow(istNow(Date.now(), skew)), 30_000)
    return () => clearInterval(timer)
  }, [skew])
  return now
}

export function TimetableTab({ child }: { child: Child }) {
  const t = useT('parentLearn')
  const today = useToday()
  const now = useSchoolNow()
  const query = useSectionTimetable(child.id, child.sectionId, today)
  if (!child.sectionId) {
    return (
      <EmptyState
        title={t('timetable.empty.title')}
        description={t('native.learning.tt.noSection', { name: child.name })}
      />
    )
  }
  return (
    <Loadable status={query.status} error={query.error} retry={() => void query.refetch()}>
      {query.data ? (
        <ScrollView contentContainerStyle={styles.content}>
          <UpdatedAt at={query.dataUpdatedAt} />
          <TimetableWeek data={query.data} now={now} />
        </ScrollView>
      ) : null}
    </Loadable>
  )
}

/** The day picker and the chosen day's periods. `now` is the school's date and time (a prop, so tests fix it). */
export function TimetableWeek({ data, now }: { data: SectionTimetable; now: SchoolNow }) {
  const t = useT('parentLearn')
  const c = useT('common')
  const lang = usePrefs((s) => s.language)
  const accent = useRoleAccent()
  const monday = weekRange(now.date).from
  // A Sunday opens on next week's Monday; any other day opens on itself.
  const [week, setWeek] = useState<0 | 1>(now.weekday === 0 ? 1 : 0)
  const [day, setDay] = useState<number>(now.weekday === 0 ? 1 : now.weekday)
  const weekMonday = week === 0 ? monday : dateOfDay(monday, 8)
  const date = dateOfDay(weekMonday, day)

  const slots = useMemo(
    () => data.slots.filter((s) => s.day === day).sort((a, b) => a.period - b.period),
    [data.slots, day],
  )
  const current = date === now.date ? periodAt(data.bells, now.time) : null

  if (data.slots.length === 0) {
    return <EmptyState title={t('timetable.empty.title')} description={t('timetable.empty.description')} />
  }

  const subjectName = (id: string) => data.subjects.find((s) => s.id === id)?.name ?? ''
  const teacherName = (id: string) => data.teachers.find((x) => x.id === id)?.name ?? ''
  const room = (r: string | null) => {
    if (!r) return null
    const m = /^Room\s+(\S+)$/.exec(r)
    return m ? t('room', { room: m[1] }) : r
  }

  return (
    <View style={styles.block}>
      <View style={styles.weeks} accessibilityRole="radiogroup">
        {([0, 1] as const).map((w) => (
          <Pressable
            key={w}
            accessibilityRole="radio"
            accessibilityState={{ checked: week === w }}
            accessibilityLabel={w === 0 ? t('native.learning.tt.thisWeek') : t('native.learning.tt.nextWeek')}
            onPress={() => setWeek(w)}
            style={[styles.week, week === w && { borderColor: accent }]}
          >
            <Text variant="label" tone={week === w ? 'accent' : 'ink3'} accent={accent}>
              {w === 0 ? t('native.learning.tt.thisWeek') : t('native.learning.tt.nextWeek')}
            </Text>
          </Pressable>
        ))}
      </View>

      <View style={styles.days} accessibilityRole="tablist">
        {DAYS.map((d) => {
          const iso = dateOfDay(weekMonday, d)
          const selected = d === day
          const isToday = iso === now.date
          const label = t('native.learning.tt.dayLabel', {
            weekday: weekdayName(d, 'long', lang),
            date: formatDate(parseISODate(iso), { lang }),
          })
          return (
            <Pressable
              key={d}
              accessibilityRole="tab"
              accessibilityLabel={isToday ? `${label}, ${c('today')}` : label}
              accessibilityState={{ selected }}
              onPress={() => setDay(d)}
              style={[styles.day, selected && { backgroundColor: accent, borderColor: accent }]}
            >
              <Text variant="caption" weight="bold" tone={selected ? 'onAccent' : 'ink2'}>
                {weekdayName(d, 'short', lang)}
              </Text>
              <Text variant="label" weight="bold" tone={selected ? 'onAccent' : 'ink'}>
                {Number(iso.slice(8, 10))}
              </Text>
              {isToday ? (
                <View style={[styles.dot, { backgroundColor: selected ? colors.paper : accent }]} accessible={false} />
              ) : null}
            </Pressable>
          )
        })}
      </View>

      {slots.length === 0 ? (
        <EmptyState
          title={t('native.learning.tt.none', { day: weekdayName(day, 'long', lang) })}
          description={t('native.learning.tt.noneBody')}
        />
      ) : (
        slots.map((s) => {
          const cover = data.substitutions.find(
            (x) => x.date === date && x.period === s.period && x.sectionId === s.sectionId,
          )
          const teacher = cover
            ? t('native.learning.tt.cover', { name: teacherName(cover.substituteId) })
            : teacherName(s.teacherId)
          const isNow = current === s.period
          const subject = subjectName(s.subjectId)
          const roomText = room(s.room)
          const start = s.startTime || data.bells.find((b) => b.period === s.period)?.startTime
          const end = s.endTime || data.bells.find((b) => b.period === s.period)?.endTime
          const time = start && end ? `${formatTime(start)} – ${formatTime(end)}` : ''
          return (
            <Card key={s.id} style={[styles.period, isNow && { borderColor: accent, borderWidth: 2 }]}>
              <View
                accessible
                accessibilityLabel={
                  isNow
                    ? t('native.learning.tt.nowA11y', { subject, n: s.period })
                    : `${t('native.learning.tt.period', { n: s.period })}, ${subject}, ${teacher}, ${time}`
                }
                style={styles.periodBody}
              >
                <View style={styles.line}>
                  <Text variant="caption" weight="bold" tone="ink3" style={styles.grow}>
                    {t('native.learning.tt.period', { n: s.period })}
                    {time ? ` · ${time}` : ''}
                  </Text>
                  {isNow ? <Pill variant="good" label={c('now')} /> : null}
                </View>
                <Text variant="heading">{subject}</Text>
                <Text variant="body" tone="ink2">
                  {[teacher, roomText].filter(Boolean).join(' · ')}
                </Text>
              </View>
            </Card>
          )
        })
      )}
    </View>
  )
}

const styles = StyleSheet.create({
  content: { gap: 12, paddingBottom: 24 },
  block: { gap: 12 },
  weeks: { flexDirection: 'row', gap: 8 },
  week: {
    minHeight: sizes.control,
    justifyContent: 'center',
    paddingHorizontal: 14,
    borderRadius: radii.control,
    borderWidth: 1,
    borderColor: colors.line,
    backgroundColor: colors.paper,
  },
  days: { flexDirection: 'row', gap: 6 },
  day: {
    flex: 1,
    minHeight: sizes.control + 8,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: radii.control,
    borderWidth: 1,
    borderColor: colors.line,
    backgroundColor: colors.paper,
  },
  dot: { width: 5, height: 5, borderRadius: 3, marginTop: 2 },
  period: { padding: 12 },
  periodBody: { gap: 2 },
  line: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 8 },
  grow: { flexGrow: 1, flexShrink: 1 },
})
