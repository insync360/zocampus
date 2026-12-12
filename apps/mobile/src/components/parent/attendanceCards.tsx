import { useCallback, useEffect, useRef } from 'react'
import { Pressable, ScrollView, StyleSheet, useWindowDimensions, View, type ScrollViewInstance } from 'react-native'
import { attendanceBand, type ApiLeaveRequest, type ApiStudentDay } from '@shared/attendance-office'
import { formatMonthYear, monthName, type FormatLang } from '@shared/format'
import type { summariseMonth } from '../../data/attendance'
import { useT } from '../../i18n'
import { pColors, pRadii, pSizes, pSpace } from '../../parentTheme'
import { GlassCard, iconFor, PButton, PText, StatusPill } from '../../ui/parent'
import { LEGEND } from '../MonthCalendar'
import { PLegend, PMonthCalendar } from './attendanceCalendar'
import { PEmptyState } from './homeEmpty'
import { PUpdatedAt } from './homeUpdatedAt'

type Summary = ReturnType<typeof summariseMonth>

/**
 * The attendance export's month card (card-action): the month and "Updated", the month's band pill, its percentage,
 * four tiles (working, present, absent, late) and "Apply leave".
 */
export function MonthSummaryCard({
  month,
  lang,
  summary,
  updatedAt,
  onApplyLeave,
}: {
  month: string
  lang: FormatLang
  summary: Summary
  updatedAt: number
  onApplyLeave: () => void
}) {
  const t = useT('parentCore')
  const c = useT('common')
  const band = summary.pct == null ? null : attendanceBand(summary.pct)
  const monthLabel = monthName(Number(month.slice(5, 7)) - 1, 'long', lang)
  const extras = [
    summary.halfDays ? t('att.plusHalfDays', { count: summary.halfDays }) : '',
    summary.onLeave ? t('att.onApprovedLeave', { count: summary.onLeave }) : '',
  ].filter(Boolean)
  return (
    <GlassCard style={styles.card}>
      <View style={styles.head}>
        <View style={styles.grow}>
          <PText variant="titleLg" accessibilityRole="header">
            {formatMonthYear(month, lang)}
          </PText>
          <PUpdatedAt at={updatedAt} />
        </View>
        {band ? (
          <StatusPill tone={band} dot label={t(`att.band.${band}`)} />
        ) : (
          <StatusPill tone="info" label={t('att.noRecords')} />
        )}
      </View>
      <PText variant="display" tabular>
        {summary.pct == null ? '—' : `${summary.pct}%`}
      </PText>
      <View style={styles.tiles}>
        <Tile
          tone="plain"
          label={t('att.workingDays')}
          value={summary.working}
          sub={t('att.inMonth', { month: monthLabel })}
        />
        <Tile
          tone="good"
          label={c('att.present')}
          value={summary.present}
          sub={summary.halfDays ? t('att.plusHalfDays', { count: summary.halfDays }) : t('att.fullDays')}
        />
        <Tile
          tone="bad"
          label={c('att.absent')}
          value={summary.absent + summary.onLeave}
          sub={summary.onLeave ? t('att.onApprovedLeave', { count: summary.onLeave }) : t('att.daysMissed')}
        />
        <Tile tone="warn" label={c('att.late')} value={summary.late} sub={t('att.afterBell')} />
      </View>
      {extras.length ? (
        <PText variant="bodySm" tone="variant">
          {extras.join(' · ')}
        </PText>
      ) : null}
      <PButton label={t('applyLeave')} icon={iconFor('event_available')} onPress={onApplyLeave} />
    </GlassCard>
  )
}

/** The export's tiles: the plain one on surface-container-low, the others on their status container at half strength. */
const TILE = {
  plain: { bg: pColors.surfaceContainerLow, fg: pColors.onSurface, label: pColors.onSurfaceVariant },
  good: { bg: 'rgba(197,241,131,0.5)', fg: pColors.onSecondaryContainer, label: pColors.onSecondaryContainer },
  bad: { bg: 'rgba(255,218,214,0.5)', fg: pColors.onErrorContainer, label: pColors.onErrorContainer },
  warn: { bg: 'rgba(255,219,206,0.5)', fg: pColors.onTertiaryContainer, label: pColors.onTertiaryContainer },
} as const

/** A month tile's narrowest width at font scale 1: four fit across a 360 dp phone. */
export const TILE_MIN = 60

function Tile({ tone, label, value, sub }: { tone: keyof typeof TILE; label: string; value: number; sub: string }) {
  const p = TILE[tone]
  const { fontScale } = useWindowDimensions()
  const minWidth = Math.round(TILE_MIN * Math.max(1, fontScale))
  return (
    <View
      style={[styles.tile, { backgroundColor: p.bg, minWidth }]}
      accessible
      accessibilityLabel={`${label}: ${value}, ${sub}`}
    >
      <PText variant="headline" style={{ color: p.fg }} tabular>
        {String(value)}
      </PText>
      <PText variant="labelSm" style={[styles.center, { color: p.label }]}>
        {label}
      </PText>
    </View>
  )
}

