import { useNavigate } from 'react-router-dom'
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { GRADING_SCHEMES } from '@shared/onboarding-catalog'
import { gradeOfPct as cbseGrade, gradingScheme } from '@/data/exams/grading'
import { getExamAnalytics, getExamScores, getPreviousPublishedExam, sectionLabel, subjectShort, type Exam, type ExamScore } from '@/mock'
import { Avatar, DataTable, EmptyState, SectionCard, StatTileLight, StatusPill, type Column } from '@/components/app'
import { gradeVariant, round1 } from '@/pages/staff/marks/grading'

/** Percentage points lost since the last exam that count as a drop. */
const DROP = 10

/**
 * The school's grade bands, lowest first, each with its range: for CBSE "E below 33" up to "A1 91–100". A signed-in
 * session follows the school's grading scheme (Prompt 8); the mock school is CBSE.
 */
function gradeBands() {
  const bands = GRADING_SCHEMES[gradingScheme()].bands
  return bands
    .map((b, i) => ({ grade: b.grade, minPct: b.minPct, range: b.minPct === 0 ? `below ${bands[i - 1]?.minPct ?? 100}` : `${b.minPct}–${i === 0 ? 100 : bands[i - 1].minPct - 1}` }))
    .reverse()
}

type Scored = ExamScore & { pct: number }
type Dropped = Scored & { before: number; change: number }

/** Analysis of a published exam: subject averages, the grade spread, the top 10 and students who dropped since the last exam. */
export function ExamAnalysis({ exam }: { exam: Exam }) {
  const navigate = useNavigate()
  const analytics = getExamAnalytics(exam.id)
  const scores = getExamScores(exam.id)
  const withPct = scores.filter((s): s is Scored => s.pct != null)
  const complete = withPct.filter((s) => s.complete)
  const avg = withPct.length ? withPct.reduce((a, s) => a + s.pct, 0) / withPct.length : null
  const prev = getPreviousPublishedExam(exam.id)
  const prevScores = prev ? new Map(getExamScores(prev.id).map((s) => [s.studentId, s])) : undefined

  const subjectData = (analytics?.bySubject ?? []).map((s) => ({ name: subjectShort(s.subjectId), value: s.avgPct == null ? null : round1(s.avgPct) }))
  const BANDS = gradeBands()
  const topBand = BANDS[BANDS.length - 1]
  const distribution = BANDS.map((b) => ({ name: b.grade, range: b.range, value: withPct.filter((s) => cbseGrade(s.pct) === b.grade).length }))
  const top = [...complete].sort((a, b) => b.pct - a.pct || a.name.localeCompare(b.name)).slice(0, 10)
  const rankOf = new Map(top.map((s, i) => [s.studentId, i + 1]))
  const dropped: Dropped[] = prevScores
    ? complete
        .flatMap((s) => {
          const p = prevScores.get(s.studentId)
          if (!p?.complete || p.pct == null) return []
          const change = s.pct - p.pct
          return change <= -DROP ? [{ ...s, before: p.pct, change }] : []
        })
        .sort((a, b) => a.change - b.change)
    : []
  const a1 = distribution.find((d) => d.name === topBand.grade)?.value ?? 0
  const best = top[0]

  const studentCell = (s: ExamScore) => (
    <span className="flex items-center gap-2.5">
      <Avatar name={s.name} size="sm" />
      <span className="font-semibold text-ink">{s.name}</span>
    </span>
  )

  const topColumns: Column<Scored>[] = [
    { id: 'rank', header: '#', width: '48px', align: 'right', cell: (s) => <span className="font-semibold text-ink3 tabular-nums">{rankOf.get(s.studentId)}</span> },
    { id: 'name', header: 'Student', cell: studentCell },
    { id: 'class', header: 'Class', width: '70px', cell: (s) => sectionLabel(s.sectionId) },
    { id: 'total', header: 'Total', align: 'right', width: '90px', cell: (s) => <span className="text-ink2 tabular-nums">{`${s.total}/${s.max}`}</span> },
    { id: 'pct', header: '%', align: 'right', width: '70px', cell: (s) => <span className="font-semibold text-ink tabular-nums">{round1(s.pct)}</span> },
    {
      id: 'grade',
      header: 'Grade',
      width: '70px',
      cell: (s) => (
        <StatusPill size="sm" variant={gradeVariant(cbseGrade(s.pct))}>
          {cbseGrade(s.pct)}
        </StatusPill>
      ),
    },
  ]
  const dropColumns: Column<Dropped>[] = [
    { id: 'name', header: 'Student', sortable: true, accessor: (s) => s.name, cell: studentCell },
    { id: 'class', header: 'Class', width: '70px', sortable: true, accessor: (s) => sectionLabel(s.sectionId), cell: (s) => sectionLabel(s.sectionId) },
    { id: 'before', header: prev?.name ?? 'Last exam', align: 'right', width: '110px', sortable: true, accessor: (s) => s.before, cell: (s) => <span className="text-ink2 tabular-nums">{round1(s.before)}%</span> },
    { id: 'now', header: exam.name.replace(' Examination', ''), align: 'right', width: '100px', sortable: true, accessor: (s) => s.pct, cell: (s) => <span className="font-semibold text-ink tabular-nums">{round1(s.pct)}%</span> },
    {
      id: 'change',
      header: 'Change',
      width: '110px',
      sortable: true,
      accessor: (s) => s.change,
      cell: (s) => (
        <StatusPill size="sm" variant="bad">
          −{round1(-s.change)} pts
        </StatusPill>
      ),
    },
  ]

  return (
    <div className="flex flex-col gap-6">
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <StatTileLight module="aca" label="Students with results" value={String(withPct.length)} sub={`of ${scores.length} in ${exam.sectionIds.length} classes`} />
        <StatTileLight module="aca" label="Average" value={avg == null ? '—' : `${round1(avg)}%`} sub={avg == null ? '' : `Grade ${cbseGrade(avg)}`} />
        <StatTileLight module="aca" label="Highest" value={best ? `${round1(best.pct)}%` : '—'} sub={best ? `${best.name}, ${sectionLabel(best.sectionId)}` : ''} />
        <StatTileLight module="aca" label={`${topBand.grade} grades`} value={String(a1)} sub={`${topBand.minPct}% and above overall`} />
      </div>

      <div className="grid items-start gap-6 lg:grid-cols-2">
        <ChartCard title="Subject averages" aside="All classes" data={subjectData} unit="%" legend="Average mark, % of max" domain={[0, 100]} tableHead={['Subject', 'Average']} />
        <ChartCard
          title="Distribution"
          aside="Overall grade"
          data={distribution}
          legend={`Students by overall ${gradingScheme() === 'cbse' ? 'CBSE ' : ''}grade`}
          tableHead={['Grade', 'Students']}
          rowLabel={(d) => `${d.name} (${(d as { range?: string }).range})`}
        />
      </div>

      <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <SectionCard title="Top 10" aside="Every paper marked">
          <DataTable
            label={`${exam.name}: top 10`}
            data={top}
            columns={topColumns}
            getRowId={(s) => s.studentId}
            onRowClick={(s) => navigate(`/admin/students/${s.studentId}?tab=academics`)}
            pagination={false}
            controls={false}
            className="rounded-none border-0 shadow-none"
          />
        </SectionCard>
        <SectionCard title="Students who dropped" aside={prev ? `${DROP}+ points below ${prev.name}` : 'No earlier exam'}>
          {dropped.length ? (
            <DataTable
              label={`Students who dropped since ${prev?.name}`}
              data={dropped}
              columns={dropColumns}
              getRowId={(s) => s.studentId}
              onRowClick={(s) => navigate(`/admin/students/${s.studentId}?tab=academics`)}
              initialSort={{ id: 'change', dir: 'asc' }}
              pagination={false}
              controls={false}
              className="rounded-none border-0 shadow-none"
            />
          ) : (
            <EmptyState
              compact
              module="aca"
              title={prev ? 'Nobody dropped 10 points or more' : 'Nothing to compare yet'}
              description={prev ? `Every student with all papers marked is within ${DROP} points of their ${prev.name} result.` : 'This is the first published exam for these classes.'}
            />
          )}
        </SectionCard>
      </div>
    </div>
  )
}

