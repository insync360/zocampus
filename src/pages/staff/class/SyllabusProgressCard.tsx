import { CartesianGrid, LabelList, Line, LineChart, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { formatDate, formatDayMonth, monthName, parseISODate } from '@/lib/format'
import { useT } from '@/i18n'
import { getSyllabusProgress, getSyllabusTrend, learningToday, sectionLabel, subjectShort, type SyllabusPlan } from '@/mock'
import { SectionCard, StatusPill } from '@/components/app'
import { gapStatus } from './syllabus'

// Series colours, run through the dataviz palette validator: Academics violet vs HR orange passes every check
// (teal fails the chroma floor; violet vs blue fails colour-blind separation). Expected is also dashed.
const ACTUAL = 'var(--color-aca)'
const EXPECTED = 'var(--color-hr)'

/** The ring (actual vs expected), the gap pill, and expected vs actual across the term with a table view. */
export function SyllabusProgressCard({ plan }: { plan: SyllabusPlan }) {
  const t = useT('teacher')
  const c = useT('common')
  const { actualPct, expectedPct } = getSyllabusProgress(plan)
  const gap = gapStatus(actualPct, expectedPct)
  const count = (s: string) => plan.chapters.filter((ch) => ch.status === s).length
  const updated = !plan.lastUpdated
    ? t('syl.lastUpdatedNever')
    : plan.lastUpdated === learningToday()
      ? t('syl.lastUpdatedToday')
      : t('syl.lastUpdated', { date: formatDate(parseISODate(plan.lastUpdated)) })

  const trend = getSyllabusTrend(plan).map((p) => ({ ...p, t: parseISODate(p.date).getTime() }))
  const ticks = trend.filter((p) => p.date.endsWith('-01')).map((p) => p.t)
  const lastActual = trend.reduce((last, p, i) => (p.actualPct != null ? i : last), -1)
  const lastIndex = trend.length - 1
  const todayT = parseISODate(learningToday()).getTime()

  return (
    <SectionCard title={t('progress')} aside={`${sectionLabel(plan.sectionId)} ${subjectShort(plan.subjectId)}`}>
      <div className="flex flex-col items-center gap-2 px-5 pt-5 pb-4 text-center">
        <ProgressRing actual={actualPct} expected={expectedPct} />
        <p className="mt-1 flex items-center gap-2 text-sm text-ink2">
          <span aria-hidden className="h-3.5 w-[3px] rounded-full" style={{ background: EXPECTED }} />
          {t('syl.expected')} <span className="font-bold text-ink tabular-nums">{expectedPct}%</span>
        </p>
        <StatusPill variant={gap.variant}>{gap.label}</StatusPill>
        <p className="text-xs text-ink3">{t('syl.expectedHint')}</p>
      </div>
      <p className="border-t border-line px-5 py-3 text-xs text-ink3">
        {[
          t('syl.nCompleted', { count: count('completed') }),
          t('syl.nInProgress', { count: count('in_progress') }),
          t('syl.nNotStarted', { count: count('not_started') }),
          updated,
        ].join(' · ')}
      </p>

      <div className="border-t border-line p-5">
        <h3 className="text-sm font-bold text-ink">{t('syl.acrossTerm')}</h3>
        <ul className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-ink2" aria-label={t('legend')}>
          <li className="flex items-center gap-1.5">
            <span aria-hidden className="w-4 border-t-2" style={{ borderColor: ACTUAL }} />
            {t('syl.actual')}
          </li>
          <li className="flex items-center gap-1.5">
            <span aria-hidden className="w-4 border-t-2 border-dashed" style={{ borderColor: EXPECTED }} />
            {t('syl.expected')}
          </li>
        </ul>
        <div className="mt-2 h-[210px]">
          <ResponsiveContainer width="100%" height="100%">
            <LineChart data={trend} margin={{ top: 20, right: 14, bottom: 0, left: 0 }}>
              <CartesianGrid vertical={false} stroke="var(--color-line)" />
              <XAxis
                type="number"
                dataKey="t"
                domain={['dataMin', 'dataMax']}
                ticks={ticks}
                interval={0}
                // Inline so the month names re-render in the new language.
                tickFormatter={(v: number) => monthName(new Date(v).getMonth(), 'short', t.lang)}
                tickLine={false}
                axisLine={{ stroke: 'var(--color-line)' }}
                tick={{ fill: 'var(--color-ink3)', fontSize: 11 }}
              />
              <YAxis
                domain={[0, 100]}
                ticks={[0, 25, 50, 75, 100]}
                tickFormatter={(v: number) => `${v}%`}
                tickLine={false}
                axisLine={false}
                width={42}
                tick={{ fill: 'var(--color-ink3)', fontSize: 11 }}
              />
              <ReferenceLine x={todayT} stroke="var(--color-ink3)" strokeDasharray="3 3" label={{ value: c('today'), position: 'top', fill: 'var(--color-ink3)', fontSize: 11 }} />
              <Tooltip cursor={{ stroke: 'var(--color-ink3)', strokeWidth: 1 }} content={(p) => <TrendTooltip {...p} />} />
              <Line
                dataKey="expectedPct"
                name={t('syl.expected')}
                stroke={EXPECTED}
                strokeWidth={2}
                strokeDasharray="6 4"
                strokeLinecap="round"
                dot={false}
                activeDot={{ r: 5, fill: EXPECTED, stroke: 'var(--color-paper)', strokeWidth: 2, strokeDasharray: '0' }}
                isAnimationActive={false}
              >
                <LabelList dataKey="expectedPct" content={(props) => <PointLabel {...props} at={lastIndex} place="above-end" />} />
              </Line>
              <Line
                dataKey="actualPct"
                name={t('syl.actual')}
                stroke={ACTUAL}
                strokeWidth={2}
                strokeLinecap="round"
                strokeLinejoin="round"
                dot={{ r: 4, fill: ACTUAL, stroke: 'var(--color-paper)', strokeWidth: 2 }}
                activeDot={{ r: 6, fill: ACTUAL, stroke: 'var(--color-paper)', strokeWidth: 2 }}
                isAnimationActive={false}
              >
                {/* Right of today's point: there is no actual line after today, so the label stays clear. */}
                <LabelList dataKey="actualPct" content={(props) => <PointLabel {...props} at={lastActual} place="right" />} />
              </Line>
            </LineChart>
          </ResponsiveContainer>
        </div>

        {/* Table view of the same numbers. */}
        <table className="mt-4 w-full text-xs">
          <caption className="sr-only">{t('syl.tableCaption')}</caption>
          <thead>
            <tr className="text-left text-ink3">
              <th scope="col" className="py-1.5 font-semibold">
                {c('date')}
              </th>
              <th scope="col" className="py-1.5 text-right font-semibold">
                {t('syl.actual')}
              </th>
              <th scope="col" className="py-1.5 text-right font-semibold">
                {t('syl.expected')}
              </th>
            </tr>
          </thead>
          <tbody>
            {trend.map((p) => (
              <tr key={p.date} className="border-t border-line">
                <td className="py-1.5 text-ink2">
                  {p.date === learningToday() ? t('syl.todayDate', { date: formatDayMonth(parseISODate(p.date)) }) : formatDayMonth(parseISODate(p.date))}
                </td>
                <td className="py-1.5 text-right font-semibold text-ink tabular-nums">{p.actualPct == null ? '—' : `${p.actualPct}%`}</td>
                <td className="py-1.5 text-right text-ink2 tabular-nums">{p.expectedPct}%</td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="mt-2 text-[11px] text-ink3">{t('syl.chartNote')}</p>
      </div>
    </SectionCard>
  )
}

/** Actual as a violet arc; expected as an orange tick on the ring. */
function ProgressRing({ actual, expected }: { actual: number; expected: number }) {
  const t = useT('teacher')
  const size = 152
  const stroke = 14
  const pad = 6
  const box = size + pad * 2
  const mid = box / 2
  const r = (size - stroke) / 2
  const circumference = 2 * Math.PI * r
  const angle = (expected / 100) * 2 * Math.PI - Math.PI / 2
  const at = (radius: number) => [mid + radius * Math.cos(angle), mid + radius * Math.sin(angle)]
  const [x1, y1] = at(r - stroke / 2 - 3)
  const [x2, y2] = at(r + stroke / 2 + 3)

  return (
    <div className="relative" style={{ width: box, height: box }}>
      <svg width={box} height={box} viewBox={`0 0 ${box} ${box}`} role="img" aria-label={t('syl.ringAria', { actual, expected })}>
        <circle cx={mid} cy={mid} r={r} fill="none" stroke="var(--color-line)" strokeWidth={stroke} />
        <circle
          cx={mid}
          cy={mid}
          r={r}
          fill="none"
          stroke={ACTUAL}
          strokeWidth={stroke}
          strokeLinecap="round"
          strokeDasharray={circumference}
          strokeDashoffset={circumference * (1 - Math.min(100, Math.max(0, actual)) / 100)}
          transform={`rotate(-90 ${mid} ${mid})`}
          className="transition-[stroke-dashoffset] duration-500"
        />
        <line x1={x1} y1={y1} x2={x2} y2={y2} stroke="var(--color-paper)" strokeWidth={7} strokeLinecap="round" />
        <line x1={x1} y1={y1} x2={x2} y2={y2} stroke={EXPECTED} strokeWidth={3} strokeLinecap="round" />
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center">
        <span className="text-3xl font-extrabold text-ink tabular-nums" data-testid="syllabus-actual">
          {actual}%
        </span>
        <span className="text-xs font-semibold text-ink3">{t('syl.actual')}</span>
      </div>
    </div>
  )
}

/** Value label on one point only (selective direct labelling). Text uses ink, not the series colour. */
function PointLabel(props: { x?: unknown; y?: unknown; value?: unknown; index?: unknown; at: number; place: 'above-end' | 'right' }) {
  const { x, y, value, index, at, place } = props
  if (index !== at || typeof x !== 'number' || typeof y !== 'number' || value == null) return null
  const right = place === 'right'
  return (
    <text x={right ? x + 9 : x} y={right ? y + 4 : y - 10} textAnchor={right ? 'start' : 'end'} fontSize={12} fontWeight={600} fill="var(--color-ink2)">
      {`${String(value)}%`}
    </text>
  )
}

function TrendTooltip({ active, payload, label }: { active?: boolean; payload?: ReadonlyArray<{ dataKey?: unknown; value?: unknown }>; label?: unknown }) {
  const t = useT('teacher')
  if (!active || !payload?.length) return null
  const date = new Date(Number(label))
  const isToday = date.getTime() === parseISODate(learningToday()).getTime()
  const rows = payload.filter((p) => p.value != null)
  return (
    <div className="rounded-control border border-line bg-paper px-3 py-2 text-xs shadow-md">
      <p className="mb-1 font-semibold text-ink">{isToday ? t('syl.todayDate', { date: formatDayMonth(date) }) : formatDate(date)}</p>
      {rows.map((r) => {
        const actual = r.dataKey === 'actualPct'
        return (
          <p key={String(r.dataKey)} className="flex items-center gap-2 text-ink2">
            <span aria-hidden className={actual ? 'w-3 border-t-2' : 'w-3 border-t-2 border-dashed'} style={{ borderColor: actual ? ACTUAL : EXPECTED }} />
            {actual ? t('syl.actual') : t('syl.expected')}
            <span className="ml-auto pl-3 font-semibold text-ink tabular-nums">{String(r.value)}%</span>
          </p>
        )
      })}
    </div>
  )
}
