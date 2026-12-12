import { StyleSheet, View } from 'react-native'
import { gradeVariantFor } from '@shared/exams'
import { formatDate, parseISODate, weekdayName } from '@shared/format'
import type { LatestMarks } from '../../data/home'
import { addDays } from '../../data/today'
import { useT } from '../../i18n'
import { pColors, pRadii, pSpace } from '../../parentTheme'
import { usePrefs } from '../../store/prefs'
import { GlassCard, PButton, PText, StatusPill } from '../../ui/parent'
import { Loadable } from '../Loadable'
import type { FocusLoad } from './homeFocus'
import { PEmptyState } from './homeEmpty'

/**
 * The latest marks (home_dashboard's marks card): the exam, its total line and grade pill, then a tile per subject
 * (name, marks, grade), and "See all" into Learning's Marks.
 */
export function MarksCard({
  latest,
  load,
  onOpen,
  onOpenLearning,
}: {
  latest: LatestMarks | null | undefined
  load: FocusLoad
  onOpen: () => void
  onOpenLearning: () => void
}) {
  const t = useT('parentCore')
  const c = useT('common')
  const card = latest?.card
  return (
    <GlassCard style={styles.card}>
      <PText variant="label" tone="variant" accessibilityRole="header">
        {t('home.marks.title')}
      </PText>
      <Loadable status={load.status} error={load.error} retry={load.retry}>
        {latest && card ? (
          <View style={styles.rows}>
            <View style={styles.head}>
              <View style={styles.grow}>
                <PText variant="titleLg">{latest.exam.name}</PText>
                {card.totalMax > 0 ? (
                  <View style={styles.totalLine}>
                    <PText variant="labelSm" tone="variant">
                      {c('total')}
                    </PText>
                    <PText variant="bodySm" tone="variant" tabular>
                      {`${card.total}/${card.totalMax}${card.pct != null ? ` · ${Math.round(card.pct)}%` : ''}`}
                    </PText>
                  </View>
                ) : null}
              </View>
              {/* The grade's tone follows the school's scheme, as on Learning's Marks: not always green. */}
              {card.grade ? <StatusPill tone={gradeVariantFor(latest.scheme, card.grade)} label={card.grade} /> : null}
            </View>
            <View style={styles.grid}>
              {card.subjects.map((s) => (
                <View key={s.subjectId} style={styles.tile}>
                  <PText variant="labelSm" tone="variant">
                    {s.name}
                  </PText>
                  <PText variant="title" tabular>
                    {s.absent
                      ? c('att.absent')
                      : s.marks == null
                        ? t('home.marks.notEntered')
                        : `${s.marks}/${s.maxMarks}`}
                  </PText>
                  {s.grade ? (
                    <PText variant="labelSm" tone="primary">
                      {s.grade}
                    </PText>
                  ) : null}
                </View>
              ))}
            </View>
            <PButton tone="secondary" label={c('seeAll')} onPress={onOpen} />
          </View>
        ) : (
          <PEmptyState
            title={t('home.marks.emptyTitle')}
            description={t('home.marks.emptyDescription')}
            action={{ label: t('home.marks.emptyAction'), onPress: onOpenLearning }}
          />
        )}
      </Loadable>
    </GlassCard>
  )
}

/** The calendar's event colours in the parent palette (holiday, exam, PTM, event, fee due). */
const EVENT_DOT: Record<string, string> = {
  holiday: pColors.outline,
  exam: pColors.primary,
  ptm: pColors.tertiary,
  event: pColors.secondary,
  fee_due: pColors.error,
}

type WeekEntry = { id: string; title: string; date: string; endDate: string | null; type: string }

/**
 * This week (no export: drawn as the attendance calendar): today plus the next six days, today filled primary, a dot
 * per event, and each event listed once on its first day in the strip.
 */
export function WeekCard({ today, entries, load }: { today: string; entries: WeekEntry[]; load: FocusLoad }) {
  const t = useT('parentCore')
  const c = useT('common')
  const lang = usePrefs((s) => s.language)
  const days = Array.from({ length: 7 }, (_, i) => addDays(today, i))
  const on = (iso: string) => entries.filter((e) => e.date <= iso && iso <= (e.endDate ?? e.date))
  const kindOf = (type: string) => c(`event.${type}`)
  const listed = entries
    .filter((e) => e.date <= days[6]! && (e.endDate ?? e.date) >= today)
    .sort((a, b) => a.date.localeCompare(b.date))
  return (
    <GlassCard style={styles.card}>
      <PText variant="titleLg" accessibilityRole="header">
        {t('home.week.title')}
      </PText>
      <Loadable status={load.status} error={load.error} retry={load.retry}>
        <View style={styles.rows}>
          <View style={styles.week}>
            {days.map((iso) => {
              const d = parseISODate(iso)
              const events = on(iso)
              const summary = events.map((e) => `${e.title} (${kindOf(e.type)})`).join(', ')
              const isToday = iso === today
              return (
                <View
                  key={iso}
                  accessible
                  accessibilityLabel={`${formatDate(d, { lang })}: ${summary || t('home.week.nothing')}`}
                  style={[styles.day, isToday && styles.today]}
                >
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
                        style={[
                          styles.dot,
                          { backgroundColor: isToday ? pColors.onPrimary : (EVENT_DOT[e.type] ?? pColors.outline) },
                        ]}
                      />
                    ))}
                  </View>
                </View>
              )
            })}
          </View>
          {listed.length ? (
            listed.map((e) => (
              <PText key={e.id} variant="body">
                {`${formatDate(parseISODate(e.date < today ? today : e.date), { lang })} · ${e.title} (${kindOf(e.type)})`}
              </PText>
            ))
          ) : (
            <PText variant="body" tone="variant">
              {t('native.home.weekEmpty')}
            </PText>
          )}
        </View>
      </Loadable>
    </GlassCard>
  )
}

const styles = StyleSheet.create({
  totalLine: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'baseline', columnGap: pSpace.xs },
  card: { gap: pSpace.md },
  rows: { gap: pSpace.md },
  head: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: pSpace.md },
  grow: { flex: 1, minWidth: 0 },
  // grid-cols-3 tiles; at a large font they wrap.
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: pSpace.sm },
  tile: {
    flexGrow: 1,
    flexBasis: '30%',
    minWidth: 88,
    gap: pSpace.xs,
    padding: pSpace.md,
    borderRadius: pRadii.md,
    backgroundColor: pColors.surfaceContainerLow,
  },
  week: { flexDirection: 'row', gap: pSpace.xs },
  day: {
    flex: 1,
    alignItems: 'center',
    gap: 2,
    paddingVertical: pSpace.sm,
    borderRadius: pRadii.lg,
    backgroundColor: pColors.surfaceContainerLow,
  },
  today: { backgroundColor: pColors.primary },
  dots: { flexDirection: 'row', gap: 2, height: 6 },
  dot: { width: 6, height: 6, borderRadius: 3 },
})
