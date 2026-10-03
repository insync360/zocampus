import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { Loader2, PenLine, RefreshCw } from 'lucide-react'
import type { StatusKey } from '@/lib/design'
import { formatTime } from '@/lib/format'
import {
  APP_CHECKIN_STAFF,
  getAllStaff,
  getStaffAttendanceEntries,
  getStaffProfile,
  getStaffToday,
  NOW_TIME,
  schoolStats,
  type Staff,
  type StaffAttendance,
} from '@/mock'
import { useLiveData } from '@/store'
import { Avatar, DataTable, EmptyState, FilterBar, StatusPill, toast, type Column, type FilterValues } from '@/components/app'
import { Button } from '@/components/ui/button'
import { ManualEntryPanel } from '../staff/StaffTabsA'
import { LoadGate } from '@/data/LoadGate'
import { useStaffTodayLoader } from '@/data/attendance/office-loaders'
import { attendanceToday } from '@/data/attendance/today'
import { useIsRealSchool } from '@/lib/schoolStatus'

type TodayState = 'present' | 'late' | 'leave' | 'absent' | 'none'
const STATE: Record<TodayState, { label: string; variant: StatusKey }> = {
  present: { label: 'Present', variant: 'good' },
  late: { label: 'Late', variant: 'warn' },
  leave: { label: 'On leave', variant: 'neutral' },
  absent: { label: 'Absent', variant: 'bad' },
  none: { label: 'Not checked in', variant: 'neutral' },
}

interface Row {
  staff: Staff
  record?: StaffAttendance
  state: TodayState
  source: string
}

/** Today's staff check-ins: time, source (biometric device, app or manual), late marks; sync and manual entry. */
export function StaffAttendanceTab() {
  // Prompt 14: the staff list and today's check-ins from the API (a signed-in session).
  const loader = useStaffTodayLoader()
  return (
    <LoadGate loader={loader}>
      <StaffToday />
    </LoadGate>
  )
}

