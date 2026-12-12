// The section's timetable for the selected child: a day picker (this week and next, Monday to Saturday) and that day's
// periods, with a "Now" marker on the period in progress. "Now" and "today" come from the school's clock in India
// (the server's date when GET /v1/me gave it), checked again every 30 seconds while the tab is open.
import { useEffect, useMemo, useState } from 'react'
import { Pressable, ScrollView, StyleSheet, View, type ScrollViewInstance } from 'react-native'
import { formatDate, formatTime, parseISODate, weekdayName } from '@shared/format'
import { periodAt, weekRange, type SectionTimetable } from '@shared/timetable'
import type { Child } from '../../data/children'
import { useSectionTimetable, useToday } from '../../data/learning'
import { useMe } from '../../data/me'
import { useT } from '../../i18n'
import { dateOfDay, istNow } from '../../learning/rules'
import { usePrefs } from '../../store/prefs'
import { pColors, pRadii, pShadow, pSizes, pSpace } from '../../parentTheme'
import { Chip, GlassCard, PText, StatusPill } from '../../ui/parent'
import { useScrollTopOnBlur } from '../../ui/parent/useScrollTopOnBlur'
import { Loadable } from '../Loadable'
import { LearningEmpty, useLearningContent, useReportUpdatedAt, type LearningUpdatedAt } from '../parent/learningLayout'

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

export function TimetableTab({ child, onUpdatedAt }: { child: Child; onUpdatedAt?: LearningUpdatedAt }) {
  const t = useT('parentLearn')
  const content = useLearningContent()
  const scrollRef = useScrollTopOnBlur<ScrollViewInstance>()
  const today = useToday()
  const now = useSchoolNow()
  const query = useSectionTimetable(child.id, child.sectionId, today)
  useReportUpdatedAt(onUpdatedAt, child.sectionId ? query.dataUpdatedAt : 0)
  return (
    <ScrollView ref={scrollRef} contentContainerStyle={content}>
      {!child.sectionId ? (
        <LearningEmpty
          title={t('timetable.empty.title')}
          description={t('native.learning.tt.noSection', { name: child.name })}
        />
      ) : (
        <Loadable status={query.status} error={query.error} retry={() => void query.refetch()}>
          {query.data ? <TimetableWeek data={query.data} now={now} /> : null}
        </Loadable>
      )}
    </ScrollView>
  )
}

/** The day picker and the chosen day's periods. `now` is the school's date and time (a prop, so tests fix it). */
export function TimetableWeek({ data, now }: { data: SectionTimetable; now: SchoolNow }) {
  const t = useT('parentLearn')
  const c = useT('common')
  const lang = usePrefs((s) => s.language)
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
    return <LearningEmpty title={t('timetable.empty.title')} description={t('timetable.empty.description')} />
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
          <Chip
            key={w}
            role="radio"
            selected={week === w}
            label={w === 0 ? t('native.learning.tt.thisWeek') : t('native.learning.tt.nextWeek')}
            onPress={() => setWeek(w)}
          />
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
              style={[styles.day, selected ? styles.daySelected : [styles.dayOff, pShadow.soft]]}
            >
              <PText
                variant="labelSm"
                style={{ color: selected ? pColors.inverseOnSurface : pColors.onSurfaceVariant }}
              >
                {weekdayName(d, 'short', lang)}
              </PText>
              <PText
                variant="labelLg"
                tabular
                style={{ color: selected ? pColors.inverseOnSurface : pColors.onSurface }}
              >
                {Number(iso.slice(8, 10))}
              </PText>
              {isToday ? (
                <View
                  style={[styles.dot, { backgroundColor: selected ? pColors.inverseOnSurface : pColors.primary }]}
                  accessible={false}
                />
              ) : null}
            </Pressable>
          )
        })}
      </View>

      {slots.length === 0 ? (
        <LearningEmpty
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
            <GlassCard key={s.id} style={[styles.period, isNow && styles.periodNow]}>
              <View
                accessible
                accessibilityLabel={
                  isNow
                    ? t('native.learning.tt.nowA11y', { subject, n: s.period })
                    : `${t('native.learning.tt.period', { n: s.period })}, ${subject}, ${teacher}, ${time}`
                }
                style={styles.periodBody}
              >
                <View style={styles.time}>
                  <PText variant="label" tone="primary" tabular>
                    {start ? formatTime(start) : ''}
                  </PText>
                  {end ? (
                    <PText variant="labelSm" tone="variant" tabular>
                      {formatTime(end)}
                    </PText>
                  ) : null}
                </View>
                <View style={styles.grow}>
                  <PText variant="title">{subject}</PText>
                  <PText variant="bodySm" tone="variant">
                    {[teacher, roomText].filter(Boolean).join(' · ')}
                  </PText>
                </View>
                <View style={styles.pills}>
                  {isNow ? <StatusPill tone="good" dot label={c('now')} /> : null}
                  <StatusPill tone="neutral" label={t('native.learning.tt.period', { n: s.period })} />
                </View>
              </View>
            </GlassCard>
          )
        })
      )}
    </View>
  )
}

const styles = StyleSheet.create({
  block: { gap: pSpace.md },
  weeks: { flexDirection: 'row', flexWrap: 'wrap', gap: pSpace.sm },
  days: { flexDirection: 'row', gap: pSpace.xs },
  day: {
    flex: 1,
    minHeight: pSizes.control + 12,
    paddingVertical: pSpace.sm,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 2,
    borderRadius: pRadii.xl,
  },
  daySelected: { backgroundColor: pColors.inverseSurface },
  dayOff: { backgroundColor: pColors.surfaceContainerLowest },
  dot: { width: 5, height: 5, borderRadius: 3 },
  period: { padding: pSpace.lg },
  periodNow: { borderWidth: 2, borderColor: pColors.primary },
  periodBody: { flexDirection: 'row', alignItems: 'center', gap: pSpace.md },
  time: { minWidth: 64, gap: 2 },
  grow: { flex: 1, gap: 2 },
  pills: { alignItems: 'flex-end', gap: pSpace.xs },
})
