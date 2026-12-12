// The marks pieces in the parent redesign (marks export): exam chips, the exam card (total · percentage and grade on
// top, a row per subject, the rank under it), progress bars across exams, and the "more results coming" card.
import { useMemo } from 'react'
import { ScrollView, StyleSheet, View } from 'react-native'
import { formatDate, parseISODate } from '@shared/format'
import { gradeForMarks, gradeVariantFor, type GradingSchemeKey } from '@shared/exams'
import { gradeFor } from '@shared/onboarding-catalog'
import type { ApiReportCard, ResultExam, ResultSubject, StudentResults } from '@shared/report-cards'
import { useT } from '../../i18n'
import { pColors, pRadii, pSpace } from '../../parentTheme'
import { usePrefs } from '../../store/prefs'
import { Chip, GlassCard, PText, StatusPill } from '../../ui/parent'

export const round1 = (n: number) => Math.round(n * 10) / 10

/** The grade for a percentage under the school's scheme (CBSE's 8-point scale unless the school chose another). */
export const gradeOfPct = (scheme: GradingSchemeKey, pct: number) => gradeFor(scheme, pct)

/** A subject's grade: the one frozen on the card, else worked out from its marks. Null without marks. */
export function subjectGrade(scheme: GradingSchemeKey, s: ResultSubject): string | null {
  if (s.marks == null) return null
  return s.grade ?? gradeForMarks(scheme, s.marks, s.maxMarks)
}

export function ExamPicker({
  results,
  value,
  onPick,
}: {
  results: ResultExam[]
  value: string | null
  onPick: (id: string) => void
}) {
  const t = useT('parentLearn')
  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      accessibilityRole="radiogroup"
      accessibilityLabel={t('native.learning.marks.chooseExam')}
      contentContainerStyle={styles.chips}
      style={styles.chipStrip}
    >
      {results.map((e) => (
        <Chip key={e.id} role="radio" label={e.name} selected={e.id === value} onPress={() => onPick(e.id)} />
      ))}
    </ScrollView>
  )
}

export function ExamResult({
  exam,
  card,
  scheme,
}: {
  exam: ResultExam
  card: ApiReportCard
  scheme: GradingSchemeKey
}) {
  const t = useT('parentLearn')
  const c = useT('common')
  const lang = usePrefs((s) => s.language)
  // The total's grade is worked out from its percentage, as on the web (cbseGrade for a CBSE school).
  const totalGrade = card.pct == null ? null : gradeOfPct(scheme, card.pct)
  const absent = card.subjects.filter((s) => s.absent).length
  const rank =
    card.rank == null
      ? absent > 0
        ? t('marks.rankUnavailableAbsent', { count: absent })
        : t('marks.rankUnavailable')
      : card.classSize != null
        ? t('marks.rankRanked', { rank: card.rank, of: card.rankOf, size: card.classSize })
        : t('marks.rankOfRanked', { rank: card.rank, of: card.rankOf })
  const total = `${t('native.learning.marks.of', { marks: card.total, max: card.totalMax })}${card.pct != null ? ` · ${round1(card.pct)}%` : ''}`
  return (
    <GlassCard style={styles.card}>
      <View
        style={styles.head}
        accessible
        accessibilityLabel={`${c('total')}, ${card.total}/${card.totalMax}${card.pct != null ? `, ${round1(card.pct)}%` : ''}${totalGrade ? `, ${c('grade')} ${totalGrade}` : ''}. ${rank}`}
      >
        <View style={styles.grow}>
          <PText variant="label" tone="variant">
            {c('total')}
          </PText>
          <PText variant="headline" tabular>
            {total}
          </PText>
          <PText variant="bodySm" tone="variant">
            {t('marks.dateRange', {
              from: formatDate(parseISODate(exam.from), { lang }),
              to: formatDate(parseISODate(exam.to), { lang }),
            })}
          </PText>
        </View>
        {totalGrade ? <StatusPill tone={gradeVariantFor(scheme, totalGrade)} label={totalGrade} /> : null}
      </View>
      <View style={styles.subjects}>
        {card.subjects.map((s) => (
          <SubjectRow key={s.subjectId} s={s} scheme={scheme} />
        ))}
      </View>
      <PText variant="bodySm" tone="variant">
        {rank}
      </PText>
    </GlassCard>
  )
}

