import { useState } from 'react'
import { Bar, BarChart, CartesianGrid, Cell, LabelList, Line, LineChart, Pie, PieChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { FileDown } from 'lucide-react'
import { cn } from '@/lib/utils'
import type { StatusKey } from '@/lib/design'
import { formatDate, formatDayMonth, formatINR, formatINRShort, formatMonthYear, formatNumber, parseISODate, pct } from '@/lib/format'
import { PAYMENT_MODE_LABEL } from '@/lib/fees'
import {
  fullName,
  getCheques,
  getCollectionByClass,
  getCollectionByHead,
  getCollectionSeries,
  getOutstandingByClass,
  getSchoolFeeStats,
  getStudent,
  school,
  schoolStats,
  sectionLabel,
  TODAY_ISO,
  totalsByMode,
  type ChequeEntry,
  type ChequeStatus,
} from '@/mock'
import { useDataStore } from '@/store'
import { DataTable, EmptyState, FilterBar, MoneyText, SectionCard, StatTileLight, StatusPill, toast, type Column, type FilterValues } from '@/components/app'
import { Button } from '@/components/ui/button'
import { FIN, MODE_COLOUR, MODE_ORDER } from './chartColours'

const CHEQUE_STATUS: Record<ChequeStatus, { variant: StatusKey; label: string }> = {
  received: { variant: 'neutral', label: 'To deposit' },
  in_clearing: { variant: 'warn', label: 'In clearing' },
  cleared: { variant: 'good', label: 'Cleared' },
  bounced: { variant: 'bad', label: 'Bounced' },
}

const MONTH_SHORT = (key: string) => formatMonthYear(key).slice(0, 3)
const axisTick = { fill: 'var(--color-ink3)', fontSize: 12 }

/**
 * Reports. Whole school (matches the dashboard): headline tiles and collections by day or month.
 * Sample sections: by head, mode and class, outstanding by class, and cheque status. Plus the Tally export.
 */
export function ReportsTab() {
  const [by, setBy] = useState<'day' | 'month'>('day')
  const [chequeFilters, setChequeFilters] = useState<FilterValues>({})

  const fees = getSchoolFeeStats()
  const series = getCollectionSeries(by)
  const heads = getCollectionByHead()
  const headTotal = heads.reduce((s, h) => s + h.amount, 0)
  const allPaid = totalsByMode(useDataStore.getState().payments.filter((p) => p.status === 'success'))
  const modes = MODE_ORDER.map((mode) => allPaid.find((m) => m.mode === mode)!).filter((m) => m.amount > 0)
  const modeTotal = modes.reduce((s, m) => s + m.amount, 0)
  const byClass = getCollectionByClass().map((c) => ({ ...c, label: sectionLabel(c.sectionId) }))
  const outstanding = getOutstandingByClass().map((c) => ({ ...c, label: sectionLabel(c.sectionId) }))
  const cheques = getCheques().filter(
    (c) =>
      (!chequeFilters.status || c.status === chequeFilters.status) &&
      (!chequeFilters.q || `${c.number} ${c.bank}`.toLowerCase().includes(String(chequeFilters.q).toLowerCase())),
  )
  const lineData = series.map((p) => ({ ...p, label: by === 'day' ? formatDayMonth(parseISODate(p.key)) : MONTH_SHORT(p.key) }))
  const periodLabel = (p: (typeof series)[number]) =>
    by === 'day'
      ? formatDate(parseISODate(p.key))
      : `${formatMonthYear(p.key)}${p.startsOn ? ` (from ${formatDayMonth(parseISODate(p.startsOn))})` : p.toDate ? ' (to date)' : ''}`

  const chequeColumns: Column<ChequeEntry>[] = [
    {
      id: 'number',
      header: 'Cheque / DD no.',
      accessor: (c) => c.number,
      hideable: false,
      cell: (c) => (
        <span>
          <span className="block font-semibold text-ink tabular-nums">{c.number}</span>
          <span className="block text-xs text-ink3">{c.kind === 'dd' ? 'Demand draft' : 'Cheque'}</span>
        </span>
      ),
    },
    { id: 'bank', header: 'Bank', accessor: (c) => c.bank, sortable: true },
    {
      id: 'student',
      header: 'Student',
      accessor: (c) => {
        const s = getStudent(c.studentId)
        return s ? fullName(s) : c.studentId
      },
      sortable: true,
      cell: (c) => {
        const s = getStudent(c.studentId)
        return s ? (
          <span>
            <span className="block text-ink">{fullName(s)}</span>
            <span className="block text-xs text-ink3">{sectionLabel(s.sectionId)}</span>
          </span>
        ) : (
          c.studentId
        )
      },
    },
    { id: 'amount', header: 'Amount', align: 'right', accessor: (c) => c.amount, sortable: true, cell: (c) => <MoneyText amount={c.amount} /> },
    { id: 'received', header: 'Received', accessor: (c) => c.receivedOn, sortable: true, cell: (c) => formatDate(parseISODate(c.receivedOn)) },
    {
      id: 'status',
      header: 'Status',
      accessor: (c) => CHEQUE_STATUS[c.status].label,
      sortable: true,
      cell: (c) => (
        <StatusPill variant={CHEQUE_STATUS[c.status].variant} size="sm">
          {CHEQUE_STATUS[c.status].label}
        </StatusPill>
      ),
    },
    {
      id: 'detail',
      header: 'Detail',
      cell: (c) => (
        <span className="text-xs text-ink3">
          {c.note ??
            (c.clearedOn
              ? `Cleared ${formatDayMonth(parseISODate(c.clearedOn))}`
              : c.depositedOn
                ? `Deposited ${formatDayMonth(parseISODate(c.depositedOn))}`
                : 'At the counter until day-end')}
        </span>
      ),
    },
  ]

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-baseline justify-between gap-3">
        <div className="flex items-baseline gap-2">
          <h2 className="text-base font-bold text-ink">Whole school</h2>
          <span className="text-sm text-ink3">{formatNumberStudents(schoolStats.students)}</span>
        </div>
        <Button
          variant="outline"
          onClick={() =>
            toast.success('Exported to Tally', { description: `${useDataStore.getState().payments.length} receipt vouchers · tally-fees-${school.academicYear}.xml` })
          }
        >
          <FileDown />
          Export to Tally (XML)
        </Button>
      </div>

      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <StatTileLight module="fin" label="Collected today" value={formatINR(fees.collectedToday)} sub={formatDate(parseISODate(TODAY_ISO))} />
        <StatTileLight module="fin" label="This month" value={formatINRShort(fees.collectedThisMonth)} sub={formatMonthYear(TODAY_ISO.slice(0, 7))} />
        <StatTileLight module="fin" label="Outstanding" value={formatINRShort(fees.outstanding)} sub={`${fees.outstandingStudents} students`} />
        <StatTileLight module="fin" label="Collection rate" value={pct(fees.collectionRate)} sub="Of fees due so far" />
      </div>

      <SectionCard
        title="Collections"
        aside={by === 'day' ? 'By day · last 30 days' : 'By month'}
        action={
          <div className="inline-flex rounded-control border border-line bg-paper p-0.5" role="group" aria-label="Group collections by">
            {(['day', 'month'] as const).map((v) => (
              <button
                key={v}
                type="button"
                aria-pressed={by === v}
                onClick={() => setBy(v)}
                className={cn('cursor-pointer rounded-[6px] px-3 py-1 text-sm font-semibold text-ink3 hover:text-ink', by === v && 'bg-paper2 text-ink')}
              >
                {v === 'day' ? 'Day' : 'Month'}
              </button>
            ))}
          </div>
        }
      >
        <div className="grid gap-6 p-5 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
          <div className="h-[260px]">
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={lineData} margin={{ top: 24, right: 32, bottom: 4, left: 4 }}>
                <CartesianGrid vertical={false} stroke="var(--color-line)" />
                <XAxis
                  dataKey="label"
                  tickLine={false}
                  axisLine={{ stroke: 'var(--color-line)' }}
                  tick={axisTick}
                  interval={by === 'day' ? 4 : 0}
                  padding={by === 'day' ? undefined : { left: 32, right: 32 }}
                />
                <YAxis tickFormatter={(v: number) => formatINRShort(v)} tickLine={false} axisLine={false} width={64} tick={axisTick} />
                <Tooltip cursor={{ stroke: 'var(--color-ink3)', strokeWidth: 1 }} content={(p) => <MoneyTooltip {...p} />} />
                <Line
                  dataKey="amount"
                  name="Collected"
                  stroke={FIN}
                  strokeWidth={2}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  dot={by === 'month' ? { r: 4, fill: FIN, stroke: 'var(--color-paper)', strokeWidth: 2 } : false}
                  activeDot={{ r: 6, fill: FIN, stroke: 'var(--color-paper)', strokeWidth: 2 }}
                  isAnimationActive={false}
                >
                  <LabelList dataKey="amount" content={(props) => <EndLabel {...props} last={lineData.length - 1} />} />
                </Line>
              </LineChart>
            </ResponsiveContainer>
          </div>
          <div className="max-h-[260px] overflow-y-auto">
            <table className="w-full text-sm">
              <caption className="sr-only">Collections {by === 'day' ? 'by day' : 'by month'}</caption>
              <thead className="sticky top-0 bg-paper">
                <tr className="text-left text-xs text-ink3">
                  <th scope="col" className="py-1.5 font-semibold">
                    {by === 'day' ? 'Day' : 'Month'}
                  </th>
                  <th scope="col" className="py-1.5 text-right font-semibold">
                    Collected
                  </th>
                </tr>
              </thead>
              <tbody>
                {[...series].reverse().map((p) => (
                  <tr key={p.key} className="border-t border-line">
                    <td className="py-1.5 text-ink2">{periodLabel(p)}</td>
                    <td className="py-1.5 text-right font-semibold text-ink tabular-nums">{formatINR(p.amount)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </SectionCard>

      <div className="flex flex-wrap items-baseline gap-2">
        <h2 className="text-base font-bold text-ink">Sample sections</h2>
        <span className="text-sm text-ink3">10-A, 9-B, 8-A and 6-B · 160 students · includes today's counter collections</span>
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        <SectionCard title="By fee head" aside="Split in proportion to each fee account">
          <div className="p-5">
            <div className="h-[200px]">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={heads} layout="vertical" margin={{ top: 4, right: 64, bottom: 4, left: 4 }} barCategoryGap={12}>
                  <XAxis type="number" hide />
                  <YAxis type="category" dataKey="name" tickLine={false} axisLine={{ stroke: 'var(--color-line)' }} width={84} tick={axisTick} />
                  <Tooltip cursor={{ fill: 'var(--color-paper2)' }} content={(p) => <MoneyTooltip {...p} />} />
                  <Bar dataKey="amount" name="Collected" fill={FIN} barSize={20} radius={[0, 4, 4, 0]} isAnimationActive={false}>
                    <LabelList dataKey="amount" position="right" formatter={(v: unknown) => formatINRShort(Number(v))} fill="var(--color-ink2)" fontSize={12} fontWeight={600} />
                  </Bar>
                </BarChart>
              </ResponsiveContainer>
            </div>
            <MiniTable
              caption="Collections by fee head"
              headers={['Head', 'Collected', 'Share']}
              rows={heads.map((h) => [h.name, formatINR(h.amount), headTotal ? pct(h.amount / headTotal) : '—'])}
            />
          </div>
        </SectionCard>

        <SectionCard title="By payment mode" aside={`${modes.reduce((s, m) => s + m.count, 0)} receipts`}>
          <div className="grid grid-cols-[180px_minmax(0,1fr)] items-center gap-5 p-5">
            <div className="relative h-[180px]">
              <ResponsiveContainer width="100%" height="100%">
                <PieChart>
                  <Pie
                    data={modes}
                    dataKey="amount"
                    nameKey="mode"
                    innerRadius={56}
                    outerRadius={86}
                    startAngle={90}
                    endAngle={-270}
                    stroke="var(--color-paper)"
                    strokeWidth={2}
                    isAnimationActive={false}
                  >
                    {modes.map((m) => (
                      <Cell key={m.mode} fill={MODE_COLOUR[m.mode]} />
                    ))}
                  </Pie>
                  <Tooltip content={(p) => <ModeTooltip {...p} total={modeTotal} />} />
                </PieChart>
              </ResponsiveContainer>
              <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center">
                <span className="text-xs text-ink3">Total</span>
                <span className="text-sm font-extrabold text-ink">{formatINRShort(modeTotal)}</span>
              </div>
            </div>
            {/* Legend and table view in one: swatch, mode, receipts, amount, share. */}
            <table className="w-full text-sm">
              <caption className="sr-only">Collections by payment mode</caption>
              <thead>
                <tr className="text-left text-xs text-ink3">
                  <th scope="col" className="py-1.5 font-semibold">
                    Mode
                  </th>
                  <th scope="col" className="py-1.5 text-right font-semibold">
                    Receipts
                  </th>
                  <th scope="col" className="py-1.5 text-right font-semibold">
                    Collected
                  </th>
                  <th scope="col" className="py-1.5 text-right font-semibold">
                    Share
                  </th>
                </tr>
              </thead>
              <tbody>
                {modes.map((m) => (
                  <tr key={m.mode} className="border-t border-line">
                    <td className="py-1.5 text-ink2">
                      <span className="flex items-center gap-2">
                        <span aria-hidden className="size-2.5 shrink-0 rounded-sm" style={{ background: MODE_COLOUR[m.mode] }} />
                        {PAYMENT_MODE_LABEL[m.mode]}
                      </span>
                    </td>
                    <td className="py-1.5 text-right text-ink2 tabular-nums">{m.count}</td>
                    <td className="py-1.5 text-right font-semibold text-ink tabular-nums">{formatINRShort(m.amount)}</td>
                    <td className="py-1.5 text-right text-ink2 tabular-nums">{modeTotal ? pct(m.amount / modeTotal) : '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </SectionCard>

        <SectionCard title="By class" aside="Collected this year">
          <div className="p-5">
            <ClassColumns data={byClass} dataKey="amount" name="Collected" />
            <MiniTable
              caption="Collections by class"
              headers={['Class', 'Receipts', 'Collected']}
              rows={byClass.map((c) => [c.label, String(c.count), formatINR(c.amount)])}
            />
          </div>
        </SectionCard>

        <SectionCard title="Outstanding by class" aside="Still due, including Term 3">
          <div className="p-5">
            <ClassColumns data={outstanding} dataKey="due" name="Outstanding" />
            <MiniTable
              caption="Outstanding by class"
              headers={['Class', 'Students', 'Overdue', 'Outstanding']}
              rows={outstanding.map((c) => [c.label, String(c.students), formatINR(c.overdue), formatINR(c.due)])}
            />
          </div>
        </SectionCard>
      </div>

      <section aria-labelledby="cheques-title" className="flex flex-col gap-2">
        <h2 id="cheques-title" className="text-base font-bold text-ink">
          Cheque status
        </h2>
        <DataTable
          label="Cheque status"
          data={cheques}
          columns={chequeColumns}
          getRowId={(c) => c.id}
          defaultDensity="dense"
          toolbar={
            <FilterBar
              filters={[
                { type: 'search', id: 'q', placeholder: 'Cheque number or bank' },
                { type: 'select', id: 'status', label: 'Status', options: Object.entries(CHEQUE_STATUS).map(([value, s]) => ({ value, label: s.label })) },
              ]}
              values={chequeFilters}
              onChange={setChequeFilters}
            />
          }
          emptyState={
            <EmptyState
              compact
              module="fin"
              title={String(chequeFilters.q ?? '').trim() ? `No cheques match "${String(chequeFilters.q).trim()}"` : 'No cheques match these filters'}
              description="Clear the filters to see every cheque and DD."
              action={{ label: 'Clear filters', onClick: () => setChequeFilters({}) }}
            />
          }
        />
      </section>
    </div>
  )
}

const formatNumberStudents = (n: number) => `${formatNumber(n)} students · matches the dashboard`

function ClassColumns({ data, dataKey, name }: { data: { label: string }[]; dataKey: string; name: string }) {
  return (
    <div className="h-[200px]">
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={data} margin={{ top: 24, right: 8, bottom: 4, left: 4 }}>
          <CartesianGrid vertical={false} stroke="var(--color-line)" />
          <XAxis dataKey="label" tickLine={false} axisLine={{ stroke: 'var(--color-line)' }} tick={axisTick} />
          <YAxis tickFormatter={(v: number) => formatINRShort(v)} tickLine={false} axisLine={false} width={64} tick={axisTick} />
          <Tooltip cursor={{ fill: 'var(--color-paper2)' }} content={(p) => <MoneyTooltip {...p} />} />
          <Bar dataKey={dataKey} name={name} fill={FIN} barSize={24} radius={[4, 4, 0, 0]} isAnimationActive={false}>
            <LabelList dataKey={dataKey} position="top" formatter={(v: unknown) => formatINRShort(Number(v))} fill="var(--color-ink2)" fontSize={12} fontWeight={600} />
          </Bar>
        </BarChart>
      </ResponsiveContainer>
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
              <td key={i} className={cn('py-1.5 tabular-nums', i === 0 ? 'text-ink2' : 'text-right', i === r.length - 1 && i > 0 ? 'font-semibold text-ink' : 'text-ink2')}>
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
      {formatINRShort(Number(value))}
    </text>
  )
}

function MoneyTooltip({ active, payload, label }: { active?: boolean; payload?: ReadonlyArray<{ value?: unknown; name?: unknown; payload?: unknown }>; label?: unknown }) {
  if (!active || !payload?.length) return null
  const row = payload[0]
  const title = (row.payload as { label?: string; name?: string } | undefined)?.label ?? String(label ?? '')
  return (
    <div className="rounded-control border border-line bg-paper px-3 py-2 text-xs shadow-md">
      <p className="mb-1 font-semibold text-ink">{title}</p>
      <p className="flex items-center gap-2 text-ink2">
        <span aria-hidden className="size-2 rounded-sm" style={{ background: FIN }} />
        {String(row.name ?? '')}
        <span className="ml-auto pl-3 font-semibold text-ink tabular-nums">{formatINR(Number(row.value ?? 0))}</span>
      </p>
    </div>
  )
}

function ModeTooltip({ active, payload, total }: { active?: boolean; payload?: ReadonlyArray<{ payload?: unknown }>; total: number }) {
  if (!active || !payload?.length) return null
  const m = payload[0].payload as { mode: keyof typeof MODE_COLOUR; amount: number; count: number }
  return (
    <div className="rounded-control border border-line bg-paper px-3 py-2 text-xs shadow-md">
      <p className="flex items-center gap-2 font-semibold text-ink">
        <span aria-hidden className="size-2.5 rounded-sm" style={{ background: MODE_COLOUR[m.mode] }} />
        {PAYMENT_MODE_LABEL[m.mode]}
      </p>
      <p className="mt-1 text-ink2 tabular-nums">
        {formatINR(m.amount)} · {m.count} receipts · {total ? pct(m.amount / total) : '—'}
      </p>
    </div>
  )
}
