import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Pencil, Plus, Trash2 } from 'lucide-react'
import { cn } from '@/lib/utils'
import { formatDate, formatDayMonth, formatINR, formatMonthYear, parseISODate } from '@/lib/format'
import {
  getAllStaff,
  getSalaryAssignment,
  getSalaryAssignmentCount,
  getSalaryTemplates,
  getStaff,
  getStaffSalary,
  hrToday,
  payrollNextEffective,
  payrollOpenMonth,
  TODAY_ISO,
  type SalaryComponent,
  type SalaryComponentKind,
  type SalaryTemplate,
  type SalaryTemplateId,
  type Staff,
} from '@/mock'
import { useLiveData, useSession } from '@/store'
import { useDataSource } from '@/data/source'
import { useCan } from '@/lib/permissions'
import { actionErrorMessage } from '@/data/people/actions'
import { usePayrollActions } from '@/data/payroll/actions'
import { salarySetupRefused } from '@/data/payroll/read'
import { DataTable, Dialog, EmptyState, FilterBar, SidePanel, StatusPill, toast, type Column, type FilterValues } from '@/components/app'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { componentValue, KIND_LABEL } from './meta'

const when = (iso: string) => formatDate(parseISODate(iso), { year: true })

/** Salary structures: template cards with their components, the component editor (effective-dated) and assignments to staff. */
export function StructuresTab() {
  useLiveData()
  const navigate = useNavigate()
  // Prompt 29: the school's templates and everyone's structure from the API in a real session.
  const apiSession = useDataSource() === 'api'
  const mayManage = useCan('payroll.manage')
  const canManage = !apiSession || mayManage
  const templates = getSalaryTemplates()
  const assignmentCount = getSalaryAssignmentCount()
  const [editing, setEditing] = useState<{ id?: SalaryTemplateId; open: boolean }>({ open: false })
  const [assigning, setAssigning] = useState<{ staff: Staff; templateId: SalaryTemplateId } | null>(null)
  const [filters, setFilters] = useState<FilterValues>({})

  const countOn = (id: SalaryTemplateId) => getAllStaff().filter((s) => getSalaryAssignment(s.id).current?.templateId === id).length
  const q = String(filters.q ?? '').toLowerCase()
  const rows = getAllStaff().filter(
    (s) => (!q || s.name.toLowerCase().includes(q) || s.designation.toLowerCase().includes(q)) && (!filters.template || getSalaryAssignment(s.id).current?.templateId === filters.template),
  )
  const nameOf = (id?: SalaryTemplateId) => templates.find((t) => t.id === id)?.name ?? id

  const columns: Column<Staff>[] = [
    {
      id: 'name',
      header: 'Staff',
      accessor: (s) => s.name,
      sortable: true,
      hideable: false,
      cell: (s) => (
        <button type="button" onClick={() => navigate(`/admin/staff/${s.id}`)} className="cursor-pointer rounded-sm text-left hover:underline">
          <span className="block font-semibold text-ink">{s.name}</span>
          <span className="block text-xs text-ink3">{s.designation}</span>
        </button>
      ),
    },
    {
      id: 'basic',
      header: 'Basic',
      align: 'right',
      accessor: (s) => getStaffSalary(s.id).basic,
      sortable: true,
      // Someone with no structure yet has no basic pay on record: a dash, never ₹0.
      cell: (s) => (getSalaryAssignment(s.id).current || !apiSession ? <span className="tabular-nums">{formatINR(getStaffSalary(s.id).basic)}</span> : <span className="text-ink3">—</span>),
    },
    {
      id: 'template',
      header: 'Structure',
      accessor: (s) => nameOf(getSalaryAssignment(s.id).current?.templateId),
      sortable: true,
      cell: (s) => {
        const { current, upcoming } = getSalaryAssignment(s.id)
        return (
          <span className="flex flex-wrap items-center gap-2">
            <Select disabled={!canManage} value={upcoming?.templateId ?? current?.templateId} onValueChange={(v) => setAssigning({ staff: s, templateId: v as SalaryTemplateId })}>
              <SelectTrigger size="sm" aria-label={`Salary structure for ${s.name}`} className="w-32 bg-paper">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {templates.map((t) => (
                  <SelectItem key={t.id} value={t.id}>
                    {t.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {upcoming && (
              <StatusPill variant="neutral" size="sm">
                {nameOf(upcoming.templateId)} from {formatDate(parseISODate(upcoming.effectiveFrom))}
              </StatusPill>
            )}
          </span>
        )
      },
    },
    {
      id: 'since',
      header: 'Effective from',
      accessor: (s) => getSalaryAssignment(s.id).current?.effectiveFrom,
      cell: (s) => <span className="text-ink2">{when(getSalaryAssignment(s.id).current?.effectiveFrom ?? TODAY_ISO)}</span>,
    },
  ]

  // Refused (the salaries rule is off for the role): nothing of anyone's pay is drawn.
  if (apiSession && salarySetupRefused()) {
    return <EmptyState module="hr" title="Not shown for your role" description="Salary structures are limited to roles that may see salaries. Ask the office administrator if you need them." />
  }

  return (
    <div className="flex flex-col gap-6">
      <div className="grid grid-cols-[repeat(auto-fill,minmax(250px,1fr))] gap-4">
        {templates.map((t) => (
          <TemplateCard key={t.id} template={t} staffCount={countOn(t.id)} onEdit={canManage ? () => setEditing({ id: t.id, open: true }) : undefined} />
        ))}
      </div>

      <section aria-labelledby="assign-title" className="flex flex-col gap-2">
        <div className="flex items-baseline justify-between">
          <h2 id="assign-title" className="text-base font-bold text-ink">
            Assign to staff
          </h2>
          <span className="text-sm text-ink3">{assignmentCount} assignments on record</span>
        </div>
        <DataTable
          label="Salary structure by staff member"
          data={rows}
          columns={columns}
          getRowId={(s) => s.id}
          defaultDensity="dense"
          pageSize={10}
          toolbar={
            <FilterBar
              filters={[
                { type: 'search', id: 'q', placeholder: 'Name or designation' },
                { type: 'select', id: 'template', label: 'Structure', options: templates.map((t) => ({ value: t.id, label: t.name })) },
              ]}
              values={filters}
              onChange={setFilters}
            />
          }
          emptyState={
            <EmptyState
              compact
              module="hr"
              title={q.trim() ? `No staff match "${String(filters.q).trim()}"` : 'No staff match these filters'}
              description="Clear the filters to see every staff member's structure."
              action={{ label: 'Clear filters', onClick: () => setFilters({}) }}
            />
          }
        />
      </section>

      <ComponentEditor templateId={editing.id} open={editing.open} onOpenChange={(o) => setEditing((e) => ({ ...e, open: o }))} />
      <AssignDialog target={assigning} onClose={() => setAssigning(null)} />
    </div>
  )
}

function TemplateCard({ template: t, staffCount, onEdit }: { template: SalaryTemplate; staffCount: number; onEdit?: () => void }) {
  const apiSession = useDataSource() === 'api'
  const earnings = t.components.filter((c) => !c.deduction)
  const deductions = t.components.filter((c) => c.deduction)
  // A real session lists what the server has scheduled (later than this month by its own day).
  const scheduled = t.changes.filter((c) => c.effectiveFrom > (apiSession ? hrToday() : TODAY_ISO))
  return (
    <section className="flex flex-col rounded-card border border-line bg-paper" aria-labelledby={`tpl-${t.id}`}>
      <header className="flex items-start justify-between gap-2 border-b border-line px-4 py-3">
        <div>
          <h3 id={`tpl-${t.id}`} className="text-base font-bold text-ink">
            {t.name}
          </h3>
          <p className="text-xs text-ink3">{t.description}</p>
        </div>
        <span className="rounded-full bg-hr-tint px-2 py-0.5 text-xs font-bold whitespace-nowrap text-hr">{staffCount} staff</span>
      </header>
      <div className="flex flex-1 flex-col gap-3 px-4 py-3 text-sm">
        <p className="text-xs text-ink3">
          Basic {formatINR(t.basicRange[0])} – {formatINR(t.basicRange[1])}
        </p>
        <ComponentList title="Earnings" items={earnings} />
        <ComponentList title="Deductions" items={deductions} />
        {scheduled.map((c) => (
          <p key={c.id} className="rounded-control bg-paper2 px-2.5 py-1.5 text-xs text-ink2">
            From {formatDate(parseISODate(c.effectiveFrom))}: {c.summary}
          </p>
        ))}
      </div>
      {onEdit && (
        <footer className="border-t border-line px-4 py-2.5">
          <Button variant="ghost" size="sm" onClick={onEdit}>
            <Pencil />
            Edit components
          </Button>
        </footer>
      )}
    </section>
  )
}

/** Prompt 30: in a real session these deductions are worked out by the dated rules under HR → Statutory. */
const BY_RULE = new Set(['pf', 'esi', 'pt'])

function ComponentList({ title, items }: { title: string; items: SalaryComponent[] }) {
  const apiSession = useDataSource() === 'api'
  return (
    <div>
      <p className="text-[11px] font-bold tracking-wide text-ink3 uppercase">{title}</p>
      <ul className="mt-1 flex flex-col gap-1">
        {items.map((c) => (
          <li key={c.id} className="flex items-baseline justify-between gap-2">
            <span className="text-ink">
              {c.name}
              {c.kind !== 'fixed' && <span className="ml-1.5 text-[11px] text-ink3">{c.kind === 'variable' ? 'per day' : 'claim'}</span>}
            </span>
            <span className="text-right text-xs text-ink2">{apiSession && c.deduction && BY_RULE.has(c.id) ? 'By the statutory rules' : componentValue(c)}</span>
          </li>
        ))}
      </ul>
    </div>
  )
}

const UNIT_FOR_KIND: Record<SalaryComponentKind, SalaryComponent['unit']> = { fixed: 'month', variable: 'day', claim: 'cap' }
const LOCKED = new Set(['basic', 'pf', 'pt'])

/** Edit a template's components. Changes take effect from a date in the next payroll month or later, so the open run doesn't change. */
function ComponentEditor({ templateId, open, onOpenChange }: { templateId?: SalaryTemplateId; open: boolean; onOpenChange: (open: boolean) => void }) {
  const apiSession = useDataSource() === 'api'
  const templates = getSalaryTemplates()
  const { scheduleSalaryChange: schedule } = usePayrollActions()
  const user = useSession((s) => s.currentUser)
  const template = templates.find((t) => t.id === templateId)
  const NEXT_EFFECTIVE = payrollNextEffective()
  const OPEN_MONTH = payrollOpenMonth()
  const [draft, setDraft] = useState<SalaryComponent[]>([])
  const [effectiveFrom, setEffectiveFrom] = useState(NEXT_EFFECTIVE)
  const [tried, setTried] = useState(false)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    if (!open || !template) return
    setTried(false)
    // Start from the latest scheduled version, or the current components.
    const latest = [...template.changes].sort((a, b) => b.effectiveFrom.localeCompare(a.effectiveFrom))[0]
    setDraft(structuredClone(latest?.components ?? template.components))
    setEffectiveFrom(NEXT_EFFECTIVE)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, templateId])

  const update = (i: number, patch: Partial<SalaryComponent>) => setDraft((d) => d.map((c, j) => (j === i ? { ...c, ...patch } : c)))

  async function save() {
    if (!template || saving) return
    const before = new Map(template.components.map((c) => [c.id, c]))
    const after = new Set(draft.map((c) => c.id))
    const parts = [
      ...draft.flatMap((c) => {
        const old = before.get(c.id)
        if (!old) return [`added ${c.name} (${componentValue(c)})`]
        if (old.value !== c.value || old.kind !== c.kind || old.name !== c.name) return [`${c.name} ${componentValue(old)} → ${componentValue(c)}`]
        return []
      }),
      ...template.components.filter((c) => !after.has(c.id)).map((c) => `removed ${c.name}`),
    ]
    if (!parts.length) {
      toast.info('No changes to save')
      return
    }
    if (draft.some((c) => !c.name.trim() || !(c.value >= 0))) {
      setTried(true)
      return
    }
    const summary = parts.join('; ')
    setSaving(true)
    try {
      await schedule(template.id, { effectiveFrom, summary: (summary.charAt(0).toUpperCase() + summary.slice(1)).slice(0, 300), components: draft, by: user?.id ?? '' })
    } catch (error) {
      // The server's reason (a locked month, a component it can't take): the panel stays open.
      toast.error('Change not scheduled', { description: actionErrorMessage(error) })
      return
    } finally {
      setSaving(false)
    }
    // A real session's change takes effect from a payroll month.
    toast.success(`Change scheduled from ${apiSession ? formatMonthYear(effectiveFrom.slice(0, 7)) : when(effectiveFrom)}`, { description: `${template.name}: ${summary}` })
    onOpenChange(false)
  }

  return (
    <SidePanel
      open={open && Boolean(template)}
      onOpenChange={onOpenChange}
      size="wide"
      title={template ? `${template.name} components` : 'Components'}
      description="Fixed amounts are paid every month, variable ones per day worked, and claim-based ones against receipts up to a limit."
      footer={
        <>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button disabled={saving} onClick={() => void save()}>
            Schedule change
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        {apiSession && (
          <p className="text-sm text-ink2">
            Provident fund and professional tax are worked out by the dated rules under Statutory, and ESI covers whoever those rules cover. Keeping a row here means this structure carries that
            deduction; its amount is not read.
          </p>
        )}
        <div className="grid grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)_7rem_auto] items-center gap-2 text-xs font-semibold text-ink3">
          <span>Component</span>
          <span>Type</span>
          <span>Amount</span>
          <span className="sr-only">Remove</span>
        </div>
        {draft.map((c, i) => (
          <div key={c.id} className={cn('grid grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)_7rem_auto] items-center gap-2', c.deduction && 'opacity-90')}>
            <div className="flex flex-col gap-0.5">
              <Input
                aria-label="Component name"
                value={c.name}
                disabled={LOCKED.has(c.id)}
                onChange={(e) => update(i, { name: e.target.value.slice(0, 40) })}
                aria-invalid={(tried && !c.name.trim()) || undefined}
              />
              {tried && !c.name.trim() && <p className="text-xs font-medium text-bad">Name this component.</p>}
            </div>
            {LOCKED.has(c.id) || c.unit === 'percent' ? (
              <span className="text-sm text-ink2">{c.deduction ? 'Deduction' : 'Fixed'}</span>
            ) : (
              <Select value={c.kind} onValueChange={(v) => update(i, { kind: v as SalaryComponentKind, unit: UNIT_FOR_KIND[v as SalaryComponentKind] })}>
                <SelectTrigger aria-label={`${c.name} type`} className="w-full bg-paper">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {(Object.keys(KIND_LABEL) as SalaryComponentKind[]).map((k) => (
                    <SelectItem key={k} value={k}>
                      {KIND_LABEL[k]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
            {c.unit === 'staff' ? (
              <span className="text-xs text-ink3">Staff record</span>
            ) : (
              <div className="relative">
                <Input
                  aria-label={`${c.name} amount`}
                  inputMode="numeric"
                  value={String(c.value)}
                  onChange={(e) => update(i, { value: Number(e.target.value.replace(/\D/g, '').slice(0, 6) || 0) })}
                  className="pr-7 text-right tabular-nums"
                />
                <span className="pointer-events-none absolute top-1/2 right-2 -translate-y-1/2 text-xs text-ink3">{c.unit === 'percent' ? '%' : '₹'}</span>
              </div>
            )}
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={`Remove ${c.name}`}
              disabled={LOCKED.has(c.id)}
              onClick={() => setDraft((d) => d.filter((_, j) => j !== i))}
            >
              <Trash2 />
            </Button>
          </div>
        ))}
        <Button
          variant="outline"
          className="self-start"
          onClick={() => setDraft((d) => [...d.filter((c) => !c.deduction), { id: `new-${d.length + 1}`, name: '', kind: 'fixed', value: 0, unit: 'month' }, ...d.filter((c) => c.deduction)])}
        >
          <Plus />
          Add component
        </Button>
        <div className="flex flex-col gap-1.5 border-t border-line pt-4">
          <Label htmlFor="effective-from" className="text-ink2">
            Effective from
          </Label>
          <Input id="effective-from" type="date" min={NEXT_EFFECTIVE} value={effectiveFrom} onChange={(e) => setEffectiveFrom(e.target.value < NEXT_EFFECTIVE ? NEXT_EFFECTIVE : e.target.value)} className="w-48" />
          <p className="text-xs text-ink3">
            {apiSession
              ? `It applies from the payroll month of this date. The earliest is ${formatDayMonth(parseISODate(NEXT_EFFECTIVE))}: a locked payroll month never changes.`
              : `The earliest is ${formatDayMonth(parseISODate(NEXT_EFFECTIVE))}, so the ${formatMonthYear(OPEN_MONTH)} run keeps today's structure.`}
          </p>
        </div>
      </div>
    </SidePanel>
  )
}

function AssignDialog({ target, onClose }: { target: { staff: Staff; templateId: SalaryTemplateId } | null; onClose: () => void }) {
  const templates = getSalaryTemplates()
  const { assignSalaryTemplate: assign } = usePayrollActions()
  const NEXT_EFFECTIVE = payrollNextEffective()
  const [effectiveFrom, setEffectiveFrom] = useState(NEXT_EFFECTIVE)
  const [saving, setSaving] = useState(false)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => setEffectiveFrom(NEXT_EFFECTIVE), [target])
  const name = templates.find((t) => t.id === target?.templateId)?.name

  return (
    <Dialog
      open={Boolean(target)}
      onOpenChange={(o) => !o && onClose()}
      size="sm"
      title={target ? `Move ${target.staff.name} to ${name}?` : 'Assign structure'}
      description="Pay follows the new structure from this date. Earlier payroll months don't change."
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button
            disabled={saving}
            onClick={async () => {
              if (!target || saving) return
              setSaving(true)
              try {
                await assign(target.staff.id, target.templateId, effectiveFrom)
              } catch (error) {
                // The server's reason (your own pay, a locked month): the dialog stays open.
                toast.error('Structure not assigned', { description: actionErrorMessage(error) })
                return
              } finally {
                setSaving(false)
              }
              toast.success('Structure assigned', { description: `${getStaff(target.staff.id)?.name ?? target.staff.name} · ${name} from ${when(effectiveFrom)}` })
              onClose()
            }}
          >
            Assign structure
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="assign-from" className="text-ink2">
          Effective from
        </Label>
        <Input id="assign-from" type="date" min={NEXT_EFFECTIVE} value={effectiveFrom} onChange={(e) => setEffectiveFrom(e.target.value < NEXT_EFFECTIVE ? NEXT_EFFECTIVE : e.target.value)} />
      </div>
    </Dialog>
  )
}
