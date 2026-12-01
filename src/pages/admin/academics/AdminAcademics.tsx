import { useEffect, useState, type ReactNode } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { Plus } from 'lucide-react'
import { formatDate, parseISODate, resultCount } from '@/lib/format'
import { useCan } from '@/lib/permissions'
import { getSchoolSyllabus, getSectionSubjects, getSubjectTeacher, getTimetableSections, isStaleSyllabus, subjectShort, weekStartISO } from '@/mock'
import { useLiveData } from '@/store'
import { EmptyState, FilterBar, PageHeader, type FilterDef, type FilterValues } from '@/components/app'
import { Button } from '@/components/ui/button'
import { AdminOnly, planUrl, teacherName } from './academicsUi'
import { ClassSyllabusCard } from './ClassSyllabusCard'
import { CreatePlanPanel } from './CreatePlanPanel'
import { LoadGate } from '@/data/LoadGate'
import { useSyllabusPlansLoader } from '@/data/learning/loaders'
import { classGroups, filterClassGroups, isBehind } from '@/data/learning/classGroups'
import { useAdminTimetableLoader } from '@/data/timetable/loaders'

/** Subjects that never have a syllabus plan (Create plan doesn't offer them either). */
const NO_PLAN = new Set(['sub-lib', 'sub-pe'])

/** A section's subjects, as Create plan offers them (a real school records no subjects per class: all of its own). */
const subjectIdsOf = (sectionId: string): string[] =>
  getSectionSubjects(sectionId)
    .map((x) => x.subjectId)
    .filter((id) => !NO_PLAN.has(id))

/**
 * /admin/academics (?filter=behind|stale from the dashboard alerts): every class-section; opening one lists all its
 * subjects, and selecting a subject shows how far its syllabus has got.
 */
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
  // The sections, their subjects and who teaches them.
  const timetable = useAdminTimetableLoader()
  return (
    <LoadGate loader={timetable}>
      <ClassList />
    </LoadGate>
  )
}

function ClassList() {
  useLiveData()
  const navigate = useNavigate()
  const [params] = useSearchParams()
  const canPlan = useCan('academics.syllabus.plan')
  const [filters, setFilters] = useState<FilterValues>(() => {
    const f = params.get('filter')
    return f === 'behind' ? { behind: true } : f === 'stale' ? { stale: true } : {}
  })
  const [createFor, setCreateFor] = useState<{ sectionId?: string; subjectId?: string } | null>(null)
  // Sections the reader opened or closed; the rest follow the filters (openByDefault).
  const [toggled, setToggled] = useState<Record<string, boolean>>({})
  const [selected, setSelected] = useState<Record<string, string>>({})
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

  const groups = classGroups({
    sections: getTimetableSections(),
    plans: rows,
    subjectIdsOf,
    subjectName: subjectShort,
    teacherOf: (sectionId, subjectId) => teacherName(getSubjectTeacher(sectionId, subjectId)),
    teacherName,
    isStale: isStaleSyllabus,
  })
  const classes = [...new Set(groups.map((g) => g.className))]
  const filterDefs: FilterDef[] = [
    { type: 'search', id: 'q', label: 'Search', placeholder: 'Class, subject or teacher' },
    { type: 'select', id: 'class', label: 'Class', options: classes.map((c) => ({ value: c, label: `Class ${c}` })) },
    { type: 'toggle', id: 'behind', label: 'Behind only' },
    { type: 'toggle', id: 'stale', label: 'Not updated this week' },
  ]

  const q = typeof filters.q === 'string' ? filters.q.trim() : ''
  const visible = filterClassGroups(groups, {
    className: typeof filters.class === 'string' ? filters.class : undefined,
    behind: filters.behind === true,
    stale: filters.stale === true,
    q,
  })
  // A filter that picks out subjects opens the sections it leaves, so the matches are in view.
  const openByDefault = Boolean(q || filters.behind || filters.stale)

  function changeFilters(next: FilterValues) {
    setToggled({})
    setFilters(next)
  }

  const behind = rows.filter(isBehind).length
  const stale = rows.filter(isStaleSyllabus).length

  return (
    <>
      <PageHeader
        title="Academics"
        subtitle={`${rows.length} class-subjects tracked · ${behind} more than 10% behind · ${stale} not updated this week`}
        module="aca"
        actions={
          canPlan && (
            <Button onClick={() => setCreateFor({})}>
              <Plus />
              Create plan
            </Button>
          )
        }
      />

      <FilterBar
        className="mb-4"
        filters={filterDefs}
        values={filters}
        onChange={changeFilters}
        summary={resultCount(visible.length, groups.length, 'class section', 'class sections')}
        actions={<p className="text-xs text-ink3">Behind = more than 10% behind the plan · this week = since {formatDate(parseISODate(weekStartISO()))}</p>}
      />

      {groups.length === 0 ? (
        <EmptyState
          compact
          module="aca"
          title="No classes yet"
          description="Classes appear here once the school's sections are set up."
          action={{ label: 'Open timetable', onClick: () => navigate('/admin/timetable') }}
        />
      ) : visible.length === 0 ? (
        <EmptyState
          compact
          module="aca"
          title={filters.behind && !filters.stale && !filters.class && !q ? 'No class is more than 10% behind' : q ? `No classes match "${q}"` : 'No classes match these filters'}
          description="Clear the filters to see every class and subject."
          action={{ label: 'Clear filters', onClick: () => changeFilters({}) }}
        />
      ) : (
        <ul className="flex flex-col gap-3" aria-label="Classes">
          {visible.map((g) => (
            <ClassSyllabusCard
              key={g.sectionId}
              group={g}
              open={toggled[g.sectionId] ?? openByDefault}
              onToggle={(open) => setToggled((t) => ({ ...t, [g.sectionId]: open }))}
              selectedId={selected[g.sectionId]}
              onSelect={(id) => setSelected((s) => ({ ...s, [g.sectionId]: id }))}
              onOpenPlan={(id) => navigate(planUrl(id))}
              onCreatePlan={canPlan ? (subjectId) => setCreateFor({ sectionId: g.sectionId, subjectId }) : undefined}
            />
          ))}
        </ul>
      )}

      <CreatePlanPanel
        open={createFor !== null}
        initialSectionId={createFor?.sectionId}
        initialSubjectId={createFor?.subjectId}
        onOpenChange={(o) => !o && setCreateFor(null)}
        onCreated={(id) => navigate(planUrl(id))}
      />
    </>
  )
}
