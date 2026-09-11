import { useState } from 'react'
import { Check, X } from 'lucide-react'
import type { StatusKey } from '@/lib/design'
import { formatDate, formatNumber, formatTime, parseISODate } from '@/lib/format'
import {
  fullName,
  getAllLeaveRequests,
  getAllStaff,
  getAttentionAlerts,
  getSchoolRegisters,
  getStaff,
  getStaffToday,
  getStudentsBelow75,
  getStudentsBySection,
  getTeacherTimetable,
  getTodayAttendance,
  schoolStats,
  sectionLabel,
  sections,
  STUDENTS_BELOW_75,
  type FeeStatus,
  type LeaveRequest,
  type Staff,
  type Student,
} from '@/mock'
import { useDataStore, useLiveData, useSession } from '@/store'
import {
  Avatar,
  DataTable,
  EmptyState,
  FilterBar,
  PageHeader,
  SectionCard,
  SidePanel,
  StatusDot,
  StatusPill,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  toast,
  useTabParam,
  type Column,
  type FilterValues,
} from '@/components/app'
import { Button } from '@/components/ui/button'
import PlaceholderPage from '@/pages/PlaceholderPage'
import { dateRange, daysText, leaveDays, REQUEST_STATUS } from '../me/leave'
import { attendanceVariant } from '../students/helpers'
import { StudentProfile } from '../students/StudentProfile'
import { FilterChips } from './FilterChips'
import { useQueryParam } from './useQueryParam'

const TABS = ['students', 'staff'] as const
type Tab = (typeof TABS)[number]
type StudentFilter = 'all' | 'below75' | 'absent' | 'fees'

const FEE_STATUS: Record<FeeStatus, { label: string; variant: StatusKey }> = {
  paid: { label: 'Paid', variant: 'good' },
  due: { label: 'Due', variant: 'warn' },
  overdue: { label: 'Overdue', variant: 'bad' },
}
const TODAY_STATUS: Record<string, { label: string; variant: StatusKey }> = {
  present: { label: 'Present', variant: 'good' },
  late: { label: 'Late', variant: 'warn' },
  halfday: { label: 'Half day', variant: 'warn' },
  absent: { label: 'Absent', variant: 'bad' },
  leave: { label: 'On leave', variant: 'neutral' },
  holiday: { label: 'Holiday', variant: 'neutral' },
}
/** Staff attendance bands: 95+ good, 90–95 attention, below 90 action. */
const staffVariant = (pct: number): StatusKey => (pct >= 95 ? 'good' : pct >= 90 ? 'warn' : 'bad')

/** /staff/people (?tab=students|staff, ?filter=below75|absent|fees): students and staff across the school, read-mostly. */
export default function PrincipalPeople() {
  const role = useSession((s) => s.currentRole)
  return role === 'principal' ? <PeoplePage /> : <PlaceholderPage />
}

function PeoplePage() {
  useLiveData()
  const user = useSession((s) => s.currentUser)
  const [rawTab, setTab] = useTabParam<Tab>('students')
  const tab: Tab = (TABS as readonly string[]).includes(rawTab) ? rawTab : 'students'
  const pendingLeave = getAllLeaveRequests().filter((l) => l.status === 'pending').length

  return (
    <>
      <PageHeader
        title="People"
        subtitle={`${formatNumber(schoolStats.students)} students and ${schoolStats.teachers} teachers across the school · the lists show the classes on School OS`}
      />
      <Tabs value={tab} onValueChange={setTab}>
        <TabsList>
          <TabsTrigger value="students">Students</TabsTrigger>
          <TabsTrigger value="staff" count={pendingLeave || undefined}>
            Staff
          </TabsTrigger>
        </TabsList>
        <TabsContent value="students">
          <StudentsTab principalId={user?.id ?? ''} />
        </TabsContent>
        <TabsContent value="staff">
          <StaffTab />
        </TabsContent>
      </Tabs>
    </>
  )
}

