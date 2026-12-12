import { StyleSheet, View } from 'react-native'
import { gradeVariantFor } from '@shared/exams'
import type { LatestMarks } from '../../data/home'
import { useT } from '../../i18n'
import { pColors, pRadii, pSpace } from '../../parentTheme'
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
})
