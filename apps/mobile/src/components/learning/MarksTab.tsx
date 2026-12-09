// Marks for the selected child: the published exams (an exam whose results are not out is never in the picker), the
// subject marks and grade pills of the chosen one, the total, percentage and rank, and the percentage across exams as
// a plain bar list. Grades and ranks are the frozen report card's; a family's copy carries no class average (the
// server leaves it out), so it shows only if the card has one.
import { useEffect, useMemo, useState } from 'react'
import { Pressable, ScrollView, StyleSheet, View } from 'react-native'
import { formatDate, parseISODate } from '@shared/format'
import { gradeForMarks, gradeVariantFor, type GradingSchemeKey } from '@shared/exams'
import { gradeFor } from '@shared/onboarding-catalog'
import type { ApiReportCard, ResultExam, ResultSubject, StudentResults } from '@shared/report-cards'
import type { Child } from '../../data/children'
import { useChildResults } from '../../data/learning'
import { useT } from '../../i18n'
import { usePrefs } from '../../store/prefs'
import { colors, radii, sizes } from '../../theme'
import { Card, EmptyState, Text, useRoleAccent } from '../../ui'
import { Loadable } from '../Loadable'
import { UpdatedAt } from '../UpdatedAt'
import { Pill } from './Pill'

const round1 = (n: number) => Math.round(n * 10) / 10

/** The grade for a percentage under the school's scheme (CBSE's 8-point scale unless the school chose another). */
export const gradeOfPct = (scheme: GradingSchemeKey, pct: number) => gradeFor(scheme, pct)

/** A subject's grade: the one frozen on the card, else worked out from its marks. Null without marks. */
export function subjectGrade(scheme: GradingSchemeKey, s: ResultSubject): string | null {
  if (s.marks == null) return null
  return s.grade ?? gradeForMarks(scheme, s.marks, s.maxMarks)
}

/** The exam to show first: the linked one when it is published, else the latest published, else none. */
export function pickExam(results: StudentResults | undefined, linkedId: string | null | undefined): string | null {
  const list = results?.results ?? []
  return list.find((r) => r.exam.id === linkedId)?.exam.id ?? list[list.length - 1]?.exam.id ?? null
}

export function MarksTab({ child, examId }: { child: Child; examId?: string | null }) {
  const t = useT('parentLearn')
  const query = useChildResults(child.id)
  const data = query.data
  const [picked, setPicked] = useState<string | null>(null)
  // The linked exam wins when it arrives or changes; otherwise the parent's own pick; otherwise the latest.
  useEffect(() => {
    if (data && examId && data.results.some((r) => r.exam.id === examId)) setPicked(examId)
  }, [data, examId])
  const currentId = picked && data?.results.some((r) => r.exam.id === picked) ? picked : pickExam(data, examId)
  const current = data?.results.find((r) => r.exam.id === currentId)

  return (
    <Loadable status={query.status} error={query.error} retry={() => void query.refetch()}>
      {!data || data.results.length === 0 ? (
        <ScrollView contentContainerStyle={styles.content}>
          <EmptyState title={t('marks.empty.title')} description={t('marks.empty.description')} />
          {data && data.pending.length > 0 ? <Pending /> : null}
        </ScrollView>
      ) : (
        <ScrollView contentContainerStyle={styles.content}>
          <UpdatedAt at={query.dataUpdatedAt} />
          <ExamPicker results={data.results.map((r) => r.exam)} value={currentId} onPick={setPicked} />
          {current ? <ExamResult exam={current.exam} card={current.card} scheme={data.gradingScheme} /> : null}
          <Progress results={data.results} />
          {data.pending.length > 0 ? <Pending /> : null}
        </ScrollView>
      )}
    </Loadable>
  )
}

function ExamPicker({
  results,
  value,
  onPick,
}: {
  results: ResultExam[]
  value: string | null
  onPick: (id: string) => void
}) {
  const t = useT('parentLearn')
  const accent = useRoleAccent()
  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      accessibilityRole="radiogroup"
      accessibilityLabel={t('native.learning.marks.chooseExam')}
      contentContainerStyle={styles.chips}
    >
      {results.map((e) => {
        const selected = e.id === value
        return (
          <Pressable
            key={e.id}
            accessibilityRole="radio"
            accessibilityLabel={e.name}
            accessibilityState={{ checked: selected }}
            onPress={() => onPick(e.id)}
            style={[styles.chip, selected && { backgroundColor: accent, borderColor: accent }]}
          >
            <Text variant="label" tone={selected ? 'onAccent' : 'ink2'}>
              {e.name}
            </Text>
          </Pressable>
        )
      })}
    </ScrollView>
  )
}

