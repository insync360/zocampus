import { useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { useCan } from '@/lib/permissions'
import { LoadGate } from '@/data/LoadGate'
import { useOverviewLoader, useSchoolLeaveLoader } from '@/data/attendance/office-loaders'
import { useChildAttendanceLoader, useStaffTodayLoader } from '@/data/attendance/office-loaders'
import { useChildFeeAccountLoader } from '@/data/fees/counter-loaders'
import { useStaffListLoader, useStudentsListLoader } from '@/data/people/loaders'
import { useAdminTimetableLoader } from '@/data/timetable/loaders'
import { useSchoolDashboardLoader, useStaffFiguresLoader, useStudentFiguresLoader } from '@/data/dashboards/loaders'
import { useDataSource } from '@/data/source'

import { attendanceKnown, attendanceText, feeStatusKnown, NO_FIGURE } from '@/lib/figures'
import { allowRefused, combineLoaders } from '@/data/loader'
import { useHrActions } from '@/data/hr/actions'
import { useHrOfficeStatus } from '@/data/hr/loaders'
import { actionErrorMessage } from '@/data/people/actions'
import { Check, X } from 'lucide-react'
import type { StatusKey } from '@/lib/design'
import { formatDate, formatNumber, formatTime, parseISODate } from '@/lib/format'
import {
  fullName,
  getAllLeaveRequests,
  getAllStaff,
  getAllStudents,
  getAttentionAlerts,
  getSchoolFigures,
  leaveBalanceSummary,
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
import { useLiveData, useSession } from '@/store'
import { useT, type CommonKey } from '@/i18n'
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
import { dateRange, leaveDays } from '../me/leave'
import { attendanceVariant } from '../students/helpers'
import { StudentProfile } from '../students/StudentProfile'
import { FilterChips } from './FilterChips'
import { alertText, daysLabel } from './labels'
import { useQueryParam } from './useQueryParam'

const TABS = ['students', 'staff'] as const
type Tab = (typeof TABS)[number]
type StudentFilter = 'all' | 'below75' | 'absent' | 'fees'

const FEE_STATUS: Record<FeeStatus, { key: CommonKey; variant: StatusKey }> = {
  paid: { key: 'fee.paid', variant: 'good' },
  due: { key: 'fee.due', variant: 'warn' },
  overdue: { key: 'fee.overdue', variant: 'bad' },
}
const REQUEST_STATUS: Record<LeaveRequest['status'], { key: CommonKey; variant: StatusKey }> = {
  pending: { key: 'status.pending', variant: 'neutral' },
  approved: { key: 'status.approved', variant: 'good' },
  rejected: { key: 'status.rejected', variant: 'bad' },
  cancelled: { key: 'status.cancelled', variant: 'neutral' },
}
/** Staff attendance bands: 95+ good, 90–95 attention, below 90 action. */
const staffVariant = (pct: number): StatusKey => (pct >= 95 ? 'good' : pct >= 90 ? 'warn' : 'bad')

/** Today's status for a student's register or a staff check-in, in the active language. */
function useTodayStatus(): Record<string, { label: string; variant: StatusKey }> {
  const t = useT('principal')
  const tc = useT('common')
  return {
    present: { label: tc('att.present'), variant: 'good' },
    late: { label: tc('att.late'), variant: 'warn' },
    halfday: { label: tc('att.halfDay'), variant: 'warn' },
    absent: { label: tc('att.absent'), variant: 'bad' },
    leave: { label: t('people.onLeave'), variant: 'neutral' },
    holiday: { label: tc('att.holiday'), variant: 'neutral' },
  }
}

/**
 * /staff/people (?tab=students|staff, ?filter=below75|absent|fees, ?class=6-B; ?dept= on Staff): students and staff
 * across the school, read-mostly.
 */
export default function PrincipalPeoplePage() {
  // Prompt 14: today's registers and head counts from the API, so the principal and the console agree.
  // And every leave request, for the read-only student profiles' Requests.
  // Prompt 27: the school's students and staff, each person's attendance and fee status, and the school's totals, from
  // the API. A part the school's permission table hides from the principal loads as nothing ("Not shown for your role").
  const loader = combineLoaders(
    useOverviewLoader(),
    useSchoolLeaveLoader(),
    allowRefused(useStudentsListLoader()),
    allowRefused(useStaffListLoader()),
    useStudentFiguresLoader(),
    useStaffFiguresLoader(),
    useSchoolDashboardLoader(),
  )
  // Everyone's check-in today and the week's lessons (periods a week) fill in without holding the page.
  useStaffTodayLoader()
  useAdminTimetableLoader()
  return (
    <LoadGate loader={loader}>
      <PrincipalPeople />
    </LoadGate>
  )
}

function PrincipalPeople() {
  const role = useSession((s) => s.currentRole)
  return role === 'principal' ? <PeoplePage /> : <PlaceholderPage />
}

function PeoplePage() {
  useLiveData()
  const t = useT('principal')
  const user = useSession((s) => s.currentUser)
  const [rawTab, setTab] = useTabParam<Tab>('students')
  const tab: Tab = (TABS as readonly string[]).includes(rawTab) ? rawTab : 'students'
  const pendingLeave = getAllLeaveRequests().filter((l) => l.status === 'pending').length
  const fromApi = useDataSource() === 'api'
  const navigate = useNavigate()
  const canSeeRollover = useCan('rollover.view') && fromApi
  const figures = getSchoolFigures()
  // The school's own counts in a signed-in session; a count this role may not see is left out, not printed as 0.
  const subtitle = !fromApi
    ? t('people.subtitle', { students: formatNumber(schoolStats.students), teachers: schoolStats.teachers })
    : figures.students.state === 'ready' && figures.staff.state === 'ready'
      ? t('people.subtitleSchool', { students: formatNumber(figures.students.value.count), teachers: formatNumber(figures.staff.value.teaching) })
      : t('people.subtitlePlain')

  return (
    <>
      <PageHeader
        title={t('people.title')}
        subtitle={subtitle}
        actions={
          canSeeRollover ? (
            // Prompt 34: the principal reads the year rollover (the office runs it).
            <Button variant="outline" onClick={() => navigate('/staff/rollover')}>
              {t('people.rollover')}
            </Button>
          ) : undefined
        }
      />
      <Tabs value={tab} onValueChange={setTab}>
        <TabsList>
          <TabsTrigger value="students">{t('people.tab.students')}</TabsTrigger>
          <TabsTrigger value="staff" count={pendingLeave || undefined}>
            {t('people.tab.staff')}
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
  const t = useT('principal')
  const tc = useT('common')
  const todayStatus = useTodayStatus()
  const [rawFilter, setFilter] = useQueryParam('filter')
  const [rawClass, setClassParam] = useQueryParam('class')
  const [, setParams] = useSearchParams()
  const [, setProfileTab] = useQueryParam('profile')
  const filter: StudentFilter = rawFilter === 'below75' || rawFilter === 'absent' || rawFilter === 'fees' ? rawFilter : 'all'
  const [query, setQuery] = useState('')
  const [selected, setSelected] = useState<Student | null>(null)
  const [panelOpen, setPanelOpen] = useState(false)

  const fromApi = useDataSource() === 'api'
  const figures = getSchoolFigures()
  // A signed-in session lists the school's own students (the API's, in class and roll order); the dev switcher the
  // mock's sample sections.
  const everyone = fromApi
    ? [...getAllStudents()].sort((a, b) => sectionLabel(a.sectionId).localeCompare(sectionLabel(b.sectionId), 'en', { numeric: true }) || a.rollNo - b.rollNo)
    : sections.flatMap((s) => getStudentsBySection(s.id))
  const absentToday = (s: Student) => getTodayAttendance(s.id)?.status === 'absent'
  // The class selector (?class=6-B): each class-section the list holds, in class order. An unknown one reads as "All".
  const classOptions = [...new Set(everyone.map((s) => sectionLabel(s.sectionId)))].sort((a, b) => a.localeCompare(b, 'en', { numeric: true }))
  const klass = rawClass && classOptions.includes(rawClass) ? rawClass : null
  const inClass = (s: Student) => !klass || sectionLabel(s.sectionId) === klass
  const below75All = getStudentsBelow75()
  // The chips count within the chosen class.
  const lists: Record<StudentFilter, Student[]> = {
    all: everyone.filter(inClass),
    below75: below75All.filter(inClass),
    absent: everyone.filter((s) => inClass(s) && absentToday(s)),
    // Only students whose fee status is known: an unknown one is never counted as pending.
    fees: everyone.filter((s) => inClass(s) && feeStatusKnown(s) && s.feeStatus !== 'paid'),
  }
  /** Clears the search, the chip and the class in one write (two writes in a row would undo each other). */
  function clearAll() {
    setQuery('')
    setParams(
      (prev) => {
        const p = new URLSearchParams(prev)
        p.delete('filter')
        p.delete('class')
        return p
      },
      { replace: true },
    )
  }
  const q = query.trim().toLowerCase()
  const rows = lists[filter].filter(
    (s) => !q || fullName(s).toLowerCase().includes(q) || s.admissionNo.toLowerCase().includes(q) || sectionLabel(s.sectionId).toLowerCase() === q,
  )

  const columns: Column<Student>[] = [
    {
      id: 'student',
      header: tc('student'),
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
    {
      id: 'class',
      header: tc('class'),
      width: '140px',
      sortable: true,
      accessor: (s) => `${sectionLabel(s.sectionId)}-${String(s.rollNo).padStart(2, '0')}`,
      cell: (s) => <span className="text-ink2">{`${sectionLabel(s.sectionId)} · ${tc('rollNo', { roll: s.rollNo })}`}</span>,
    },
    {
      id: 'attendance',
      header: tc('attendance'),
      width: '130px',
      sortable: true,
      accessor: (s) => (attendanceKnown(s) ? s.attendancePct : null),
      cell: (s) =>
        attendanceKnown(s) ? (
          <StatusPill size="sm" variant={attendanceVariant(s.attendancePct)}>
            {attendanceText(s)}
          </StatusPill>
        ) : (
          <span className="text-ink3">{NO_FIGURE}</span>
        ),
    },
    {
      id: 'today',
      header: tc('today'),
      width: '120px',
      cell: (s) => {
        const rec = getTodayAttendance(s.id)
        const meta = rec ? todayStatus[rec.status] : undefined
        return meta ? (
          <StatusPill size="sm" variant={meta.variant}>
            {meta.label}
          </StatusPill>
        ) : (
          <span className="text-ink3">{tc('att.notMarked')}</span>
        )
      },
    },
    {
      id: 'fees',
      header: tc('fees'),
      width: '110px',
      sortable: true,
      accessor: (s) => (feeStatusKnown(s) ? s.feeStatus : ''),
      cell: (s) =>
        feeStatusKnown(s) ? (
          <StatusPill size="sm" variant={FEE_STATUS[s.feeStatus].variant}>
            {tc(FEE_STATUS[s.feeStatus].key)}
          </StatusPill>
        ) : (
          <span className="text-ink3">{NO_FIGURE}</span>
        ),
    },
  ]

  return (
    <div className="flex flex-col gap-3">
      {filter === 'below75' && (
        <p className="rounded-control bg-paper2 px-4 py-2.5 text-sm text-ink2" data-testid="below75-note">
          {fromApi
            ? figures.attendance.state === 'ready'
              ? t('people.below75NoteYear', {
                  count: below75All.length,
                  counted: formatNumber(figures.attendance.value.studentsCounted),
                  threshold: figures.attendance.value.threshold,
                })
              : t('fees.notShown')
            : t('people.below75Note', {
                count: below75All.length,
                total: STUDENTS_BELOW_75,
                all: formatNumber(schoolStats.students),
                sections: sections.map((s) => sectionLabel(s.id)).join(', '),
              })}
          {klass && (!fromApi || figures.attendance.state === 'ready') && ` ${t('people.below75InClass', { count: lists.below75.length, section: klass })}`}
        </p>
      )}
      <DataTable
        key={`${filter}:${klass ?? ''}`}
        label={t('people.tab.students')}
        data={rows}
        columns={columns}
        getRowId={(s) => s.id}
        onRowClick={(s) => {
          setSelected(s)
          setPanelOpen(true)
        }}
        toolbar={
          <FilterBar
            filters={[
              { type: 'search', id: 'q', label: t('people.searchStudents'), placeholder: t('people.searchStudentsPlaceholder') },
              { type: 'select', id: 'class', label: t('people.classFilter'), allLabel: t('people.allClasses'), options: classOptions.map((c) => ({ value: c, label: c })) },
            ]}
            values={{ q: query || undefined, class: klass ?? undefined }}
            onChange={(v) => {
              setQuery((v.q as string | undefined) ?? '')
              const next = (v.class as string | undefined) ?? null
              if (next !== klass) setClassParam(next)
            }}
            actions={
              <FilterChips
                label={t('people.filterStudents')}
                value={filter}
                onChange={(v) => setFilter(v === 'all' ? null : v)}
                options={[
                  { value: 'all', label: tc('all'), count: lists.all.length },
                  { value: 'below75', label: t('people.filter.below75'), count: lists.below75.length },
                  { value: 'absent', label: t('people.filter.absent'), count: lists.absent.length },
                  { value: 'fees', label: t('people.filter.fees'), count: lists.fees.length },
                ]}
              />
            }
          />
        }
        emptyState={
          <EmptyState
            compact
            module="stu"
            title={query.trim() ? t('people.noStudentsQuery', { query: query.trim() }) : t('people.noStudents')}
            description={t('people.noStudentsDesc')}
            action={{ label: tc('clearFilters'), onClick: clearAll }}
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
          description={t('people.profileReadOnly')}
        >
          <div className="-mx-6 -my-5">
            <ProfileLoads key={`loads-${selected.id}`} studentId={selected.id} />
            <StudentProfile key={selected.id} student={selected} teacherId={principalId} role="principal" readOnly tabParam="profile" />
          </div>
        </SidePanel>
      )}
    </div>
  )
}

/** The opened student's days this year and fee account from the API (the profile's month, calendar and fees card). */
function ProfileLoads({ studentId }: { studentId: string }) {
  useChildAttendanceLoader(studentId)
  useChildFeeAccountLoader(studentId)
  return null
}

// ── Staff ─────────────────────────────────────────────────────────────────────
function StaffTab() {
  const t = useT('principal')
  const tc = useT('common')
  const todayStatus = useTodayStatus()
  const { setLeaveStatus } = useHrActions()
  // Prompt 28: every staff leave request and balance, without holding up the page.
  useHrOfficeStatus()
  const [deciding, setDeciding] = useState(false)
  /** Approve or reject, then say so; a refusal (their own request, one already decided) shows the server's reason. */
  async function decide(id: string, status: 'approved' | 'rejected', text: string) {
    setDeciding(true)
    try {
      await setLeaveStatus(id, status)
      if (status === 'approved') toast.success(t('waiting.leaveApproved'), { description: text })
      else toast.info(t('waiting.leaveRejected'), { description: text })
    } catch (error) {
      toast.error(t('waiting.notSaved'), { description: actionErrorMessage(error) })
    } finally {
      setDeciding(false)
    }
  }
  const [filters, setFilters] = useState<FilterValues>({})
  // Departments are the staff's natural grouping (?dept=), offered when the school has more than one.
  const [rawDept, setDept] = useQueryParam('dept')
  const departments = [...new Set(getAllStaff().map((s) => s.department.trim()).filter(Boolean))].sort((a, b) => a.localeCompare(b))
  const dept = rawDept && departments.includes(rawDept) ? rawDept : null
  const registers = getSchoolRegisters()
  const marked = registers.filter((r) => r.present != null).length
  const unmarked = getAttentionAlerts().find((a) => a.kind === 'unmarked-registers')
  const leaves = getAllLeaveRequests()
  const pending = leaves.filter((l) => l.status === 'pending').length
  // A principal the school has taken Attendance from sees "Not shown for your role", not "0 of 0 marked".
  const attendanceHidden = getSchoolFigures().attendance.state === 'hidden'
  

  const q = ((filters.q as string | undefined) ?? '').trim().toLowerCase()
  const rows = getAllStaff().filter(
    (s) =>
      (!filters.type || s.type === filters.type) &&
      (!dept || s.department.trim() === dept) &&
      (!q || [s.name, s.designation, s.employeeId, s.department].some((v) => v.toLowerCase().includes(q))),
  )

  const columns: Column<Staff>[] = [
    {
      id: 'name',
      header: t('people.col.staff'),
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
      header: tc('today'),
      width: '170px',
      cell: (s) => {
        const rec = getStaffToday(s.id)
        const meta = rec ? todayStatus[rec.status] : undefined
        if (!meta) return <span className="text-ink3">{t('people.notCheckedIn')}</span>
        return (
          <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <StatusPill size="sm" variant={meta.variant}>
              {meta.label}
            </StatusPill>
            {rec?.checkIn && <span className="text-xs text-ink3 tabular-nums">{formatTime(rec.checkIn)}</span>}
          </span>
        )
      },
    },
    {
      id: 'attendance',
      header: tc('attendance'),
      width: '150px',
      sortable: true,
      accessor: (s) => (attendanceKnown(s) ? s.attendancePct : null),
      cell: (s) =>
        attendanceKnown(s) ? (
          <StatusPill size="sm" variant={staffVariant(s.attendancePct)}>
            {attendanceText(s)}
          </StatusPill>
        ) : (
          <span className="text-ink3">{NO_FIGURE}</span>
        ),
    },
    {
      id: 'leave',
      header: t('people.col.leaveBalance'),
      width: '190px',
      cell: (s) => <span className="text-ink2 tabular-nums">{leaveBalanceSummary(s.id)}</span>,
    },
    {
      id: 'periods',
      header: t('people.col.periods'),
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
      header: t('people.col.staff'),
      sortable: true,
      accessor: (l) => getStaff(l.staffId)?.name ?? l.staffId,
      cell: (l) => (
        <span className="flex items-center gap-2.5">
          <Avatar name={getStaff(l.staffId)?.name ?? l.staffId} size="sm" />
          <span className="font-semibold text-ink">{getStaff(l.staffId)?.name ?? l.staffId}</span>
        </span>
      ),
    },
    { id: 'type', header: t('people.col.type'), width: '70px', accessor: (l) => l.type },
    { id: 'dates', header: t('people.col.dates'), sortable: true, accessor: (l) => l.from, cell: (l) => <span className="whitespace-nowrap text-ink2">{dateRange(l.from, l.to)}</span> },
    { id: 'days', header: t('people.col.days'), width: '90px', cell: (l) => <span className="whitespace-nowrap text-ink2">{daysLabel(leaveDays(l), tc)}</span> },
    {
      id: 'reason',
      header: tc('reason'),
      cell: (l) => (
        <span className="block max-w-[260px] truncate text-ink2" title={l.reason}>
          {l.reason}
        </span>
      ),
    },
    {
      id: 'applied',
      header: t('people.col.applied'),
      width: '120px',
      sortable: true,
      accessor: (l) => l.appliedOn,
      cell: (l) => <span className="whitespace-nowrap text-ink2">{formatDate(parseISODate(l.appliedOn))}</span>,
    },
    {
      id: 'status',
      header: t('people.col.status'),
      width: '200px',
      hideable: false,
      cell: (l) => {
        if (l.status !== 'pending') {
          return (
            <StatusPill size="sm" variant={REQUEST_STATUS[l.status].variant}>
              {tc(REQUEST_STATUS[l.status].key)}
            </StatusPill>
          )
        }
        const who = getStaff(l.staffId)?.name ?? l.staffId
        const range = dateRange(l.from, l.to)
        return (
          <span className="flex flex-wrap gap-2">
            <Button
              size="sm"
              variant="outline"
              disabled={deciding}
              onClick={() => void decide(l.id, 'rejected', `${who} · ${l.type} · ${range}`)}
            >
              <X />
              {tc('reject')}
            </Button>
            <Button
              size="sm"
              disabled={deciding}
              onClick={() => void decide(l.id, 'approved', `${who} · ${l.type} · ${range}`)}
            >
              <Check />
              {tc('approve')}
            </Button>
          </span>
        )
      },
    },
  ]

  return (
    <div className="flex flex-col gap-5">
      <p className="flex flex-wrap items-center gap-2 rounded-control bg-paper2 px-4 py-2.5 text-sm text-ink2" data-testid="registers-note">
        {attendanceHidden ? (
          t('fees.notShown')
        ) : (
          <>
            <StatusDot variant={unmarked ? 'warn' : 'good'} />
            {t('people.registersNote', { marked, total: registers.length })}
            {unmarked && <span>{t('people.alertLine', alertText(unmarked, t))}</span>}
          </>
        )}
      </p>

      <DataTable
        label={t('people.tab.staff')}
        data={rows}
        columns={columns}
        getRowId={(s) => s.id}
        toolbar={
          <FilterBar
            filters={[
              { type: 'search', id: 'q', label: t('people.searchStaff'), placeholder: t('people.searchStaffPlaceholder') },
              {
                type: 'select',
                id: 'type',
                label: t('people.type'),
                options: [
                  { value: 'teaching', label: t('people.teaching') },
                  { value: 'non-teaching', label: t('people.nonTeaching') },
                ],
              },
              ...(departments.length > 1
                ? [{ type: 'select' as const, id: 'dept', label: t('people.department'), allLabel: t('people.allDepartments'), options: departments.map((d) => ({ value: d, label: d })) }]
                : []),
            ]}
            values={{ ...filters, dept: dept ?? undefined }}
            onChange={({ dept: nextDept, ...rest }) => {
              setFilters(rest)
              const next = (nextDept as string | undefined) ?? null
              if (next !== dept) setDept(next)
            }}
          />
        }
        emptyState={
          <EmptyState
            compact
            module="hr"
            title={q ? t('people.noStaffQuery', { query: (filters.q as string).trim() }) : t('people.noStaff')}
            description={t('people.noStaffDesc')}
            action={{
              label: tc('clearFilters'),
              onClick: () => {
                setFilters({})
                setDept(null)
              },
            }}
          />
        }
      />

      <SectionCard title={t('people.leaveRequests')} aside={pending ? t('people.pending', { count: pending }) : t('people.nothingPending')}>
        <div className="p-4">
          <DataTable
            label={t('people.staffLeaveRequests')}
            data={leaves}
            columns={leaveColumns}
            getRowId={(l) => l.id}
            controls={false}
            pageSize={8}
                        emptyState={<EmptyState compact module="hr" title={t('people.noLeaveTitle')} description={t('people.noLeaveDesc')} />}
          />
        </div>
      </SectionCard>
    </div>
  )
}
