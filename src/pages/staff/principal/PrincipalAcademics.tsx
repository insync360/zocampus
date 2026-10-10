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
  learningToday,
  weekStartISO,
  type Chapter,
  type ChapterStatus,
  type Exam,
  type SyllabusGapRow,
} from '@/mock'
import { useLiveData, useSession } from '@/store'
import { useT, type Key, type TFunction } from '@/i18n'
import { DataTable, EmptyState, PageHeader, SectionCard, SidePanel, StatusDot, StatusPill, Tabs, TabsContent, TabsList, TabsTrigger, toast, useTabParam, type Column } from '@/components/app'
import { Button } from '@/components/ui/button'
import PlaceholderPage from '@/pages/PlaceholderPage'
import { BEHIND_GAP } from '@shared/learning'
import { LoadGate } from '@/data/LoadGate'
import { useSyllabusPlansLoader } from '@/data/learning/loaders'
import { useExamsLoader } from '@/data/exams/loaders'
import { useExamAnalysisLoader } from '@/data/exams/results-loaders'
import { useLearningActions } from '@/data/learning/actions'
import { actionErrorMessage } from '@/data/people/actions'
import { CHAPTER_STATUS, gapStatus, isOverdue, targetRange } from '../class/syllabus'
import { gradeVariant, round1 } from '../marks/grading'
import { FilterChips } from './FilterChips'
import { gapLabel } from './labels'
import { useQueryParam } from './useQueryParam'

const TABS = ['syllabus', 'exams'] as const
type Tab = (typeof TABS)[number]
type SyllabusFilter = 'all' | 'behind' | 'stale'

const CHAPTER_LABEL: Record<ChapterStatus, Key<'principal'>> = {
  not_started: 'chapter.not_started',
  in_progress: 'chapter.in_progress',
  completed: 'chapter.completed',
}

const teacherName = (id: string) => getStaff(id)?.name ?? id
const daysSince = (iso: string) => Math.round((parseISODate(learningToday()).getTime() - parseISODate(iso).getTime()) / 86_400_000)
const agoText = (iso: string, t: TFunction<'principal'>) => {
  const d = daysSince(iso)
  return d === 0 ? t('ago.today') : d === 1 ? t('ago.yesterday') : t('ago.days', { count: d })
}
const isBehind = (r: SyllabusGapRow) => r.gap > BEHIND_GAP

/** /staff/academics (?tab=syllabus|exams, ?filter=behind|stale): the principal's view of syllabus progress and exams. */
export default function PrincipalAcademics() {
  const role = useSession((s) => s.currentRole)
  return role === 'principal' ? <AcademicsGate /> : <PlaceholderPage />
}

/** Prompt 24: the school's syllabus plans from the API before the page shows. */
function AcademicsGate() {
  const loader = useSyllabusPlansLoader()
  return (
    <LoadGate loader={loader}>
      <AcademicsPage />
    </LoadGate>
  )
}