function ExamResult({ exam, card, scheme }: { exam: ResultExam; card: ApiReportCard; scheme: GradingSchemeKey }) {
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
  return (
    <View style={styles.block}>
      <Text variant="caption" tone="ink3">
        {t('marks.dateRange', {
          from: formatDate(parseISODate(exam.from), { lang }),
          to: formatDate(parseISODate(exam.to), { lang }),
        })}
      </Text>
      <Card style={styles.card}>
        {card.subjects.map((s) => (
          <SubjectRow key={s.subjectId} s={s} scheme={scheme} />
        ))}
        <View
          style={styles.total}
          accessible
          accessibilityLabel={`${c('total')}, ${card.total}/${card.totalMax}${card.pct != null ? `, ${round1(card.pct)}%` : ''}${totalGrade ? `, ${c('grade')} ${totalGrade}` : ''}. ${rank}`}
        >
          <View style={styles.line}>
            <Text variant="label" weight="bold" style={styles.grow}>
              {c('total')}
            </Text>
            <Text variant="label" weight="bold">
              {t('native.learning.marks.of', { marks: card.total, max: card.totalMax })}
              {card.pct != null ? ` · ${round1(card.pct)}%` : ''}
            </Text>
            {totalGrade ? <Pill variant={gradeVariantFor(scheme, totalGrade)} label={totalGrade} /> : null}
          </View>
          <Text variant="caption" tone="ink2">
            {rank}
          </Text>
        </View>
      </Card>
    </View>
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
        <Text variant="body" weight="semibold" style={styles.grow}>
          {s.name}
        </Text>
        {s.absent ? (
          <Pill variant="neutral" label={c('att.absent')} />
        ) : s.marks == null ? (
          <Text variant="caption" tone="ink3">
            {t('marks.notEntered')}
          </Text>
        ) : (
          <>
            <Text variant="body" weight="semibold">
              {t('native.learning.marks.of', { marks: s.marks, max: s.maxMarks })}
            </Text>
            {grade ? <Pill variant={gradeVariantFor(scheme, grade)} label={grade} /> : null}
          </>
        )}
      </View>
      {s.classAvg != null ? (
        <Text variant="caption" tone="ink3">
          {t('native.learning.marks.classAvg', { avg: round1(s.classAvg), max: s.maxMarks })}
        </Text>
      ) : null}
    </View>
  )
}

/** The percentage across published exams as bars (no chart library: a list a screen reader can read). */
function Progress({ results }: { results: StudentResults['results'] }) {
  const t = useT('parentLearn')
  const accent = useRoleAccent()
  const points = useMemo(
    () =>
      results.flatMap((r) =>
        r.card.pct == null ? [] : [{ id: r.exam.id, name: r.exam.name, pct: round1(r.card.pct) }],
      ),
    [results],
  )
  return (
    <Card style={styles.card}>
      <Text variant="heading" accessibilityRole="header">
        {t('marks.progress.title')}
      </Text>
      {points.length === 0 ? (
        <Text variant="body" tone="ink2">
          {t('marks.progress.empty.description')}
        </Text>
      ) : (
        points.map((p) => (
          <View
            key={p.id}
            style={styles.trend}
            accessible
            accessibilityLabel={t('native.learning.marks.trendRow', { exam: p.name, pct: p.pct })}
          >
            <View style={styles.line}>
              <Text variant="label" style={styles.grow}>
                {p.name}
              </Text>
              <Text variant="label" weight="bold">
                {p.pct}%
              </Text>
            </View>
            <View style={styles.track}>
              <View
                style={[styles.fill, { width: `${Math.max(0, Math.min(100, p.pct))}%`, backgroundColor: accent }]}
              />
            </View>
          </View>
        ))
      )}
    </Card>
  )
}

/** Exams whose results are not out are never named or listed: only that more are coming. */
function Pending() {
  const t = useT('parentLearn')
  return (
    <Card style={styles.card}>
      <Text variant="label" weight="bold">
        {t('native.learning.marks.pendingTitle')}
      </Text>
      <Text variant="body" tone="ink2">
        {t('native.learning.marks.pendingList')}
      </Text>
    </Card>
  )
}

const styles = StyleSheet.create({
  content: { gap: 12, paddingBottom: 24 },
  chips: { gap: 8 },
  chip: {
    minHeight: sizes.control,
    justifyContent: 'center',
    paddingHorizontal: 14,
    borderRadius: radii.control,
    borderWidth: 1,
    borderColor: colors.line,
    backgroundColor: colors.paper,
  },
  block: { gap: 8 },
  card: { gap: 12 },
  subject: { gap: 2 },
  line: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 8 },
  grow: { flexGrow: 1, flexShrink: 1 },
  total: { gap: 4, borderTopWidth: 1, borderTopColor: colors.line, paddingTop: 12 },
  trend: { gap: 4 },
  track: { height: 8, borderRadius: 4, backgroundColor: colors.line },
  fill: { height: 8, borderRadius: 4 },
})
