// The syllabus of one class-subject: where it stands against the plan (and "behind"), then its chapters; a chapter
// opens "Update progress".
import { useState } from 'react'
import { Pressable, StyleSheet, View } from 'react-native'
import { formatDayMonth, parseISODate } from '@shared/format'
import { isBehind, isStale, type ApiChapter, type ApiSyllabusPlan, type SyllabusPlanList } from '@shared/learning'
import { useT } from '../../i18n'
import { colors, radii, sizes } from '../../theme'
import { Card, EmptyState, Text, useRoleAccent } from '../../ui'
import { Pill } from '../learning/Pill'
import { gapVariant, statusVariant } from './bits'
import { ProgressSheet } from './ProgressSheet'

interface ClassSyllabusProps {
  plan: ApiSyllabusPlan | undefined
  label: string
  /** The figures' day and week (GET /v1/syllabus/plans), for "not updated this week". */
  days: Pick<SyllabusPlanList, 'today'>
}

const range = (c: Pick<ApiChapter, 'targetStart' | 'targetEnd'>) =>
  `${formatDayMonth(parseISODate(c.targetStart))} – ${formatDayMonth(parseISODate(c.targetEnd))}`

export function ClassSyllabus({ plan, label, days }: ClassSyllabusProps) {
  const t = useT('teacher')
  const accent = useRoleAccent()
  const [editing, setEditing] = useState<ApiChapter | null>(null)

  if (!plan) return <EmptyState title={t('syl.noPlan', { label })} description={t('syl.noPlanDesc')} />

  const behind = isBehind(plan.gap)
  const stale = isStale(plan.lastUpdated, days.today)
  const gapLabel =
    plan.gap > 0 ? t('gap.behind', { n: plan.gap }) : plan.gap < 0 ? t('gap.ahead', { n: -plan.gap }) : t('gap.onTrack')

  return (
    <View style={styles.list}>
      <Card style={styles.summary}>
        <View style={styles.pills}>
          <Pill variant={behind ? 'bad' : gapVariant(plan.gap)} label={gapLabel} />
          {stale ? <Pill variant="warn" label={t('native.staff.class.stale')} /> : null}
        </View>
        <Text variant="body" weight="semibold">
          {t('native.staff.class.progressNow', { actual: plan.actualPct, expected: plan.expectedPct })}
        </Text>
        <View
          style={styles.track}
          accessible
          accessibilityRole="progressbar"
          accessibilityValue={{ min: 0, max: 100, now: plan.actualPct }}
        >
          <View style={[styles.fill, { width: `${plan.actualPct}%`, backgroundColor: accent }]} />
          <View style={[styles.mark, { left: `${plan.expectedPct}%` }]} />
        </View>
      </Card>

      {plan.tracked || plan.chapters.length === 0 ? (
        <Text variant="body" tone="ink2">
          {t('native.staff.class.trackedNote')}
        </Text>
      ) : (
        plan.chapters.map((chapter) => {
          const overdue = chapter.status !== 'completed' && chapter.targetEnd < days.today
          return (
            <Pressable
              key={chapter.id}
              accessibilityRole="button"
              accessibilityLabel={`${chapter.position}. ${chapter.title}, ${t(`chapter.${chapter.status}`)}`}
              onPress={() => setEditing(chapter)}
              style={({ pressed }) => [styles.row, pressed && { opacity: 0.85 }]}
            >
              <View style={styles.rowText}>
                <Text variant="body" weight="semibold">
                  {chapter.title}
                </Text>
                <Text variant="caption" tone="ink3">
                  {`${range(chapter)} · ${chapter.progressPct}%`}
                </Text>
              </View>
              <View style={styles.rowPills}>
                {overdue ? <Pill variant="bad" label={t('overdue')} /> : null}
                <Pill variant={statusVariant(chapter.status)} label={t(`chapter.${chapter.status}`)} />
              </View>
            </Pressable>
          )
        })
      )}
      <ProgressSheet planId={plan.id} chapter={editing} onClose={() => setEditing(null)} />
    </View>
  )
}

const styles = StyleSheet.create({
  list: { gap: 10 },
  summary: { gap: 10 },
  pills: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  track: {
    height: 10,
    borderRadius: 5,
    backgroundColor: colors.paper2,
    borderWidth: 1,
    borderColor: colors.line,
    overflow: 'hidden',
  },
  fill: { height: '100%' },
  mark: { position: 'absolute', top: 0, bottom: 0, width: 2, backgroundColor: colors.ink },
  row: {
    minHeight: sizes.control + 8,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    padding: 12,
    backgroundColor: colors.paper,
    borderRadius: radii.card,
    borderWidth: 1,
    borderColor: colors.line,
  },
  rowText: { flex: 1, gap: 2 },
  rowPills: { alignItems: 'flex-end', gap: 4 },
})