// ── Students ──────────────────────────────────────────────────────────────────
function StudentsTab({ principalId }: { principalId: string }) {
  const [rawFilter, setFilter] = useQueryParam('filter')
  const [, setProfileTab] = useQueryParam('profile')
  const filter: StudentFilter = rawFilter === 'below75' || rawFilter === 'absent' || rawFilter === 'fees' ? rawFilter : 'all'
  const [query, setQuery] = useState('')
  const [selected, setSelected] = useState<Student | null>(null)
  const [panelOpen, setPanelOpen] = useState(false)

  const everyone = sections.flatMap((s) => getStudentsBySection(s.id))
  const absentToday = (s: Student) => getTodayAttendance(s.id)?.status === 'absent'
  const lists: Record<StudentFilter, Student[]> = {
    all: everyone,
    below75: getStudentsBelow75(),
    absent: everyone.filter(absentToday),
    fees: everyone.filter((s) => s.feeStatus !== 'paid'),
  }
  const q = query.trim().toLowerCase()
  const rows = lists[filter].filter(
    (s) => !q || fullName(s).toLowerCase().includes(q) || s.admissionNo.toLowerCase().includes(q) || sectionLabel(s.sectionId).toLowerCase() === q,
  )

  const columns: Column<Student>[] = [
    {
      id: 'student',
      header: 'Student',
      hideable: false,
      sortable: true,
      accessor: (s) => fullName(s),
      cell: (s) => (
        <span className="flex items-center gap-2.5">
          <Avatar name={fullName(s)} src={s.photoUrl} size="sm" />
          <span className="min-w-0">
            <span className="block font-semibold text-ink">{fullName(s)}</span>
            <span className="block text-xs text-ink3">{s.admissionNo}</span>
          </span>
        </span>
      ),
    },
    { id: 'class', header: 'Class', width: '140px', sortable: true, accessor: (s) => `${sectionLabel(s.sectionId)}-${String(s.rollNo).padStart(2, '0')}`, cell: (s) => <span className="text-ink2">{sectionLabel(s.sectionId)} · Roll {s.rollNo}</span> },
    {
      id: 'attendance',
      header: 'Attendance',
      width: '130px',
      sortable: true,
      accessor: (s) => s.attendancePct,
      cell: (s) => (
        <StatusPill size="sm" variant={attendanceVariant(s.attendancePct)}>
          {s.attendancePct}%
        </StatusPill>
      ),
    },
    {
      id: 'today',
      header: 'Today',
      width: '120px',
      cell: (s) => {
        const t = getTodayAttendance(s.id)
        const meta = t ? TODAY_STATUS[t.status] : undefined
        return meta ? (
          <StatusPill size="sm" variant={meta.variant}>
            {meta.label}
          </StatusPill>
        ) : (
          <span className="text-ink3">Not marked</span>
        )
      },
    },
    {
      id: 'fees',
      header: 'Fees',
      width: '110px',
      sortable: true,
      accessor: (s) => s.feeStatus,
      cell: (s) => (
        <StatusPill size="sm" variant={FEE_STATUS[s.feeStatus].variant}>
          {FEE_STATUS[s.feeStatus].label}
        </StatusPill>
      ),
    },
  ]

  return (
    <div className="flex flex-col gap-3">
      {filter === 'below75' && (
        <p className="rounded-control bg-paper2 px-4 py-2.5 text-sm text-ink2" data-testid="below75-note">
          The Today alert counts {STUDENTS_BELOW_75} students below 75% attendance across all {formatNumber(schoolStats.students)} students. {lists.below75.length} of them{' '}
          {lists.below75.length === 1 ? 'is' : 'are'} in the classes on School OS ({sections.map((s) => sectionLabel(s.id)).join(', ')}) and listed here, lowest first; the rest are
          in sections whose registers are still on paper.
        </p>
      )}
      <DataTable
        key={filter}
        label="Students"
        data={rows}
        columns={columns}
        getRowId={(s) => s.id}
        onRowClick={(s) => {
          setSelected(s)
          setPanelOpen(true)
        }}
        toolbar={
          <FilterBar
            filters={[{ type: 'search', id: 'q', label: 'Search students', placeholder: 'Name, admission no. or class' }]}
            values={{ q: query || undefined }}
            onChange={(v) => setQuery((v.q as string | undefined) ?? '')}
            actions={
              <FilterChips
                label="Filter students"
                value={filter}
                onChange={(v) => setFilter(v === 'all' ? null : v)}
                options={[
                  { value: 'all', label: 'All', count: lists.all.length },
                  { value: 'below75', label: 'Below 75%', count: lists.below75.length },
                  { value: 'absent', label: 'Absent today', count: lists.absent.length },
                  { value: 'fees', label: 'Fee pending', count: lists.fees.length },
                ]}
              />
            }
          />
        }
        emptyState={
          <EmptyState
            compact
            module="stu"
            title={query.trim() ? `No students match "${query.trim()}"` : 'No students match'}
            description="Clear the search or pick another filter."
            action={{ label: 'Clear filters', onClick: () => { setQuery(''); setFilter(null) } }}
          />
        }
      />
      {selected && (
        <SidePanel
          open={panelOpen}
          onOpenChange={(o) => {
            setPanelOpen(o)
            if (!o) setProfileTab(null)
          }}
          size="wide"
          title={fullName(selected)}
          description="Read-only · the class teacher manages remarks and leave requests"
        >
          <div className="-mx-6 -my-5">
            <StudentProfile key={selected.id} student={selected} teacherId={principalId} role="principal" readOnly tabParam="profile" />
          </div>
        </SidePanel>
      )}
    </div>
  )
}

