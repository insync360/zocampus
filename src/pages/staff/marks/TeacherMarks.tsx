import { useNavigate, useSearchParams } from 'react-router-dom'
import { getExamsForSection, getTeacherClassSubjects, sectionLabel, type ClassSubject } from '@/mock'
import { useLiveData, useSession } from '@/store'
import { EmptyState, PageHeader } from '@/components/app'
import PlaceholderPage from '@/pages/PlaceholderPage'
import { MarksEntry } from './MarksEntry'

/** /staff/class/marks?exam=&section=&subject=: marks entry for the teacher's class-subjects. */
export default function TeacherMarks() {
  const role = useSession((s) => s.currentRole)
  return role === 'teacher' ? <MarksPage /> : <PlaceholderPage />
}

function MarksPage() {
  useLiveData()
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
        <PageHeader module="aca" title="Marks" />
        <EmptyState
          module="aca"
          title="No classes assigned yet"
          description="Your classes and their exams appear here once the office adds you to the timetable."
          action={{ label: 'Back to Today', onClick: () => navigate('/staff') }}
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
        <PageHeader module="aca" title="Marks" />
        <EmptyState
          module="aca"
          title={`No exams for ${sectionLabel(current.sectionId)} yet`}
          description="Exams appear here once the exam cell schedules them."
          action={{ label: 'Back to Today', onClick: () => navigate('/staff') }}
        />
      </>
    )
  }

  return (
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
  )
}
