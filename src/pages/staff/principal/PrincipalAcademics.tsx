import { useState } from 'react'
import { Bell } from 'lucide-react'
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { cn } from '@/lib/utils'
import { formatDate, formatDayMonth, parseISODate } from '@/lib/format'
import { cbseGrade } from '@/lib/grades'
import {
  getAllExams,
  getExamAnalytics,
  getExamProgress,
  getExamPublishedOn,
  getSchoolSyllabus,
  getStaff,
  getSyllabus,
  isStaleSyllabus,
  sectionLabel,
  subjectShort,
  TODAY_ISO,
  WEEK_START_ISO,
  type Chapter,
  type Exam,
  type SyllabusGapRow,
} from '@/mock'
import { useLiveData, useSession } from '@/store'
import { DataTable, EmptyState, PageHeader, SectionCard, SidePanel, StatusDot, StatusPill, Tabs, TabsContent, TabsList, TabsTrigger, toast, useTabParam, type Column } from '@/components/app'
import { Button } from '@/components/ui/button'
import PlaceholderPage from '@/pages/PlaceholderPage'
import { CHAPTER_STATUS, gapStatus, isOverdue, targetRange } from '../class/syllabus'
import { gradeVariant, round1 } from '../marks/grading'
import { FilterChips } from './FilterChips'
import { useQueryParam } from './useQueryParam'

const TABS = ['syllabus', 'exams'] as const
type Tab = (typeof TABS)[number]
type SyllabusFilter = 'all' | 'behind' | 'stale'

const teacherName = (id: string) => getStaff(id)?.name ?? id
const daysSince = (iso: string) => Math.round((parseISODate(TODAY_ISO).getTime() - parseISODate(iso).getTime()) / 86_400_000)
const agoText = (iso: string) => {
  const d = daysSince(iso)
  return d === 0 ? 'today' : d === 1 ? 'yesterday' : `${d} days ago`
}
const isBehind = (r: SyllabusGapRow) => r.gap > 10

/** /staff/academics (?tab=syllabus|exams, ?filter=behind|stale): the principal's view of syllabus progress and exams. */
export default function PrincipalAcademics() {
  const role = useSession((s) => s.currentRole)
  return role === 'principal' ? <AcademicsPage /> : <PlaceholderPage />
}

function AcademicsPage() {
  useLiveData()
  const [rawTab, setTab] = useTabParam<Tab>('syllabus')
  const tab: Tab = (TABS as readonly string[]).includes(rawTab) ? rawTab : 'syllabus'
  const behind = getSchoolSyllabus().filter(isBehind).length

  return (
    <>
      <PageHeader module="aca" title="Academics" subtitle="Syllabus progress and exams across the school" />
      <Tabs value={tab} onValueChange={setTab}>
        <TabsList>
          <TabsTrigger value="syllabus" count={behind || undefined}>
            Syllabus
          </TabsTrigger>
          <TabsTrigger value="exams">Exams</TabsTrigger>
        </TabsList>
        <TabsContent value="syllabus">
          <SyllabusTab />
        </TabsContent>
        <TabsContent value="exams">
          <ExamsTab />
        </TabsContent>
      </Tabs>
    </>
  )
}

