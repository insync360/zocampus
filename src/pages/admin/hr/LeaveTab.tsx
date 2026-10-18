import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Check, ChevronLeft, ChevronRight, X } from 'lucide-react'
import { cn } from '@/lib/utils'
import { formatDate, formatMonthYear, parseISODate } from '@/lib/format'
import {
  findHoliday,
  getLeaveBalance,
  getPendingStaffLeave,
  getStaff,
  getStaffLeaveBalances,
  getStaffLeaveDecided,
  getStaffOnLeave,
  getLeavePolicies,
  hrToday,
  LEAVE_TYPE_NAME,
  leaveDaysOf,
  type LeavePolicy,
  type LeaveRequest,
} from '@/mock'
import { useSession } from '@/store'
import { useHrActions } from '@/data/hr/actions'
import { actionErrorMessage } from '@/data/people/actions'
import { useDataSource } from '@/data/source'
import { useCan } from '@/lib/permissions'
import { Avatar, DataTable, EmptyState, FilterBar, SectionCard, StatusDot, StatusPill, toast, type Column, type FilterValues } from '@/components/app'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { dateRange } from './meta'
import { useYearWriteBlock } from '@/data/years/mode'

type BalanceRow = ReturnType<typeof getStaffLeaveBalances>[number]

const CALENDAR_MONTHS = ['2026-07', '2026-08', '2026-09', '2026-10', '2026-11', '2026-12']
/** The months the who's-away calendar pages through: the mock's six, or two back and three ahead of a real school's today. */
function calendarMonths(today: string): string[] {
  if (CALENDAR_MONTHS.includes(today.slice(0, 7))) return CALENDAR_MONTHS
  const [y, m] = today.split('-').map(Number)
  return Array.from({ length: 6 }, (_, i) => {
    const d = new Date(Date.UTC(y, m - 1 + (i - 2), 1))
    return d.toISOString().slice(0, 7)
  })
}
const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']
const daysLabel = (n: number) => `${n} ${n === 1 ? 'day' : 'days'}`

