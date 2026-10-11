import { useMemo, useState } from 'react'
import type { ApiPlanStudent, ApiRolloverPlan, PlanClassSummary, RolloverDecision } from '@shared/rollover'
import { newIdempotencyKey } from '@/lib/api'
import { formatNumber } from '@/lib/format'
import { actionErrorMessage } from '@/data/people/actions'
import { moneyOfPaise } from '@/data/lifecycle/read'
import { useRolloverActions, type Decision } from '@/data/rollover/actions'
import { ACTION_LABEL, canDecide, classOfLabel, outcomeText, sectionChoices, targetClassName } from '@/data/rollover/read'
import { DataTable, EmptyState, FilterBar, SectionCard, StatusPill, toast, type BulkAction, type Column, type FilterDef, type FilterValues } from '@/components/app'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'

const USUAL = '__usual'

/** The decision a row stands at: graduating is the usual path of the last class, so it reads as "promote". */
const decisionOf = (s: ApiPlanStudent): RolloverDecision => (s.action === 'detain' ? 'detain' : s.action === 'leave' ? 'leave' : 'promote')

function carryText(paise: number | undefined): string {
  if (paise === undefined) return '—'
  if (paise > 0) return `${moneyOfPaise(paise)} due`
  if (paise < 0) return `${moneyOfPaise(-paise)} credit`
  return 'Nothing'
}

/**
 * Step 3 of the rollover: where every student goes. The plan follows the classes (the next class, the same section
 * letter); the office decides the exceptions here (detained, leaving, another section), one row or many at a time.
 * Each change is saved at once and the plan is worked out again.
 */
