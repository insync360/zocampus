import { useEffect, useState, type ReactNode } from 'react'
import { useSearchParams } from 'react-router-dom'
import { Bar, BarChart, CartesianGrid, LabelList, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { FileDown, FileSpreadsheet, Mail } from 'lucide-react'
import { cn } from '@/lib/utils'
import { getStaff, TODAY_ISO } from '@/mock'
import { useDataSource } from '@/data/source'
import { actionErrorMessage } from '@/data/people/actions'
import { useIsRealSchool } from '@/lib/schoolStatus'
import { useDataStore } from '@/store'
import { SectionCard, SidePanel, toast, type FilterValues } from '@/components/app'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'

/** Filter values from the URL for the given filter ids (e.g. ?status=unmarked from a compliance "Fix" link). */
export function useReportFilters(ids: string[]): [FilterValues, (v: FilterValues) => void] {
  const [params] = useSearchParams()
  const [values, setValues] = useState<FilterValues>(() => Object.fromEntries(ids.flatMap((id) => (params.get(id) ? [[id, params.get(id)!]] : []))))
  return [values, setValues]
}

/**
 * A report's actions. A signed-in session downloads the report as a CSV file from the server (`onExport`: audited
 * there before the file is written; shown only to a role that may export it). Excel and PDF files and emailed
 * schedules aren't on School OS yet, so they show only in the demo: the dev switcher's mocked toasts, and "Schedule
 * email" for the demo school.
 */
export function ReportActions({
  reportId,
  title,
  rows,
  onExport,
}: {
  reportId: string
  title: string
  rows: number
  /** API sessions: downloads the file and returns its name. Leave out when this role may not export the report. */
  onExport?: () => Promise<string>
}) {
  const [open, setOpen] = useState(false)
  const [exporting, setExporting] = useState(false)
  const fromApi = useDataSource() === 'api'
  const realSchool = useIsRealSchool()
  const file = `${reportId}-${TODAY_ISO}`

  async function exportCsv() {
    if (!onExport || exporting) return
    setExporting(true)
    try {
      const name = await onExport()
      toast.success('Report exported', { description: name })
    } catch (error) {
      toast.error("Couldn't export the report", { description: actionErrorMessage(error) })
    } finally {
      setExporting(false)
    }
  }

  if (fromApi) {
    return (
      <>
        {onExport && (
          <Button variant="outline" disabled={exporting} onClick={() => void exportCsv()}>
            <FileSpreadsheet />
            {exporting ? 'Exporting…' : 'Export CSV'}
          </Button>
        )}
        {!realSchool && (
          <>
            <Button variant="outline" onClick={() => setOpen(true)}>
              <Mail />
              Schedule email
            </Button>
            <ScheduleEmailPanel open={open} onOpenChange={setOpen} reportId={reportId} title={title} />
          </>
        )}
      </>
    )
  }
  return (
    <>
      <Button variant="outline" onClick={() => toast.success('Excel exported', { description: `${file}.xlsx · ${rows} ${rows === 1 ? 'row' : 'rows'}` })}>
        <FileSpreadsheet />
        Export Excel
      </Button>
      <Button variant="outline" onClick={() => toast.success('PDF exported', { description: `${file}.pdf · ${title}` })}>
        <FileDown />
        Export PDF
      </Button>
      <Button variant="outline" onClick={() => setOpen(true)}>
        <Mail />
        Schedule email
      </Button>
      <ScheduleEmailPanel open={open} onOpenChange={setOpen} reportId={reportId} title={title} />
    </>
  )
}

const RECIPIENTS = ['stf-meera', 'stf-ramesh', 'stf-shalini']
const WEEKDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
const MONTH_DAYS = ['1st', '15th', 'Last working day']

function ScheduleEmailPanel({ open, onOpenChange, reportId, title }: { open: boolean; onOpenChange: (o: boolean) => void; reportId: string; title: string }) {
  const scheduleReport = useDataStore((s) => s.scheduleReport)
  const existing = useDataStore((s) => s.reportSchedules.find((r) => r.reportId === reportId))
  const [frequency, setFrequency] = useState<'weekly' | 'monthly'>('weekly')
  const [day, setDay] = useState('Monday')
  const [chosen, setChosen] = useState<string[]>(['stf-meera'])
  const [extra, setExtra] = useState('')
  const [touched, setTouched] = useState(false)

  useEffect(() => {
    if (!open) return
    setFrequency(existing?.frequency ?? 'weekly')
    setDay(existing?.day ?? 'Monday')
    setChosen(existing ? existing.recipients.filter((r) => RECIPIENTS.includes(r)) : ['stf-meera'])
    setExtra(existing ? existing.recipients.filter((r) => !RECIPIENTS.includes(r)).join(', ') : '')
    setTouched(false)
  }, [open, existing])

  const extras = extra
    .split(',')
    .map((e) => e.trim())
    .filter(Boolean)
  const badEmail = extras.find((e) => !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e))
  const recipients = [...chosen, ...extras]
  const error = badEmail ? `“${badEmail}” isn't an email address.` : recipients.length === 0 ? 'Choose at least one person.' : ''

  function save() {
    setTouched(true)
    if (error) return
    scheduleReport({ reportId, frequency, day, recipients })
    toast.success('Report scheduled', { description: `${title} · ${frequency} on ${day} to ${recipients.length} ${recipients.length === 1 ? 'person' : 'people'}` })
    onOpenChange(false)
  }

  return (
    <SidePanel
      open={open}
      onOpenChange={onOpenChange}
      title="Schedule email"
      description={`${title} arrives as an Excel attachment.`}
      footer={
        <>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button onClick={save}>Schedule email</Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <div className="grid grid-cols-2 gap-3">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="sch-frequency" className="text-ink2">
              How often
            </Label>
            <Select
              value={frequency}
              onValueChange={(v) => {
                setFrequency(v as 'weekly' | 'monthly')
                setDay(v === 'weekly' ? 'Monday' : '1st')
              }}
            >
              <SelectTrigger id="sch-frequency" className="w-full bg-paper">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="weekly">Weekly</SelectItem>
                <SelectItem value="monthly">Monthly</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="sch-day" className="text-ink2">
              On
            </Label>
            <Select value={day} onValueChange={setDay}>
              <SelectTrigger id="sch-day" className="w-full bg-paper">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {(frequency === 'weekly' ? WEEKDAYS : MONTH_DAYS).map((d) => (
                  <SelectItem key={d} value={d}>
                    {d}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </div>
        <fieldset>
          <legend className="mb-1.5 text-sm font-medium text-ink2">Recipients</legend>
          <ul className="flex flex-col gap-2">
            {RECIPIENTS.map((id) => {
              const s = getStaff(id)
              return (
                <li key={id}>
                  <label className="flex cursor-pointer items-center gap-2 text-sm text-ink">
                    <Checkbox checked={chosen.includes(id)} onCheckedChange={(c) => setChosen((x) => (c === true ? [...x, id] : x.filter((y) => y !== id)))} />
                    {s?.name} <span className="text-ink3">· {s?.designation}</span>
                  </label>
                </li>
              )
            })}
          </ul>
        </fieldset>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="sch-extra" className="text-ink2">
            Other emails <span className="font-normal text-ink3">(comma-separated)</span>
          </Label>
          <Input id="sch-extra" value={extra} onChange={(e) => setExtra(e.target.value.slice(0, 300))} placeholder="e.g. trustee@example.com" />
        </div>
        {touched && error && <p className="text-xs font-medium text-bad">{error}</p>}
      </div>
    </SidePanel>
  )
}

const axisTick = { fill: 'var(--color-ink3)', fontSize: 12 }

function ValueTooltip({ active, payload, label, format }: { active?: boolean; payload?: ReadonlyArray<{ value?: unknown; name?: unknown; color?: string }>; label?: unknown; format: (n: number) => string }) {
  if (!active || !payload?.length) return null
  return (
    <div className="rounded-control border border-line bg-paper px-3 py-2 text-xs shadow-md">
      <p className="mb-1 font-semibold text-ink">{String(label)}</p>
      {payload.map((p) => (
        <p key={String(p.name)} className="flex items-center gap-2 text-ink2">
          <span aria-hidden className="size-2 rounded-sm" style={{ background: p.color }} />
          {String(p.name)}
          <span className="ml-auto pl-3 font-semibold text-ink tabular-nums">{format(Number(p.value ?? 0))}</span>
        </p>
      ))}
    </div>
  )
}

/** Single-series column chart, value labels on the bars. The DataTable below it is the table view. */
export function BarPanel({ title, aside, data, color, name, format, domainMax }: { title: string; aside?: ReactNode; data: { label: string; value: number }[]; color: string; name: string; format: (n: number) => string; domainMax?: number }) {
  return (
    <SectionCard title={title} aside={aside}>
      <div className="h-[220px] p-4">
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={data} margin={{ top: 22, right: 8, bottom: 0, left: 4 }}>
            <CartesianGrid vertical={false} stroke="var(--color-line)" />
            <XAxis dataKey="label" tickLine={false} axisLine={{ stroke: 'var(--color-line)' }} tick={axisTick} interval={0} />
            <YAxis tickFormatter={(v: number) => format(v)} tickLine={false} axisLine={false} width={64} tick={axisTick} domain={[0, domainMax ?? 'auto']} />
            <Tooltip cursor={{ fill: 'var(--color-paper2)' }} content={(p) => <ValueTooltip {...p} format={format} />} />
            <Bar dataKey="value" name={name} fill={color} barSize={24} radius={[4, 4, 0, 0]} isAnimationActive={false}>
              <LabelList dataKey="value" position="top" formatter={(v: unknown) => format(Number(v))} fill="var(--color-ink2)" fontSize={11} fontWeight={600} />
            </Bar>
          </BarChart>
        </ResponsiveContainer>
      </div>
    </SectionCard>
  )
}

/** Two series side by side (a palette-checked adjacent pair), with an HTML legend. */
export function PairBarPanel({
  title,
  aside,
  data,
  a,
  b,
  format,
  domainMax,
}: {
  title: string
  aside?: ReactNode
  data: { label: string; a: number; b: number }[]
  a: { name: string; color: string }
  b: { name: string; color: string }
  format: (n: number) => string
  domainMax?: number
}) {
  return (
    <SectionCard title={title} aside={aside}>
      <div className="p-4">
        <ul className="mb-2 flex gap-4 text-xs text-ink2" aria-label="Legend">
          {[a, b].map((s) => (
            <li key={s.name} className="flex items-center gap-1.5">
              <span aria-hidden className="size-2.5 rounded-sm" style={{ background: s.color }} />
              {s.name}
            </li>
          ))}
        </ul>
        <div className="h-[220px]">
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={data} margin={{ top: 8, right: 8, bottom: 0, left: 4 }} barGap={2}>
              <CartesianGrid vertical={false} stroke="var(--color-line)" />
              <XAxis dataKey="label" tickLine={false} axisLine={{ stroke: 'var(--color-line)' }} tick={axisTick} interval={0} />
              <YAxis tickFormatter={(v: number) => format(v)} tickLine={false} axisLine={false} width={48} tick={axisTick} domain={[0, domainMax ?? 'auto']} />
              <Tooltip cursor={{ fill: 'var(--color-paper2)' }} content={(p) => <ValueTooltip {...p} format={format} />} />
              <Bar dataKey="a" name={a.name} fill={a.color} barSize={14} radius={[4, 4, 0, 0]} isAnimationActive={false} />
              <Bar dataKey="b" name={b.name} fill={b.color} barSize={14} radius={[4, 4, 0, 0]} isAnimationActive={false} />
            </BarChart>
          </ResponsiveContainer>
        </div>
      </div>
    </SectionCard>
  )
}

/** Single-series line (2px, 8px dots, value on the last point only). */
export function LinePanel({ title, aside, data, color, name, format }: { title: string; aside?: ReactNode; data: { label: string; value: number }[]; color: string; name: string; format: (n: number) => string }) {
  const last = data.length - 1
  return (
    <SectionCard title={title} aside={aside}>
      <div className="h-[240px] p-4">
        <ResponsiveContainer width="100%" height="100%">
          <LineChart data={data} margin={{ top: 22, right: 28, bottom: 0, left: 4 }}>
            <CartesianGrid vertical={false} stroke="var(--color-line)" />
            <XAxis dataKey="label" tickLine={false} axisLine={{ stroke: 'var(--color-line)' }} tick={axisTick} interval={data.length > 12 ? 4 : 0} />
            <YAxis tickFormatter={(v: number) => format(v)} tickLine={false} axisLine={false} width={64} tick={axisTick} />
            <Tooltip cursor={{ stroke: 'var(--color-ink3)', strokeWidth: 1 }} content={(p) => <ValueTooltip {...p} format={format} />} />
            <Line
              dataKey="value"
              name={name}
              stroke={color}
              strokeWidth={2}
              dot={data.length <= 12 ? { r: 4, fill: color, stroke: 'var(--color-paper)', strokeWidth: 2 } : false}
              activeDot={{ r: 6, fill: color, stroke: 'var(--color-paper)', strokeWidth: 2 }}
              isAnimationActive={false}
            >
              <LabelList
                dataKey="value"
                content={(p) => {
                  const { x, y, value, index } = p as { x?: unknown; y?: unknown; value?: unknown; index?: unknown }
                  if (index !== last || typeof x !== 'number' || typeof y !== 'number') return null
                  return (
                    <text x={x} y={y - 12} textAnchor="middle" fontSize={12} fontWeight={600} fill="var(--color-ink2)">
                      {format(Number(value))}
                    </text>
                  )
                }}
              />
            </Line>
          </LineChart>
        </ResponsiveContainer>
      </div>
    </SectionCard>
  )
}

/** A short note under a report (scope, source, how a figure is worked out). */
export function ReportNote({ children, className }: { children: ReactNode; className?: string }) {
  return <p className={cn('text-xs text-ink3', className)}>{children}</p>
}
