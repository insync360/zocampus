import type { ReactNode } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { getExamsForSection, getTeacherClassSubjects, sectionLabel, type ClassSubject } from '@/mock'
import { useLiveData, useSession } from '@/store'
import { useT } from '@/i18n'
import { EmptyState, PageHeader } from '@/components/app'
import PlaceholderPage from '@/pages/PlaceholderPage'
import { LoadGate } from '@/data/LoadGate'
import { combineLoaders } from '@/data/loader'
import { useMyTimetableLoader } from '@/data/timetable/loaders'
import { useExamsLoader, usePaperMarksLoader } from '@/data/exams/loaders'
import { MarksEntry } from './MarksEntry'

/** /staff/class/marks?exam=&section=&subject=: marks entry for the teacher's class-subjects. */
export default function TeacherMarks() {
  const role = useSession((s) => s.currentRole)
  return role === 'teacher' ? <MarksPageGate /> : <PlaceholderPage />
}

/** Prompt 25: the teacher's week (her class-subjects) and her exams and papers from the API before the page shows. */
function MarksPageGate() {
  const loader = combineLoaders(useMyTimetableLoader(), useExamsLoader())
  return (
    <LoadGate loader={loader}>
      <MarksPage />
    </LoadGate>
  )
}

/** The open paper's class and marks from the API before the entry table starts from them. */
function PaperGate({ examId, sectionId, subjectId, children }: { examId: string; sectionId: string; subjectId: string; children: ReactNode }) {
  return <LoadGate loader={usePaperMarksLoader(examId, sectionId, subjectId)}>{children}</LoadGate>
}

function MarksPage() {
  useLiveData()
  const t = useT('marks')
  const c = useT('common')
  const navigate = useNavigate()
  const user = useSession((s) => s.currentUser)
  const [params, setParams] = useSearchParams()
  const teacherId = user?.id ?? ''

  const options = getTeacherClassSubjects(teacherId)
  const sectionParam = params.get('section')
  const subjectParam = params.get('subject')
  const current = options.find((o) => o.sectionId === sectionParam && (!subjectParam || o.subjectId === subjectParam)) ?? options[0]

  const update = (mutate: (p: URLSearchParams) => void) =>
    setParams(
      (prev) => {
        const p = new URLSearchParams(prev)
        mutate(p)
        return p
      },
      { replace: true },
    )

  if (!current) {
    return (
      <>
        <PageHeader module="aca" title={c('marks')} />
        <EmptyState
          module="aca"
          title={t('empty.noClasses.title')}
          description={t('empty.noClasses.desc')}
          action={{ label: t('backToToday'), onClick: () => navigate('/staff') }}
        />
      </>
    )
  }

  // Newest exam first; open the one that is taking marks by default.
  const exams = [...getExamsForSection(current.sectionId)].reverse()
  const exam = exams.find((e) => e.id === params.get('exam')) ?? exams.find((e) => e.status === 'marks_entry') ?? exams[0]

  if (!exam) {
    return (
      <>
        <PageHeader module="aca" title={c('marks')} />
        <EmptyState
          module="aca"
          title={t('empty.noExams.title', { section: sectionLabel(current.sectionId) })}
          description={t('empty.noExams.desc')}
          action={{ label: t('backToToday'), onClick: () => navigate('/staff') }}
        />
      </>
    )
  }

  return (
    <PaperGate key={`${exam.id}|${current.sectionId}|${current.subjectId}`} examId={exam.id} sectionId={current.sectionId} subjectId={current.subjectId}>
    <MarksEntry
      key={`${exam.id}|${current.sectionId}|${current.subjectId}`}
      exam={exam}
      exams={exams}
      classSubject={current}
      options={options}
      teacherId={teacherId}
      onExamChange={(id) => update((p) => p.set('exam', id))}
      onClassChange={(c: ClassSubject) =>
        update((p) => {
          p.set('section', c.sectionId)
          p.set('subject', c.subjectId)
        })
      }
    />
    </PaperGate>
  )
}