function AcademicsPage() {
  useLiveData()
  const t = useT('principal')
  const tc = useT('common')
  const [rawTab, setTab] = useTabParam<Tab>('syllabus')
  const tab: Tab = (TABS as readonly string[]).includes(rawTab) ? rawTab : 'syllabus'
  const behind = getSchoolSyllabus().filter(isBehind).length

  return (
    <>
      <PageHeader module="aca" title={t('aca.title')} subtitle={t('aca.subtitle')} />
      <Tabs value={tab} onValueChange={setTab}>
        <TabsList>
          <TabsTrigger value="syllabus" count={behind || undefined}>
            {tc('syllabus')}
          </TabsTrigger>
          <TabsTrigger value="exams">{t('aca.tab.exams')}</TabsTrigger>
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
  const t = useT('principal')
  const tc = useT('common')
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
      header: t('aca.col.classSubject'),
      hideable: false,
      sortable: true,
      accessor: (r) => `${sectionLabel(r.sectionId)} ${subjectShort(r.subjectId)}`,
      cell: (r) => (
        <span className="font-semibold text-ink">
          {sectionLabel(r.sectionId)} {subjectShort(r.subjectId)}
        </span>
      ),
    },
    { id: 'teacher', header: t('aca.col.teacher'), sortable: true, accessor: (r) => teacherName(r.teacherId) },
    { id: 'expected', header: t('aca.col.expected'), align: 'right', width: '110px', sortable: true, accessor: (r) => r.expectedPct, cell: (r) => <span className="text-ink2 tabular-nums">{r.expectedPct}%</span> },
    { id: 'actual', header: t('aca.col.actual'), align: 'right', width: '100px', sortable: true, accessor: (r) => r.actualPct, cell: (r) => <span className="font-semibold text-ink tabular-nums">{r.actualPct}%</span> },
    {
      id: 'gap',
      header: t('aca.col.gap'),
      width: '140px',
      sortable: true,
      accessor: (r) => r.gap,
      cell: (r) => (
        <StatusPill size="sm" variant={gapStatus(r.actualPct, r.expectedPct).variant}>
          {gapLabel(r.actualPct, r.expectedPct, t)}
        </StatusPill>
      ),
    },
    {
      id: 'updated',
      header: t('aca.col.updated'),
      width: '210px',
      sortable: true,
      accessor: (r) => r.lastUpdated ?? '',
      cell: (r) =>
        r.lastUpdated ? (
          <span className="flex items-center gap-2 text-ink2">
            {isStaleSyllabus(r) && <StatusDot variant="warn" />}
            {formatDate(parseISODate(r.lastUpdated))} · {agoText(r.lastUpdated, t)}
          </span>
        ) : (
          <span className="text-ink3">{t('aca.never')}</span>
        ),
    },
  ]

  return (
    <>
      <DataTable
        key={filter}
        label={t('aca.tableLabel')}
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
              label={t('aca.filterLabel')}
              value={filter}
              onChange={(v) => setFilter(v === 'all' ? null : v)}
              options={[
                { value: 'all', label: tc('all'), count: rows.length },
                { value: 'behind', label: t('aca.filter.behind'), count: rows.filter(isBehind).length },
                { value: 'stale', label: t('aca.filter.stale'), count: rows.filter(isStaleSyllabus).length },
              ]}
            />
            <p className="text-xs text-ink3">{t('aca.filterNote', { date: formatDate(parseISODate(weekStartISO())) })}</p>
          </div>
        }
        emptyState={
          <EmptyState
            compact
            module="aca"
            title={filter === 'behind' ? t('aca.empty.behind') : t('aca.empty.stale')}
            description={t('aca.empty.desc')}
            action={{ label: t('aca.empty.action'), onClick: () => setFilter(null) }}
          />
        }
      />
      {selected && <SyllabusPanel row={selected} open={panelOpen} onOpenChange={setPanelOpen} />}
    </>
  )
}

