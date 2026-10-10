import { useState, type ReactNode } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { ArrowLeft, CheckCheck, FileText, PlayCircle, Send } from 'lucide-react'
import { formatDate, formatDayMonth, parseISODate } from '@/lib/format'
import { cn } from '@/lib/utils'
import { getExamMatrix, getExamPublishedOn, getMarks, getStudentsBySection, getSubject, sectionLabel, subjectShort, TEACHING, type Exam, type Mark, type PaperCell } from '@/mock'
import { useExamsActions } from '@/data/exams/actions'
import { actionErrorMessage } from '@/data/people/actions'
import { LoadGate } from '@/data/LoadGate'
import { useExamsLoader } from '@/data/exams/loaders'
import { DEMO_SCHOOL } from '@/data/people/bridge'
import { useDataSource } from '@/data/source'
import { useDataStore, useLiveData, useSession } from '@/store'
import { ConfirmDialog, EmptyState, PageHeader, SectionCard, StatusPill, Tabs, TabsContent, TabsList, TabsTrigger, toast, useTabParam } from '@/components/app'
import { Button } from '@/components/ui/button'
import { AdminOnly, EXAM_STATUS, examDates, Facts, PAPER_ORDER, PAPER_STATUS, PaperPill, sectionsText, teacherName } from './academicsUi'
import { ExamAnalysis } from './ExamAnalysis'
import { ModerationPanel } from './ModerationPanel'
import { ReportCardDialog } from './ReportCardDialog'

type Tab = 'status' | 'analysis'

/** A paper's marks as saved (without the student record getMarks adds). */
const paperMarks = (examId: string, sectionId: string, subjectId: string): Mark[] =>
  getMarks(examId, sectionId, subjectId).map((m) => ({ examId: m.examId, studentId: m.studentId, subjectId: m.subjectId, marks: m.marks, absent: m.absent }))

/** /admin/exams/:examId (?tab=status|analysis): the paper status matrix, moderation, publishing, report cards and analysis. */
export default function ExamDetail() {
  return (
    <AdminOnly>
      <ExamsGate>
        <ExamPage />
      </ExamsGate>
    </AdminOnly>
  )
}

/** Prompt 25: this year's exams and papers from the API before the page shows. */
function ExamsGate({ children }: { children: ReactNode }) {
  return <LoadGate loader={useExamsLoader()}>{children}</LoadGate>
}