type Datum = { name: string; value: number | null }

/** Single-series bar chart in Academics violet, with an HTML legend and a table view. */
function ChartCard({
  title,
  aside,
  data,
  unit = '',
  legend,
  domain,
  tableHead,
  rowLabel = (d) => d.name,
}: {
  title: string
  aside: string
  data: Datum[]
  unit?: string
  legend: string
  domain?: [number, number]
  tableHead: [string, string]
  rowLabel?: (d: Datum) => string
}) {
  return (
    <SectionCard title={title} aside={aside}>
      <div className="p-5">
        <p className="mb-2 flex items-center gap-2 text-xs text-ink">
          <span className="size-2.5 rounded-sm bg-aca" aria-hidden />
          {legend}
        </p>
        <div className="h-[220px]">
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={data} margin={{ top: 12, right: 8, bottom: 0, left: 0 }}>
              <CartesianGrid vertical={false} stroke="var(--color-line)" />
              <XAxis dataKey="name" interval={0} tickLine={false} axisLine={{ stroke: 'var(--color-line)' }} tick={{ fill: 'var(--color-ink3)', fontSize: 12 }} />
              <YAxis
                domain={domain ?? [0, 'auto']}
                allowDecimals={false}
                tickFormatter={(v: number) => `${v}${unit}`}
                tickLine={false}
                axisLine={false}
                width={42}
                tick={{ fill: 'var(--color-ink3)', fontSize: 12 }}
              />
              <Tooltip cursor={{ fill: 'var(--color-paper2)' }} content={(p) => <Tip {...p} unit={unit} />} />
              <Bar dataKey="value" name={legend} fill="var(--color-aca)" radius={[4, 4, 0, 0]} maxBarSize={36} isAnimationActive={false} />
            </BarChart>
          </ResponsiveContainer>
        </div>
        <table className="mt-4 w-full text-xs">
          <caption className="sr-only">{title}</caption>
          <thead>
            <tr className="text-left text-ink3">
              <th scope="col" className="py-1.5 font-semibold">
                {tableHead[0]}
              </th>
              <th scope="col" className="py-1.5 text-right font-semibold">
                {tableHead[1]}
              </th>
            </tr>
          </thead>
          <tbody>
            {data.map((d) => (
              <tr key={d.name} className="border-t border-line">
                <td className="py-1.5 text-ink2">{rowLabel(d)}</td>
                <td className="py-1.5 text-right font-semibold text-ink tabular-nums">{d.value == null ? '—' : `${d.value}${unit}`}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </SectionCard>
  )
}

function Tip({ active, payload, label, unit }: { active?: boolean; payload?: ReadonlyArray<{ value?: unknown; name?: unknown }>; label?: unknown; unit: string }) {
  if (!active || !payload?.length) return null
  return (
    <div className="rounded-control border border-line bg-paper px-3 py-2 text-xs shadow-md">
      <p className="font-semibold text-ink">{String(label)}</p>
      <p className="text-ink2">
        <span className="font-semibold text-ink tabular-nums">
          {String(payload[0].value)}
          {unit}
        </span>
      </p>
    </div>
  )
}
