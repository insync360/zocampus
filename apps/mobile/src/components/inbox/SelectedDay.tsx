import { StyleSheet, View } from 'react-native'
import type { ApiCalendarEntry } from '@shared/circulars'
import { formatDateLong, parseISODate } from '@shared/format'
import { useT } from '../../i18n'
import { pColors, pRadii, pSpace } from '../../parentTheme'
import { usePrefs } from '../../store/prefs'
import { GlassCard, PText } from '../../ui/parent'
import { eventColours } from './eventColours'

/**
 * The day a link opened the calendar on (Home's week strip): its long date, then every event on it (multi-day events
 * included), or "Nothing scheduled on {date}." It sits above the month's agenda, so the asked-for day is seen first.
 */
export function SelectedDay({ day, entries }: { day: string; entries: ApiCalendarEntry[] }) {
  const t = useT('parentInbox')
  const c = useT('common')
  const lang = usePrefs((s) => s.language)
  const date = formatDateLong(parseISODate(day), { year: false, lang })
  const events = entries.filter((e) => e.date <= day && day <= (e.endDate ?? e.date))
  return (
    <GlassCard padding="lg" style={styles.card} testID="calendar-selected-day">
      <PText variant="title" accessibilityRole="header">
        {date}
      </PText>
      {events.length ? (
        events.map((e) => {
          const colour = eventColours(e.type)
          return (
            <View key={e.id} style={styles.event}>
              <View style={[styles.pill, { backgroundColor: colour.bg }]}>
                <View style={[styles.dot, { backgroundColor: colour.dot }]} />
                <PText variant="labelSm" style={{ color: colour.fg }}>
                  {c(`event.${e.type}`)}
                </PText>
              </View>
              <PText variant="body">{e.title}</PText>
            </View>
          )
        })
      ) : (
        <PText variant="body" tone="variant">
          {t('calendar.nothingOn', { date })}
        </PText>
      )}
    </GlassCard>
  )
}

const styles = StyleSheet.create({
  card: { gap: pSpace.sm, borderWidth: 2, borderColor: pColors.primary },
  event: { gap: pSpace.xs },
  pill: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'flex-start',
    gap: pSpace.xs,
    borderRadius: pRadii.full,
    paddingHorizontal: pSpace.md,
    paddingVertical: pSpace.xs,
  },
  dot: { width: 6, height: 6, borderRadius: 3 },
})