function ExamPage() {
  useLiveData()
  const { examId = '' } = useParams()
  const navigate = useNavigate()
  const userId = useSession((s) => s.currentUser?.id ?? 'stf-ramesh')
  const [rawTab, setTab] = useTabParam<Tab>('status')
  const tab: Tab = rawTab === 'analysis' ? 'analysis' : 'status'
  const [cell, setCell] = useState<{ sectionId: string; subjectId: string } | null>(null)
  const [panelOpen, setPanelOpen] = useState(false)
  const [publishOpen, setPublishOpen] = useState(false)
  const [approveAllOpen, setApproveAllOpen] = useState(false)
  const [cardOpen, setCardOpen] = useState(false)
  const moderatePaper = useDataStore((s) => s.moderatePaper)
  const publishExam = useDataStore((s) => s.publishExam)
  const { setExamStatus } = useExamsActions()
  // Moderation and publishing reach the API with Prompt 26. Until then a real school's exam cell sees the paper
  // status only: nothing here may say "approved" or "published" when the server knows nothing of it. (The demo
  // school keeps the demo's moderation, on its own session data.)
  const subdomain = useSession((s) => s.school?.subdomain)
  const moderationLater = useDataSource() === 'api' && subdomain !== DEMO_SCHOOL
  const matrix = getExamMatrix(examId)

  if (!matrix) {
    return (
      <>
        <PageHeader title="Exam not found" back={{ to: '/admin/exams', label: 'Exams' }} />
        <EmptyState module="aca" title="This exam isn't on School OS" description="The link may be wrong. Find the exam in the list." action={{ label: 'Back to exams', onClick: () => navigate('/admin/exams') }} />
      </>
    )
  }

  const { exam, cells, counts, readyToPublish } = matrix
  const students = exam.sectionIds.reduce((n, id) => n + getStudentsBySection(id).length, 0)
  const publishedOn = getExamPublishedOn(exam.id)
  const published = exam.status === 'published'
  const submitted = cells.filter((c) => c.status === 'submitted')

  function approveAll() {
    for (const c of submitted) moderatePaper({ examId: exam.id, sectionId: c.sectionId, subjectId: c.subjectId, marks: paperMarks(exam.id, c.sectionId, c.subjectId), by: userId })
    toast.success(`${submitted.length} papers approved`, { description: `${exam.name} · ${counts.moderated + submitted.length} of ${cells.length} moderated · locked for teachers` })
  }

  function publish() {
    publishExam(exam.id)
    toast.success('Results published', { description: `${exam.name} · report cards generated for ${students} students · parents can see them now` })
  }

  const statusPill = published ? (
    <StatusPill variant="good">Published{publishedOn ? ` on ${formatDayMonth(parseISODate(publishedOn))}` : ''}</StatusPill>
  ) : readyToPublish ? (
    <StatusPill variant="good">Ready to publish</StatusPill>
  ) : (
    <StatusPill variant={EXAM_STATUS[exam.status].variant}>{EXAM_STATUS[exam.status].label}</StatusPill>
  )

  return (
    <>
      <Link to="/admin/exams" className="mb-3 inline-flex items-center gap-1 rounded-sm text-sm font-medium text-ink3 hover:text-ink">
        <ArrowLeft className="size-4" aria-hidden />
        Exams
      </Link>

      <section aria-label="Exam" className="mb-6 flex flex-wrap items-center gap-5 rounded-card bg-aca-tint px-6 py-5 ring-1 ring-aca/20 ring-inset">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-2xl font-bold tracking-tight text-ink">{exam.name}</h1>
            {statusPill}
          </div>
          <Facts
            items={[
              ['Term', exam.term],
              ['Dates', examDates(exam)],
              ['Classes', sectionsText(exam.sectionIds)],
              ['Papers', `${cells.length} (${exam.subjects.length} subjects)`],
              ['Students', String(students)],
            ]}
          />
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" className="bg-paper" onClick={() => setCardOpen(true)}>
            <FileText />
            Report card preview
          </Button>
          {exam.status === 'draft' ? (
            <Button
              onClick={async () => {
                // Prompt 25: through the API in a real session (draft → marks entry).
                try {
                  await setExamStatus(exam.id, 'marks_entry')
                  toast.success('Marks entry opened', { description: `${exam.name} · teachers can enter marks now` })
                } catch (error) {
                  toast.error("Marks entry wasn't opened", { description: actionErrorMessage(error) })
                }
              }}
            >
              <PlayCircle />
              Open marks entry
            </Button>
          ) : (
            !published && (
              <Button onClick={() => setPublishOpen(true)} disabled={!readyToPublish || moderationLater} aria-describedby="publish-note">
                <Send />
                Publish results
              </Button>
            )
          )}
        </div>
      </section>

      <Tabs value={tab} onValueChange={(v) => setTab(v as Tab)}>
        <TabsList>
          <TabsTrigger value="status" count={submitted.length || undefined}>
            Paper status
          </TabsTrigger>
          <TabsTrigger value="analysis">Analysis</TabsTrigger>
        </TabsList>

        <TabsContent value="status">
          <SectionCard
            title="Papers by subject and class"
            aside={published ? `Published${publishedOn ? ` on ${formatDate(parseISODate(publishedOn))}` : ''}` : `${counts.moderated} of ${cells.length} moderated`}
            action={
              submitted.length > 0 && !published && !moderationLater ? (
                <Button variant="outline" onClick={() => setApproveAllOpen(true)}>
                  <CheckCheck />
                  Approve all submitted ({submitted.length})
                </Button>
              ) : undefined
            }
          >
            <div className="flex flex-wrap items-center gap-x-5 gap-y-2 border-b border-line px-5 py-3">
              {PAPER_ORDER.map((s) => (
                <span key={s} className="flex items-center gap-1.5" title={PAPER_STATUS[s].hint}>
                  <PaperPill status={s} />
                  <span className="text-sm font-semibold text-ink tabular-nums">{counts[s]}</span>
                </span>
              ))}
              {!published && (
                <p id="publish-note" className="ml-auto text-xs text-ink3">
                  {moderationLater
                    ? 'Moderation and publishing are not switched on for your school yet.'
                    : readyToPublish
                      ? 'Every paper is moderated. You can publish results.'
                      : 'Publish results unlocks when every paper is moderated.'}
                </p>
              )}
            </div>
            <Matrix
              exam={exam}
              cellOf={(sectionId, subjectId) => cells.find((c) => c.sectionId === sectionId && c.subjectId === subjectId)!}
              onOpen={(sectionId, subjectId) => {
                if (moderationLater) {
                  toast.info('Moderation is not switched on yet', { description: 'Teachers enter and submit marks now. Checking and approving them here comes next.' })
                  return
                }
                setCell({ sectionId, subjectId })
                setPanelOpen(true)
              }}
            />
          </SectionCard>
        </TabsContent>

        <TabsContent value="analysis">
          {published ? (
            <ExamAnalysis exam={exam} />
          ) : (
            <EmptyState
              module="aca"
              title="Analysis appears once results are published"
              description={moderationLater ? 'Subject averages, the grade spread and toppers show here once results are published.' : `${counts.moderated} of ${cells.length} papers are moderated. Moderate the rest, then publish results to see subject averages, the grade spread and toppers.`}
              action={{ label: 'Go to paper status', onClick: () => setTab('status') }}
            />
          )}
        </TabsContent>
      </Tabs>

      {cell && <ModerationPanel open={panelOpen} onOpenChange={setPanelOpen} exam={exam} sectionId={cell.sectionId} subjectId={cell.subjectId} />}
      <ReportCardDialog open={cardOpen} onOpenChange={setCardOpen} exam={exam} />
      <ConfirmDialog
        open={approveAllOpen}
        onOpenChange={setApproveAllOpen}
        title={`Approve ${submitted.length} submitted ${submitted.length === 1 ? 'paper' : 'papers'}?`}
        description="Their marks are saved as they are and locked for teachers. To change a mark first, open the paper instead."
        confirmLabel="Approve all"
        onConfirm={approveAll}
      />
      <ConfirmDialog
        open={publishOpen}
        onOpenChange={setPublishOpen}
        title={`Publish ${exam.name} results?`}
        description={`Parents of ${students} students in ${sectionsText(exam.sectionIds)} see the marks in their app, report cards are generated, and teachers can no longer change any marks.`}
        confirmLabel="Publish results"
        onConfirm={publish}
      />
    </>
  )
}

