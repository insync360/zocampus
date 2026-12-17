import { useState, type KeyboardEvent } from 'react'
import { Copy, Info, Pencil, Plus, Trash2, Upload, UserPlus } from 'lucide-react'
import { formatDate, formatINR, parseISODate } from '@/lib/format'
import {
  getFeeInstalmentPlan,
  getFeeSetup,
  getFeeSetupClasses,
  getOneTimeFees,
  getPreviousFeeYear,
  getPreviousYearHeads,
  getRouteFees,
  TODAY_ISO,
  type FeeFrequency,
  type FeeHeadSetting,
} from '@/mock'
import { useLiveData } from '@/store'
import { useCan, useServerFieldRule } from '@/lib/permissions'
import { useDataSource } from '@/data/source'
import { LoadGate } from '@/data/LoadGate'
import { useFeeSetupLoader } from '@/data/fees/loaders'
import { useFeeActions } from '@/data/fees/actions'
import { useFeesCache } from '@/store/feesCache'
import { actionErrorMessage } from '@/data/people/actions'
import { ServerImportDialog } from '../imports/ServerImportDialog'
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

const round100 = (n: number) => Math.round(n / 100) * 100
const digits = (v: string) => v.replace(/\D/g, '').slice(0, 7)

/** Term amounts from a set of heads: termly and monthly heads split over the terms, annual heads billed with Term 1. */
function termAmounts(heads: FeeHeadSetting[], terms = 3): number[] {
  const n = Math.max(1, terms)
  const spread = heads.filter((h) => h.frequency === 'termly' || h.frequency === 'monthly').reduce((s, h) => s + h.amount, 0)
  const withTerm1 = heads.filter((h) => h.frequency === 'annual' || h.frequency === 'one_time').reduce((s, h) => s + h.amount, 0)
  const part = round100(spread / n)
  return Array.from({ length: n }, (_, i) => (i < n - 1 ? part : spread - part * (n - 1)) + (i === 0 ? withTerm1 : 0))
}

type PlanRow = { name: string; dueDate: string }

/** What is wrong with a plan being edited (null when it can be saved). */
function planProblem(plan: PlanRow[]): string | null {
  if (!plan.length) return 'Add at least one term.'
  if (plan.some((t) => !t.name.trim())) return 'Give every term a name.'
  if (plan.some((t) => !/^\d{4}-\d{2}-\d{2}$/.test(t.dueDate))) return 'Give every term a due date.'
  if (plan.some((t, i) => i > 0 && t.dueDate <= plan[i - 1]!.dueDate)) return 'Terms must fall due one after another.'
  return null
}

type HeadRow = FeeHeadSetting & { index: number }
type RouteRow = ReturnType<typeof getRouteFees>[number]

/**
 * Structure: heads per class (inline edit), instalment plan, transport fee per route, one-time heads. In a signed-in
 * session it reads and saves through the API (Prompt 16): an edit is a new version of the class's structure, which
 * applies to fee accounts made from now on.
 */
export function StructureTab() {
  const loader = useFeeSetupLoader()
  return (
    <LoadGate loader={loader}>
      <StructureTabView />
    </LoadGate>
  )
}