// ── Staff ─────────────────────────────────────────────────────────────────────
function StaffTab() {
  const setLeaveStatus = useDataStore((s) => s.setLeaveStatus)
  const [filters, setFilters] = useState<FilterValues>({})
  const registers = getSchoolRegisters()
  const marked = registers.filter((r) => r.present != null).length
  const unmarked = getAttentionAlerts().find((a) => a.kind === 'unmarked-registers')
  const leaves = getAllLeaveRequests()
  const pending = leaves.filter((l) => l.status === 'pending').length

  const q = ((filters.q as string | undefined) ?? '').trim().toLowerCase()
  const rows = getAllStaff().filter(
    (s) => (!filters.type || s.type === filters.type) && (!q || [s.name, s.designation, s.employeeId, s.department].some((v) => v.toLowerCase().includes(q))),
  )

  const columns: Column<Staff>[] = [
    {
      id: 'name',
      header: 'Staff',
      hideable: false,
      sortable: true,
      accessor: (s) => s.name,
      cell: (s) => (
        <span className="flex items-center gap-2.5">
          <Avatar name={s.name} size="sm" />
          <span className="min-w-0">
            <span className="block font-semibold text-ink">{s.name}</span>
            <span className="block text-xs text-ink3">{s.designation}</span>
          </span>
        </span>
      ),
    },
    {
      id: 'today',
      header: 'Today',
      width: '170px',
      cell: (s) => {
        const t = getStaffToday(s.id)
        const meta = t ? TODAY_STATUS[t.status] : undefined
        if (!meta) return <span className="text-ink3">Not checked in</span>
        return (
          <span className="flex items-center gap-2">
            <StatusPill size="sm" variant={meta.variant}>
              {meta.label}
            </StatusPill>
            {t?.checkIn && <span className="text-xs text-ink3 tabular-nums">{formatTime(t.checkIn)}</span>}
          </span>
        )
      },
    },
    {
      id: 'attendance',
      header: 'Attendance',
      width: '150px',
      sortable: true,
      accessor: (s) => s.attendancePct,
      cell: (s) => (
        <StatusPill size="sm" variant={staffVariant(s.attendancePct)}>
          {s.attendancePct}%
        </StatusPill>
      ),
    },
    {
      id: 'leave',
      header: 'Leave balance',
      width: '190px',
      cell: (s) => (
        <span className="text-ink2 tabular-nums">
          CL {s.leaveBalance.CL} · SL {s.leaveBalance.SL} · EL {s.leaveBalance.EL}
        </span>
      ),
    },
    {
      id: 'periods',
      header: 'Periods / week',
      width: '140px',
      align: 'right',
      sortable: true,
      accessor: (s) => getTeacherTimetable(s.id).length,
      cell: (s) => {
        const n = getTeacherTimetable(s.id).length
        return n ? <span className="font-semibold text-ink tabular-nums">{n}</span> : <span className="text-ink3">—</span>
      },
    },
  ]

  const leaveColumns: Column<LeaveRequest>[] = [
    {
      id: 'staff',
      header: 'Staff',
      sortable: true,
      accessor: (l) => getStaff(l.staffId)?.name ?? l.staffId,
      cell: (l) => (
        <span className="flex items-center gap-2.5">
          <Avatar name={getStaff(l.staffId)?.name ?? l.staffId} size="sm" />
          <span className="font-semibold text-ink">{getStaff(l.staffId)?.name ?? l.staffId}</span>
        </span>
      ),
    },
    { id: 'type', header: 'Type', width: '70px', accessor: (l) => l.type },
    { id: 'dates', header: 'Dates', sortable: true, accessor: (l) => l.from, cell: (l) => <span className="whitespace-nowrap text-ink2">{dateRange(l.from, l.to)}</span> },
    { id: 'days', header: 'Days', width: '90px', cell: (l) => <span className="whitespace-nowrap text-ink2">{daysText(leaveDays(l))}</span> },
    {
      id: 'reason',
      header: 'Reason',
      cell: (l) => (
        <span className="block max-w-[260px] truncate text-ink2" title={l.reason}>
          {l.reason}
        </span>
      ),
    },
    { id: 'applied', header: 'Applied', width: '120px', sortable: true, accessor: (l) => l.appliedOn, cell: (l) => <span className="whitespace-nowrap text-ink2">{formatDate(parseISODate(l.appliedOn))}</span> },
    {
      id: 'status',
      header: 'Status',
      width: '200px',
      hideable: false,
      cell: (l) => {
        if (l.status !== 'pending') {
          return (
            <StatusPill size="sm" variant={REQUEST_STATUS[l.status].variant}>
              {REQUEST_STATUS[l.status].label}
            </StatusPill>
          )
        }
        const who = getStaff(l.staffId)?.name ?? l.staffId
        const range = dateRange(l.from, l.to)
        return (
          <span className="flex gap-2">
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                setLeaveStatus(l.id, 'rejected')
                toast.info('Leave rejected', { description: `${who} · ${l.type} · ${range}` })
              }}
            >
              <X />
              Reject
            </Button>
            <Button
              size="sm"
              onClick={() => {
                setLeaveStatus(l.id, 'approved')
                toast.success('Leave approved', { description: `${who} · ${l.type} · ${range}` })
              }}
            >
              <Check />
              Approve
            </Button>
          </span>
        )
      },
    },
  ]

  return (
    <div className="flex flex-col gap-5">
      <p className="flex flex-wrap items-center gap-2 rounded-control bg-paper2 px-4 py-2.5 text-sm text-ink2" data-testid="registers-note">
        <StatusDot variant={unmarked ? 'warn' : 'good'} />
        {marked} of {registers.length} classes have marked today's register.
        {unmarked && (
          <span>
            {unmarked.title}: {unmarked.meta}.
          </span>
        )}
      </p>

      <DataTable
        label="Staff"
        data={rows}
        columns={columns}
        getRowId={(s) => s.id}
        toolbar={
          <FilterBar
            filters={[
              { type: 'search', id: 'q', label: 'Search staff', placeholder: 'Name, designation or employee ID' },
              { type: 'select', id: 'type', label: 'Type', options: [{ value: 'teaching', label: 'Teaching' }, { value: 'non-teaching', label: 'Non-teaching' }] },
            ]}
            values={filters}
            onChange={setFilters}
          />
        }
        emptyState={<EmptyState compact module="hr" title={q ? `No staff match "${(filters.q as string).trim()}"` : 'No staff match'} description="Clear the search or the type filter." action={{ label: 'Clear filters', onClick: () => setFilters({}) }} />}
      />

      <SectionCard title="Leave requests" aside={pending ? `${pending} pending` : 'Nothing pending'}>
        <div className="p-4">
          <DataTable
            label="Staff leave requests"
            data={leaves}
            columns={leaveColumns}
            getRowId={(l) => l.id}
            controls={false}
            pageSize={8}
            emptyState={<EmptyState compact module="hr" title="No leave requests" description="Staff leave requests appear here for you to approve." />}
          />
        </div>
      </SectionCard>
    </div>
  )
}
