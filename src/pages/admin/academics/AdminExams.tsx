import { useState, type ReactNode } from 'react'
import { useNavigate } from 'react-router-dom'
import { FileSpreadsheet, Plus } from 'lucide-react'
import { formatDayMonth, parseISODate } from '@/lib/format'
import { getAllExams, getExamMatrix, getExamPublishedOn, school, type Exam } from '@/mock'
import { LoadGate } from '@/data/LoadGate'
import { useExamsLoader } from '@/data/exams/loaders'
import { useDataSource } from '@/data/source'
import { useCan } from '@/lib/permissions'
import { ServerImportDialog } from '../imports/ServerImportDialog'
import { useLiveData } from '@/store'
import { DataTable, EmptyState, FilterBar, PageHeader, StatusPill, type Column, type FilterDef, type FilterValues } from '@/components/app'
import { Button } from '@/components/ui/button'
import { AdminOnly, EXAM_STATUS, examDates, examUrl, sectionsText } from './academicsUi'
import { CreateExamPanel } from './CreateExamPanel'

interface Row {
  exam: Exam
  papers: number
  /** Submitted or moderated */
  ready: number
  moderated: number
  readyToPublish: boolean
  publishedOn?: string
  first: string
  /** Filter value: the exam status, or "ready" when every paper is moderated. */
  stage: string
}

/** /admin/exams: every exam with its status and marks progress, and Create exam. */
export default function AdminExams() {
  return (
    <AdminOnly>
      <ExamsGate>
        <ExamsList />
      </ExamsGate>
    </AdminOnly>
  )
}

/** Prompt 25: this year's exams and papers from the API before the page shows. */
function ExamsGate({ children }: { children: ReactNode }) {
  return <LoadGate loader={useExamsLoader()}>{children}</LoadGate>
}

