import { Pressable, StyleSheet, View } from 'react-native'
import type { ApiLeaveRequest, ApiStudentDay, DayKind } from '@shared/attendance-office'
import { formatDate, parseISODate, weekdayName, type FormatLang } from '@shared/format'
import { dayKindFor, monthCells } from '../data/attendance'
import { colors, radii } from '../theme'
import { Text, useRoleAccent } from '../ui'
import { DOT_COLOR, dotOf, useDayLabel } from './dayKind'

/** Monday first (0 is Sunday in weekdayName). */
const WEEK = [1, 2, 3, 4, 5, 6, 0] as const
export const LEGEND: DayKind[] = ['present', 'absent', 'late', 'leave', 'halfday', 'holiday']

export function Dot({ kind, size = 10, testID }: { kind: DayKind; size?: number; testID?: string }) {
  const dot = dotOf(kind)
  if (dot === 'halfday') {
    // A half-filled green dot: the left half is solid.
    return (
      <View
        testID={testID}
        accessible={false}
        style={{
          width: size,
          height: size,
          borderRadius: size / 2,
          borderWidth: 1,
          borderColor: colors.good,
          overflow: 'hidden',
        }}
      >
        <View style={{ width: size / 2, height: size, backgroundColor: colors.good }} />
      </View>
    )
  }
  return (
    <View
      testID={testID}
      accessible={false}
      style={{ width: size, height: size, borderRadius: size / 2, backgroundColor: DOT_COLOR[dot] }}
    />
  )
}

export interface MonthCalendarProps {
  /** "2026-12" */
  month: string
  today: string
  days: readonly ApiStudentDay[]
  leaves: readonly ApiLeaveRequest[]
  holidays: ReadonlyMap<string, string>
  selected: string | null
  onSelect: (iso: string) => void
  lang: FormatLang
}

/** One month as a Monday-first grid. A day with a register or a holiday has a coloured dot and can be tapped. */
export function MonthCalendar({ month, today, days, leaves, holidays, selected, onSelect, lang }: MonthCalendarProps) {
  const accent = useRoleAccent()
  const dayLabel = useDayLabel()
  const byDate = new Map(days.map((d) => [d.date, d]))
  const cells = monthCells(month)
  return (
    <View>
      <View style={styles.row}>
        {WEEK.map((d) => (
          <View key={d} style={styles.cell}>
            <Text variant="caption" tone="ink3" style={styles.center}>
              {weekdayName(d, 'short', lang)}
            </Text>
          </View>
        ))}
      </View>
      <View style={styles.row}>
        {cells.map((iso, i) => {
          if (!iso) return <View key={`blank-${i}`} style={styles.cell} />
          const kind = dayKindFor(iso, byDate.get(iso), leaves, holidays.has(iso), today)
          const date = parseISODate(iso)
          const isToday = iso === today
          const name = formatDate(date, { lang })
          const inner = (
            <View
              style={[
                styles.day,
                isToday && { borderColor: accent, borderWidth: 2 },
                selected === iso && styles.selected,
              ]}
            >
              <Text variant="label" tone={kind ? 'ink' : 'ink3'} style={styles.center}>
                {date.getDate()}
              </Text>
              {kind ? <Dot kind={kind} testID={`day-dot-${iso}`} /> : <View style={styles.noDot} />}
            </View>
          )
          return (
            <View key={iso} style={styles.cell}>
              {kind ? (
                <Pressable
                  testID={`day-${iso}`}
                  accessibilityRole="button"
                  accessibilityLabel={`${name}, ${dayLabel(kind)}`}
                  accessibilityState={{ selected: selected === iso }}
                  onPress={() => onSelect(iso)}
                >
                  {inner}
                </Pressable>
              ) : (
                <View testID={`day-${iso}`} accessible accessibilityLabel={name}>
                  {inner}
                </View>
              )}
            </View>
          )
        })}
      </View>
    </View>
  )
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', flexWrap: 'wrap' },
  cell: { width: `${100 / 7}%`, padding: 2 },
  day: {
    minHeight: 48,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 4,
    borderRadius: radii.control,
    borderWidth: 1,
    borderColor: 'transparent',
  },
  selected: { backgroundColor: colors.paper2, borderColor: colors.line },
  noDot: { width: 10, height: 10 },
  center: { textAlign: 'center' },
})
