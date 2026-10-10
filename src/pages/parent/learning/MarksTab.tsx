import { useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { FileText } from 'lucide-react'
import { CartesianGrid, LabelList, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { useT, type TFunction } from '@/i18n'
import { formatDate, parseISODate } from '@/lib/format'
import { getExamResult, getExamsForSection, getSubject, type Exam, type Student } from '@/mock'
import { gradeOfPct as cbseGrade, gradeVariantOf as gradeVariant } from '@/data/exams/grading'
import { examAppIdOf } from '@/data/exams/read'
import { DataTable, EmptyState, SectionCard, StatusPill, type Column } from '@/components/app'
import { Button } from '@/components/ui/button'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'

// Chart colours (validated with the dataviz palette checker, light surface):
// the child = parent rose, the class = Students blue. Text never wears these colours.
const CHILD = 'var(--color-role-parent)'
const CLASS = 'var(--color-stu)'

const round1 = (n: number) => Math.round(n * 10) / 10
const dateRange = (e: Exam, t: TFunction<'parentLearn'>) => {
  const dates = e.subjects.map((s) => s.date).sort()
  return t('marks.dateRange', { from: formatDate(parseISODate(dates[0])), to: formatDate(parseISODate(dates[dates.length - 1])) })
}

type ResultRow = NonNullable<ReturnType<typeof getExamResult>>['rows'][number]

/** Marks for a chosen exam against the class average, plus the child's percentage across published exams. */
export function MarksTab({ child }: { child: Student }) {
  const t = useT('parentLearn')
  const c = useT('common')
  const navigate = useNavigate()
  const [params] = useSearchParams()
  const exams = getExamsForSection(child.sectionId)
  const published = exams.filter((e) => e.status === 'published')
  const latestPublished = published[published.length - 1]
  // A "results are out" notification opens this tab on its exam (?exam= is the API's id).
  const linked = params.get('exam')
  const linkedId = linked ? examAppIdOf(linked) : undefined
  const [examId, setExamId] = useState((exams.some((e) => e.id === linkedId) ? linkedId : undefined) ?? latestPublished?.id ?? exams[0]?.id)
  const exam = exams.find((e) => e.id === examId)

  if (!exam) {
    return <EmptyState module="aca" title={t('marks.empty.title')} description={t('marks.empty.description')} />
  }

  const result = exam.status === 'published' ? getExamResult(exam.id, child.id) : undefined
  const absentPapers = result?.rows.filter((r) => r.absent).length ?? 0
  const fullMax = result?.rows.reduce((a, r) => a + r.maxMarks, 0) ?? 0
  // The class's average is shown where the school's results carry it for this reader (Prompt 26: a family's copy of a
  // result from the API has the child's marks, grades and rank, and no comparison with the class).
  const withClass = Boolean(result?.rows.some((r) => r.classAvg != null))

  const allColumns: Column<ResultRow>[] = [
    { id: 'subject', header: c('subject'), accessor: (r) => getSubject(r.subjectId)?.name ?? r.subjectId, sortable: true, hideable: false },
    {
      id: 'marks',
      header: c('marks'),
      align: 'right',
      sortable: true,
      accessor: (r) => (r.marks == null ? null : r.marks / r.maxMarks),
      cell: (r) =>
        r.absent ? (
          <StatusPill size="sm">{c('att.absent')}</StatusPill>
        ) : r.marks == null ? (
          <span className="text-ink3">{t('marks.notEntered')}</span>
        ) : (
          <span className="tabular-nums">
            <span className="font-semibold text-ink">{r.marks}</span>
            <span className="text-ink3">/{r.maxMarks}</span>
          </span>
        ),
    },
    {
      id: 'grade',
      header: c('grade'),
      align: 'center',
      cell: (r) => {
        if (r.marks == null) return <span className="text-ink3">—</span>
        // The grade as frozen on the report card, where the result carries it.
        const g = r.grade ?? cbseGrade((r.marks / r.maxMarks) * 100)
        return (
          <StatusPill variant={gradeVariant(g)} size="sm">
            {g}
          </StatusPill>
        )
      },
    },
    {
      id: 'classAvg',
      header: t('marks.classAverage'),
      align: 'right',
      sortable: true,
      accessor: (r) => r.classAvg,
      cell: (r) => (r.classAvg == null ? <span className="text-ink3">—</span> : <span className="text-ink2 tabular-nums">{round1(r.classAvg)}/{r.maxMarks}</span>),
    },
    {
      id: 'compare',
      header: t('marks.compared'),
      width: '220px',
      cell: (r) => (
        <CompareBar
          name={child.firstName}
          value={r.marks == null ? null : (r.marks / r.maxMarks) * 100}
          avg={r.classAvg == null ? null : (r.classAvg / r.maxMarks) * 100}
        />
      ),
    },
  ]
  const columns = withClass ? allColumns : allColumns.filter((col) => col.id !== 'classAvg' && col.id !== 'compare')

  // Percentage across every published exam, for the chart and its table view.
  const trend = published
    .map((e) => {
      const r = getExamResult(e.id, child.id)
      return { name: e.name, child: r?.pct == null ? null : round1(r.pct), classAvg: r?.classAvgPct == null ? null : round1(r.classAvgPct) }
    })
    .filter((p) => p.child != null)
  // End labels go on the outside of the pair, so each stays next to its own line when the two cross.
  const lastPoint = trend[trend.length - 1]
  const childOnTop = !lastPoint || lastPoint.classAvg == null || (lastPoint.child ?? 0) >= lastPoint.classAvg
  const trendWithClass = trend.some((p) => p.classAvg != null)
  const rankCell = result?.rank ? (
    <span className="font-semibold text-ink">
      {/* "of N" is the students ranked (marks in every paper), never passed off as the class size. */}
      {result.classSize != null
        ? t('marks.rankRanked', { rank: result.rank, of: result.rankOf, size: result.classSize })
        : t('marks.rankOfRanked', { rank: result.rank, of: result.rankOf })}
    </span>
  ) : (
    <span className="text-xs font-medium text-ink3">{absentPapers ? t('marks.rankUnavailableAbsent', { count: absentPapers }) : t('marks.rankUnavailable')}</span>
  )

  return (
    <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
      <div className="flex min-w-0 flex-col gap-3">
        <div className="flex flex-wrap items-center gap-3">
          <Select value={exam.id} onValueChange={setExamId}>
            <SelectTrigger aria-label={t('marks.exam')} className="w-72 bg-paper font-semibold">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {exams.map((e) => (
                <SelectItem key={e.id} value={e.id}>
                  {e.status !== 'published' ? t('marks.examPending', { exam: e.name }) : e.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <StatusPill variant={exam.status === 'published' ? 'good' : 'neutral'}>
            {exam.status === 'published' ? t('marks.published') : t('marks.notPublished')}
          </StatusPill>
          <span className="text-sm text-ink3">{dateRange(exam, t)}</span>
          {result && (
            <Button variant="outline" className="ml-auto bg-paper" onClick={() => navigate(`/print/report-card/${child.id}/${exam.id}`)}>
              <FileText />
              {t('marks.reportCard')}
            </Button>
          )}
        </div>

        {!result ? (
          <EmptyState
            module="aca"
            title={t('marks.pending.title')}
            description={t('marks.pending.description', { exam: exam.name })}
            action={latestPublished ? { label: t('marks.pending.action', { exam: latestPublished.name }), onClick: () => setExamId(latestPublished.id) } : undefined}
          />
        ) : (
          <>
            <DataTable
              label={t('marks.tableLabel', { exam: exam.name, name: child.firstName })}
              data={result.rows}
              columns={columns}
              getRowId={(r) => r.subjectId}
              pagination={false}
              controls={false}
              footerRow={{
                subject: c('total'),
                marks: (
                  <span className="tabular-nums">
                    {result.total}
                    <span className="font-medium text-ink3">/{result.totalMax}</span>
                    {result.pct != null && <span className="ml-2 font-medium text-ink2">{round1(result.pct)}%</span>}
                    {/* Without the class columns the rank sits under the total. */}
                    {!withClass && <span className="mt-0.5 block">{rankCell}</span>}
                  </span>
                ),
                grade:
                  result.pct != null ? (
                    <StatusPill variant={gradeVariant(cbseGrade(result.pct))} size="sm">
                      {cbseGrade(result.pct)}
                    </StatusPill>
                  ) : undefined,
                classAvg:
                  result.classAvgTotal != null ? (
                    <span className="font-medium text-ink2 tabular-nums">
                      {round1(result.classAvgTotal)}
                      <span className="text-ink3">/{fullMax}</span>
                    </span>
                  ) : undefined,
                compare: rankCell,
              }}
            />
            {withClass && <Legend name={child.firstName} />}
          </>
        )}
      </div>

      <SectionCard title={t('marks.progress.title')} aside={t('marks.progress.aside')}>
        {trend.length === 0 ? (
          <EmptyState compact module="aca" title={t('marks.progress.empty.title')} description={t('marks.progress.empty.description')} />
        ) : (
          <div className="p-5">
            {trendWithClass && <Legend name={child.firstName} line />}
            <div className="mt-3 h-[240px]">
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={trend} margin={{ top: 20, right: 24, bottom: 4, left: 0 }}>
                  <CartesianGrid vertical={false} stroke="var(--color-line)" />
                  <XAxis
                    dataKey="name"
                    tickLine={false}
                    axisLine={{ stroke: 'var(--color-line)' }}
                    tick={{ fill: 'var(--color-ink3)', fontSize: 12 }}
                    interval={0}
                    padding={{ left: 40, right: 40 }}
                  />
                  <YAxis
                    domain={[0, 100]}
                    ticks={[0, 25, 50, 75, 100]}
                    tickFormatter={(v: number) => `${v}%`}
                    tickLine={false}
                    axisLine={false}
                    width={44}
                    tick={{ fill: 'var(--color-ink3)', fontSize: 12 }}
                  />
                  <Tooltip cursor={{ stroke: 'var(--color-ink3)', strokeWidth: 1 }} content={(p) => <ChartTooltip {...p} name={child.firstName} />} />
                  {trendWithClass && (
                  <Line
                    dataKey="classAvg"
                    name={t('marks.classAverage')}
                    stroke={CLASS}
                    strokeWidth={2}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    dot={{ r: 4, fill: CLASS, stroke: 'var(--color-paper)', strokeWidth: 2 }}
                    activeDot={{ r: 6, fill: CLASS, stroke: 'var(--color-paper)', strokeWidth: 2 }}
                    isAnimationActive={false}
                  >
                    <LabelList dataKey="classAvg" content={(props) => <EndLabel {...props} last={trend.length - 1} below={childOnTop} />} />
                  </Line>
                  )}
                  <Line
                    dataKey="child"
                    name={child.firstName}
                    stroke={CHILD}
                    strokeWidth={2}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    dot={{ r: 4, fill: CHILD, stroke: 'var(--color-paper)', strokeWidth: 2 }}
                    activeDot={{ r: 6, fill: CHILD, stroke: 'var(--color-paper)', strokeWidth: 2 }}
                    isAnimationActive={false}
                  >
                    <LabelList dataKey="child" content={(props) => <EndLabel {...props} last={trend.length - 1} below={!childOnTop} />} />
                  </Line>
                </LineChart>
              </ResponsiveContainer>
            </div>
            {/* Table view of the same numbers. */}
            <table className="mt-4 w-full text-sm">
              <caption className="sr-only">{t('marks.progress.caption')}</caption>
              <thead>
                <tr className="text-left text-xs text-ink3">
                  <th scope="col" className="py-1.5 font-semibold">
                    {t('marks.exam')}
                  </th>
                  <th scope="col" className="py-1.5 text-right font-semibold">
                    {child.firstName}
                  </th>
                  {trendWithClass && (
                    <th scope="col" className="py-1.5 text-right font-semibold">
                      {c('class')}
                    </th>
                  )}
                </tr>
              </thead>
              <tbody>
                {trend.map((p) => (
                  <tr key={p.name} className="border-t border-line">
                    <td className="py-1.5 text-ink2">{p.name}</td>
                    <td className="py-1.5 text-right font-semibold text-ink tabular-nums">{p.child}%</td>
                    {trendWithClass && <td className="py-1.5 text-right text-ink2 tabular-nums">{p.classAvg == null ? '—' : `${p.classAvg}%`}</td>}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </SectionCard>
    </div>
  )
}

/** Child bar against a class-average tick, both on a 0–100% track. */
function CompareBar({ name, value, avg }: { name: string; value: number | null; avg: number | null }) {
  const t = useT('parentLearn')
  if (value == null) return <span className="text-xs text-ink3">—</span>
  const diff = avg == null ? null : Math.round(value - avg)
  return (
    <div className="flex items-center gap-2">
      <div
        role="img"
        aria-label={
          avg == null
            ? t('marks.compare.aria', { name, value: Math.round(value) })
            : t('marks.compare.ariaAvg', { name, value: Math.round(value), avg: Math.round(avg) })
        }
        className="relative h-2 w-28 shrink-0 rounded-full bg-paper2 ring-1 ring-line ring-inset"
      >
        <div className="h-full rounded-full" style={{ width: `${value}%`, background: CHILD }} />
        {avg != null && <span className="absolute top-1/2 h-3.5 w-[3px] -translate-x-1/2 -translate-y-1/2 rounded-full ring-2 ring-paper" style={{ left: `${avg}%`, background: CLASS }} />}
      </div>
      {diff != null && (
        <span className="text-xs whitespace-nowrap text-ink2 tabular-nums">
          {t('marks.compare.pts', { diff: diff > 0 ? `+${diff}` : diff < 0 ? `−${Math.abs(diff)}` : '±0' })}
        </span>
      )}
    </div>
  )
}

function Legend({ name, line }: { name: string; line?: boolean }) {
  const t = useT('parentLearn')
  const key = (color: string) =>
    line ? <span aria-hidden className="h-0.5 w-4 rounded-full" style={{ background: color }} /> : <span aria-hidden className="size-2.5 rounded-full" style={{ background: color }} />
  return (
    <ul className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-ink2" aria-label={t('marks.legend')}>
      <li className="flex items-center gap-1.5">
        {key(CHILD)}
        {name}
      </li>
      <li className="flex items-center gap-1.5">
        {line ? key(CLASS) : <span aria-hidden className="h-3 w-[3px] rounded-full" style={{ background: CLASS }} />}
        {t('marks.classAverage')}
      </li>
    </ul>
  )
}

/** Value label on the last point only (selective direct labelling). Text uses ink, not the series colour. */
function EndLabel(props: { x?: unknown; y?: unknown; value?: unknown; index?: unknown; last: number; below?: boolean }) {
  const { x, y, value, index, last, below } = props
  if (index !== last || typeof x !== 'number' || typeof y !== 'number' || value == null) return null
  return (
    <text x={x} y={below ? y + 18 : y - 10} textAnchor="middle" fontSize={12} fontWeight={600} fill="var(--color-ink2)">
      {`${value}%`}
    </text>
  )
}

function ChartTooltip({ active, payload, label, name }: { active?: boolean; payload?: ReadonlyArray<{ dataKey?: unknown; value?: unknown }>; label?: unknown; name: string }) {
  const t = useT('parentLearn')
  if (!active || !payload?.length) return null
  const rows = payload.map((p) => ({ key: String(p.dataKey), value: p.value }))
  return (
    <div className="rounded-control border border-line bg-paper px-3 py-2 text-xs shadow-md">
      <p className="mb-1 font-semibold text-ink">{String(label)}</p>
      {rows.map((r) => (
        <p key={r.key} className="flex items-center gap-2 text-ink2">
          <span aria-hidden className="h-0.5 w-3 rounded-full" style={{ background: r.key === 'child' ? CHILD : CLASS }} />
          {r.key === 'child' ? name : t('marks.classAverage')}
          <span className="ml-auto pl-3 font-semibold text-ink tabular-nums">{r.value == null ? '—' : `${String(r.value)}%`}</span>
        </p>
      ))}
    </div>
  )
}