function StructureTabView() {
  useLiveData()
  const { updateFeeHead, setFeeHeads, updateRouteFee, setInstalmentPlan, generateFeeAccounts } = useFeeActions()
  const onApi = useDataSource() === 'api'
  const canEdit = useCan('finance.edit')
  const seesDues = useServerFieldRule('fee_dues')
  // Opening balances go on this year's fee accounts, so the import is offered once accounts have been generated.
  const accountsMade = useFeesCache((st) => st.setup?.accounts.generated ?? 0)
  const canImport = useDataSource() === 'api' && canEdit && seesDues === true && accountsMade > 0
  const classes = getFeeSetupClasses()
  const [picked, setClassName] = useState<string | null>(null)
  const className = picked && classes.includes(picked) ? picked : classes.includes('10') ? '10' : (classes[0] ?? '10')
  const [saving, setSaving] = useState(false)
  const [importOpen, setImportOpen] = useState(false)
  // `tried` shows the inline errors once Save has been pressed.
  const [editing, setEditing] = useState<{ index: number; name: string; amount: string; frequency: FeeFrequency; tried?: boolean; adding?: boolean } | null>(null)
  const [editingRoute, setEditingRoute] = useState<{ routeId: string; amount: string; tried?: boolean } | null>(null)
  const [copyOpen, setCopyOpen] = useState(false)
  const [planDraft, setPlanDraft] = useState<{ rows: PlanRow[]; tried?: boolean } | null>(null)
  const [generating, setGenerating] = useState(false)

  const setup = getFeeSetup(className)
  const heads = setup?.heads ?? []
  const rows: HeadRow[] = heads.map((h, index) => ({ ...h, index }))
  // "Add head": a new row at the end, edited in place like the others.
  // An explicit flag, not the index: a refetch that adds a head must never turn the new row into an edit of it.
  const adding = editing?.adding === true
  const isEditingRow = (h: HeadRow) => editing !== null && (editing.adding ? h.index === heads.length : !adding && editing.index === h.index)
  if (adding) rows.push({ name: '', amount: 0, frequency: 'termly', index: heads.length })
  const total = heads.reduce((s, h) => s + h.amount, 0)
  const plan = getFeeInstalmentPlan(className)
  const withBus = termAmounts(heads, plan.length)
  const withoutBus = termAmounts(heads.filter((h) => !h.busOnly), plan.length)
  const previous = getPreviousYearHeads(className)
  const previousYear = getPreviousFeeYear()

  async function saveHead() {
    if (!editing || saving) return
    const amount = Number(editing.amount || 0)
    if (!editing.name.trim() || !amount) {
      setEditing({ ...editing, tried: true })
      return
    }
    setSaving(true)
    try {
      if (editing.adding) {
        await setFeeHeads(className, [...heads, { name: editing.name.trim(), amount, frequency: editing.frequency }])
        toast.success('Fee head added', { description: `Class ${className} · ${editing.name.trim()} · ${formatINR(amount)} a year` })
      } else {
        await updateFeeHead(className, editing.index, { name: editing.name.trim(), amount, frequency: editing.frequency })
        toast.success('Fee head saved', { description: `Class ${className} · ${editing.name.trim()} · ${formatINR(amount)} a year` })
      }
      setEditing(null)
    } catch (error) {
      toast.error('Fee head not saved', { description: actionErrorMessage(error) })
    } finally {
      setSaving(false)
    }
  }

  async function savePlan() {
    if (!planDraft || saving) return
    if (planProblem(planDraft.rows)) {
      setPlanDraft({ ...planDraft, tried: true })
      return
    }
    setSaving(true)
    try {
      const outcome = await setInstalmentPlan(className, planDraft.rows)
      toast.success('Instalment plan saved', {
        description: outcome === 'draft' ? `Class ${className} · add the first fee head to save the structure` : `Class ${className} · ${planDraft.rows.length} terms`,
      })
      setPlanDraft(null)
    } catch (error) {
      toast.error('Instalment plan not saved', { description: actionErrorMessage(error) })
    } finally {
      setSaving(false)
    }
  }

  async function generate() {
    if (generating) return
    setGenerating(true)
    try {
      const result = await generateFeeAccounts()
      if (result) {
        const parts = [`${result.created} new`, `${result.existing} already had one`]
        if (result.siblingDiscounts) parts.push(`${result.siblingDiscounts} with the sibling discount`)
        toast.success('Fee accounts generated', { description: parts.join(' · ') })
        // Hostel (Task 7): boarders whose hostel fee generation could not charge (no category of the same name this year).
        if (result.hostelUncharged > 0) {
          toast.info(`${result.hostelUncharged} ${result.hostelUncharged === 1 ? 'boarder' : 'boarders'} could not be charged the hostel fee`, {
            description: 'Their room has no hostel fee category this year, or Hostel was off. Open each boarder in Hostel and choose Charge hostel fee.',
          })
        }
        if (result.missingStructure.length) {
          toast.info('Some classes have no fee structure yet', {
            description: `No accounts for Class ${result.missingStructure.join(', ')}. Set up their heads, then generate again.`,
          })
        }
      }
    } catch (error) {
      toast.error('Fee accounts not generated', { description: actionErrorMessage(error) })
    } finally {
      setGenerating(false)
    }
  }

  async function saveRoute(row: RouteRow) {
    if (saving) return
    const amount = Number(editingRoute?.amount || 0)
    if (!amount) {
      setEditingRoute((r) => r && { ...r, tried: true })
      return
    }
    setSaving(true)
    try {
      await updateRouteFee(row.route.id, amount)
      toast.success('Route fee saved', { description: `${row.route.name} · ${formatINR(amount)} a year` })
      setEditingRoute(null)
    } catch (error) {
      toast.error('Route fee not saved', { description: actionErrorMessage(error) })
    } finally {
      setSaving(false)
    }
  }

  async function copyPrevious() {
    if (!previousYear) return
    try {
      await setFeeHeads(
        className,
        previous.map((p) => ({ ...(heads.find((h) => h.name === p.name) ?? { frequency: 'termly' as const }), name: p.name, amount: p.amount })),
        { copiedFrom: previousYear },
      )
      setEditing(null)
      toast.success(`Structure copied from ${previousYear}`, { description: `Class ${className} · ${formatINR(previous.reduce((s, h) => s + h.amount, 0))} a year` })
    } catch (error) {
      toast.error('Structure not copied', { description: actionErrorMessage(error) })
    }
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
        editing && isEditingRow(h) ? (
          <div className="flex flex-col gap-0.5">
            <Input
              aria-label="Head name"
              value={editing.name}
              autoFocus
              onChange={(e) => setEditing({ ...editing, name: e.target.value.slice(0, 40) })}
              onKeyDown={editKeys(() => void saveHead(), () => setEditing(null))}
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
        editing && isEditingRow(h) ? (
          <div className="flex flex-col items-end gap-0.5">
            <Input
              aria-label="Annual amount"
              inputMode="numeric"
              value={editing.amount}
              onChange={(e) => setEditing({ ...editing, amount: digits(e.target.value) })}
              onKeyDown={editKeys(() => void saveHead(), () => setEditing(null))}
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
        editing && isEditingRow(h) ? (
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
        editing && isEditingRow(h) ? (
          <span className="inline-flex gap-1">
            <Button size="sm" variant="ghost" onClick={() => setEditing(null)}>
              Cancel
            </Button>
            <Button size="sm" onClick={() => void saveHead()} disabled={saving}>
              Save
            </Button>
          </span>
        ) : canEdit ? (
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
        ) : null,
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
              onKeyDown={editKeys(() => void saveRoute(r), () => setEditingRoute(null))}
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
            <Button size="sm" onClick={() => void saveRoute(r)} disabled={saving}>
              Save
            </Button>
          </span>
        ) : canEdit ? (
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
        ) : null,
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
            setPlanDraft(null)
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
        {(canImport || canEdit) && (
          <div className="ml-auto flex flex-wrap gap-2">
            {canEdit && onApi && (
              <Button variant="outline" disabled={generating} onClick={() => void generate()}>
                <UserPlus />
                Generate fee accounts
              </Button>
            )}
            {canImport && (
              <Button variant="outline" onClick={() => setImportOpen(true)}>
                <Upload />
                Import opening balances
              </Button>
            )}
            {canEdit && (
              <Button variant="outline" disabled={!previousYear || previous.length === 0} onClick={() => setCopyOpen(true)}>
                <Copy />
                Copy from previous year
              </Button>
            )}
          </div>
        )}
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
            {canEdit && !adding && (
              <Button
                variant="ghost"
                size="sm"
                className="self-start"
                disabled={editing !== null}
                onClick={() => setEditing({ index: heads.length, name: '', amount: '', frequency: 'termly', adding: true })}
              >
                <Plus />
                Add head
              </Button>
            )}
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
          <SectionCard
            title="Instalment plan"
            aside={`${plan.length} ${plan.length === 1 ? 'term' : 'terms'}`}
            action={
              canEdit && onApi && !planDraft ? (
                <Button size="sm" variant="ghost" aria-label="Edit instalment plan" onClick={() => setPlanDraft({ rows: plan.length ? plan.map((t) => ({ ...t })) : [{ name: 'Term 1', dueDate: '' }] })}>
                  <Pencil />
                  Edit
                </Button>
              ) : undefined
            }
          >
            {planDraft && (
              <div className="flex flex-col gap-2 px-5 py-3">
                {planDraft.rows.map((t, i) => (
                  <div key={i} className="flex items-center gap-2">
                    <Input
                      aria-label={`Term ${i + 1} name`}
                      value={t.name}
                      onChange={(e) => setPlanDraft({ ...planDraft, rows: planDraft.rows.map((x, j) => (j === i ? { ...x, name: e.target.value.slice(0, 40) } : x)) })}
                      className="h-9 w-32"
                    />
                    <Input
                      type="date"
                      aria-label={`Term ${i + 1} due date`}
                      value={t.dueDate}
                      onChange={(e) => setPlanDraft({ ...planDraft, rows: planDraft.rows.map((x, j) => (j === i ? { ...x, dueDate: e.target.value } : x)) })}
                      className="h-9 w-40"
                    />
                    <Button
                      size="sm"
                      variant="ghost"
                      aria-label={`Remove term ${i + 1}`}
                      disabled={planDraft.rows.length === 1}
                      onClick={() => setPlanDraft({ ...planDraft, rows: planDraft.rows.filter((_, j) => j !== i) })}
                    >
                      <Trash2 />
                    </Button>
                  </div>
                ))}
                {planDraft.tried && planProblem(planDraft.rows) && <p className="text-xs font-medium text-bad">{planProblem(planDraft.rows)}</p>}
                <div className="flex flex-wrap items-center gap-1">
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={planDraft.rows.length >= 12}
                    onClick={() => setPlanDraft({ ...planDraft, rows: [...planDraft.rows, { name: `Term ${planDraft.rows.length + 1}`, dueDate: '' }] })}
                  >
                    <Plus />
                    Add term
                  </Button>
                  <span className="ml-auto inline-flex gap-1">
                    <Button size="sm" variant="ghost" onClick={() => setPlanDraft(null)}>
                      Cancel
                    </Button>
                    <Button size="sm" disabled={saving} onClick={() => void savePlan()}>
                      Save
                    </Button>
                  </span>
                </div>
              </div>
            )}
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
              {getOneTimeFees().map((f) => (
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
        title={`Copy the ${previousYear ?? 'previous year’s'} structure for Class ${className}?`}
        description={`This replaces the heads above with last year's amounts: ${previous.map((h) => `${h.name} ${formatINR(h.amount)}`).join(', ')}. You can edit them after.`}
        confirmLabel="Copy structure"
        onConfirm={() => void copyPrevious()}
      />
      {canImport && <ServerImportDialog kind="opening_balances" open={importOpen} onOpenChange={setImportOpen} />}
    </div>
  )
}