/** Leave: approval queue, a month calendar of who's away, the leave policy and every staff member's balance. */
export function LeaveTab() {
  const navigate = useNavigate()
  const [filters, setFilters] = useState<FilterValues>({})
  const pending = getPendingStaffLeave()
  const decided = getStaffLeaveDecided()
  const q = String(filters.q ?? '').toLowerCase()
  const balances = getStaffLeaveBalances().filter((r) => !q || r.staff.name.toLowerCase().includes(q) || r.staff.department.toLowerCase().includes(q))

  const policyColumns: Column<LeavePolicy>[] = [
    {
      id: 'type',
      header: 'Leave type',
      hideable: false,
      cell: (p) => (
        <span>
          <span className="font-semibold text-ink">{p.name}</span> <span className="text-ink3">({p.code})</span>
        </span>
      ),
    },
    { id: 'quota', header: 'Annual quota', align: 'right', cell: (p) => (p.quota == null ? <span className="text-ink3">—</span> : <span className="tabular-nums">{daysLabel(p.quota)}</span>) },
    { id: 'accrual', header: 'Accrual', accessor: (p) => p.accrual },
    { id: 'carry', header: 'Carry forward', accessor: (p) => p.carryForward },
    { id: 'encash', header: 'Encashment', accessor: (p) => p.encashment },
  ]

  // Unknown (not loaded, or refused) sorts first and shows a dash: never a zero nobody measured.
  const left = (r: BalanceRow, type: 'CL' | 'SL' | 'EL') => {
    const b = r.balance.find((x) => x.type === type)
    return b?.known ? b.left : -1
  }
  const balanceCell = (r: BalanceRow, type: 'CL' | 'SL' | 'EL') => {
    const b = r.balance.find((x) => x.type === type)
    if (!b?.known) return <span className="text-ink3">—</span>
    return (
      <span className="tabular-nums">
        <span className={cn('font-semibold', b.left <= 2 ? 'text-ink' : 'text-ink2')}>{b.left}</span>
        <span className="text-ink3"> of {b.total}</span>
      </span>
    )
  }

  const balanceColumns: Column<BalanceRow>[] = [
    {
      id: 'name',
      header: 'Staff',
      accessor: (r) => r.staff.name,
      sortable: true,
      hideable: false,
      cell: (r) => (
        <button type="button" onClick={() => navigate(`/admin/staff/${r.staff.id}`)} className="flex cursor-pointer items-center gap-2.5 rounded-sm text-left hover:underline">
          <Avatar name={r.staff.name} size="sm" />
          <span>
            <span className="block font-semibold text-ink">{r.staff.name}</span>
            <span className="block text-xs text-ink3">{r.staff.designation}</span>
          </span>
        </button>
      ),
    },
    { id: 'dept', header: 'Department', accessor: (r) => r.staff.department, sortable: true },
    { id: 'cl', header: 'Casual (CL)', align: 'right', accessor: (r) => left(r, 'CL'), sortable: true, cell: (r) => balanceCell(r, 'CL') },
    { id: 'sl', header: 'Sick (SL)', align: 'right', accessor: (r) => left(r, 'SL'), sortable: true, cell: (r) => balanceCell(r, 'SL') },
    { id: 'el', header: 'Earned (EL)', align: 'right', accessor: (r) => left(r, 'EL'), sortable: true, cell: (r) => balanceCell(r, 'EL') },
    {
      id: 'pending',
      header: 'Waiting for approval',
      align: 'right',
      accessor: (r) => r.pendingDays,
      sortable: true,
      cell: (r) =>
        r.pendingDays ? (
          <StatusPill variant="warn" size="sm">
            {daysLabel(r.pendingDays)}
          </StatusPill>
        ) : (
          <span className="text-ink3">—</span>
        ),
    },
  ]

  return (
    <div className="flex flex-col gap-6">
      <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,5fr)_minmax(0,6fr)]">
        <SectionCard title="Waiting for approval" aside={pending.length ? `${pending.length} requests` : undefined}>
          {pending.length === 0 ? (
            <EmptyState compact module="hr" title="No leave to approve" description="New requests from staff appear here, and in the principal's approvals." />
          ) : (
            <ul className="divide-y divide-line">
              {pending.map((l) => (
                <QueueItem key={l.id} request={l} />
              ))}
            </ul>
          )}
          {decided.length > 0 && (
            <div className="border-t border-line bg-paper2 px-5 py-3">
              <p className="mb-1.5 text-xs font-bold tracking-wide text-ink3 uppercase">Decided today</p>
              <ul className="flex flex-col gap-1.5">
                {decided.map((l) => (
                  <li key={l.id} className="flex flex-wrap items-center gap-2 text-sm">
                    <StatusPill variant={l.status === 'approved' ? 'good' : 'bad'} size="sm">
                      {l.status === 'approved' ? 'Approved' : 'Rejected'}
                    </StatusPill>
                    <span className="font-medium text-ink">{getStaff(l.staffId)?.name}</span>
                    <span className="text-ink3">
                      {l.type} · {dateRange(l.from, l.to)}
                      {l.decisionNote ? ` · “${l.decisionNote}”` : ''}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </SectionCard>

        <LeaveCalendar />
      </div>

      <section aria-labelledby="policy-title" className="flex flex-col gap-2">
        <h2 id="policy-title" className="text-base font-bold text-ink">
          Leave policy
        </h2>
        <DataTable label="Leave policy" data={getLeavePolicies()} columns={policyColumns} getRowId={(p) => p.code} pagination={false} controls={false} />
      </section>

      <section aria-labelledby="balances-title" className="flex flex-col gap-2">
        <div className="flex items-baseline justify-between">
          <h2 id="balances-title" className="text-base font-bold text-ink">
            Leave balances
          </h2>
          <span className="text-sm text-ink3">Days left of this year's quota</span>
        </div>
        <DataTable
          label="Leave balances"
          data={balances}
          columns={balanceColumns}
          getRowId={(r) => r.staff.id}
          defaultDensity="dense"
          pageSize={10}
          toolbar={<FilterBar filters={[{ type: 'search', id: 'q', placeholder: 'Name or department' }]} values={filters} onChange={setFilters} />}
          emptyState={
            <EmptyState compact module="hr" title={q.trim() ? `No staff match "${String(filters.q).trim()}"` : 'No staff match these filters'} description="Clear the search to see everyone." action={{ label: 'Clear filters', onClick: () => setFilters({}) }} />
          }
        />
      </section>
    </div>
  )
}

function QueueItem({ request: l }: { request: LeaveRequest }) {
  const yearLock = useYearWriteBlock()
  const { decideLeave } = useHrActions()
  const user = useSession((s) => s.currentUser)
  // A real session: only the roles that decide leave see Approve / Reject (the API refuses the rest, and their own).
  const mayDecide = useCan('hr.leave.decide')
  const canDecide = useDataSource() !== 'api' || mayDecide
  const [saving, setSaving] = useState(false)
  const [note, setNote] = useState('')
  const s = getStaff(l.staffId)
  const balance = getLeaveBalance(l.staffId).find((b) => b.type === l.type)
  const days = leaveDaysOf(l)

  async function decide(status: 'approved' | 'rejected') {
    const text = `${s?.name ?? l.staffId} · ${l.type} · ${dateRange(l.from, l.to)}`
    setSaving(true)
    try {
      await decideLeave(l.id, status, note.trim(), user?.id ?? '')
      if (status === 'approved') toast.success('Leave approved', { description: text })
      else toast.info('Leave rejected', { description: text })
    } catch (error) {
      toast.error(status === 'approved' ? 'Leave not approved' : 'Leave not rejected', { description: actionErrorMessage(error) })
    } finally {
      setSaving(false)
    }
  }

  return (
    <li className="flex flex-col gap-3 px-5 py-4">
      <div className="flex items-start gap-3">
        <Avatar name={s?.name ?? l.staffId} />
        <div className="min-w-0 flex-1">
          <p className="text-sm font-bold text-ink">
            {s?.name} <span className="font-medium text-ink3">· {s?.designation}</span>
          </p>
          <p className="text-sm text-ink2">
            <span className="font-semibold">{LEAVE_TYPE_NAME[l.type] ?? l.type}</span> · {dateRange(l.from, l.to)} · {l.halfDay ? 'half day' : daysLabel(days)}
          </p>
          <p className="text-sm text-ink3">“{l.reason}”</p>
          <p className="mt-0.5 text-xs text-ink3">
            Applied {formatDate(parseISODate(l.appliedOn))}
            {balance?.known ? ` · ${balance.left} of ${balance.total} ${l.type} left` : ''}
          </p>
        </div>
      </div>
      {canDecide && (
      <div className="flex items-end gap-2">
        <Textarea
          aria-label={`Note for ${s?.name ?? 'this request'}`}
          rows={1}
          placeholder="Note (optional), e.g. arrange a substitute"
          value={note}
          onChange={(e) => setNote(e.target.value.slice(0, 200))}
          className="min-h-9"
        />
        <Button variant="outline" disabled={saving || yearLock.blocked} onClick={() => void decide('rejected')}>
          <X />
          Reject
        </Button>
        <Button disabled={saving || yearLock.blocked} onClick={() => void decide('approved')}>
          <Check />
          Approve
        </Button>
      </div>
      )}
    </li>
  )
}

/** Month grid of who is on leave (approved, and waiting for approval), with the HR holiday list. */
function LeaveCalendar() {
  const today = hrToday()
  const months = calendarMonths(today)
  const [month, setMonth] = useState(today.slice(0, 7))
  const index = months.indexOf(month)
  const [y, m] = month.split('-').map(Number)
  const offset = (new Date(y, m - 1, 1).getDay() + 6) % 7
  const days = new Date(y, m, 0).getDate()
  const cells: (string | null)[] = [...Array.from({ length: offset }, () => null), ...Array.from({ length: days }, (_, i) => `${month}-${String(i + 1).padStart(2, '0')}`)]

  return (
    <SectionCard
      title="Who's on leave"
      aside={formatMonthYear(month)}
      action={
        <div className="flex items-center gap-1">
          <Button variant="ghost" size="icon-sm" aria-label="Previous month" disabled={index <= 0} onClick={() => setMonth(months[index - 1])}>
            <ChevronLeft />
          </Button>
          <Button variant="ghost" size="icon-sm" aria-label="Next month" disabled={index >= months.length - 1} onClick={() => setMonth(months[index + 1])}>
            <ChevronRight />
          </Button>
        </div>
      }
    >
      <div className="p-4">
        <div className="grid grid-cols-7 gap-1 text-center text-[11px] font-bold text-ink3" aria-hidden>
          {WEEKDAYS.map((d) => (
            <span key={d}>{d}</span>
          ))}
        </div>
        <div className="mt-1 grid grid-cols-7 gap-1" role="grid" aria-label={`Staff leave in ${formatMonthYear(month)}`}>
          {cells.map((iso, i) => {
            if (!iso) return <div key={`blank-${i}`} />
            const leaves = getStaffOnLeave(iso)
            const holiday = findHoliday(iso)
            const sunday = parseISODate(iso).getDay() === 0
            const names = leaves.map((l) => `${getStaff(l.staffId)?.name ?? l.staffId}${l.status === 'pending' ? ' (waiting)' : ''}`)
            return (
              <div
                key={iso}
                role="gridcell"
                title={[holiday?.name, ...names].filter(Boolean).join('\n') || undefined}
                className={cn(
                  'flex min-h-[74px] flex-col gap-0.5 rounded-control border p-1 text-left',
                  iso === today ? 'border-role' : 'border-line',
                  sunday || holiday ? 'bg-paper2' : 'bg-paper',
                )}
              >
                <span className={cn('text-[11px] font-semibold tabular-nums', iso === today ? 'text-role' : 'text-ink3')}>{Number(iso.slice(8))}</span>
                {holiday && <span className="truncate text-[10px] font-medium text-ink3">{holiday.name}</span>}
                {leaves.slice(0, 2).map((l) => (
                  <span
                    key={l.id}
                    className={cn(
                      'flex items-center gap-1 truncate rounded px-1 text-[10px] font-semibold',
                      l.status === 'approved' ? 'bg-hr-tint text-hr' : 'bg-paper text-ink2 ring-1 ring-warn/40 ring-inset',
                    )}
                  >
                    {l.status === 'pending' && <StatusDot variant="warn" />}
                    <span className="truncate">{getStaff(l.staffId)?.name.split(' ')[0]}</span>
                  </span>
                ))}
                {leaves.length > 2 && <span className="text-[10px] text-ink3">+{leaves.length - 2} more</span>}
              </div>
            )
          })}
        </div>
        <ul className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-xs text-ink2" aria-label="Legend">
          <li className="flex items-center gap-1.5">
            <span aria-hidden className="size-2.5 rounded-sm bg-hr" />
            Approved leave
          </li>
          <li className="flex items-center gap-1.5">
            <StatusDot variant="warn" />
            Waiting for approval
          </li>
          <li className="flex items-center gap-1.5">
            <span aria-hidden className="size-2.5 rounded-sm bg-paper2 ring-1 ring-line" />
            Sunday or holiday
          </li>
        </ul>
      </div>
    </SectionCard>
  )
}
