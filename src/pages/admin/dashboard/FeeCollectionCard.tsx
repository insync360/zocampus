import { CartesianGrid, LabelList, Line, LineChart, ReferenceDot, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { formatDate, formatDayMonth, formatINR, formatINRShort, parseISODate } from '@/lib/format'
import { getFeeCollection, type DailyCollection } from '@/mock'
import { SectionCard, StatusPill } from '@/components/app'
import { HeaderLink } from './Widgets'

// One series in Finance green (checked with the dataviz palette validator: passes contrast on paper).
// Text stays in ink; the colour only marks the line.
const FIN = 'var(--color-fin)'
const dm = (iso: string) => formatDayMonth(parseISODate(iso))
const LAKH = 1_00_000
/** "4–10 Sep", "28 Aug–3 Sep", or one day. */
function weekLabel(from: string, to: string) {
  if (from === to) return dm(from)
  const a = parseISODate(from)
  const b = parseISODate(to)
  return a.getMonth() === b.getMonth() ? `${a.getDate()}–${dm(to)}` : `${dm(from)}–${dm(to)}`
}

/** "Fee collection, last 30 days": total, change against the previous 30 days, a daily line and a weekly table. */
export function FeeCollectionCard({ openTo }: { openTo?: string }) {
  const { current, total, previousTotal, changePct } = getFeeCollection(30)
  if (!current.length) return null
  const lastIndex = current.length - 1
  const last = current[lastIndex]
  const ticks = current.filter((_, i) => (lastIndex - i) % 7 === 0).map((d) => d.date)
  const top = Math.max(LAKH, Math.ceil(Math.max(...current.map((d) => d.amount)) / LAKH) * LAKH)
  const yTicks = Array.from({ length: top / LAKH + 1 }, (_, i) => i * LAKH)
  const change = changePct == null ? null : Math.round(changePct)

  // Table view: 7-day buckets counted back from today, newest first.
  const weeks: { from: string; to: string; amount: number }[] = []
  for (let end = current.length; end > 0; end -= 7) {
    const chunk = current.slice(Math.max(0, end - 7), end)
    weeks.push({ from: chunk[0].date, to: chunk[chunk.length - 1].date, amount: chunk.reduce((s, d) => s + d.amount, 0) })
  }

  return (
    <SectionCard title="Fee collection, last 30 days" aside={`${dm(current[0].date)} to ${dm(last.date)}`} action={openTo && <HeaderLink to={openTo}>Open fees</HeaderLink>}>
      <div className="p-5">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <span className="text-3xl font-extrabold tracking-tight text-ink tabular-nums">{formatINR(total)}</span>
          {change != null && (
            <StatusPill variant={change >= 0 ? 'good' : 'warn'}>
              {change >= 0 ? '+' : '−'}
              {Math.abs(change)}%
            </StatusPill>
          )}
          <span className="text-sm text-ink3">vs {formatINR(previousTotal)} in the previous 30 days</span>
        </div>

        <div className="mt-4 flex flex-col gap-4">
          <div className="min-w-0">
            <p className="flex items-center gap-1.5 text-xs text-ink2">
              <span aria-hidden className="h-0.5 w-4 rounded-full" style={{ background: FIN }} />
              Collected per day
            </p>
            <div className="mt-2 h-[220px]">
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={current} margin={{ top: 22, right: 12, bottom: 0, left: 0 }}>
                  <CartesianGrid vertical={false} stroke="var(--color-line)" />
                  <XAxis
                    dataKey="date"
                    ticks={ticks}
                    tickFormatter={dm}
                    tickLine={false}
                    axisLine={{ stroke: 'var(--color-line)' }}
                    tick={{ fill: 'var(--color-ink3)', fontSize: 12 }}
                  />
                  <YAxis
                    domain={[0, top]}
                    ticks={yTicks}
                    tickFormatter={(v: number) => formatINRShort(v)}
                    tickLine={false}
                    axisLine={false}
                    width={44}
                    tick={{ fill: 'var(--color-ink3)', fontSize: 12 }}
                  />
                  <Tooltip cursor={{ stroke: 'var(--color-ink3)', strokeWidth: 1 }} content={(p) => <ChartTooltip {...p} />} />
                  <Line
                    dataKey="amount"
                    name="Collected"
                    stroke={FIN}
                    strokeWidth={2}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    dot={false}
                    activeDot={{ r: 5, fill: FIN, stroke: 'var(--color-paper)', strokeWidth: 2 }}
                    isAnimationActive={false}
                  >
                    <LabelList dataKey="amount" content={(props) => <EndLabel {...props} last={lastIndex} />} />
                  </Line>
                  <ReferenceDot x={last.date} y={last.amount} r={4} fill={FIN} stroke="var(--color-paper)" strokeWidth={2} />
                </LineChart>
              </ResponsiveContainer>
            </div>
          </div>

          {/* Table view of the same collections, by week (newest first). */}
          <table className="w-full table-fixed text-sm">
            <caption className="pb-1.5 text-left text-xs font-semibold text-ink3">Collected by week</caption>
            <thead>
              <tr>
                {weeks.map((w) => (
                  <th key={w.from} scope="col" className="border-t border-line pt-1.5 pr-2 text-left text-xs font-normal text-ink3">
                    {weekLabel(w.from, w.to)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              <tr>
                {weeks.map((w) => (
                  <td key={w.from} className="pt-0.5 pr-2 font-semibold text-ink tabular-nums">
                    {formatINRShort(w.amount)}
                  </td>
                ))}
              </tr>
            </tbody>
          </table>
        </div>
      </div>
    </SectionCard>
  )
}

/** Value label on the last point only. */
function EndLabel(props: { x?: unknown; y?: unknown; value?: unknown; index?: unknown; last: number }) {
  const { x, y, value, index, last } = props
  if (index !== last || typeof x !== 'number' || typeof y !== 'number' || typeof value !== 'number') return null
  return (
    <text x={x} y={y - 10} textAnchor="end" fontSize={12} fontWeight={600} fill="var(--color-ink2)">
      {formatINRShort(value)}
    </text>
  )
}

function ChartTooltip({ active, payload }: { active?: boolean; payload?: ReadonlyArray<{ payload?: unknown }> }) {
  if (!active || !payload?.length) return null
  const d = payload[0].payload as DailyCollection | undefined
  if (!d) return null
  const sunday = parseISODate(d.date).getDay() === 0
  return (
    <div className="rounded-control border border-line bg-paper px-3 py-2 text-xs shadow-md">
      <p className="mb-1 font-semibold text-ink">{formatDate(parseISODate(d.date))}</p>
      <p className="flex items-center gap-2 text-ink2">
        <span aria-hidden className="h-0.5 w-3 rounded-full" style={{ background: FIN }} />
        Collected
        <span className="ml-auto pl-3 font-semibold text-ink tabular-nums">{formatINR(d.amount)}</span>
      </p>
      {sunday && <p className="mt-0.5 text-ink3">Online payments only</p>}
    </div>
  )
}
