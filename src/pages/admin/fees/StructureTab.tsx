import { useState, type KeyboardEvent } from 'react'
import { Copy, Info, Pencil } from 'lucide-react'
import { formatDate, formatINR, parseISODate } from '@/lib/format'
import {
  academicYears,
  feeStructures,
  getFeeSetup,
  getRouteFees,
  oneTimeFees,
  previousYearHeads,
  school,
  TODAY_ISO,
  type FeeFrequency,
  type FeeHeadSetting,
} from '@/mock'
import { useDataStore } from '@/store'
import { ConfirmDialog, DataTable, MoneyText, SectionCard, StatusPill, toast, type Column } from '@/components/app'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'

const FREQUENCY_LABEL: Record<FeeFrequency, string> = {
  termly: 'Termly (3 terms)',
  annual: 'Annual (with Term 1)',
  monthly: 'Monthly',
  one_time: 'One time',
}

/** The academic year before this one ("2025-26"); academicYears is newest first. */
const PREVIOUS_YEAR = academicYears[academicYears.indexOf(school.academicYear) + 1] ?? academicYears[academicYears.length - 1]
const round100 = (n: number) => Math.round(n / 100) * 100
const digits = (v: string) => v.replace(/\D/g, '').slice(0, 7)

/** Term amounts from a set of heads: termly and monthly heads split in three, annual heads billed with Term 1. */
function termAmounts(heads: FeeHeadSetting[]): [number, number, number] {
  const spread = heads.filter((h) => h.frequency === 'termly' || h.frequency === 'monthly').reduce((s, h) => s + h.amount, 0)
  const withTerm1 = heads.filter((h) => h.frequency === 'annual').reduce((s, h) => s + h.amount, 0)
  const part = round100(spread / 3)
  return [part + withTerm1, part, spread - part * 2]
}

type HeadRow = FeeHeadSetting & { index: number }
type RouteRow = ReturnType<typeof getRouteFees>[number]