function ExamsList() {
  useLiveData()
  const navigate = useNavigate()
  const [filters, setFilters] = useState<FilterValues>({})
  const [createOpen, setCreateOpen] = useState(false)
  // Prompt 25: last year's marks come in through the import tooling (an API session, the exam cell).
  const fromApi = useDataSource() === 'api'
  const mayImport = useCan('academics.exams.manage')
  const canImport = fromApi && mayImport
  const [importOpen, setImportOpen] = useState(false)

  const rows: Row[] = getAllExams().map((exam) => {
    const m = getExamMatrix(exam.id)
    const c = m?.counts
    return {
      exam,
      papers: m?.cells.length ?? 0,
      ready: (c?.submitted ?? 0) + (c?.moderated ?? 0),
      moderated: c?.moderated ?? 0,
      readyToPublish: m?.readyToPublish ?? false,
      publishedOn: getExamPublishedOn(exam.id),
      first: exam.subjects.map((s) => s.date).sort()[0] ?? '',
      stage: m?.readyToPublish ? 'ready' : exam.status,
    }
  })

  const filterDefs: FilterDef[] = [
    { type: 'search', id: 'q', label: 'Search', placeholder: 'Exam name' },
    { type: 'select', id: 'term', label: 'Term', options: [...new Set(rows.map((r) => r.exam.term))].map((t) => ({ value: t, label: t })) },
    {
      type: 'select',
      id: 'stage',
      label: 'Status',
      options: [
        { value: 'draft', label: 'Draft' },
        { value: 'marks_entry', label: 'Marks entry' },
        { value: 'ready', label: 'Ready to publish' },
        { value: 'published', label: 'Published' },
      ],
    },
  ]
  const q = typeof filters.q === 'string' ? filters.q.trim().toLowerCase() : ''
  const visible = rows.filter((r) => (!filters.term || r.exam.term === filters.term) && (!filters.stage || r.stage === filters.stage) && (!q || r.exam.name.toLowerCase().includes(q)))

  const columns: Column<Row>[] = [
    {
      id: 'name',
      header: 'Exam',
      hideable: false,
      sortable: true,
      accessor: (r) => r.exam.name,
      cell: (r) => (
        <span className="block py-1 leading-tight">
          <span className="block font-semibold text-ink">{r.exam.name}</span>
          <span className="block text-xs text-ink3">
            {r.exam.term} · {sectionsText(r.exam.sectionIds)}
          </span>
        </span>
      ),
    },
    { id: 'dates', header: 'Dates', sortable: true, width: '150px', accessor: (r) => r.first, cell: (r) => <span className="whitespace-nowrap text-ink2">{examDates(r.exam)}</span> },
    { id: 'papers', header: 'Papers', align: 'right', width: '90px', sortable: true, accessor: (r) => r.papers, cell: (r) => <span className="text-ink2 tabular-nums">{r.papers}</span> },
    {
      id: 'progress',
      header: 'Marks',
      width: '220px',
      sortable: true,
      accessor: (r) => (r.exam.status === 'published' ? 2 : r.papers ? r.ready / r.papers + r.moderated / r.papers : 0),
      cell: (r) =>
        r.exam.status === 'published' ? (
          <span className="text-ink2">All {r.papers} papers published</span>
        ) : r.exam.status === 'draft' ? (
          <span className="text-ink3">Marks entry not open yet</span>
        ) : (
          <span className="flex items-center gap-2.5">
            <span className="h-1.5 w-16 overflow-hidden rounded-full bg-paper2 ring-1 ring-line ring-inset" aria-hidden>
              <span className="block h-full rounded-full bg-aca" style={{ width: `${r.papers ? (r.ready / r.papers) * 100 : 0}%` }} />
            </span>
            <span className="text-xs leading-tight text-ink2 tabular-nums">
              {r.ready} of {r.papers} submitted
              <span className="block text-ink3">{r.moderated} moderated</span>
            </span>
          </span>
        ),
    },
    {
      id: 'status',
      header: 'Status',
      width: '190px',
      sortable: true,
      accessor: (r) => ['draft', 'marks_entry', 'moderation', 'ready', 'published'].indexOf(r.stage),
      cell: (r) =>
        r.exam.status === 'published' ? (
          <StatusPill size="sm" variant="good">
            Published{r.publishedOn ? ` · ${formatDayMonth(parseISODate(r.publishedOn))}` : ''}
          </StatusPill>
        ) : r.readyToPublish ? (
          <StatusPill size="sm" variant="good">
            Ready to publish
          </StatusPill>
        ) : (
          <StatusPill size="sm" variant={EXAM_STATUS[r.exam.status].variant}>
            {EXAM_STATUS[r.exam.status].label}
          </StatusPill>
        ),
    },
  ]

  const published = rows.filter((r) => r.exam.status === 'published').length

  return (
    <>
      <PageHeader
        title="Exams"
        subtitle={`${rows.length} exams in ${school.academicYear} · ${published} published`}
        module="aca"
        actions={
          <>
            {canImport && (
              <Button variant="outline" onClick={() => setImportOpen(true)}>
                <FileSpreadsheet />
                Import last year’s marks
              </Button>
            )}
            {mayImport && (
              <Button onClick={() => setCreateOpen(true)}>
                <Plus />
                Create exam
              </Button>
            )}
          </>
        }
      />
      <DataTable
        label="Exams"
        data={visible}
        columns={columns}
        getRowId={(r) => r.exam.id}
        onRowClick={(r) => navigate(examUrl(r.exam.id))}
        toolbar={<FilterBar filters={filterDefs} values={filters} onChange={setFilters} />}
        emptyState={
          <EmptyState compact module="aca" title={q ? `No exams match "${String(filters.q).trim()}"` : 'No exams match these filters'} description="Clear the filters, or create an exam." action={{ label: 'Clear filters', onClick: () => setFilters({}) }} />
        }
      />
      <CreateExamPanel open={createOpen} onOpenChange={setCreateOpen} onCreated={(id) => navigate(examUrl(id))} />
      {canImport && <ServerImportDialog kind="marks" open={importOpen} onOpenChange={setImportOpen} />}
    </>
  )
}
