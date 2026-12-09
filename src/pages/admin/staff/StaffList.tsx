import { useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { Download, FileSpreadsheet, UserPlus } from 'lucide-react'
import { formatNumber, resultCount } from '@/lib/format'
import { casualLeaveLeft, DEPARTMENTS, getAllStaff, getStaffProfile, getStaffToday, isNewStaff, TODAY_ISO, type Staff, type StaffProfile } from '@/mock'
import { useLiveData } from '@/store'
import { LoadGate } from '@/data/LoadGate'
import { useStaffListLoader } from '@/data/people/loaders'
import { useStaffFiguresStatus } from '@/data/dashboards/loaders'
import { attendanceKnown } from '@/lib/figures'
import { useHrOfficeStatus } from '@/data/hr/loaders'
import { useDataSource } from '@/data/source'
import { useCan } from '@/lib/permissions'
import { Avatar, DataTable, EmptyState, FilterBar, PageHeader, StatusDot, StatusPill, toast, type Column, type FilterDef, type FilterValues } from '@/components/app'
import { Button } from '@/components/ui/button'
import { AddStaffPanel } from './AddStaffPanel'
import { ServerImportDialog } from '../imports/ServerImportDialog'
import { EMPLOYMENT_STATUS, leaveCompact, staffUrl, TeachesChips, useStaffNameLoads } from './staffUi'

interface Row {
  staff: Staff
  profile?: StaffProfile
  onLeaveToday: boolean
  isNew: boolean
}

const attendanceVariant = (pct: number) => (pct >= 90 ? 'good' : pct >= 75 ? 'warn' : 'bad')

/** /admin/staff: the staff directory with filters, Add staff and Export. */
export default function StaffList() {
  const loader = useStaffListLoader()
  // Prompt 28: everyone's leave balances (the "Leave left" column), without holding up the page; "—" until they load.
  useHrOfficeStatus()
  return (
    <LoadGate loader={loader}>
      <StaffListScreen />
    </LoadGate>
  )
}

function StaffListScreen() {
  useLiveData()
  // Prompt 27: each person's attendance this year from the API (fills in when it arrives).
  useStaffFiguresStatus()
  // The "Subjects & sections" names: the school's sections and its timetable's subjects, without holding up the page
  // (a chip shows once its name is known, never an id), each only when the role may read it.
  useStaffNameLoads()
  const navigate = useNavigate()
  const [params, setParams] = useSearchParams()
  const [filters, setFilters] = useState<FilterValues>({})
  const [importOpen, setImportOpen] = useState(false)
  // Staff import works on the API only (Prompt 10); the demo has no staff sample sheet. hr.edit, like the API's gate.
  const source = useDataSource()
  const canEditHr = useCan('hr.edit')
  const canImport = source === 'api' && canEditHr

  // ?add=1 (dashboard Quick actions) opens Add staff.
  const addOpen = canEditHr && params.get('add') === '1'
  const setAddOpen = (open: boolean) =>
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev)
        if (open) next.set('add', '1')
        else next.delete('add')
        return next
      },
      { replace: true },
    )

  const rows: Row[] = getAllStaff().map((s) => ({
    staff: s,
    profile: getStaffProfile(s.id),
    onLeaveToday: getStaffToday(s.id)?.status === 'leave',
    isNew: isNewStaff(s.id),
  }))
  const departments = [...new Set([...DEPARTMENTS, ...rows.map((r) => r.staff.department)])]

  const filterDefs: FilterDef[] = [
    { type: 'search', id: 'q', label: 'Search', placeholder: 'Name, employee ID or role' },
    { type: 'select', id: 'department', label: 'Department', options: departments.map((d) => ({ value: d, label: d })) },
    { type: 'select', id: 'type', label: 'Type', options: [{ value: 'teaching', label: 'Teaching' }, { value: 'non-teaching', label: 'Non-teaching' }] },
    { type: 'select', id: 'status', label: 'Status', options: (['Active', 'On probation', 'Notice period'] as const).map((s) => ({ value: s, label: s })) },
  ]
  const q = typeof filters.q === 'string' ? filters.q.trim().toLowerCase() : ''
  const filtered = rows.filter(
    (r) =>
      (!filters.department || r.staff.department === filters.department) &&
      (!filters.type || r.staff.type === filters.type) &&
      (!filters.status || r.profile?.status === filters.status) &&
      (!q || [r.staff.name, r.staff.employeeId, r.staff.designation].some((v) => v.toLowerCase().includes(q))),
  )

  const columns: Column<Row>[] = [
    {
      id: 'name',
      header: 'Name',
      accessor: (r) => r.staff.name,
      sortable: true,
      hideable: false,
      cell: (r) => (
        <span className="flex items-center gap-2.5">
          <Avatar name={r.staff.name} size="sm" />
          <span className="min-w-0 leading-tight">
            <span className="flex items-center gap-2 font-semibold text-ink">
              {r.staff.name}
              {r.isNew && (
                <StatusPill variant="good" size="sm">
                  New
                </StatusPill>
              )}
            </span>
            <span className="block text-xs text-ink3">{r.staff.designation}</span>
          </span>
        </span>
      ),
    },
    { id: 'employeeId', header: 'Employee ID', accessor: (r) => r.staff.employeeId, sortable: true, cell: (r) => <span className="text-ink2 tabular-nums">{r.staff.employeeId}</span> },
    { id: 'department', header: 'Department', accessor: (r) => r.staff.department, sortable: true },
    { id: 'teaches', header: 'Subjects & sections', cell: (r) => <TeachesChips staff={r.staff} max={4} /> },
    {
      id: 'attendance',
      header: 'Attendance',
      align: 'right',
      accessor: (r) => (r.isNew || !attendanceKnown(r.staff) ? null : r.staff.attendancePct),
      sortable: true,
      cell: (r) =>
        r.isNew || !attendanceKnown(r.staff) ? (
          <span className="text-ink3" title="No check-ins yet">
            —
          </span>
        ) : (
          <span className="inline-flex items-center gap-1.5 tabular-nums">
            <StatusDot variant={attendanceVariant(r.staff.attendancePct)} />
            {r.staff.attendancePct}%
          </span>
        ),
    },
    { id: 'leave', header: 'Leave left', accessor: (r) => casualLeaveLeft(r.staff.id), cell: (r) => <span className="text-xs whitespace-nowrap text-ink2 tabular-nums">{leaveCompact(r.staff)}</span> },
    {
      id: 'status',
      header: 'Status',
      accessor: (r) => r.profile?.status,
      sortable: true,
      cell: (r) => (
        <span className="flex flex-wrap items-center gap-1">
          {r.profile && (
            <StatusPill variant={EMPLOYMENT_STATUS[r.profile.status]} size="sm">
              {r.profile.status}
            </StatusPill>
          )}
          {r.onLeaveToday && <StatusPill size="sm">On leave today</StatusPill>}
        </span>
      ),
    },
  ]

  const teaching = rows.filter((r) => r.staff.type === 'teaching').length

  return (
    <>
      <PageHeader
        title="Staff"
        module="hr"
        subtitle={`${formatNumber(rows.length)} people on ZoCampus · ${teaching} teaching · ${rows.length - teaching} non-teaching`}
        actions={
          <>
            <Button variant="outline" onClick={() => toast.success(`Exported ${filtered.length} staff`, { description: `staff-${TODAY_ISO}.xlsx` })}>
              <Download />
              Export
            </Button>
            {canImport && (
              <Button variant="outline" onClick={() => setImportOpen(true)}>
                <FileSpreadsheet />
                Import from Excel
              </Button>
            )}
            {canEditHr && (
              <Button onClick={() => setAddOpen(true)}>
                <UserPlus />
                Add staff
              </Button>
            )}
          </>
        }
      />
      <DataTable
        label="Staff"
        data={filtered}
        columns={columns}
        getRowId={(r) => r.staff.id}
        onRowClick={(r) => navigate(staffUrl(r.staff.id))}
        pageSize={25}
        toolbar={<FilterBar filters={filterDefs} values={filters} onChange={setFilters} summary={resultCount(filtered.length, rows.length, 'staff member', 'staff')} />}
        emptyState={
          <EmptyState
            compact
            module="hr"
            title={q ? `No staff match "${(filters.q as string).trim()}"` : 'No staff match these filters'}
            description="Clear the filters or search for a different name."
            action={{ label: 'Clear filters', onClick: () => setFilters({}) }}
          />
        }
      />
      <AddStaffPanel open={addOpen} onOpenChange={setAddOpen} onAdded={() => setFilters({})} />
      {canImport && <ServerImportDialog kind="staff" open={importOpen} onOpenChange={setImportOpen} />}
    </>
  )
}
