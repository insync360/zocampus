import { Pressable, StyleSheet, View } from 'react-native'
import { formatDate, formatDateLong, parseISODate, weekdayName } from '@shared/format'
import { addDays } from '../../data/today'
import { useT } from '../../i18n'
import { pColors, pRadii, pSpace } from '../../parentTheme'
import { usePrefs } from '../../store/prefs'
import { GlassCard, PButton, PText } from '../../ui/parent'
import { eventColours } from '../inbox/eventColours'
import { Loadable } from '../Loadable'
import type { FocusLoad } from './homeFocus'

export type WeekEntry = { id: string; title: string; date: string; endDate: string | null; type: string }

/** The event's dot: the calendar's own colour for its type, so Home and the Inbox calendar agree. */
const dotOf = (type: string) => eventColours(type).dot

/**
 * This week (the web's ThisWeek): today plus the next six days. Each day is a button that opens the Inbox calendar on
 * that day; a day with events shows a dot per event in its colour. Under the strip, each event once (on its first day in
 * the strip) as a row that opens the calendar on that day, or "Nothing scheduled this week." Then "Open calendar".
 */
export function WeekCard({
  today,
  entries,
  load,
  onPick,
}: {
  today: string
  entries: WeekEntry[]
  load: FocusLoad
  onPick: (iso: string) => void
}) {
  const t = useT('parentCore')
  const c = useT('common')
  const lang = usePrefs((s) => s.language)
  const days = Array.from({ length: 7 }, (_, i) => addDays(today, i))
  const last = days[6]!
  const on = (iso: string) => entries.filter((e) => e.date <= iso && iso <= (e.endDate ?? e.date))
  const kindOf = (type: string) => c(`event.${type}`)
  const listed = entries
    .filter((e) => e.date <= last && (e.endDate ?? e.date) >= today)
    .sort((a, b) => a.date.localeCompare(b.date))
  const dayLabel = (iso: string, count: number) => {
    const date = formatDateLong(parseISODate(iso), { year: false, lang })
    if (count === 0) return t('native.home.weekDayNone', { date })
    return count === 1 ? t('native.home.weekDayOne', { date }) : t('native.home.weekDayMany', { date, count })
  }
  return (
    <GlassCard style={styles.card}>
      <PText variant="titleLg" accessibilityRole="header">
        {t('home.week.title')}
      </PText>
      <Loadable status={load.status} error={load.error} retry={load.retry}>
        <View style={styles.body} testID="week-body">
          {/* All seven days fit the width. Each day's button fills its whole seventh (no gap between buttons: the
              visible gap is padding inside each), so the touch target is the full column, and 64 dp tall. */}
          <View style={styles.strip} testID="week-strip">
            {days.map((iso) => {
              const d = parseISODate(iso)
              const events = on(iso)
              const isToday = iso === today
              return (
                <Pressable
                  key={iso}
                  accessibilityRole="button"
                  accessibilityLabel={dayLabel(iso, events.length)}
                  accessibilityHint={t('native.home.weekDayHint')}
                  onPress={() => onPick(iso)}
                  testID={`week-day-${iso}`}
                  style={({ pressed }) => [styles.dayHit, pressed && styles.pressed]}
                >
                  <View style={[styles.day, isToday && styles.today]}>
                    <PText variant="labelSm" tone={isToday ? 'onPrimary' : 'variant'}>
                      {weekdayName(d.getDay(), 'short', lang)}
                    </PText>
                    <PText variant="label" tone={isToday ? 'onPrimary' : 'onSurface'} tabular>
                      {d.getDate()}
                    </PText>
                    <View style={styles.dots}>
                      {events.slice(0, 3).map((e) => (
                        <View
                          key={e.id}
                          testID={`week-dot-${iso}-${e.id}`}
                          style={[styles.dot, { backgroundColor: isToday ? pColors.onPrimary : dotOf(e.type) }]}
                        />
                      ))}
                    </View>
                  </View>
                </Pressable>
              )
            })}
          </View>

          {/* Below the strip, never over it: its own block with a rule and padding above. */}
          <View style={styles.below} testID="week-below">
            {listed.length ? (
              listed.map((e) => {
                const first = e.date < today ? today : e.date
                const when = formatDate(parseISODate(first), { lang })
                return (
                  <Pressable
                    key={e.id}
                    accessibilityRole="button"
                    accessibilityLabel={`${when} · ${e.title} (${kindOf(e.type)})`}
                    accessibilityHint={t('native.home.weekDayHint')}
                    onPress={() => onPick(first)}
                    style={({ pressed }) => [styles.row, pressed && styles.pressed]}
                  >
                    <View style={[styles.rowDot, { backgroundColor: dotOf(e.type) }]} />
                    <View style={styles.grow}>
                      <PText variant="title">{e.title}</PText>
                      <PText variant="bodySm" tone="variant">
                        {`${when} · ${kindOf(e.type)}`}
                      </PText>
                    </View>
                  </Pressable>
                )
              })
            ) : (
              <PText variant="body" tone="variant" testID="week-empty">
                {t('native.home.weekEmpty')}
              </PText>
            )}
            <PButton
              tone="secondary"
              label={t('native.home.weekOpenCalendar')}
              onPress={() => onPick(today)}
              testID="week-open-calendar"
            />
          </View>
        </View>
      </Loadable>
    </GlassCard>
  )
}

const styles = StyleSheet.create({
  card: { gap: pSpace.md },
  body: { gap: pSpace.md },
  // The buttons' 2 dp side padding makes the 4 dp gap; the strip's -2 dp margin keeps the outer edges aligned.
  strip: { flexDirection: 'row', marginHorizontal: -2 },
  dayHit: { flex: 1, minWidth: 0, minHeight: 64, paddingHorizontal: 2 },
  day: {
    flex: 1,
    minHeight: 64,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 2,
    paddingVertical: pSpace.sm,
    borderRadius: pRadii.lg,
    backgroundColor: pColors.surfaceContainerLow,
  },
  today: { backgroundColor: pColors.primary },
  pressed: { opacity: 0.8 },
  dots: { flexDirection: 'row', gap: 2, minHeight: 6 },
  dot: { width: 6, height: 6, borderRadius: 3 },
  below: {
    gap: pSpace.sm,
    paddingTop: pSpace.md,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: pColors.outlineVariant,
  },
  row: { flexDirection: 'row', alignItems: 'center', gap: pSpace.md, minHeight: 48, paddingVertical: pSpace.xs },
  rowDot: { width: 10, height: 10, borderRadius: 5 },
  grow: { flex: 1, minWidth: 0 },
})
