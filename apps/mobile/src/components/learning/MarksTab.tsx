// Marks for the selected child: the published exams (an exam whose results are not out is never in the picker), the
// subject marks and grade pills of the chosen one, the total, percentage and rank, and the percentage across exams as
// a plain bar list. Grades and ranks are the frozen report card's; a family's copy carries no class average (the
// server leaves it out), so it shows only if the card has one. The pieces are drawn in learningMarks (marks export).
import { useEffect, useState } from 'react'
import { ScrollView, type ScrollViewInstance } from 'react-native'
import type { StudentResults } from '@shared/report-cards'
import type { Child } from '../../data/children'
import { useChildResults } from '../../data/learning'
import { useT } from '../../i18n'
import { useScrollTopOnBlur } from '../../ui/parent/useScrollTopOnBlur'
import { Loadable } from '../Loadable'
import { LearningEmpty, useLearningContent, useReportUpdatedAt, type LearningUpdatedAt } from '../parent/learningLayout'
import { ExamPicker, ExamResult, Pending, Progress } from '../parent/learningMarks'

export { gradeOfPct, subjectGrade } from '../parent/learningMarks'

/** The exam to show first: the linked one when it is published, else the latest published, else none. */
export function pickExam(results: StudentResults | undefined, linkedId: string | null | undefined): string | null {
  const list = results?.results ?? []
  return list.find((r) => r.exam.id === linkedId)?.exam.id ?? list[list.length - 1]?.exam.id ?? null
}

export function MarksTab({
  child,
  onUpdatedAt,
  examId,
}: {
  child: Child
  onUpdatedAt?: LearningUpdatedAt
  examId?: string | null
}) {
  const t = useT('parentLearn')
  const content = useLearningContent()
  const scrollRef = useScrollTopOnBlur<ScrollViewInstance>()
  const query = useChildResults(child.id)
  const data = query.data
  const [picked, setPicked] = useState<string | null>(null)
  // The linked exam wins when it arrives or changes; otherwise the parent's own pick; otherwise the latest.
  useEffect(() => {
    if (data && examId && data.results.some((r) => r.exam.id === examId)) setPicked(examId)
  }, [data, examId])
  const currentId = picked && data?.results.some((r) => r.exam.id === picked) ? picked : pickExam(data, examId)
  const current = data?.results.find((r) => r.exam.id === currentId)
  useReportUpdatedAt(onUpdatedAt, query.dataUpdatedAt)

  return (
    <ScrollView ref={scrollRef} contentContainerStyle={content}>
      <Loadable status={query.status} error={query.error} retry={() => void query.refetch()}>
        {!data || data.results.length === 0 ? (
          <>
            <LearningEmpty title={t('marks.empty.title')} description={t('marks.empty.description')} />
            {data && data.pending.length > 0 ? <Pending /> : null}
          </>
        ) : (
          <>
            <ExamPicker results={data.results.map((r) => r.exam)} value={currentId} onPick={setPicked} />
            {current ? <ExamResult exam={current.exam} card={current.card} scheme={data.gradingScheme} /> : null}
            <Progress results={data.results} />
            {data.pending.length > 0 ? <Pending /> : null}
          </>
        )}
      </Loadable>
    </ScrollView>
  )
}