export function PromotionsStep({ plan, canManage }: { plan: ApiRolloverPlan; canManage: boolean }) {
  const { saveDecisions } = useRolloverActions()
  const [filters, setFilters] = useState<FilterValues>({})
  const [saving, setSaving] = useState(false)

  async function save(decisions: Decision[], what: string) {
    if (saving || !decisions.length) return
    setSaving(true)
    try {
      const changed = await saveDecisions(decisions, { idempotencyKey: newIdempotencyKey() })
      toast.success(decisions.length === 1 ? 'Decision saved' : 'Decisions saved', {
        description: changed ? `${what} · the plan has been worked out again` : `${what} · nothing needed changing`,
      })
    } catch (error) {
      toast.error(decisions.length === 1 ? 'Decision not saved' : 'Decisions not saved', { description: actionErrorMessage(error) })
    } finally {
      setSaving(false)
    }
  }

  function bulk(rows: ApiPlanStudent[], action: RolloverDecision, word: string) {
    const open = rows.filter(canDecide)
    if (!open.length) {
      toast.info('Nothing to change', { description: 'The selected students already have a class in the new year.' })
      return
    }
    // No section: each goes by the usual path of that decision (the same section letter).
    void save(
      open.map((s) => ({ studentId: s.studentId, action })),
      `${formatNumber(open.length)} ${open.length === 1 ? 'student' : 'students'} ${word}`,
    )
  }

  const rows = useMemo(() => {
    const q = String(filters.q ?? '').trim().toLowerCase()
    return plan.students.filter((s) => {
      if (q && !s.name.toLowerCase().includes(q) && !s.admissionNo.toLowerCase().includes(q)) return false
      if (filters.class && classOfLabel(s.fromLabel) !== filters.class) return false
      if (filters.action && s.action !== filters.action) return false
      if (filters.exceptions && !s.exception) return false
      if (filters.problems && !s.problem) return false
      return true
    })
  }, [plan.students, filters])

  const filterDefs: FilterDef[] = [
    { type: 'search', id: 'q', label: 'Student', placeholder: 'Search name or admission no' },
    { type: 'select', id: 'class', label: 'Class', allLabel: 'All classes', options: plan.classes.map((c) => ({ value: c.className, label: `Class ${c.className}` })) },
    {
      type: 'select',
      id: 'action',
      label: 'Action',
      allLabel: 'All actions',
      options: (Object.keys(ACTION_LABEL) as (keyof typeof ACTION_LABEL)[]).map((a) => ({ value: a, label: ACTION_LABEL[a] })),
    },
    { type: 'toggle', id: 'exceptions', label: 'Exceptions only' },
    { type: 'toggle', id: 'problems', label: 'Problems only' },
  ]

  const classColumns: Column<PlanClassSummary>[] = [
    { id: 'class', header: 'Class', accessor: (c) => c.className, cell: (c) => <span className="font-semibold text-ink">Class {c.className}</span>, hideable: false },
    { id: 'next', header: 'Next class', accessor: (c) => c.toClassName ?? '', cell: (c) => (c.toClassName ? `Class ${c.toClassName}` : <span className="text-ink2">None: they graduate</span>) },
    { id: 'students', header: 'Students', accessor: (c) => c.students, align: 'right' },
    { id: 'promote', header: 'Promote', accessor: (c) => c.promote, align: 'right' },
    { id: 'detain', header: 'Detain', accessor: (c) => c.detain, align: 'right' },
    { id: 'graduate', header: 'Graduate', accessor: (c) => c.graduate, align: 'right' },
    { id: 'leave', header: 'Leave', accessor: (c) => c.leave, align: 'right' },
    { id: 'placed', header: 'Already placed', accessor: (c) => c.placed, align: 'right' },
  ]

  const columns: Column<ApiPlanStudent>[] = [
    {
      id: 'name',
      header: 'Student',
      accessor: (s) => s.name,
      sortable: true,
      hideable: false,
      cell: (s) => (
        <span className="flex flex-wrap items-center gap-2">
          <span className="font-semibold text-ink">{s.name}</span>
          {s.problem === 'no_section' && (
            <StatusPill variant="bad" size="sm">
              No section in {plan.toYear}
            </StatusPill>
          )}
          {s.exception && !s.problem && (
            <StatusPill variant="neutral" size="sm">
              Office decision
            </StatusPill>
          )}
        </span>
      ),
    },
    { id: 'admissionNo', header: 'Admission no', accessor: (s) => s.admissionNo, sortable: true, cell: (s) => <span className="text-ink2 tabular-nums">{s.admissionNo}</span> },
    { id: 'from', header: 'From', accessor: (s) => s.fromLabel, sortable: true, cell: (s) => <span className="tabular-nums">{s.fromLabel}</span> },
    {
      id: 'action',
      header: 'Action',
      accessor: (s) => ACTION_LABEL[s.action],
      sortable: true,
      width: '170px',
      cell: (s) => {
        if (!canManage || !canDecide(s)) return <span className="font-semibold text-ink">{ACTION_LABEL[s.action]}</span>
        const lastClass = targetClassName(plan, s, 'promote') === null
        return (
          <Select
            value={decisionOf(s)}
            disabled={saving}
            onValueChange={(v) => {
              const action = v as RolloverDecision
              if (action !== decisionOf(s)) void save([{ studentId: s.studentId, action }], `${s.name}: ${action === 'promote' ? (lastClass ? 'graduates' : 'promoted') : action === 'detain' ? 'detained' : 'leaving'}`)
            }}
          >
            <SelectTrigger size="sm" aria-label={`Action for ${s.name}`} className="w-full bg-paper">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="promote">{lastClass ? 'Graduate' : 'Promote'}</SelectItem>
              <SelectItem value="detain">Detain</SelectItem>
              <SelectItem value="leave">Leave</SelectItem>
            </SelectContent>
          </Select>
        )
      },
    },
    {
      id: 'to',
      header: 'To',
      accessor: (s) => s.toLabel ?? '',
      sortable: true,
      width: '230px',
      cell: (s) => {
        const moving = s.action === 'promote' || s.action === 'detain'
        const choices = moving ? sectionChoices(plan, s, s.action === 'detain' ? 'detain' : 'promote') : []
        if (!canManage || !moving || !choices.length) return <span className={s.problem ? 'font-semibold text-ink' : 'text-ink2'}>{outcomeText(s)}</span>
        return (
          <Select
            value={s.toSectionId ?? USUAL}
            disabled={saving}
            onValueChange={(v) => {
              if (v === (s.toSectionId ?? USUAL)) return
              const action = s.action === 'detain' ? 'detain' : 'promote'
              const label = choices.find((c) => c.id === v)?.label
              void save([{ studentId: s.studentId, action, toSectionId: v === USUAL ? null : v }], `${s.name}: ${label ? `to ${label}` : 'back to the usual section'}`)
            }}
          >
            <SelectTrigger size="sm" aria-label={`New section for ${s.name}`} className="w-full bg-paper">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {!s.toSectionId && <SelectItem value={USUAL}>Choose a section</SelectItem>}
              {choices.map((c) => (
                <SelectItem key={c.id} value={c.id}>
                  {s.action === 'detain' ? `Stays in ${c.label}` : c.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        )
      },
    },
    { id: 'roll', header: 'New roll no', accessor: (s) => s.rollNo ?? -1, sortable: true, align: 'right', cell: (s) => <span className="tabular-nums">{s.rollNo ?? '—'}</span> },
    {
      id: 'carry',
      header: 'Carried forward',
      accessor: (s) => s.carryPaise ?? 0,
      sortable: true,
      align: 'right',
      cell: (s) => <span className="whitespace-nowrap tabular-nums">{carryText(s.carryPaise)}</span>,
    },
  ]

  const bulkActions: BulkAction<ApiPlanStudent>[] = canManage
    ? [
        { label: (sel) => `Promote (${sel.length})`, variant: 'outline', onClick: (sel) => bulk(sel, 'promote', 'back on the usual path') },
        { label: (sel) => `Detain (${sel.length})`, variant: 'outline', onClick: (sel) => bulk(sel, 'detain', 'detained') },
        { label: (sel) => `Mark as leaving (${sel.length})`, variant: 'outline', onClick: (sel) => bulk(sel, 'leave', 'marked as leaving') },
      ]
    : []

  return (
    <div className="flex flex-col gap-6">
      <SectionCard title="By class" aside={`${plan.fromYear} → ${plan.toYear}`}>
        <DataTable label="Promotions by class" data={plan.classes} columns={classColumns} getRowId={(c) => c.classId} pagination={false} controls={false} className="border-0" />
      </SectionCard>

      <div>
        <p className="mb-3 text-sm text-ink2">
          Every student moves to the next class in the same section unless the office decides otherwise. {canManage ? 'Change a row, or select several and use the bar that appears. ' : ''}
          Students in the last class graduate; students who already have a class in {plan.toYear} keep it.
        </p>
        <DataTable
          label="Students in the rollover"
          data={rows}
          columns={columns}
          getRowId={(s) => s.studentId}
          selectable={canManage}
          bulkActions={bulkActions}
          pageSize={25}
          initialSort={{ id: 'from', dir: 'asc' }}
          toolbar={<FilterBar filters={filterDefs} values={filters} onChange={setFilters} />}
          emptyState={
            <EmptyState
              compact
              module="stu"
              title={plan.students.length ? 'No students match these filters' : `No students have a class in ${plan.fromYear}`}
              description={plan.students.length ? 'Clear the filters or search for a different name or admission number.' : 'There is nobody to promote. Add students first, then come back.'}
              action={plan.students.length ? { label: 'Clear filters', onClick: () => setFilters({}) } : undefined}
            />
          }
        />
      </div>
    </div>
  )
}
