import { useEffect, useState, type ReactNode } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { Plus } from 'lucide-react'
import { formatDate, parseISODate } from '@/lib/format'
import { getSchoolSyllabus, getSyllabusPlan, isStaleSyllabus, sectionLabel, subjectShort, weekStartISO, type SyllabusGapRow } from '@/mock'
import { useLiveData } from '@/store'
import { DataTable, EmptyState, FilterBar, PageHeader, StatusDot, StatusPill, type Column, type FilterDef, type FilterValues } from '@/components/app'
import { Button } from '@/components/ui/button'
import { gapStatus } from '@/pages/staff/class/syllabus'
import { AdminOnly, agoText, planUrl, teacherName } from './academicsUi'
import { CreatePlanPanel } from './CreatePlanPanel'
import { BEHIND_GAP } from '@shared/learning'
import { LoadGate } from '@/data/LoadGate'
import { useSyllabusPlansLoader } from '@/data/learning/loaders'

/** The dashboard's "more than 10% behind syllabus" rule (getAttentionAlerts). */
const isBehind = (r: SyllabusGapRow) => r.gap > BEHIND_GAP
const classOf = (sectionId: string) => sectionLabel(sectionId).split('-')[0]

/** /admin/academics (?filter=behind|stale from the dashboard alerts): every tracked syllabus plan, with Create plan. */
export default function AdminAcademics() {
  const [params] = useSearchParams()
  return (
    <AdminOnly>
      <PlansGate>
        <AcademicsList key={params.get('filter') ?? ''} />
      </PlansGate>
    </AdminOnly>
  )
}

/** Prompt 24: the school's plans from the API before the page shows. */
export function PlansGate({ children }: { children: ReactNode }) {
  const loader = useSyllabusPlansLoader()
  return <LoadGate loader={loader}>{children}</LoadGate>
}