function SyllabusPanel({ row, open, onOpenChange }: { row: SyllabusGapRow; open: boolean; onOpenChange: (open: boolean) => void }) {
  const t = useT('principal')
  const tc = useT('common')
  const plan = getSyllabus(row.sectionId, row.subjectId)
  const teacher = teacherName(row.teacherId)
  const variant = gapStatus(row.actualPct, row.expectedPct).variant
  const gap = gapLabel(row.actualPct, row.expectedPct, t)
  const label = `${sectionLabel(row.sectionId)} ${subjectShort(row.subjectId)}`
  const { nudgeTeacher } = useLearningActions()
  const [nudging, setNudging] = useState(false)
  async function nudge() {
    if (nudging) return
    setNudging(true)
    try {
      const result = await nudgeTeacher(row.id)
      if (result && !result.notified) {
        toast.info(result.reason === 'no_account' ? t('aca.nudgeNoAccount', { teacher }) : t('aca.nudgeAlready', { teacher, label }))
      } else toast.success(t('aca.nudged'), { description: t('aca.nudgedDesc', { teacher, label, gap }) })
    } catch (error) {
      toast.error(t('aca.nudgeFailed'), { description: actionErrorMessage(error) })
    } finally {
      setNudging(false)
    }
  }

  return (
    <SidePanel
      open={open}
      onOpenChange={onOpenChange}
      size="wide"
      title={label}
      description={
        row.lastUpdated
          ? t('aca.panel.updated', { teacher, date: formatDate(parseISODate(row.lastUpdated)), ago: agoText(row.lastUpdated, t) })
          : t('aca.panel.never', { teacher })
      }
      footer={
        <>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            {tc('close')}
          </Button>
          <Button onClick={() => void nudge()} disabled={nudging}>
            <Bell />
            {t('aca.nudge')}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-5">
        <dl className="grid grid-cols-3 gap-3">
          <Figure label={t('aca.col.expected')} value={`${row.expectedPct}%`} />
          <Figure label={t('aca.col.actual')} value={`${row.actualPct}%`} />
          <div className="rounded-card bg-paper2 p-3">
            <dt className="text-xs font-semibold text-ink3">{t('aca.col.gap')}</dt>
            <dd className="mt-1.5">
              <StatusPill variant={variant}>{gap}</StatusPill>
            </dd>
          </div>
        </dl>
        {plan ? (
          <ChapterTable chapters={plan.chapters} label={label} />
        ) : (
          <EmptyState compact module="aca" title={t('aca.noPlan.title')} description={t('aca.noPlan.desc')} />
        )}
      </div>
    </SidePanel>
  )
}

/** The teacher's chapter list, read-only. */
function ChapterTable({ chapters, label }: { chapters: Chapter[]; label: string }) {
  const t = useT('principal')
  const numberOf = new Map(chapters.map((ch, i) => [ch.id, i + 1]))
  const columns: Column<Chapter>[] = [
    { id: 'n', header: '#', width: '48px', align: 'right', cell: (ch) => <span className="font-semibold text-ink3 tabular-nums">{numberOf.get(ch.id)}</span> },
    {
      id: 'chapter',
      header: t('aca.col.chapter'),
      cell: (ch) => (
        <div className="py-1.5">
          <p className="font-semibold text-ink">{ch.title}</p>
          <p className="mt-0.5 flex flex-wrap items-center gap-2 text-xs text-ink3">
            {targetRange(ch)}
            {isOverdue(ch) && (
              <StatusPill variant="bad" size="sm">
                {t('aca.overdue')}
              </StatusPill>
            )}
          </p>
        </div>
      ),
    },
    {
      id: 'status',
      header: t('aca.col.status'),
      width: '130px',
      cell: (ch) => (
        <StatusPill size="sm" variant={CHAPTER_STATUS[ch.status].variant}>
          {t(CHAPTER_LABEL[ch.status])}
        </StatusPill>
      ),
    },
    {
      id: 'progress',
      header: t('aca.col.progress'),
      width: '120px',
      cell: (ch) => (
        <span className="flex items-center gap-2">
          <span className="h-1.5 w-12 overflow-hidden rounded-full bg-paper2 ring-1 ring-line ring-inset" aria-hidden>
            <span className="block h-full rounded-full bg-aca" style={{ width: `${ch.progressPct}%` }} />
          </span>
          <span className="text-xs font-semibold text-ink2 tabular-nums">{ch.progressPct}%</span>
        </span>
      ),
    },
    {
      id: 'done',
      header: t('aca.col.completed'),
      width: '110px',
      cell: (ch) => (ch.actualEnd ? <span className="text-ink2">{formatDayMonth(parseISODate(ch.actualEnd))}</span> : <span className="text-ink3">—</span>),
    },
  ]
  return <DataTable label={t('aca.chaptersFor', { label })} data={chapters} columns={columns} getRowId={(ch) => ch.id} pagination={false} controls={false} maxHeight="none" />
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
  const t = useT('principal')
  // Prompt 26: this year's exams, and each published one's analysis (from its frozen report cards), from the API.
  useExamsLoader()
  const exams = getAllExams()
  const published = exams.filter((e) => e.status === 'published')
  useExamAnalysisLoader(published.map((e) => e.id))
  const [selectedId, setSelectedId] = useState(published[0]?.id)
  const selected = published.find((e) => e.id === selectedId)

  if (!exams.length) {
    return <EmptyState module="aca" title={t('aca.exams.emptyTitle')} description={t('aca.exams.emptyDesc')} />
  }

  return (
    <div className="flex flex-col gap-5">
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {exams.map((e) => (
          <ExamCard key={e.id} exam={e} selected={e.id === selected?.id} onSelect={() => setSelectedId(e.id)} />
        ))}
      </div>
      {selected ? (
        <ExamResults exam={selected} />
      ) : (
        <EmptyState compact module="aca" title={t('aca.exams.noResultsTitle')} description={t('aca.exams.noResultsDesc')} />
      )}
    </div>
  )
}

function ExamCard({ exam, selected, onSelect }: { exam: Exam; selected: boolean; onSelect: () => void }) {
  const t = useT('principal')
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
          <StatusPill variant="good">{publishedOn ? t('aca.exam.publishedOn', { date: formatDayMonth(parseISODate(publishedOn)) }) : t('aca.exam.published')}</StatusPill>
        ) : progress ? (
          <StatusPill variant="warn">{t('aca.exam.marksEntry', { done: progress.done, total: progress.total })}</StatusPill>
        ) : exam.status === 'moderation' ? (
          <StatusPill>{t('aca.exam.moderation')}</StatusPill>
        ) : (
          <StatusPill>{t('aca.exam.draft')}</StatusPill>
        )}
      </div>
      {progress && (
        <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-paper2 ring-1 ring-line ring-inset" aria-hidden>
          <div className="h-full rounded-full bg-aca" style={{ width: `${progress.total ? (progress.done / progress.total) * 100 : 0}%` }} />
        </div>
      )}
      <p className="mt-3 text-xs text-ink3">{exam.status === 'published' ? (selected ? t('aca.exam.showing') : t('aca.exam.view')) : t('aca.exam.afterPublish')}</p>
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
  const t = useT('principal')
  const tc = useT('common')
  const a = getExamAnalytics(exam.id)
  // The analysis comes from the published exam's frozen report cards (Prompt 26); until it has loaded, or when the
  // role may not read it, the space says so instead of staying blank.
  if (!a) return <EmptyState compact module="aca" title={t('aca.results.notYetTitle')} description={t('aca.results.notYetDesc')} />
  const chart = a.bySubject.map((s) => ({ name: subjectShort(s.subjectId), avg: s.avgPct == null ? null : round1(s.avgPct) }))

  return (
    <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
      <SectionCard title={t('aca.results.classAverages')} aside={exam.name}>
        <table className="w-full text-sm">
          <caption className="sr-only">{t('aca.results.caption', { exam: exam.name })}</caption>
          <thead>
            <tr className="border-b border-line bg-paper2 text-left text-xs text-ink2">
              <th scope="col" className="px-5 py-2.5 font-bold">
                {tc('class')}
              </th>
              <th scope="col" className="py-2.5 text-right font-bold">
                {t('aca.results.average')}
              </th>
              <th scope="col" className="px-4 py-2.5 font-bold">
                {tc('grade')}
              </th>
              <th scope="col" className="py-2.5 pr-5 font-bold">
                {t('aca.results.top3')}
              </th>
            </tr>
          </thead>
          <tbody>
            {a.byClass.map((row) => {
              const grade = row.avgPct == null ? null : cbseGrade(row.avgPct)
              return (
                <tr key={row.sectionId} className="border-b border-line align-top last:border-0">
                  <td className="px-5 py-3 font-semibold text-ink">
                    {sectionLabel(row.sectionId)}
                    <span className="block text-xs font-normal text-ink3">{tc('students', { count: row.students })}</span>
                  </td>
                  <td className="py-3 text-right font-semibold text-ink tabular-nums">{row.avgPct == null ? '—' : `${round1(row.avgPct)}%`}</td>
                  <td className="px-4 py-3">
                    {grade && (
                      <StatusPill size="sm" variant={gradeVariant(grade)}>
                        {grade}
                      </StatusPill>
                    )}
                  </td>
                  <td className="py-3 pr-5">
                    <ol className="space-y-0.5">
                      {row.top.map((s, i) => (
                        <li key={s.studentId} className="text-sm text-ink2">
                          <span className="mr-1 text-xs text-ink3 tabular-nums">{i + 1}.</span>
                          {s.name} <span className="font-semibold text-ink tabular-nums">{round1(s.pct)}%</span>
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

      <SectionCard title={t('aca.results.subjectAverages')} aside={t('aca.results.allClasses')}>
        <div className="p-5">
          <div className="h-[230px]">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={chart} margin={{ top: 12, right: 8, bottom: 0, left: 0 }}>
                <CartesianGrid vertical={false} stroke="var(--color-line)" />
                <XAxis dataKey="name" interval={0} tickLine={false} axisLine={{ stroke: 'var(--color-line)' }} tick={{ fill: 'var(--color-ink3)', fontSize: 12 }} />
                <YAxis domain={[0, 100]} ticks={[0, 25, 50, 75, 100]} tickFormatter={(v: number) => `${v}%`} tickLine={false} axisLine={false} width={42} tick={{ fill: 'var(--color-ink3)', fontSize: 12 }} />
                <Tooltip cursor={{ fill: 'var(--color-paper2)' }} content={(p) => <BarTip {...p} />} />
                <Bar dataKey="avg" name={t('aca.results.average')} fill="var(--color-aca)" radius={[4, 4, 0, 0]} maxBarSize={36} isAnimationActive={false} />
              </BarChart>
            </ResponsiveContainer>
          </div>
          <table className="mt-4 w-full text-xs">
            <caption className="sr-only">{t('aca.results.subjectAverages')}</caption>
            <thead>
              <tr className="text-left text-ink3">
                <th scope="col" className="py-1.5 font-semibold">
                  {tc('subject')}
                </th>
                <th scope="col" className="py-1.5 text-right font-semibold">
                  {t('aca.results.average')}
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
  const t = useT('principal')
  if (!active || !payload?.length) return null
  return (
    <div className="rounded-control border border-line bg-paper px-3 py-2 text-xs shadow-md">
      <p className="font-semibold text-ink">{String(label)}</p>
      <p className="text-ink2">
        {t('aca.results.average')} <span className="font-semibold text-ink tabular-nums">{String(payload[0].value)}%</span>
      </p>
    </div>
  )
}
