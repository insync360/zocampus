import { useState, type ReactNode } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { ArrowLeft, CheckCheck, FileText, PlayCircle, Send } from 'lucide-react'
import { formatDate, formatDayMonth, parseISODate } from '@/lib/format'
import { cn } from '@/lib/utils'
import { getExamMatrix, getExamPublishedOn, getStudentsBySection, getSubject, sectionLabel, subjectShort, type Exam, type PaperCell } from '@/mock'
import { useExamsActions } from '@/data/exams/actions'
import { useModerationActions } from '@/data/exams/moderation-actions'
import { actionErrorMessage } from '@/data/people/actions'
import { LoadGate } from '@/data/LoadGate'
import { useExamsLoader } from '@/data/exams/loaders'
import { useExamAnalysisLoader } from '@/data/exams/results-loaders'
import { useDataSource } from '@/data/source'
import { useCan } from '@/lib/permissions'
import { useLiveData, useSession } from '@/store'
import { ConfirmDialog, EmptyState, PageHeader, SectionCard, StatusPill, Tabs, TabsContent, TabsList, TabsTrigger, toast, useTabParam } from '@/components/app'
import { Button } from '@/components/ui/button'
import { AdminOnly, EXAM_STATUS, examDates, Facts, PAPER_ORDER, PAPER_STATUS, paperTeacher, PaperPill, sectionsText } from './academicsUi'
import { ExamAnalysis } from './ExamAnalysis'
import { ModerationPanel } from './ModerationPanel'
import { ReportCardDialog } from './ReportCardDialog'
import { useYearWriteBlock } from '@/data/years/mode'

type Tab = 'status' | 'analysis'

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
  const yearLock = useYearWriteBlock()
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
  const { setExamStatus } = useExamsActions()
  // Prompt 26: Approve all and Publish go through the API in a real session (the server approves all or none, and
  // publishes all or nothing); the buttons follow the person's permissions.
  const { approveAll: approveAllPapers, publishExam } = useModerationActions()
  const api = useDataSource() === 'api'
  const mayApprove = useCan('academics.marks.approve') || !api
  const mayPublish = useCan('academics.results.publish') || !api
  const [busy, setBusy] = useState(false)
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
  // A class's size: in a signed-in session the papers say (the server counted the class); otherwise the mock's roster.
  const classSize = (id: string) => (api ? Math.max(0, ...cells.filter((c) => c.sectionId === id).map((c) => c.total)) : getStudentsBySection(id).length)
  const students = exam.sectionIds.reduce((n, id) => n + classSize(id), 0)
  const publishedOn = getExamPublishedOn(exam.id)
  const published = exam.status === 'published'
  const submitted = cells.filter((c) => c.status === 'submitted')

  async function approveAll() {
    setBusy(true)
    try {
      // Exactly the papers this screen lists as submitted: the server approves them all, or none if one has moved on.
      const approved = await approveAllPapers(
        exam.id,
        submitted.map((c) => ({ examId: exam.id, sectionId: c.sectionId, subjectId: c.subjectId })),
        userId,
      )
      toast.success(`${approved} ${approved === 1 ? 'paper' : 'papers'} approved`, { description: `${exam.name} · ${counts.moderated + approved} of ${cells.length} moderated · locked for teachers` })
    } catch (error) {
      toast.error("The papers weren't approved", { description: actionErrorMessage(error) })
    } finally {
      setBusy(false)
    }
  }

  async function publish() {
    setBusy(true)
    try {
      const done = await publishExam(exam.id)
      toast.success('Results published', { description: `${exam.name} · report cards generated for ${done.reportCards ?? students} students · parents can see them now` })
    } catch (error) {
      toast.error("Results weren't published", { description: actionErrorMessage(error) })
    } finally {
      setBusy(false)
    }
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
              <Button onClick={() => setPublishOpen(true)} disabled={!readyToPublish || !mayPublish || busy || yearLock.blocked} aria-describedby="publish-note">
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
              submitted.length > 0 && !published && mayApprove ? (
                <Button variant="outline" onClick={() => setApproveAllOpen(true)} disabled={busy || yearLock.blocked}>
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
                  {readyToPublish ? (mayPublish ? 'Every paper is moderated. You can publish results.' : 'Every paper is moderated. Results are ready to publish.') : 'Publish results unlocks when every paper is moderated.'}
                </p>
              )}
            </div>
            <Matrix
              exam={exam}
              classSize={classSize}
              cellOf={(sectionId, subjectId) => cells.find((c) => c.sectionId === sectionId && c.subjectId === subjectId)!}
              onOpen={(sectionId, subjectId) => {
                setCell({ sectionId, subjectId })
                setPanelOpen(true)
              }}
            />
          </SectionCard>
        </TabsContent>

        <TabsContent value="analysis">
          {published ? (
            <AnalysisGate examId={exam.id}>
              <ExamAnalysis exam={exam} />
            </AnalysisGate>
          ) : (
            <EmptyState
              module="aca"
              title="Analysis appears once results are published"
              description={`${counts.moderated} of ${cells.length} papers are moderated. Moderate the rest, then publish results to see subject averages, the grade spread and toppers.`}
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

/** Prompt 26: the published exam's analysis from the API (its frozen report cards) before the tab shows. */
function AnalysisGate({ examId, children }: { examId: string; children: ReactNode }) {
  return <LoadGate loader={useExamAnalysisLoader([examId])}>{children}</LoadGate>
}

/** Subjects down, classes across. Every cell opens the paper. */
function Matrix({
  exam,
  classSize,
  cellOf,
  onOpen,
}: {
  exam: Exam
  classSize: (sectionId: string) => number
  cellOf: (sectionId: string, subjectId: string) => PaperCell
  onOpen: (sectionId: string, subjectId: string) => void
}) {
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
                {sectionLabel(id)} <span className="font-normal text-ink3">· {classSize(id)} students</span>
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
                const teacher = paperTeacher(sectionId, sub.subjectId, c.submission?.by)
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
                        {teacher.id && <span className="block truncate">{teacher.name}</span>}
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