function AcademicsList() {
  useLiveData()
  const navigate = useNavigate()
  const [params] = useSearchParams()
  const [filters, setFilters] = useState<FilterValues>(() => {
    const f = params.get('filter')
    return f === 'behind' ? { behind: true } : f === 'stale' ? { stale: true } : {}
  })
  const [createOpen, setCreateOpen] = useState(false)
  const rows = getSchoolSyllabus()

  // ?section=&subject= (a row on the dashboard's syllabus table) opens that plan.
  const section = params.get('section')
  const subject = params.get('subject')
  const target = section && subject ? rows.find((r) => r.sectionId === section && r.subjectId === subject) : undefined
  useEffect(() => {
    if (target) navigate(planUrl(target.id), { replace: true })
    // Only on arrival.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const chaptersOf = (id: string) => getSyllabusPlan(id)?.chapters.length
  const classes = [...new Set(rows.map((r) => classOf(r.sectionId)))].sort((a, b) => Number(b) - Number(a))
  const filterDefs: FilterDef[] = [
    { type: 'search', id: 'q', label: 'Search', placeholder: 'Class, subject or teacher' },
    { type: 'select', id: 'class', label: 'Class', options: classes.map((c) => ({ value: c, label: `Class ${c}` })) },
    { type: 'toggle', id: 'behind', label: 'Behind only' },
    { type: 'toggle', id: 'stale', label: 'Not updated this week' },
  ]

  const q = typeof filters.q === 'string' ? filters.q.trim().toLowerCase() : ''
  const visible = rows.filter(
    (r) =>
      (!filters.class || classOf(r.sectionId) === filters.class) &&
      (!filters.behind || isBehind(r)) &&
      (!filters.stale || isStaleSyllabus(r)) &&
      (!q || `${sectionLabel(r.sectionId)} ${subjectShort(r.subjectId)} ${teacherName(r.teacherId)}`.toLowerCase().includes(q)),
  )

  const columns: Column<SyllabusGapRow>[] = [
    {
      id: 'class',
      header: 'Class · subject',
      hideable: false,
      sortable: true,
      accessor: (r) => `${sectionLabel(r.sectionId)} ${subjectShort(r.subjectId)}`,
      cell: (r) => (
        <span className="font-semibold text-ink">
          {sectionLabel(r.sectionId)} {subjectShort(r.subjectId)}
        </span>
      ),
    },
    { id: 'teacher', header: 'Teacher', sortable: true, accessor: (r) => teacherName(r.teacherId) },
    {
      id: 'chapters',
      header: 'Chapters',
      align: 'right',
      width: '100px',
      sortable: true,
      accessor: (r) => chaptersOf(r.id) ?? null,
      cell: (r) => {
        const n = chaptersOf(r.id)
        return n ? (
          <span className="text-ink2 tabular-nums">{n}</span>
        ) : (
          <span className="text-ink3" title="Tracked from the teacher's weekly update; no chapter plan on School OS">
            —
          </span>
        )
      },
    },
    { id: 'expected', header: 'Expected', align: 'right', width: '100px', sortable: true, accessor: (r) => r.expectedPct, cell: (r) => <span className="text-ink2 tabular-nums">{r.expectedPct}%</span> },
    { id: 'actual', header: 'Actual', align: 'right', width: '90px', sortable: true, accessor: (r) => r.actualPct, cell: (r) => <span className="font-semibold text-ink tabular-nums">{r.actualPct}%</span> },
    {
      id: 'gap',
      header: 'Gap',
      width: '130px',
      sortable: true,
      accessor: (r) => r.gap,
      cell: (r) => {
        const g = gapStatus(r.actualPct, r.expectedPct)
        return (
          <StatusPill size="sm" variant={g.variant}>
            {g.label}
          </StatusPill>
        )
      },
    },
    {
      id: 'updated',
      header: 'Last update',
      width: '200px',
      sortable: true,
      accessor: (r) => r.lastUpdated ?? '',
      cell: (r) =>
        r.lastUpdated ? (
          <span className="flex items-center gap-2 whitespace-nowrap text-ink2">
            {isStaleSyllabus(r) && <StatusDot variant="warn" />}
            {formatDate(parseISODate(r.lastUpdated))} · {agoText(r.lastUpdated)}
          </span>
        ) : (
          <span className="text-ink3">Never</span>
        ),
    },
  ]

  const behind = rows.filter(isBehind).length
  const stale = rows.filter(isStaleSyllabus).length

  return (
    <>
      <PageHeader
        title="Academics"
        subtitle={`${rows.length} class-subjects tracked · ${behind} more than 10% behind · ${stale} not updated this week`}
        module="aca"
        actions={
          <Button onClick={() => setCreateOpen(true)}>
            <Plus />
            Create plan
          </Button>
        }
      />

      <DataTable
        label="Syllabus plans"
        data={visible}
        columns={columns}
        getRowId={(r) => r.id}
        onRowClick={(r) => navigate(planUrl(r.id))}
        initialSort={{ id: 'gap', dir: 'desc' }}
        pageSize={25}
        toolbar={
          <FilterBar
            filters={filterDefs}
            values={filters}
            onChange={setFilters}
            actions={<p className="text-xs text-ink3">Behind = more than 10% behind the plan · this week = since {formatDate(parseISODate(weekStartISO()))}</p>}
          />
        }
        emptyState={
          <EmptyState
            compact
            module="aca"
            title={filters.behind && !filters.stale && !filters.class && !q ? 'No class is more than 10% behind' : q ? `No plans match "${String(filters.q).trim()}"` : 'No plans match these filters'}
            description="Clear the filters to see every tracked class and subject."
            action={{ label: 'Clear filters', onClick: () => setFilters({}) }}
          />
        }
      />

      <CreatePlanPanel open={createOpen} onOpenChange={setCreateOpen} onCreated={(id) => navigate(planUrl(id))} />
    </>
  )
}