/** The export's month strip and calendar card: the months as chips, the grid, the empty month and the legend. */
export function CalendarCard({
  months,
  month,
  current,
  today,
  lang,
  childName,
  days,
  leaves,
  holidays,
  selected,
  working,
  onMonth,
  onSelect,
}: {
  months: readonly string[]
  month: string
  current: string
  today: string
  lang: FormatLang
  childName: string
  days: readonly ApiStudentDay[]
  leaves: readonly ApiLeaveRequest[]
  holidays: ReadonlyMap<string, string>
  selected: string | null
  working: number
  onMonth: (m: string | null) => void
  onSelect: (iso: string) => void
}) {
  const t = useT('parentCore')
  // The strip keeps the chosen month in view: each chip records where it sits, and whenever the month changes (or the
  // chips are first laid out) the strip scrolls so that chip shows, centred where it can be.
  const strip = useRef<ScrollViewInstance>(null)
  const chipX = useRef<Record<string, { x: number; width: number }>>({})
  const stripWidth = useRef(0)
  const scrollToMonth = useCallback((m: string, animated: boolean) => {
    const chip = chipX.current[m]
    if (!chip) return
    strip.current?.scrollTo({ x: Math.max(0, chip.x + chip.width / 2 - stripWidth.current / 2), animated })
  }, [])
  useEffect(() => scrollToMonth(month, true), [month, scrollToMonth])
  return (
    <GlassCard style={styles.card}>
      <ScrollView
        ref={strip}
        testID="month-strip"
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={styles.months}
        onLayout={(e) => {
          stripWidth.current = e.nativeEvent.layout.width
          scrollToMonth(month, false)
        }}
      >
        <View accessibilityRole="radiogroup" accessibilityLabel={t('native.attendance.months')} style={styles.monthRow}>
          {months.map((m) => {
            const on = m === month
            return (
              <Pressable
                key={m}
                accessibilityRole="radio"
                accessibilityLabel={formatMonthYear(m, lang)}
                accessibilityState={{ checked: on }}
                onPress={() => onMonth(m)}
                onLayout={(e) => {
                  const { x, width } = e.nativeEvent.layout
                  chipX.current[m] = { x, width }
                  if (m === month) scrollToMonth(m, false)
                }}
                testID={`month-chip-${m}`}
                style={({ pressed }) => [styles.month, on && styles.monthOn, pressed && styles.pressed]}
              >
                <PText variant="label" tone={on ? 'inverse' : 'variant'}>
                  {monthName(Number(m.slice(5, 7)) - 1, 'short', lang)}
                </PText>
              </Pressable>
            )
          })}
        </View>
      </ScrollView>
      <View accessibilityLabel={t('cal.gridLabel', { month: formatMonthYear(month, lang) })}>
        <PMonthCalendar
          month={month}
          today={today}
          days={days}
          leaves={leaves}
          holidays={holidays}
          selected={selected}
          onSelect={onSelect}
          lang={lang}
        />
      </View>
      {working === 0 ? (
        <PEmptyState
          title={t('cal.emptyTitle')}
          description={t('cal.emptyDesc', { name: childName, month: formatMonthYear(month, lang) })}
          action={
            month === current
              ? undefined
              : { label: t('cal.goTo', { month: formatMonthYear(current, lang) }), onPress: () => onMonth(null) }
          }
        />
      ) : null}
      <PLegend kinds={LEGEND} label={t('cal.legend')} />
    </GlassCard>
  )
}

const styles = StyleSheet.create({
  card: { gap: pSpace.lg },
  head: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: pSpace.md },
  grow: { flex: 1, minWidth: 0 },
  // Four across as the export, also on a 360 dp phone (272 dp inside the card: 4 × 60 + 3 gaps of 8); the minimum
  // width grows with the font scale (TILE_MIN × fontScale), so only at a larger font do they wrap two by two.
  tiles: { flexDirection: 'row', flexWrap: 'wrap', gap: pSpace.sm },
  tile: {
    flexGrow: 1,
    flexBasis: '22%',
    alignItems: 'center',
    gap: pSpace.xs,
    paddingVertical: pSpace.md,
    paddingHorizontal: pSpace.sm,
    borderRadius: pRadii.md,
  },
  center: { textAlign: 'center' },
  months: { paddingBottom: pSpace.xs },
  monthRow: { flexDirection: 'row', gap: pSpace.sm },
  month: {
    minHeight: pSizes.control,
    minWidth: pSizes.control,
    paddingHorizontal: pSpace.md,
    borderRadius: pRadii.full,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: pColors.surfaceContainer,
  },
  monthOn: { backgroundColor: pColors.inverseSurface },
  pressed: { opacity: 0.85 },
})