/** Subjects down, classes across. Every cell opens the paper. */
function Matrix({ exam, cellOf, onOpen }: { exam: Exam; cellOf: (sectionId: string, subjectId: string) => PaperCell; onOpen: (sectionId: string, subjectId: string) => void }) {
  return (
    <div className="overflow-x-auto px-3 py-3">
      <table className="w-full border-separate border-spacing-2 text-sm">
        <caption className="sr-only">{exam.name}: paper status by subject and class. Select a paper to review or moderate it.</caption>
        <thead>
          <tr>
            <th scope="col" className="w-[180px] px-2 text-left text-xs font-bold text-ink2">
              Subject
            </th>
            {exam.sectionIds.map((id) => (
              <th key={id} scope="col" className="px-2 text-left text-xs font-bold text-ink2">
                {sectionLabel(id)} <span className="font-normal text-ink3">· {getStudentsBySection(id).length} students</span>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {exam.subjects.map((sub) => (
            <tr key={sub.subjectId}>
              <th scope="row" className="px-2 text-left align-middle">
                <span className="block font-semibold text-ink">{getSubject(sub.subjectId)?.name ?? sub.subjectId}</span>
                <span className="block text-xs font-normal text-ink3">
                  Out of {sub.maxMarks} · {formatDate(parseISODate(sub.date))}
                </span>
              </th>
              {exam.sectionIds.map((sectionId) => {
                const c = cellOf(sectionId, sub.subjectId)
                const teacher = teacherName(TEACHING[sectionId]?.[sub.subjectId])
                const count = c.status === 'draft' || c.status === 'not_started' ? `${c.entered} of ${c.total} entered` : `${c.total} students`
                return (
                  <td key={sectionId} className="p-0">
                    <button
                      type="button"
                      onClick={() => onOpen(sectionId, sub.subjectId)}
                      aria-label={`${sectionLabel(sectionId)} ${subjectShort(sub.subjectId)}: ${PAPER_STATUS[c.status].label}, ${count}. Open`}
                      className={cn(
                        'flex w-full flex-col items-start gap-1.5 rounded-control px-3 py-2.5 text-left ring-1 transition-colors ring-inset',
                        c.status === 'submitted' ? 'bg-aca-tint ring-aca/30 hover:ring-aca' : c.status === 'not_started' ? 'bg-paper2 ring-line hover:ring-ink3' : 'bg-paper ring-line hover:ring-ink3',
                      )}
                    >
                      <PaperPill status={c.status} />
                      <span className="text-xs leading-tight text-ink3">
                        <span className="tabular-nums">{count}</span>
                        <span className="block truncate">{teacher}</span>
                      </span>
                    </button>
                  </td>
                )
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