// ── Syllabus ──────────────────────────────────────────────────────────────────
function SyllabusTab() {
  const [rawFilter, setFilter] = useQueryParam('filter')
  const filter: SyllabusFilter = rawFilter === 'behind' || rawFilter === 'stale' ? rawFilter : 'all'
  const [selected, setSelected] = useState<SyllabusGapRow | null>(null)
  const [panelOpen, setPanelOpen] = useState(false)

  const rows = getSchoolSyllabus()
  const matches = (r: SyllabusGapRow, f: SyllabusFilter) => f === 'all' || (f === 'behind' ? isBehind(r) : isStaleSyllabus(r))
  const visible = rows.filter((r) => matches(r, filter))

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
    { id: 'expected', header: 'Expected', align: 'right', width: '110px', sortable: true, accessor: (r) => r.expectedPct, cell: (r) => <span className="text-ink2 tabular-nums">{r.expectedPct}%</span> },
    { id: 'actual', header: 'Actual', align: 'right', width: '100px', sortable: true, accessor: (r) => r.actualPct, cell: (r) => <span className="font-semibold text-ink tabular-nums">{r.actualPct}%</span> },
    {
      id: 'gap',
      header: 'Gap',
      width: '140px',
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
      header: 'Last updated',
      width: '210px',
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

  return (
    <>
      <DataTable
        key={filter}
        label="Syllabus progress by class and subject"
        data={visible}
        columns={columns}
        getRowId={(r) => r.id}
        initialSort={{ id: 'gap', dir: 'desc' }}
        onRowClick={(r) => {
          setSelected(r)
          setPanelOpen(true)
        }}
        toolbar={
          <div className="flex flex-wrap items-center gap-3">
            <FilterChips
              label="Filter classes"
              value={filter}
              onChange={(v) => setFilter(v === 'all' ? null : v)}
              options={[
                { value: 'all', label: 'All', count: rows.length },
                { value: 'behind', label: 'Behind schedule', count: rows.filter(isBehind).length },
                { value: 'stale', label: 'Not updated this week', count: rows.filter(isStaleSyllabus).length },
              ]}
            />
            <p className="text-xs text-ink3">Behind = more than 10% behind the plan · this week = since {formatDate(parseISODate(WEEK_START_ISO))}</p>
          </div>
        }
        emptyState={
          <EmptyState
            compact
            module="aca"
            title={filter === 'behind' ? 'No class is more than 10% behind' : 'Every plan was updated this week'}
            description="Classes that need attention appear here."
            action={{ label: 'Show all classes', onClick: () => setFilter(null) }}
          />
        }
      />
      {selected && <SyllabusPanel row={selected} open={panelOpen} onOpenChange={setPanelOpen} />}
    </>
  )
}

function SyllabusPanel({ row, open, onOpenChange }: { row: SyllabusGapRow; open: boolean; onOpenChange: (open: boolean) => void }) {
  const plan = getSyllabus(row.sectionId, row.subjectId)
  const teacher = teacherName(row.teacherId)
  const g = gapStatus(row.actualPct, row.expectedPct)
  const label = `${sectionLabel(row.sectionId)} ${subjectShort(row.subjectId)}`

  return (
    <SidePanel
      open={open}
      onOpenChange={onOpenChange}
      size="wide"
      title={label}
      description={`${teacher} · last updated ${row.lastUpdated ? `${formatDate(parseISODate(row.lastUpdated))} (${agoText(row.lastUpdated)})` : 'never'}`}
      footer={
        <>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Close
          </Button>
          <Button onClick={() => toast.success('Teacher nudged', { description: `Reminder sent to ${teacher} · ${label} · ${g.label}` })}>
            <Bell />
            Nudge teacher
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-5">
        <dl className="grid grid-cols-3 gap-3">
          <Figure label="Expected" value={`${row.expectedPct}%`} />
          <Figure label="Actual" value={`${row.actualPct}%`} />
          <div className="rounded-card bg-paper2 p-3">
            <dt className="text-xs font-semibold text-ink3">Gap</dt>
            <dd className="mt-1.5">
              <StatusPill variant={g.variant}>{g.label}</StatusPill>
            </dd>
          </div>
        </dl>
        {plan ? (
          <ChapterTable chapters={plan.chapters} label={label} />
        ) : (
          <EmptyState
            compact
            module="aca"
            title="No chapter plan on School OS for this class"
            description="Only the sample classes have chapter-by-chapter plans. These figures are the teacher's latest update."
          />
        )}
      </div>
    </SidePanel>
  )
}

/** The teacher's chapter list, read-only. */
function ChapterTable({ chapters, label }: { chapters: Chapter[]; label: string }) {
  const numberOf = new Map(chapters.map((c, i) => [c.id, i + 1]))
  const columns: Column<Chapter>[] = [
    { id: 'n', header: '#', width: '48px', align: 'right', cell: (c) => <span className="font-semibold text-ink3 tabular-nums">{numberOf.get(c.id)}</span> },
    {
      id: 'chapter',
      header: 'Chapter · target dates',
      cell: (c) => (
        <div className="py-1.5">
          <p className="font-semibold text-ink">{c.title}</p>
          <p className="mt-0.5 flex flex-wrap items-center gap-2 text-xs text-ink3">
            {targetRange(c)}
            {isOverdue(c) && (
              <StatusPill variant="bad" size="sm">
                Overdue
              </StatusPill>
            )}
          </p>
        </div>
      ),
    },
    {
      id: 'status',
      header: 'Status',
      width: '120px',
      cell: (c) => (
        <StatusPill size="sm" variant={CHAPTER_STATUS[c.status].variant}>
          {CHAPTER_STATUS[c.status].label}
        </StatusPill>
      ),
    },
    {
      id: 'progress',
      header: 'Progress',
      width: '120px',
      cell: (c) => (
        <span className="flex items-center gap-2">
          <span className="h-1.5 w-12 overflow-hidden rounded-full bg-paper2 ring-1 ring-line ring-inset" aria-hidden>
            <span className="block h-full rounded-full bg-aca" style={{ width: `${c.progressPct}%` }} />
          </span>
          <span className="text-xs font-semibold text-ink2 tabular-nums">{c.progressPct}%</span>
        </span>
      ),
    },
    { id: 'done', header: 'Completed', width: '100px', cell: (c) => (c.actualEnd ? <span className="text-ink2">{formatDayMonth(parseISODate(c.actualEnd))}</span> : <span className="text-ink3">—</span>) },
  ]
  return <DataTable label={`Chapters for ${label}`} data={chapters} columns={columns} getRowId={(c) => c.id} pagination={false} controls={false} maxHeight="none" />
}

function Figure({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-card bg-paper2 p-3">
      <dt className="text-xs font-semibold text-ink3">{label}</dt>
      <dd className="mt-1 text-xl font-extrabold text-ink tabular-nums">{value}</dd>
    </div>
  )
}

// ── Exams ─────────────────────────────────────────────────────────────────────
function ExamsTab() {
  const exams = getAllExams()
  const published = exams.filter((e) => e.status === 'published')
  const [selectedId, setSelectedId] = useState(published[0]?.id)
  const selected = published.find((e) => e.id === selectedId)

  if (!exams.length) {
    return <EmptyState module="aca" title="No exams yet" description="Exams appear here once the exam cell schedules them." />
  }

  return (
    <div className="flex flex-col gap-5">
      <div className="grid grid-cols-3 gap-4">
        {exams.map((e) => (
          <ExamCard key={e.id} exam={e} selected={e.id === selected?.id} onSelect={() => setSelectedId(e.id)} />
        ))}
      </div>
      {selected ? (
        <ExamResults exam={selected} />
      ) : (
        <EmptyState compact module="aca" title="No published results yet" description="Pick a published exam above to see class averages and toppers." />
      )}
    </div>
  )
}

function ExamCard({ exam, selected, onSelect }: { exam: Exam; selected: boolean; onSelect: () => void }) {
  const dates = exam.subjects.map((s) => s.date).sort()
  const range = `${formatDayMonth(parseISODate(dates[0]))} – ${formatDayMonth(parseISODate(dates[dates.length - 1]))}`
  const publishedOn = getExamPublishedOn(exam.id)
  const progress = exam.status === 'marks_entry' ? getExamProgress(exam.id) : undefined
  const body = (
    <>
      <p className="text-xs font-semibold text-ink3">
        {exam.term} · {range}
      </p>
      <h3 className="mt-1 text-base font-bold text-ink">{exam.name}</h3>
      <div className="mt-3">
        {exam.status === 'published' ? (
          <StatusPill variant="good">Published{publishedOn ? ` · ${formatDayMonth(parseISODate(publishedOn))}` : ''}</StatusPill>
        ) : progress ? (
          <StatusPill variant="warn">
            Marks entry · {progress.done} of {progress.total} papers
          </StatusPill>
        ) : exam.status === 'moderation' ? (
          <StatusPill>In moderation</StatusPill>
        ) : (
          <StatusPill>Draft</StatusPill>
        )}
      </div>
      {progress && (
        <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-paper2 ring-1 ring-line ring-inset" aria-hidden>
          <div className="h-full rounded-full bg-aca" style={{ width: `${progress.total ? (progress.done / progress.total) * 100 : 0}%` }} />
        </div>
      )}
      <p className="mt-3 text-xs text-ink3">{exam.status === 'published' ? (selected ? 'Showing results below' : 'View results') : 'Results appear after publishing'}</p>
    </>
  )
  return exam.status === 'published' ? (
    <button
      type="button"
      aria-pressed={selected}
      onClick={onSelect}
      className={cn('cursor-pointer rounded-card border bg-paper p-4 text-left transition-colors hover:bg-paper2', selected ? 'border-role ring-1 ring-role' : 'border-line')}
    >
      {body}
    </button>
  ) : (
    <div className="rounded-card border border-line bg-paper p-4">{body}</div>
  )
}

function ExamResults({ exam }: { exam: Exam }) {
  const a = getExamAnalytics(exam.id)
  if (!a) return null
  const chart = a.bySubject.map((s) => ({ name: subjectShort(s.subjectId), avg: s.avgPct == null ? null : round1(s.avgPct) }))

  return (
    <div className="grid grid-cols-[minmax(0,3fr)_minmax(0,2fr)] items-start gap-6">
      <SectionCard title="Class averages" aside={exam.name}>
        <table className="w-full text-sm">
          <caption className="sr-only">{exam.name}: class averages and top students</caption>
          <thead>
            <tr className="border-b border-line bg-paper2 text-left text-xs text-ink2">
              <th scope="col" className="px-5 py-2.5 font-bold">
                Class
              </th>
              <th scope="col" className="py-2.5 text-right font-bold">
                Average
              </th>
              <th scope="col" className="px-4 py-2.5 font-bold">
                Grade
              </th>
              <th scope="col" className="py-2.5 pr-5 font-bold">
                Top 3
              </th>
            </tr>
          </thead>
          <tbody>
            {a.byClass.map((c) => {
              const grade = c.avgPct == null ? null : cbseGrade(c.avgPct)
              return (
                <tr key={c.sectionId} className="border-b border-line align-top last:border-0">
                  <td className="px-5 py-3 font-semibold text-ink">
                    {sectionLabel(c.sectionId)}
                    <span className="block text-xs font-normal text-ink3">{c.students} students</span>
                  </td>
                  <td className="py-3 text-right font-semibold text-ink tabular-nums">{c.avgPct == null ? '—' : `${round1(c.avgPct)}%`}</td>
                  <td className="px-4 py-3">
                    {grade && (
                      <StatusPill size="sm" variant={gradeVariant(grade)}>
                        {grade}
                      </StatusPill>
                    )}
                  </td>
                  <td className="py-3 pr-5">
                    <ol className="space-y-0.5">
                      {c.top.map((t, i) => (
                        <li key={t.studentId} className="text-sm text-ink2">
                          <span className="mr-1 text-xs text-ink3 tabular-nums">{i + 1}.</span>
                          {t.name} <span className="font-semibold text-ink tabular-nums">{round1(t.pct)}%</span>
                        </li>
                      ))}
                    </ol>
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </SectionCard>

      <SectionCard title="Subject averages" aside="All classes">
        <div className="p-5">
          <div className="h-[230px]">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={chart} margin={{ top: 12, right: 8, bottom: 0, left: 0 }}>
                <CartesianGrid vertical={false} stroke="var(--color-line)" />
                <XAxis dataKey="name" interval={0} tickLine={false} axisLine={{ stroke: 'var(--color-line)' }} tick={{ fill: 'var(--color-ink3)', fontSize: 12 }} />
                <YAxis domain={[0, 100]} ticks={[0, 25, 50, 75, 100]} tickFormatter={(v: number) => `${v}%`} tickLine={false} axisLine={false} width={42} tick={{ fill: 'var(--color-ink3)', fontSize: 12 }} />
                <Tooltip cursor={{ fill: 'var(--color-paper2)' }} content={(p) => <BarTip {...p} />} />
                <Bar dataKey="avg" name="Average" fill="var(--color-aca)" radius={[4, 4, 0, 0]} maxBarSize={36} isAnimationActive={false} />
              </BarChart>
            </ResponsiveContainer>
          </div>
          <table className="mt-4 w-full text-xs">
            <caption className="sr-only">Subject averages</caption>
            <thead>
              <tr className="text-left text-ink3">
                <th scope="col" className="py-1.5 font-semibold">
                  Subject
                </th>
                <th scope="col" className="py-1.5 text-right font-semibold">
                  Average
                </th>
              </tr>
            </thead>
            <tbody>
              {chart.map((s) => (
                <tr key={s.name} className="border-t border-line">
                  <td className="py-1.5 text-ink2">{s.name}</td>
                  <td className="py-1.5 text-right font-semibold text-ink tabular-nums">{s.avg == null ? '—' : `${s.avg}%`}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </SectionCard>
    </div>
  )
}

function BarTip({ active, payload, label }: { active?: boolean; payload?: ReadonlyArray<{ value?: unknown }>; label?: unknown }) {
  if (!active || !payload?.length) return null
  return (
    <div className="rounded-control border border-line bg-paper px-3 py-2 text-xs shadow-md">
      <p className="font-semibold text-ink">{String(label)}</p>
      <p className="text-ink2">
        Average <span className="font-semibold text-ink tabular-nums">{String(payload[0].value)}%</span>
      </p>
    </div>
  )
}
