// The teacher's Marks tab: pick an exam and one of her papers, then enter marks (components/staff/MarksPaper). Marks
// writes need the network (they are not in the offline outbox), and the screen says so.
import { useState } from 'react'
import { Pressable, StyleSheet, View } from 'react-native'
import { MarksPaper } from '../../../src/components/staff/MarksPaper'
import { Loadable } from '../../../src/components/Loadable'
import { OutboxBanner } from '../../../src/components/OutboxBanner'
import { defaultExam, useStaffExams } from '../../../src/data/staff/marks'
import { useT } from '../../../src/i18n'
import { colors, radii, sizes } from '../../../src/theme'
import { EmptyState, Screen, Text, useRoleAccent } from '../../../src/ui'

/** The wording (the web's) of a paper's state on the picker. */
const PAPER_LABEL = {
  draft: 'pill.notSubmitted',
  submitted: 'examStatus.submitted',
  moderated: 'examStatus.moderated',
  approved: 'examStatus.moderated',
  published: 'pill.published',
} as const

export default function StaffMarks() {
  const shell = useT('shell')
  const t = useT('marks')
  const accent = useRoleAccent()
  const q = useStaffExams()
  const [examId, setExamId] = useState<string | null>(null)
  const [paperId, setPaperId] = useState<string | null>(null)

  const exams = q.data?.exams ?? []
  const exam = exams.find((e) => e.id === examId) ?? defaultExam(exams)
  const refs = q.data?.refs
  const sectionLabel = (id: string) => refs?.sections.find((s) => s.id === id)?.label ?? ''
  const subjectName = (id: string) => {
    const s = refs?.subjects.find((x) => x.id === id)
    return s?.shortName ?? s?.name ?? ''
  }
  const paperLabel = (p: { sectionId: string; subjectId: string }) =>
    `${sectionLabel(p.sectionId)} ${subjectName(p.subjectId)}`.trim()
  const paper = exam?.papers.find((p) => p.id === paperId)

  return (
    <Screen>
      <View style={styles.stack}>
        <Text variant="title" accessibilityRole="header">
          {shell('nav.marks')}
        </Text>
        <OutboxBanner />
        <Loadable status={q.status} error={q.error} retry={() => void q.refetch()}>
          {paper && exam ? (
            <MarksPaper
              paperId={paper.id}
              examName={exam.name}
              label={paperLabel(paper)}
              onBack={() => setPaperId(null)}
            />
          ) : !exam ? (
            <EmptyState title={t('empty.noClasses.title')} description={t('empty.noClasses.desc')} />
          ) : (
            <View style={styles.stack}>
              <Text variant="label">{t('native.staff.marks.pickExam')}</Text>
              <View style={styles.chips}>
                {exams.map((e) => {
                  const selected = e.id === exam.id
                  const ink = selected ? colors.paper : colors.ink
                  return (
                    <Pressable
                      key={e.id}
                      accessibilityRole="button"
                      accessibilityState={{ selected }}
                      accessibilityLabel={`${e.name}, ${t(`examStatus.${e.status}`)}`}
                      style={[styles.chip, selected && { backgroundColor: accent, borderColor: accent }]}
                      onPress={() => setExamId(e.id)}
                    >
                      <Text variant="label" style={{ color: ink }}>
                        {e.name}
                      </Text>
                      <Text variant="caption" style={{ color: ink }}>
                        {t(`examStatus.${e.status}`)}
                      </Text>
                    </Pressable>
                  )
                })}
              </View>
              <Text variant="label">{t('native.staff.marks.pickPaper')}</Text>
              {exam.papers.length === 0 ? (
                <EmptyState
                  title={t('native.staff.marks.noPapers.title', { exam: exam.name })}
                  description={t('native.staff.marks.noPapers.desc')}
                />
              ) : (
                exam.papers.map((p) => (
                  <Pressable
                    key={p.id}
                    accessibilityRole="button"
                    accessibilityLabel={paperLabel(p)}
                    style={styles.paper}
                    onPress={() => setPaperId(p.id)}
                  >
                    <Text variant="body" weight="semibold">
                      {paperLabel(p)}
                    </Text>
                    <Text variant="caption" tone="ink3">
                      {t('summary.enteredOf', { entered: p.entered, total: p.total })} · {t(PAPER_LABEL[p.status])}
                    </Text>
                  </Pressable>
                ))
              )}
            </View>
          )}
        </Loadable>
      </View>
    </Screen>
  )
}

const styles = StyleSheet.create({
  stack: { gap: 12 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chip: {
    minHeight: sizes.control,
    justifyContent: 'center',
    paddingHorizontal: 14,
    borderRadius: radii.control,
    borderWidth: 1,
    borderColor: colors.line,
    backgroundColor: colors.paper,
  },
  paper: {
    minHeight: sizes.control,
    padding: 14,
    gap: 2,
    borderRadius: radii.card,
    borderWidth: 1,
    borderColor: colors.line,
    backgroundColor: colors.paper,
  },
})
