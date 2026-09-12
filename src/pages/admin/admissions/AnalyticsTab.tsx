import { useState } from 'react'
import { Bar, BarChart, CartesianGrid, LabelList, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { cn } from '@/lib/utils'
import { formatDayMonth, parseISODate, pct } from '@/lib/format'
import { admissionsThisWeek, getAdmissionFunnel, getCounsellorStats, getEnquiriesBySource, getEnquiryTrend, getLostReasons, getSeasonTotals, getStaff, SEASON_START } from '@/mock'
import { DataTable, SectionCard, StatTileLight, type Column } from '@/components/app'
import { SOURCE_META, STAGE_LABEL } from './meta'

/** Single-series admissions charts use the Admissions module colour (passes the dataviz palette checker on paper). */
const ADM = 'var(--color-adm)'
const axisTick = { fill: 'var(--color-ink3)', fontSize: 12 }

type CounsellorRow = ReturnType<typeof getCounsellorStats>[number]

/** Funnel, sources, counsellors, lost reasons and the weekly trend. Season = open enquiries plus the season's closed ones. */
export function AnalyticsTab() {
  const [funnelBy, setFunnelBy] = useState<'season' | 'week'>('season')
  const season = getSeasonTotals()
  const raw = funnelBy === 'season' ? getAdmissionFunnel() : admissionsThisWeek.map((s) => ({ stage: s.stage, count: s.count }))
  const first = raw[0]?.count ?? 0
  const funnel = raw.map((s, i) => {
    const prev = i === 0 ? s.count : raw[i - 1].count
    const ofAll = first ? s.count / first : 0
    return { ...s, label: STAGE_LABEL[s.stage], ofAll, fromPrev: prev ? s.count / prev : 0, tip: `${s.count} · ${pct(ofAll, 0)}` }
  })
  const sources = getEnquiriesBySource().map((s) => ({ ...s, label: SOURCE_META[s.source].label }))
  const reasons = getLostReasons()
  const trend = getEnquiryTrend(14).map((w) => ({ ...w, label: formatDayMonth(parseISODate(w.weekStart)) }))

  const counsellorColumns: Column<CounsellorRow>[] = [
    { id: 'name', header: 'Counsellor', accessor: (r) => getStaff(r.counsellorId)?.name ?? r.counsellorId, sortable: true, hideable: false },
    { id: 'enquiries', header: 'Enquiries', align: 'right', accessor: (r) => r.enquiries, sortable: true },
    { id: 'open', header: 'Open', align: 'right', accessor: (r) => r.open, sortable: true },
    { id: 'admitted', header: 'Admitted', align: 'right', accessor: (r) => r.admitted, sortable: true },
    { id: 'lost', header: 'Lost', align: 'right', accessor: (r) => r.lost, sortable: true },
    {
      id: 'conversion',
      header: 'Conversion',
      align: 'right',
      accessor: (r) => (r.enquiries ? r.admitted / r.enquiries : 0),
      sortable: true,
      cell: (r) => <span className="font-semibold text-ink tabular-nums">{r.enquiries ? pct(r.admitted / r.enquiries) : '—'}</span>,
    },
  ]

  return (
    <div className="flex flex-col gap-6">
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <StatTileLight module="adm" label="Enquiries this season" value={season.total} sub={`Since ${formatDayMonth(parseISODate(SEASON_START))}`} />
        <StatTileLight module="adm" label="Admitted" value={season.admitted} sub={`${season.total ? pct(season.admitted / season.total) : '0%'} of enquiries`} />
        <StatTileLight module="adm" label="Open on the board" value={season.open} sub="New to Offered" />
        <StatTileLight module="adm" label="Lost" value={season.lost} sub={`${season.total ? pct(season.lost / season.total) : '0%'} of enquiries`} />
      </div>

      <SectionCard
        title="Admissions funnel"
        aside={funnelBy === 'season' ? "How far this season's enquiries got" : 'Received this week and how far they got · same as the dashboard'}
        action={
          <div className="inline-flex rounded-control border border-line bg-paper p-0.5" role="group" aria-label="Funnel period">
            {(['season', 'week'] as const).map((v) => (
              <button
                key={v}
                type="button"
                aria-pressed={funnelBy === v}
                onClick={() => setFunnelBy(v)}
                className={cn('cursor-pointer rounded-[6px] px-3 py-1 text-sm font-semibold text-ink3 hover:text-ink', funnelBy === v && 'bg-paper2 text-ink')}
              >
                {v === 'season' ? 'Season' : 'This week'}
              </button>
            ))}
          </div>
        }
      >
        <div className="grid gap-6 p-5 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
          <div style={{ height: Math.max(180, funnel.length * 36) }}>
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={funnel} layout="vertical" margin={{ top: 4, right: 88, bottom: 4, left: 4 }} barCategoryGap={8}>
                <XAxis type="number" hide domain={[0, 'dataMax']} />
                <YAxis type="category" dataKey="label" tickLine={false} axisLine={{ stroke: 'var(--color-line)' }} width={128} tick={axisTick} />
                <Tooltip cursor={{ fill: 'var(--color-paper2)' }} content={(p) => <CountTooltip {...p} unit="enquiries" />} />
                <Bar dataKey="count" name="Enquiries" fill={ADM} barSize={20} radius={[0, 4, 4, 0]} isAnimationActive={false}>
                  <LabelList dataKey="tip" position="right" fill="var(--color-ink2)" fontSize={12} fontWeight={600} />
                </Bar>
              </BarChart>
            </ResponsiveContainer>
          </div>
          <MiniTable
            caption="Admissions funnel"
            headers={['Stage', 'Enquiries', 'Of all', 'From previous']}
            rows={funnel.map((s, i) => [s.label, String(s.count), pct(s.ofAll, 0), i === 0 ? '—' : pct(s.fromPrev, 0)])}
          />
        </div>
      </SectionCard>

      <div className="grid gap-6 lg:grid-cols-2">
        <SectionCard title="Enquiries by source" aside="This season">
          <div className="p-5">
            <div className="h-[200px]">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={sources} margin={{ top: 24, right: 8, bottom: 4, left: 0 }}>
                  <CartesianGrid vertical={false} stroke="var(--color-line)" />
                  <XAxis dataKey="label" tickLine={false} axisLine={{ stroke: 'var(--color-line)' }} tick={axisTick} interval={0} />
                  <YAxis allowDecimals={false} tickLine={false} axisLine={false} width={36} tick={axisTick} />
                  <Tooltip cursor={{ fill: 'var(--color-paper2)' }} content={(p) => <CountTooltip {...p} unit="enquiries" />} />
                  <Bar dataKey="count" name="Enquiries" fill={ADM} barSize={24} radius={[4, 4, 0, 0]} isAnimationActive={false}>
                    <LabelList dataKey="count" position="top" fill="var(--color-ink2)" fontSize={12} fontWeight={600} />
                  </Bar>
                </BarChart>
              </ResponsiveContainer>
            </div>
            <MiniTable
              caption="Enquiries by source"
              headers={['Source', 'Enquiries', 'Admitted', 'Conversion']}
              rows={sources.map((s) => [s.label, String(s.count), String(s.admitted), s.count ? pct(s.admitted / s.count, 0) : '—'])}
            />
          </div>
        </SectionCard>

        <SectionCard title="Why enquiries were lost" aside="This season">
          <div className="p-5">
            <div className="h-[200px]">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={reasons} layout="vertical" margin={{ top: 4, right: 40, bottom: 4, left: 4 }} barCategoryGap={8}>
                  <XAxis type="number" hide />
                  <YAxis type="category" dataKey="reason" tickLine={false} axisLine={{ stroke: 'var(--color-line)' }} width={150} tick={axisTick} />
                  <Tooltip cursor={{ fill: 'var(--color-paper2)' }} content={(p) => <CountTooltip {...p} unit="enquiries" />} />
                  <Bar dataKey="count" name="Lost" fill={ADM} barSize={18} radius={[0, 4, 4, 0]} isAnimationActive={false}>
                    <LabelList dataKey="count" position="right" fill="var(--color-ink2)" fontSize={12} fontWeight={600} />
                  </Bar>
                </BarChart>
              </ResponsiveContainer>
            </div>
            <MiniTable
              caption="Lost reasons"
              headers={['Reason', 'Lost', 'Share']}
              rows={reasons.map((r) => [r.reason, String(r.count), season.lost ? pct(r.count / season.lost, 0) : '—'])}
            />
          </div>
        </SectionCard>
      </div>

      <SectionCard title="Enquiries per week" aside="Last 14 weeks">
        <div className="grid gap-6 p-5 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
          <div className="h-[240px]">
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={trend} margin={{ top: 24, right: 24, bottom: 4, left: 0 }}>
                <CartesianGrid vertical={false} stroke="var(--color-line)" />
                <XAxis dataKey="label" tickLine={false} axisLine={{ stroke: 'var(--color-line)' }} tick={axisTick} interval={1} />
                <YAxis allowDecimals={false} tickLine={false} axisLine={false} width={36} tick={axisTick} />
                <Tooltip cursor={{ stroke: 'var(--color-ink3)', strokeWidth: 1 }} content={(p) => <CountTooltip {...p} unit="enquiries" prefix="Week of " />} />
                <Line
                  dataKey="count"
                  name="Enquiries"
                  stroke={ADM}
                  strokeWidth={2}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  dot={{ r: 4, fill: ADM, stroke: 'var(--color-paper)', strokeWidth: 2 }}
                  activeDot={{ r: 6, fill: ADM, stroke: 'var(--color-paper)', strokeWidth: 2 }}
                  isAnimationActive={false}
                >
                  <LabelList dataKey="count" content={(props) => <EndLabel {...props} last={trend.length - 1} />} />
                </Line>
              </LineChart>
            </ResponsiveContainer>
          </div>
          <div className="max-h-[240px] overflow-y-auto">
            <MiniTable caption="Enquiries per week" headers={['Week of', 'Enquiries']} rows={[...trend].reverse().map((w) => [w.label, String(w.count)])} />
          </div>
        </div>
      </SectionCard>

      <section aria-labelledby="counsellors-title" className="flex flex-col gap-2">
        <h2 id="counsellors-title" className="text-base font-bold text-ink">
          By counsellor
        </h2>
        <DataTable label="Enquiries by counsellor" data={getCounsellorStats()} columns={counsellorColumns} getRowId={(r) => r.counsellorId} pagination={false} controls={false} />
      </section>
    </div>
  )
}

function MiniTable({ caption, headers, rows }: { caption: string; headers: string[]; rows: string[][] }) {
  return (
    <table className="mt-3 w-full text-sm">
      <caption className="sr-only">{caption}</caption>
      <thead>
        <tr className="text-xs text-ink3">
          {headers.map((h, i) => (
            <th key={h} scope="col" className={cn('py-1.5 font-semibold', i === 0 ? 'text-left' : 'text-right')}>
              {h}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map((r) => (
          <tr key={r[0]} className="border-t border-line">
            {r.map((cell, i) => (
              <td key={i} className={cn('py-1.5 tabular-nums', i === 0 ? 'text-left text-ink2' : 'text-right', i === 1 ? 'font-semibold text-ink' : i > 1 ? 'text-ink2' : '')}>
                {cell}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  )
}

/** Value on the last point only. Text uses ink, not the series colour. */
function EndLabel(props: { x?: unknown; y?: unknown; value?: unknown; index?: unknown; last: number }) {
  const { x, y, value, index, last } = props
  if (index !== last || typeof x !== 'number' || typeof y !== 'number' || value == null) return null
  return (
    <text x={x} y={y - 12} textAnchor="middle" fontSize={12} fontWeight={600} fill="var(--color-ink2)">
      {String(value)}
    </text>
  )
}

function CountTooltip({
  active,
  payload,
  label,
  unit,
  prefix = '',
}: {
  active?: boolean
  payload?: ReadonlyArray<{ value?: unknown; payload?: unknown }>
  label?: unknown
  unit: string
  prefix?: string
}) {
  if (!active || !payload?.length) return null
  const row = payload[0].payload as { label?: string; reason?: string } | undefined
  return (
    <div className="rounded-control border border-line bg-paper px-3 py-2 text-xs shadow-md">
      <p className="mb-1 font-semibold text-ink">
        {prefix}
        {row?.label ?? row?.reason ?? String(label ?? '')}
      </p>
      <p className="flex items-center gap-2 text-ink2">
        <span aria-hidden className="size-2 rounded-sm" style={{ background: ADM }} />
        <span className="font-semibold text-ink tabular-nums">{String(payload[0].value ?? 0)}</span> {unit}
      </p>
    </div>
  )
}