function StaffToday() {
  useLiveData()
  const today = attendanceToday()
  const realSchool = useIsRealSchool()
  const [filters, setFilters] = useState<FilterValues>({})
  const [entryFor, setEntryFor] = useState<Staff | null>(null)
  const [syncing, setSyncing] = useState(false)
  const timer = useRef<number | undefined>(undefined)
  useEffect(() => () => window.clearTimeout(timer.current), [])

  const rows: Row[] = getAllStaff().map((s) => {
    const record = getStaffToday(s.id)
    const manual = getStaffAttendanceEntries(s.id).some((e) => e.date === today)
    const state: TodayState = record ? (record.status === 'halfday' ? 'present' : record.status === 'holiday' ? 'none' : record.status) : 'none'
    const device = getStaffProfile(s.id)?.attendanceSource.replace('Biometric device', 'Device') ?? 'Device'
    const byApp = record?.source ? record.source === 'app' : APP_CHECKIN_STAFF.includes(s.id)
    const source = manual ? 'Manual' : !record?.checkIn ? '—' : byApp ? 'App' : `Biometric · ${device}`
    return { staff: s, record, state, source }
  })
  const q = typeof filters.q === 'string' ? filters.q.trim().toLowerCase() : ''
  const filtered = rows.filter((r) => (!filters.state || r.state === filters.state) && (!q || r.staff.name.toLowerCase().includes(q) || r.staff.department.toLowerCase().includes(q)))
  const tally = (s: TodayState) => rows.filter((r) => r.state === s).length
  // Everyone the school's devices recorded today; app check-ins don't come through the device.
  const deviceRecords = schoolStats.staffAttendance.present - APP_CHECKIN_STAFF.length

  function sync() {
    // A real school has no device on School OS yet: say so rather than show the demo's numbers.
    if (realSchool) {
      toast.info('No device connected', { description: 'Check-ins from a biometric device appear here once one is set up for the school.' })
      return
    }
    setSyncing(true)
    timer.current = window.setTimeout(() => {
      setSyncing(false)
      toast.success(`Synced ${deviceRecords} records from Device 2`, { description: `Check-ins up to ${formatTime(NOW_TIME)}. No new late marks.` })
    }, 1200)
  }

  const columns: Column<Row>[] = [
    {
      id: 'name',
      header: 'Staff',
      accessor: (r) => r.staff.name,
      sortable: true,
      hideable: false,
      cell: (r) => (
        <span className="flex items-center gap-2.5">
          <Avatar name={r.staff.name} size="sm" />
          <span className="leading-tight">
            <Link to={`/admin/staff/${r.staff.id}?tab=attendance`} className="block rounded-sm font-semibold text-ink hover:underline">
              {r.staff.name}
            </Link>
            <span className="block text-xs text-ink3">{r.staff.designation}</span>
          </span>
        </span>
      ),
    },
    { id: 'department', header: 'Department', accessor: (r) => r.staff.department, sortable: true },
    { id: 'in', header: 'Check-in', accessor: (r) => r.record?.checkIn, sortable: true, cell: (r) => <span className="tabular-nums">{r.record?.checkIn ? formatTime(r.record.checkIn) : '—'}</span> },
    { id: 'out', header: 'Check-out', accessor: (r) => r.record?.checkOut, cell: (r) => <span className="text-ink2 tabular-nums">{r.record?.checkOut ? formatTime(r.record.checkOut) : '—'}</span> },
    { id: 'source', header: 'Source', accessor: (r) => r.source, sortable: true, cell: (r) => <span className="text-ink2">{r.source}</span> },
    {
      id: 'status',
      header: 'Status',
      accessor: (r) => r.state,
      sortable: true,
      cell: (r) => (
        <StatusPill variant={STATE[r.state].variant} size="sm">
          {STATE[r.state].label}
        </StatusPill>
      ),
    },
    {
      id: 'action',
      header: '',
      align: 'right',
      cell: (r) => (
        <Button size="sm" variant="outline" onClick={() => setEntryFor(r.staff)}>
          <PenLine />
          Manual entry
        </Button>
      ),
    },
  ]

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <StatusPill variant="good">Present {tally('present')}</StatusPill>
        <StatusPill variant="warn">Late {tally('late')}</StatusPill>
        <StatusPill>On leave {tally('leave')}</StatusPill>
        <StatusPill variant="bad">Absent {tally('absent')}</StatusPill>
        {tally('none') > 0 && <StatusPill>Not checked in {tally('none')}</StatusPill>}
        <span className="text-sm text-ink3">
          of {rows.length} on School OS{realSchool ? '' : ` · school-wide ${schoolStats.staffAttendance.present} of ${schoolStats.staffAttendance.total} present`}
        </span>
      </div>
      <DataTable
        label="Staff attendance today"
        data={filtered}
        columns={columns}
        getRowId={(r) => r.staff.id}
        pageSize={25}
        defaultDensity="dense"
        toolbar={
          <FilterBar
            filters={[
              { type: 'search', id: 'q', label: 'Search', placeholder: 'Name or department' },
              { type: 'select', id: 'state', label: 'Status', options: (Object.keys(STATE) as TodayState[]).map((s) => ({ value: s, label: STATE[s].label })) },
            ]}
            values={filters}
            onChange={setFilters}
            actions={
              <Button variant="outline" onClick={sync} disabled={syncing} aria-busy={syncing}>
                {syncing ? <Loader2 className="animate-spin" /> : <RefreshCw />}
                {syncing ? 'Syncing…' : 'Sync from device'}
              </Button>
            }
          />
        }
        emptyState={
          <EmptyState
            compact
            module="hr"
            title={q ? `No staff match "${(filters.q as string).trim()}"` : 'No staff match'}
            description="Clear the filters to see everyone."
            action={{ label: 'Clear filters', onClick: () => setFilters({}) }}
          />
        }
      />
      {entryFor && <ManualEntryPanel member={entryFor} date={today} onClose={() => setEntryFor(null)} />}
    </div>
  )
}
