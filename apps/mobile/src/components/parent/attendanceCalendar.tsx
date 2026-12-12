import { Pressable, StyleSheet, View } from 'react-native'
import type { ApiLeaveRequest, ApiStudentDay, DayDot, DayKind } from '@shared/attendance-office'
import { formatDate, parseISODate, weekdayName, type FormatLang } from '@shared/format'
import { dayKindFor, monthCells } from '../../data/attendance'
import { pColors, pRadii, pSizes, pSpace } from '../../parentTheme'
import { PText } from '../../ui/parent'
import { dotOf, useDayLabel } from '../dayKind'

/** Monday first (0 is Sunday in weekdayName). */
const WEEK = [1, 2, 3, 4, 5, 6, 0] as const

/**
 * A day's dot in the parent palette: present secondary (green), absent error, late tertiary (clay), approved leave
 * primary-container (violet), holiday outline-variant. The staff calendar keeps dayKind.ts's DOT_COLOR.
 */
export const P_DOT_COLOR: Record<Exclude<DayDot, 'halfday'>, string> = {
  good: pColors.secondary,
  bad: pColors.error,
  warn: pColors.tertiary,
  leave: pColors.primaryContainer,
  holiday: pColors.outline, // ≥3:1 on the card (outlineVariant was ~1.6:1)
}

export function PDot({ kind, size = 8, testID }: { kind: DayKind; size?: number; testID?: string }) {
  const dot = dotOf(kind)
  const round = { width: size, height: size, borderRadius: size / 2 }
  if (dot === 'halfday') {
    // A half-filled green dot: the left half is solid.
    return (
      <View
        testID={testID}
        accessible={false}
        style={[round, { borderWidth: 1, borderColor: pColors.secondary, overflow: 'hidden' }]}
      >
        <View style={{ width: size / 2, height: size, backgroundColor: pColors.secondary }} />
      </View>
    )
  }
  return <View testID={testID} accessible={false} style={[round, { backgroundColor: P_DOT_COLOR[dot] }]} />
}

export interface PMonthCalendarProps {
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

/**
 * The attendance export's month grid: Monday first, label-sm weekday heads, today filled primary, the chosen day ringed.
 * A day with a register or a holiday has a status dot and can be tapped (48 dp); other days are read, not tapped.
 */
export function PMonthCalendar({
  month,
  today,
  days,
  leaves,
  holidays,
  selected,
  onSelect,
  lang,
}: PMonthCalendarProps) {
  const dayLabel = useDayLabel()
  const byDate = new Map(days.map((d) => [d.date, d]))
  const cells = monthCells(month)
  return (
    <View>
      <View style={styles.row}>
        {WEEK.map((d) => (
          <View key={d} style={styles.cell}>
            <PText variant="labelSm" tone="variant" style={styles.center}>
              {weekdayName(d, 'short', lang)}
            </PText>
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
            <View style={[styles.day, selected === iso && styles.selected]}>
              <View style={[styles.num, isToday && styles.today]}>
                <PText
                  variant={isToday ? 'label' : 'bodySm'}
                  tone={isToday ? 'onPrimary' : kind ? 'onSurface' : 'variant'}
                  style={styles.center}
                  tabular
                >
                  {date.getDate()}
                </PText>
              </View>
              {kind ? <PDot kind={kind} testID={`day-dot-${iso}`} /> : <View style={styles.noDot} />}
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
                  style={({ pressed }) => pressed && styles.pressed}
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

/** The legend under the grid: each day kind's dot and its name. */
export function PLegend({ kinds, label }: { kinds: readonly DayKind[]; label: string }) {
  const dayLabel = useDayLabel()
  return (
    <View style={styles.legend} accessibilityLabel={label}>
      {kinds.map((k) => (
        <View key={k} style={styles.legendItem}>
          <PDot kind={k} size={10} />
          <PText variant="bodySm" tone="variant">
            {dayLabel(k)}
          </PText>
        </View>
      ))}
    </View>
  )
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', flexWrap: 'wrap' },
  cell: { width: `${100 / 7}%`, padding: 2 },
  day: {
    minHeight: pSizes.control,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 2,
    paddingVertical: 2,
    borderRadius: pRadii.md,
    borderWidth: 2,
    borderColor: 'transparent',
  },
  num: { minWidth: 28, minHeight: 28, borderRadius: pRadii.full, alignItems: 'center', justifyContent: 'center' },
  today: { backgroundColor: pColors.primary },
  selected: { borderColor: pColors.primary, backgroundColor: pColors.surfaceContainerLow },
  pressed: { opacity: 0.7 },
  noDot: { width: 8, height: 8 },
  center: { textAlign: 'center' },
  legend: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: pSpace.md,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: pColors.outlineVariant,
    paddingTop: pSpace.md,
  },
  legendItem: { flexDirection: 'row', alignItems: 'center', gap: pSpace.xs + 2 },
})