/** Structure: heads per class (inline edit), instalment plan, transport fee per route, one-time heads. */
export function StructureTab() {
  const updateFeeHead = useDataStore((s) => s.updateFeeHead)
  const setFeeHeads = useDataStore((s) => s.setFeeHeads)
  const updateRouteFee = useDataStore((s) => s.updateRouteFee)
  const classes = useDataStore((s) => s.feeSetup).map((f) => f.className)
  const [className, setClassName] = useState('10')
  // `tried` shows the inline errors once Save has been pressed.
  const [editing, setEditing] = useState<{ index: number; name: string; amount: string; frequency: FeeFrequency; tried?: boolean } | null>(null)
  const [editingRoute, setEditingRoute] = useState<{ routeId: string; amount: string; tried?: boolean } | null>(null)
  const [copyOpen, setCopyOpen] = useState(false)

  const setup = getFeeSetup(className)
  const heads = setup?.heads ?? []
  const rows: HeadRow[] = heads.map((h, index) => ({ ...h, index }))
  const total = heads.reduce((s, h) => s + h.amount, 0)
  const withBus = termAmounts(heads)
  const withoutBus = termAmounts(heads.filter((h) => !h.busOnly))
  // Every class shares the term dates.
  const plan = feeStructures[0].instalments
  const previous = previousYearHeads[className] ?? []

  function saveHead() {
    if (!editing) return
    const amount = Number(editing.amount || 0)
    if (!editing.name.trim() || !amount) {
      setEditing({ ...editing, tried: true })
      return
    }
    updateFeeHead(className, editing.index, { name: editing.name.trim(), amount, frequency: editing.frequency })
    toast.success('Fee head saved', { description: `Class ${className} · ${editing.name.trim()} · ${formatINR(amount)} a year` })
    setEditing(null)
  }

  function saveRoute(row: RouteRow) {
    const amount = Number(editingRoute?.amount || 0)
    if (!amount) {
      setEditingRoute((r) => r && { ...r, tried: true })
      return
    }
    updateRouteFee(row.route.id, amount)
    toast.success('Route fee saved', { description: `${row.route.name} · ${formatINR(amount)} a year` })
    setEditingRoute(null)
  }

  const editKeys = (save: () => void, cancel: () => void) => (e: KeyboardEvent) => {
    if (e.key === 'Enter') {
      e.preventDefault()
      save()
    } else if (e.key === 'Escape') cancel()
  }

  const headColumns: Column<HeadRow>[] = [
    {
      id: 'name',
      header: 'Head',
      accessor: (h) => h.name,
      hideable: false,
      cell: (h) =>
        editing?.index === h.index ? (
          <div className="flex flex-col gap-0.5">
            <Input
              aria-label="Head name"
              value={editing.name}
              autoFocus
              onChange={(e) => setEditing({ ...editing, name: e.target.value.slice(0, 40) })}
              onKeyDown={editKeys(saveHead, () => setEditing(null))}
              aria-invalid={(editing.tried && !editing.name.trim()) || undefined}
              className="h-9 w-44"
            />
            {editing.tried && !editing.name.trim() && <p className="text-xs font-medium text-bad">Enter a name.</p>}
          </div>
        ) : (
          <span>
            <span className="font-semibold text-ink">{h.name}</span>
            {h.busOnly && <span className="ml-2 text-xs text-ink3">Bus users only</span>}
          </span>
        ),
    },
    {
      id: 'amount',
      header: 'Annual amount',
      align: 'right',
      accessor: (h) => h.amount,
      cell: (h) =>
        editing?.index === h.index ? (
          <div className="flex flex-col items-end gap-0.5">
            <Input
              aria-label="Annual amount"
              inputMode="numeric"
              value={editing.amount}
              onChange={(e) => setEditing({ ...editing, amount: digits(e.target.value) })}
              onKeyDown={editKeys(saveHead, () => setEditing(null))}
              aria-invalid={(editing.tried && !Number(editing.amount || 0)) || undefined}
              className="h-9 w-28 text-right tabular-nums"
            />
            {editing.tried && !Number(editing.amount || 0) && <p className="text-right text-xs font-medium text-bad">Enter an amount above zero.</p>}
          </div>
        ) : (
          <MoneyText amount={h.amount} />
        ),
    },
    {
      id: 'frequency',
      header: 'Frequency',
      accessor: (h) => FREQUENCY_LABEL[h.frequency],
      cell: (h) =>
        editing?.index === h.index ? (
          <Select value={editing.frequency} onValueChange={(v) => setEditing({ ...editing, frequency: v as FeeFrequency })}>
            <SelectTrigger size="sm" aria-label="Frequency" className="w-48 bg-paper">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {(Object.keys(FREQUENCY_LABEL) as FeeFrequency[]).map((f) => (
                <SelectItem key={f} value={f}>
                  {FREQUENCY_LABEL[f]}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        ) : (
          <span className="text-ink2">{FREQUENCY_LABEL[h.frequency]}</span>
        ),
    },
    {
      id: 'perTerm',
      header: 'Per term',
      align: 'right',
      cell: (h) => (h.frequency === 'termly' ? <MoneyText amount={Math.round(h.amount / 3)} tone="muted" className="font-medium" /> : <span className="text-ink3">—</span>),
    },
    {
      id: 'actions',
      header: '',
      align: 'right',
      hideable: false,
      width: '150px',
      cell: (h) =>
        editing?.index === h.index ? (
          <span className="inline-flex gap-1">
            <Button size="sm" variant="ghost" onClick={() => setEditing(null)}>
              Cancel
            </Button>
            <Button size="sm" onClick={saveHead}>
              Save
            </Button>
          </span>
        ) : (
          <Button
            size="sm"
            variant="ghost"
            aria-label={`Edit ${h.name}`}
            disabled={editing !== null}
            onClick={() => setEditing({ index: h.index, name: h.name, amount: String(h.amount), frequency: h.frequency })}
          >
            <Pencil />
            Edit
          </Button>
        ),
    },
  ]

  const routeColumns: Column<RouteRow>[] = [
    {
      id: 'route',
      header: 'Route',
      accessor: (r) => r.route.name,
      cell: (r) => (
        <span>
          <span className="font-semibold text-ink">{r.route.name}</span>
          <span className="block text-xs text-ink3">
            {r.route.area} · {r.route.stops.length} stops
          </span>
        </span>
      ),
    },
    { id: 'students', header: 'Students', align: 'right', accessor: (r) => r.students, cell: (r) => <span className="tabular-nums">{r.students}</span> },
    {
      id: 'amount',
      header: 'Annual fee',
      align: 'right',
      accessor: (r) => r.amount,
      cell: (r) =>
        editingRoute?.routeId === r.route.id ? (
          <div className="flex flex-col items-end gap-0.5">
            <Input
              aria-label={`${r.route.name} annual fee`}
              inputMode="numeric"
              autoFocus
              value={editingRoute.amount}
              onChange={(e) => setEditingRoute({ ...editingRoute, amount: digits(e.target.value) })}
              onKeyDown={editKeys(() => saveRoute(r), () => setEditingRoute(null))}
              aria-invalid={(editingRoute.tried && !Number(editingRoute.amount || 0)) || undefined}
              className="h-9 w-28 text-right tabular-nums"
            />
            {editingRoute.tried && !Number(editingRoute.amount || 0) && <p className="text-right text-xs font-medium text-bad">Enter an amount above zero.</p>}
          </div>
        ) : (
          <MoneyText amount={r.amount} />
        ),
    },
    { id: 'perTerm', header: 'Per term', align: 'right', cell: (r) => <MoneyText amount={Math.round(r.amount / 3)} tone="muted" className="font-medium" /> },
    {
      id: 'actions',
      header: '',
      align: 'right',
      width: '150px',
      cell: (r) =>
        editingRoute?.routeId === r.route.id ? (
          <span className="inline-flex gap-1">
            <Button size="sm" variant="ghost" onClick={() => setEditingRoute(null)}>
              Cancel
            </Button>
            <Button size="sm" onClick={() => saveRoute(r)}>
              Save
            </Button>
          </span>
        ) : (
          <Button
            size="sm"
            variant="ghost"
            aria-label={`Edit ${r.route.name} fee`}
            disabled={editingRoute !== null}
            onClick={() => setEditingRoute({ routeId: r.route.id, amount: String(r.amount) })}
          >
            <Pencil />
            Edit
          </Button>
        ),
    },
  ]

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-3">
        <Select
          value={className}
          onValueChange={(v) => {
            setClassName(v)
            setEditing(null)
          }}
        >
          <SelectTrigger aria-label="Class" className="w-44 bg-paper font-semibold">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {classes.map((c) => (
              <SelectItem key={c} value={c}>
                Class {c}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <p className="flex items-center gap-1.5 text-sm text-ink3">
          <Info className="size-4 shrink-0" aria-hidden />
          Changes apply to new fee accounts. Current students' accounts don't change.
        </p>
        <Button variant="outline" className="ml-auto" onClick={() => setCopyOpen(true)}>
          <Copy />
          Copy from previous year
        </Button>
      </div>

      <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <div className="flex min-w-0 flex-col gap-6">
          <section aria-labelledby="heads-title" className="flex flex-col gap-2">
            <div className="flex items-baseline justify-between">
              <h2 id="heads-title" className="text-base font-bold text-ink">
                Fee heads · Class {className}
              </h2>
              <span className="text-sm text-ink3">{formatINR(total)} a year with transport</span>
            </div>
            <DataTable
              label={`Fee heads for Class ${className}`}
              data={rows}
              columns={headColumns}
              getRowId={(h) => `${className}-${h.index}`}
              pagination={false}
              controls={false}
              footerRow={{ name: 'Total', amount: <MoneyText amount={total} className="font-extrabold" /> }}
            />
          </section>

          <section aria-labelledby="routes-title" className="flex flex-col gap-2">
            <div className="flex items-baseline justify-between">
              <h2 id="routes-title" className="text-base font-bold text-ink">
                Transport fee by route
              </h2>
              <span className="text-sm text-ink3">Charged to bus users only</span>
            </div>
            <DataTable label="Transport fee by route" data={getRouteFees()} columns={routeColumns} getRowId={(r) => r.route.id} pagination={false} controls={false} />
          </section>
        </div>

        <div className="flex min-w-0 flex-col gap-4">
          <SectionCard title="Instalment plan" aside="3 terms">
            <table className="w-full text-sm">
              <caption className="sr-only">Instalment plan for Class {className}</caption>
              <thead>
                <tr className="text-xs text-ink3">
                  <th scope="col" className="px-5 py-2 text-left font-semibold">
                    Term
                  </th>
                  <th scope="col" className="py-2 text-left font-semibold">
                    Due date
                  </th>
                  <th scope="col" className="py-2 text-right font-semibold">
                    With bus
                  </th>
                  <th scope="col" className="px-5 py-2 text-right font-semibold">
                    Without
                  </th>
                </tr>
              </thead>
              <tbody>
                {plan.map((inst, i) => (
                  <tr key={inst.name} className="border-t border-line">
                    <th scope="row" className="px-5 py-2.5 text-left font-semibold text-ink">
                      {inst.name}
                    </th>
                    <td className="py-2.5 text-ink2">
                      {formatDate(parseISODate(inst.dueDate))}
                      {inst.dueDate >= TODAY_ISO && (
                        <StatusPill variant="neutral" size="sm" className="ml-2">
                          Upcoming
                        </StatusPill>
                      )}
                    </td>
                    <td className="py-2.5 text-right">
                      <MoneyText amount={withBus[i]} />
                    </td>
                    <td className="px-5 py-2.5 text-right">
                      <MoneyText amount={withoutBus[i]} tone="muted" />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </SectionCard>

          <SectionCard title="One-time heads" aside="New admissions">
            <ul className="divide-y divide-line">
              {oneTimeFees.map((f) => (
                <li key={f.name} className="flex items-start justify-between gap-3 px-5 py-3">
                  <div className="min-w-0">
                    <p className="flex items-center gap-2 text-sm font-semibold text-ink">
                      {f.name}
                      {f.refundable && (
                        <StatusPill variant="good" size="sm">
                          Refundable
                        </StatusPill>
                      )}
                    </p>
                    <p className="text-xs text-ink3">{f.note}</p>
                  </div>
                  <MoneyText amount={f.amount} />
                </li>
              ))}
            </ul>
          </SectionCard>
        </div>
      </div>

      <ConfirmDialog
        open={copyOpen}
        onOpenChange={setCopyOpen}
        title={`Copy the ${PREVIOUS_YEAR} structure for Class ${className}?`}
        description={`This replaces the heads above with last year's amounts: ${previous.map((h) => `${h.name} ${formatINR(h.amount)}`).join(', ')}. You can edit them after.`}
        confirmLabel="Copy structure"
        onConfirm={() => {
          setFeeHeads(
            className,
            previous.map((p) => ({ ...(heads.find((h) => h.name === p.name) ?? { frequency: 'termly' as const }), name: p.name, amount: p.amount })),
          )
          setEditing(null)
          toast.success(`Structure copied from ${PREVIOUS_YEAR}`, { description: `Class ${className} · ${formatINR(previous.reduce((s, h) => s + h.amount, 0))} a year` })
        }}
      />
    </div>
  )
}
