import { useNavigate, useSearchParams } from 'react-router-dom'
import { NotebookPen } from 'lucide-react'
import { useT } from '@/i18n'
import {
  getClassHomework,
  getSection,
  getStudentsBySection,
  getSubject,
  getTeacherClassSubjects,
  sectionLabel,
  subjectShort,
  type ClassSubject,
  type Homework,
} from '@/mock'
import { useLiveData, useSession } from '@/store'
import { EmptyState, PageHeader, Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/app'
import { Button } from '@/components/ui/button'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import PlaceholderPage from '@/pages/PlaceholderPage'
import { LoadGate } from '@/data/LoadGate'
import { combineLoaders } from '@/data/loader'
import { useMyTimetableLoader } from '@/data/timetable/loaders'
import { useSectionHomeworkLoader, useSyllabusPlansLoader } from '@/data/learning/loaders'
import { learningAppIdOf } from '@/data/learning/read'
import { SyllabusTab } from './SyllabusTab'
import { ClassHomeworkTab } from './ClassHomeworkTab'
import { PostHomeworkPanel } from './PostHomeworkPanel'
import { useYearWriteBlock } from '@/data/years/mode'

const TABS = ['syllabus', 'homework'] as const
type Tab = (typeof TABS)[number]

const keyOf = (c: ClassSubject) => `${c.sectionId}|${c.subjectId}`
/** "10-A Maths" */
const labelOf = (c: ClassSubject) => `${sectionLabel(c.sectionId)} ${subjectShort(c.subjectId)}`

/** /staff/class?section=&subject=&tab=syllabus|homework&compose=1: syllabus progress and homework for one class-subject. */
export default function TeacherClass() {
  const role = useSession((s) => s.currentRole)
  return role === 'teacher' ? <ClassPageGate /> : <PlaceholderPage />
}

/** Prompt 24: the teacher's week (her class-subjects) and her syllabus plans from the API before the page shows. */
function ClassPageGate() {
  const loader = combineLoaders(useMyTimetableLoader(), useSyllabusPlansLoader())
  return (
    <LoadGate loader={loader}>
      <ClassPage />
    </LoadGate>
  )
}

function ClassPage() {
  const yearLock = useYearWriteBlock()
  useLiveData()
  const navigate = useNavigate()
  const t = useT('teacher')
  const c = useT('common')
  const user = useSession((s) => s.currentUser)
  const [params, setParams] = useSearchParams()
  const teacherId = user?.id ?? ''

  const options = getTeacherClassSubjects(teacherId)
  // A notification's link (a nudge) names the API's ids; the page's own links use the app's.
  const sectionParam = params.get('section') && learningAppIdOf(params.get('section')!)
  const subjectParam = params.get('subject') && learningAppIdOf(params.get('subject')!)
  const current = options.find((o) => o.sectionId === sectionParam && (!subjectParam || o.subjectId === subjectParam)) ?? options[0]
  const rawTab = params.get('tab') ?? ''
  const tab: Tab = (TABS as readonly string[]).includes(rawTab) ? (rawTab as Tab) : 'syllabus'
  const composing = params.get('compose') === '1'
  const homeworkLoader = useSectionHomeworkLoader(current?.sectionId)

  /** Several params can change in one URL update. */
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
        <PageHeader module="aca" title={c('class')} />
        <EmptyState
          module="aca"
          title={t('class.emptyTitle')}
          description={t('class.emptyDesc')}
          action={{ label: t('backToToday'), onClick: () => navigate('/staff') }}
        />
      </>
    )
  }

  const k = keyOf(current)
  const section = getSection(current.sectionId)
  const studentCount = getStudentsBySection(current.sectionId).length
  const homework = getClassHomework(current.sectionId, current.subjectId)
  const subjectsHere = options.filter((o) => o.sectionId === current.sectionId).map((o) => o.subjectId)

  const openCompose = () => update((p) => p.set('compose', '1'))
  const onPosted = (hw: Homework) =>
    update((p) => {
      p.delete('compose')
      p.set('section', hw.sectionId)
      p.set('subject', hw.subjectId)
      p.set('tab', 'homework')
    })

  return (
    <>
      <PageHeader
        module="aca"
        title={c('class')}
        subtitle={t('class.subtitle')}
        actions={
          <Button onClick={openCompose} disabled={yearLock.blocked} title={yearLock.reason || undefined}>
            <NotebookPen />
            {t('postHomework')}
          </Button>
        }
      />

      <div className="mb-5 flex flex-wrap items-center gap-x-4 gap-y-2">
        <Select
          value={k}
          onValueChange={(v) => {
            const [sectionId, subjectId] = v.split('|')
            update((p) => {
              p.set('section', sectionId)
              p.set('subject', subjectId)
            })
          }}
        >
          <SelectTrigger aria-label={t('class.selectAria')} className="w-48 bg-paper font-semibold text-ink">
            <SelectValue />
          </SelectTrigger>
          <SelectContent position="popper" align="start">
            {options.map((o) => (
              <SelectItem key={keyOf(o)} value={keyOf(o)}>
                {labelOf(o)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <p className="min-w-0 text-sm text-ink3">
          {getSubject(current.subjectId)?.name} · {c('students', { count: studentCount })}
          {section ? ` · ${section.room}` : ''}
          {section?.classTeacherId === teacherId ? ` · ${t('class.youAreClassTeacher')}` : ''}
        </p>
      </div>

      <Tabs value={tab} onValueChange={(v) => update((p) => (v === 'syllabus' ? p.delete('tab') : p.set('tab', v)))}>
        <TabsList>
          <TabsTrigger value="syllabus">{c('syllabus')}</TabsTrigger>
          <TabsTrigger value="homework" count={homework.length}>
            {c('homework')}
          </TabsTrigger>
        </TabsList>
        <TabsContent value="syllabus">
          <SyllabusTab key={k} sectionId={current.sectionId} subjectId={current.subjectId} />
        </TabsContent>
        <TabsContent value="homework">
          <LoadGate loader={homeworkLoader}>
            <ClassHomeworkTab key={k} sectionId={current.sectionId} subjectId={current.subjectId} homework={homework} onPost={openCompose} />
          </LoadGate>
        </TabsContent>
      </Tabs>

      <PostHomeworkPanel
        key={k}
        open={composing}
        onOpenChange={(o) => update((p) => (o ? p.set('compose', '1') : p.delete('compose')))}
        sectionId={current.sectionId}
        subjectIds={subjectsHere}
        defaultSubjectId={current.subjectId}
        teacherId={teacherId}
        onPosted={onPosted}
      />
    </>
  )
}