function SubjectRow({ s, scheme }: { s: ResultSubject; scheme: GradingSchemeKey }) {
  const t = useT('parentLearn')
  const c = useT('common')
  const grade = subjectGrade(scheme, s)
  const label = s.absent
    ? t('native.learning.marks.rowAbsent', { subject: s.name })
    : s.marks == null
      ? t('native.learning.marks.rowNoMarks', { subject: s.name })
      : t('native.learning.marks.row', { subject: s.name, marks: s.marks, max: s.maxMarks, grade: grade ?? '' })
  return (
    <View style={styles.subject} accessible accessibilityLabel={label}>
      <View style={styles.line}>
        <PText variant="body" style={styles.grow}>
          {s.name}
        </PText>
        {s.absent ? (
          <StatusPill tone="info" label={c('att.absent')} />
        ) : s.marks == null ? (
          <PText variant="bodySm" tone="variant">
            {t('marks.notEntered')}
          </PText>
        ) : (
          <View style={styles.value}>
            <PText variant="title" tabular>
              {t('native.learning.marks.of', { marks: s.marks, max: s.maxMarks })}
            </PText>
            {grade ? <StatusPill tone={gradeVariantFor(scheme, grade)} label={grade} /> : null}
          </View>
        )}
      </View>
      {s.classAvg != null ? (
        <PText variant="bodySm" tone="variant">
          {t('native.learning.marks.classAvg', { avg: round1(s.classAvg), max: s.maxMarks })}
        </PText>
      ) : null}
    </View>
  )
}

/** The percentage across published exams as bars (no chart library: a list a screen reader can read). */
export function Progress({ results }: { results: StudentResults['results'] }) {
  const t = useT('parentLearn')
  const points = useMemo(
    () =>
      results.flatMap((r) =>
        r.card.pct == null ? [] : [{ id: r.exam.id, name: r.exam.name, pct: round1(r.card.pct) }],
      ),
    [results],
  )
  return (
    <GlassCard style={styles.card}>
      <PText variant="titleLg" accessibilityRole="header">
        {t('marks.progress.title')}
      </PText>
      {points.length === 0 ? (
        <PText variant="body" tone="variant">
          {t('marks.progress.empty.description')}
        </PText>
      ) : (
        points.map((p, i) => (
          <View
            key={p.id}
            style={styles.trend}
            accessible
            accessibilityLabel={t('native.learning.marks.trendRow', { exam: p.name, pct: p.pct })}
          >
            <View style={styles.line}>
              <PText variant="body" style={styles.grow}>
                {p.name}
              </PText>
              <PText variant="labelLg" tabular>
                {p.pct}%
              </PText>
            </View>
            <View style={styles.track}>
              <View
                style={[
                  styles.fill,
                  {
                    width: `${Math.max(0, Math.min(100, p.pct))}%`,
                    // The latest exam in green, earlier ones in violet, as the export.
                    backgroundColor: i === points.length - 1 ? pColors.secondary : pColors.primaryContainer,
                  },
                ]}
              />
            </View>
          </View>
        ))
      )}
    </GlassCard>
  )
}

/** Exams whose results are not out are never named or listed: only that more are coming. */
export function Pending() {
  const t = useT('parentLearn')
  return (
    <GlassCard style={styles.pending}>
      <PText variant="title">{t('native.learning.marks.pendingTitle')}</PText>
      <PText variant="body" tone="variant">
        {t('native.learning.marks.pendingList')}
      </PText>
    </GlassCard>
  )
}

const styles = StyleSheet.create({
  chipStrip: { flexGrow: 0 },
  chips: { gap: pSpace.sm, paddingVertical: pSpace.xs },
  card: { gap: pSpace.md },
  head: { flexDirection: 'row', alignItems: 'center', gap: pSpace.md },
  subjects: { gap: pSpace.sm, paddingTop: pSpace.xs },
  subject: { gap: 2, paddingVertical: pSpace.xs },
  line: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: pSpace.sm },
  value: { flexDirection: 'row', alignItems: 'center', gap: pSpace.sm },
  grow: { flexGrow: 1, flexShrink: 1 },
  trend: { gap: pSpace.xs },
  track: {
    height: 10,
    borderRadius: pRadii.full,
    backgroundColor: pColors.surfaceContainerHigh,
    overflow: 'hidden',
  },
  fill: { height: 10, borderRadius: pRadii.full },
  pending: { gap: pSpace.xs },
})
