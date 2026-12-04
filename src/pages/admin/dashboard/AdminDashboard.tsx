import { Link, useNavigate } from 'react-router-dom'
import { useSyllabusPlansLoader } from '@/data/learning/loaders'
import { ChevronDown, IdCard, Megaphone, ReceiptIndianRupee, UserPlus, type LucideIcon } from 'lucide-react'
import type { StatusKey } from '@/lib/design'
import { formatDateLong, formatINR, formatINRShort, formatNumber, formatTime, pct } from '@/lib/format'
import {
  admissionsThisWeek,
  getAttentionAlerts,
  getFeeCollection,
  getFeeFiguresState,
  getInbox,
  getSchoolFeeStats,
  getSchoolFigures,
  getSchoolRegisters,
  getSchoolSyllabus,
  getStaff,
  getStaffToday,
  school,
  sectionLabel,
  SETUP_STEPS,
  subjectShort,
  type AttentionKind,
  type SchoolRegisterRow,
  type SyllabusGapRow,
} from '@/mock'
import { useLiveData, useSession } from '@/store'
import { AlertRow, DataTable, EmptyState, PageHeader, SectionCard, StatTileLight, StatusPill, type Column } from '@/components/app'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { useVisibleNav } from '@/components/shell/useVisibleNav'
import { useCan } from '@/lib/permissions'
import { useIsRealSchool, useServerSchoolName } from '@/lib/schoolStatus'
import { useServerSetup } from '@/lib/setupApi'
import { FeeCollectionCard } from './FeeCollectionCard'
import { SetupBanner } from './SchoolStart'
import { AdmissionsFunnel, FLUSH_TABLE, HeaderLink, RecentCirculars } from './Widgets'
import { useRecentCircularsLoader } from '@/data/comms/loaders'
import { LoadGate } from '@/data/LoadGate'
import { useOverviewLoader } from '@/data/attendance/office-loaders'
import { combineLoaders } from '@/data/loader'
import { useFeeSummaryLoader } from '@/data/fees/reports'
import { useSchoolDashboardLoader } from '@/data/dashboards/loaders'
import type { Figure } from '@/data/dashboards/read'
import { attendanceToday, schoolTodayDate } from '@/data/attendance/today'

/** Where each "Needs attention" alert lands in the console, with its filter. */
const ALERT_ROUTE: Record<AttentionKind, string> = {
  'syllabus-behind': '/admin/academics?filter=behind',
  'low-attendance': '/admin/students?filter=below75',
  'stale-progress': '/admin/academics?filter=stale',
  'fees-pending': '/admin/fees?tab=defaulters',
  'unmarked-registers': '/admin/attendance?filter=unmarked',
}

const QUICK_ACTIONS: { label: string; icon: LucideIcon; to: string }[] = [
  { label: 'Add student', icon: UserPlus, to: '/admin/students?add=1' },
  { label: 'Add staff', icon: IdCard, to: '/admin/staff?add=1' },
  { label: 'Send circular', icon: Megaphone, to: '/admin/communication?compose=1' },
]

/** The fees counter: its own primary button on the dashboard, for whoever may collect (the API's finance.edit). */
const COLLECT_FEES_URL = '/admin/fees?tab=counter'

const registerUrl = (sectionId: string) => `/admin/attendance?section=${sectionId}`
const academicsUrl = (r: SyllabusGapRow) => `/admin/academics?section=${r.sectionId}&subject=${r.subjectId}`

function registerStatus(r: SchoolRegisterRow): { variant: StatusKey; label: string } {
  if (r.present == null) return { variant: 'bad', label: 'Not marked' }
  const f = r.present / r.total
  if (f >= 0.9) return { variant: 'good', label: 'Good' }
  if (f >= 0.75) return { variant: 'warn', label: 'Below 90%' }
  return { variant: 'bad', label: 'Below 75%' }
}

const gapVariant = (gap: number): StatusKey => (gap > 10 ? 'bad' : gap >= 5 ? 'warn' : 'neutral')

const NOT_SHOWN = 'Not shown for your role'

/**
 * A tile's number and sub-line from a figure: the value only when the server gave one; "—" with "Not shown for your
 * role" when the school's permission table hides it; "—" alone while it loads. Never 0 for a figure that isn't known.
 */
function tileOf<T>(figure: Figure<T>, value: (v: T) => string, sub: (v: T) => string): { value: string; sub: string } {
  if (figure.state === 'ready') return { value: value(figure.value), sub: sub(figure.value) }
  return { value: '—', sub: figure.state === 'hidden' ? NOT_SHOWN : '' }
}

/** /admin for the admin and the accountant: today across the whole school. */
export default function AdminDashboardPage() {
  // Prompt 14: today's registers and head counts from the API, the same source as /admin/attendance, so the "sections
  // marked" count is the registers' (a role that can't read them sees none).
  // Prompt 20: the fee tiles and the 30-day line are the server's, from the ledger (they move with every collection).
  // Prompt 27: the other tiles and "Needs attention" are the server's too (GET /v1/dashboard/school), for every school.
  const loader = combineLoaders(useOverviewLoader(), useFeeSummaryLoader(), useSchoolDashboardLoader())
  return (
    <LoadGate loader={loader}>
      <AdminDashboard />
    </LoadGate>
  )
}

function AdminDashboard() {
  // Prompt 22: the recent circulars from the API (a role that can't read them sees none).
  useRecentCircularsLoader()
  // Prompt 24: the school's syllabus plans (the widget and the behind / stale alerts), without holding up the page.
  useSyllabusPlansLoader()
  const data = useLiveData()
  const navigate = useNavigate()
  const role = useSession((s) => s.currentRole)
  const activeModules = useSession((s) => s.activeModules)
  const menu = useVisibleNav(role)
  const server = useSession((s) => s.source === 'server')
  // Signed in (Prompt 8): the setup count is the school's own (admin and principal may read it). Prompt 27: every
  // figure below is the school's own in a signed-in session; only the admissions funnel (v1.1) is the demo school's.
  const serverSetup = useServerSetup(useCan('settings.school.view'))
  // POST /fees/counter/collect needs finance.edit; a role that can only look at fees gets no button.
  const canCollectFees = useCan('finance.edit')
  const realSchool = useIsRealSchool()
  const serverName = useServerSchoolName()
  if (!role) return null

  // Links only where this role's menu can go (the accountant has no Students, Attendance or Academics).
  const paths = new Set(menu.flatMap((g) => g.items.map((i) => i.to)))
  const canOpen = (to: string) => paths.has(to.split('?')[0])
  const go = (to: string) => (canOpen(to) ? () => navigate(to) : undefined)

  const figures = getSchoolFigures()
  // The school's day: the server's for a real school, the demo's fixed day otherwise.
  const today = schoolTodayDate()
  const todayISO = attendanceToday()
  // Whole-school fee figures including this session's collections (counter and online).
  const fees = getSchoolFeeStats()
  // A figure this role may not see reads "—" (never ₹0).
  const feeState = getFeeFiguresState()
  const collected = feeState === 'ready' || feeState === 'no-dues'
  const quickActions = QUICK_ACTIONS.filter((q) => canOpen(q.to))
  const showCollectFees = canCollectFees && canOpen(COLLECT_FEES_URL)
  // The dev switcher reads the store; a signed-in session the server (hidden until it has answered).
  const setupDone = server ? (serverSetup.status === 'ready' ? serverSetup.progress.done : null) : data.setupStepsDone
  const showSetup = setupDone !== null && setupDone < SETUP_STEPS.total && canOpen('/admin/setup')
  const setupBanner = showSetup && <SetupBanner done={setupDone} total={SETUP_STEPS.total} />
  const schoolName = serverName ?? school.name

  const quickActionsMenu = quickActions.length > 0 && (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        {/* Outline beside "Collect fees", which is the page's primary action when shown. */}
        <Button variant={showCollectFees ? 'outline' : 'default'}>
          Quick actions
          <ChevronDown />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-48">
        {quickActions.map((q) => (
          <DropdownMenuItem key={q.label} onSelect={() => navigate(q.to)}>
            <q.icon />
            {q.label}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  )

  // ── Attendance by class: unmarked sections first, then class order ──
  const registers = getSchoolRegisters()
  const unmarked = registers.filter((r) => r.present == null)
  const marked = registers.filter((r) => r.present != null)
  const rows = [...unmarked, ...marked]
  const presentTotal = marked.reduce((s, r) => s + (r.present ?? 0), 0)
  const markedTotal = marked.reduce((s, r) => s + r.total, 0)
  const canMark = canOpen('/admin/attendance')

  const registerColumns: Column<SchoolRegisterRow>[] = [
    { id: 'section', header: 'Section', accessor: (r) => r.label, sortable: true, width: '88px', cell: (r) => <span className="font-semibold">{r.label}</span> },
    {
      id: 'markedBy',
      header: 'Marked by',
      accessor: (r) => r.markedBy ?? r.classTeacher,
      sortable: true,
      cell: (r) => {
        if (r.present != null) {
          return (
            <span className="text-ink">
              {r.markedBy}
              {r.markedAt && <span className="text-ink3"> · {formatTime(r.markedAt)}</span>}
            </span>
          )
        }
        const onLeave = r.classTeacherId && getStaffToday(r.classTeacherId)?.status === 'leave'
        return (
          <span className="text-ink2">
            {r.classTeacher}
            <span className="text-ink3"> · {onLeave ? 'on leave today' : 'class teacher'}</span>
          </span>
        )
      },
    },
    {
      id: 'present',
      header: 'Present',
      align: 'right',
      accessor: (r) => r.present,
      sortable: true,
      cell: (r) => (
        <span className="tabular-nums">
          <span className="font-semibold text-ink">{r.present ?? '—'}</span>
          <span className="text-ink3">/{r.total}</span>
        </span>
      ),
    },
    {
      id: 'pct',
      header: '%',
      align: 'right',
      accessor: (r) => (r.present == null ? null : r.present / r.total),
      sortable: true,
      cell: (r) => <span className="tabular-nums">{r.present == null ? <span className="text-ink3">—</span> : pct(r.present / r.total)}</span>,
    },
    {
      id: 'status',
      header: 'Status',
      cell: (r) => {
        const s = registerStatus(r)
        return (
          <StatusPill variant={s.variant} size="sm">
            {s.label}
          </StatusPill>
        )
      },
    },
    {
      id: 'action',
      header: '',
      align: 'right',
      width: '96px',
      cell: (r) =>
        r.present == null && canMark ? (
          <Link to={registerUrl(r.sectionId)} onClick={(e) => e.stopPropagation()} className="rounded-sm text-sm font-semibold whitespace-nowrap text-role hover:underline">
            Mark now
          </Link>
        ) : null,
    },
  ]

  // ── Syllabus behind schedule ──
  const behind = getSchoolSyllabus().filter((r) => r.gap > 0)
  const syllabusColumns: Column<SyllabusGapRow>[] = [
    {
      id: 'class',
      header: 'Class · subject',
      accessor: (r) => `${sectionLabel(r.sectionId)} ${subjectShort(r.subjectId)}`,
      sortable: true,
      cell: (r) => (
        <span className="font-semibold">
          {sectionLabel(r.sectionId)} · {subjectShort(r.subjectId)}
        </span>
      ),
    },
    { id: 'teacher', header: 'Teacher', accessor: (r) => getStaff(r.teacherId)?.name ?? r.teacherId, sortable: true },
    { id: 'expected', header: 'Expected', align: 'right', accessor: (r) => r.expectedPct, sortable: true, cell: (r) => <span className="text-ink2 tabular-nums">{r.expectedPct}%</span> },
    { id: 'actual', header: 'Actual', align: 'right', accessor: (r) => r.actualPct, sortable: true, cell: (r) => <span className="font-semibold tabular-nums">{r.actualPct}%</span> },
    {
      id: 'gap',
      header: 'Gap',
      accessor: (r) => r.gap,
      sortable: true,
      cell: (r) => (
        <StatusPill variant={gapVariant(r.gap)} size="sm">
          {r.gap}% behind
        </StatusPill>
      ),
    },
  ]

  const alerts = getAttentionAlerts()
  const circulars = getInbox('admin').slice(0, 5)
  // Admissions is a v1.1 module: only the demo school has a funnel to show.
  const showAdmissions = activeModules.adm !== false && !realSchool

  const studentsTile = tileOf(figures.students, (v) => formatNumber(v.count), (v) => `${formatNumber(v.sections)} ${v.sections === 1 ? 'section' : 'sections'}`)
  const attendanceTile = tileOf(
    figures.attendance,
    (v) => (v.rate === null ? '—' : pct(v.rate)),
    (v) => {
      const open = v.sections - v.sectionsMarked
      if (!v.sections) return 'No sections set up yet'
      if (!v.sectionsMarked) return 'No registers marked yet'
      return open ? `${open} ${open === 1 ? 'section' : 'sections'} not marked` : 'All registers marked'
    },
  )
  const staffTile = tileOf(
    figures.staff,
    (v) => (v.rate === null ? '—' : `${v.present}/${v.total}`),
    (v) => (v.rate === null ? (v.total ? 'No check-ins yet today' : 'No staff on ZoCampus yet') : `${pct(v.rate)} present`),
  )
  const syllabusTile = tileOf(
    figures.syllabus,
    (v) => (v.actualPct === null ? '—' : `${v.actualPct}%`),
    (v) => (v.expectedPct === null ? 'No syllabus plans yet' : `Expected ${v.expectedPct}%`),
  )
  const attendanceHidden = figures.attendance.state === 'hidden'
  const syllabusHidden = figures.syllabus.state === 'hidden'

  return (
    <>
      <PageHeader
        title="Dashboard"
        subtitle={`${formatDateLong(today)} · ${schoolName}`}
        actions={
          <>
            {quickActionsMenu}
            {showCollectFees && (
              <Button onClick={() => navigate(COLLECT_FEES_URL)}>
                <ReceiptIndianRupee />
                Collect fees
              </Button>
            )}
          </>
        }
      />

      <div className="flex flex-col gap-6">
        {setupBanner}

        {/* ── Row 1: school-wide numbers ── */}
        <div className="grid grid-cols-2 gap-3 md:grid-cols-3 lg:grid-cols-6">
          <StatTileLight module="stu" label="Students" value={studentsTile.value} sub={studentsTile.sub} onClick={go('/admin/students')} />
          <StatTileLight module="att" label="Attendance today" value={attendanceTile.value} sub={attendanceTile.sub} onClick={go('/admin/attendance')} />
          <StatTileLight module="hr" label="Staff present" value={staffTile.value} sub={staffTile.sub} onClick={go('/admin/staff')} />
          <StatTileLight module="fin" label="Collected today" value={collected ? formatINR(fees.collectedToday) : '—'} sub={collected ? `${formatINRShort(fees.collectedThisMonth)} this month` : 'Not shown for your role'} onClick={go('/admin/fees')} />
          <StatTileLight module="fin" label="Outstanding" value={feeState === 'ready' ? formatINR(fees.outstanding) : '—'} sub={feeState === 'ready' ? `${fees.outstandingStudents} students` : 'Not shown for your role'} onClick={go('/admin/fees')} />
          <StatTileLight module="aca" label="Syllabus" value={syllabusTile.value} sub={syllabusTile.sub} onClick={go('/admin/academics')} />
        </div>

        {/* ── Row 2: attendance by class · needs attention ── */}
        <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
          <SectionCard
            title="Attendance by class"
            aside={registers.length ? `Morning register · ${marked.length} of ${registers.length} marked` : undefined}
            action={canMark && <HeaderLink to="/admin/attendance">Open registers</HeaderLink>}
          >
            {!registers.length ? (
              attendanceHidden ? (
                <EmptyState compact module="att" title={NOT_SHOWN} description="The school has switched Attendance off for your role (Settings → Roles & permissions)." />
              ) : (
                <EmptyState
                  compact
                  module="att"
                  title="No sections yet"
                  description="Each section's morning register shows here once the school's classes and sections are set up."
                  action={canOpen('/admin/setup') ? { label: 'Continue setup', onClick: () => navigate('/admin/setup') } : undefined}
                />
              )
            ) : (
            <DataTable
              label="Attendance by class"
              data={rows}
              columns={registerColumns}
              getRowId={(r) => r.sectionId}
              pagination={false}
              controls={false}
              defaultDensity="dense"
              maxHeight="412px"
              onRowClick={canMark ? (r) => navigate(registerUrl(r.sectionId)) : undefined}
              rowClassName={(r) => (r.present == null ? 'bg-bad/[0.08] hover:bg-bad/[0.12]' : undefined)}
              footerRow={{
                section: 'School',
                markedBy: <span className="font-medium text-ink3">{marked.length} registers marked</span>,
                present: (
                  <span className="tabular-nums">
                    {formatNumber(presentTotal)}
                    <span className="font-medium text-ink3">/{formatNumber(markedTotal)}</span>
                  </span>
                ),
                pct: markedTotal ? <span className="tabular-nums">{pct(presentTotal / markedTotal)}</span> : undefined,
              }}
              className={FLUSH_TABLE}
            />
            )}
          </SectionCard>

          <SectionCard title="Needs attention" aside={alerts.length ? String(alerts.length) : undefined}>
            {alerts.length ? (
              <div className="divide-y divide-line p-1.5">
                {alerts.map((a) => (
                  <AlertRow key={a.kind} wrap status={a.status} title={a.title} meta={a.meta} onClick={go(ALERT_ROUTE[a.kind])} />
                ))}
              </div>
            ) : (
              <EmptyState compact title="Nothing needs attention" description="Alerts for syllabus, attendance, progress updates and fees appear here." />
            )}
          </SectionCard>
        </div>

        {/* ── Row 3: fee collection · syllabus behind ── */}
        <div className="grid items-start gap-6 lg:grid-cols-2">
          {!collected ? (
            <SectionCard title="Fee collection, last 30 days">
              {feeState === 'hidden' ? (
                <EmptyState compact module="fin" title={NOT_SHOWN} description="The school has switched Finance off for your role (Settings → Roles & permissions)." />
              ) : (
                <EmptyState compact module="fin" title="Loading collections" description="The last 30 days of collections appear here." />
              )}
            </SectionCard>
          ) : getFeeCollection(60).total > 0 ? (
            <FeeCollectionCard openTo={canOpen('/admin/fees') ? '/admin/fees' : undefined} />
          ) : (
            <SectionCard title="Fee collection, last 30 days">
              <EmptyState
                compact
                module="fin"
                title="No collections yet"
                description="Shows here once fees are collected on ZoCampus."
                action={canOpen('/admin/fees') ? { label: 'Collect fee', onClick: () => navigate('/admin/fees?tab=counter') } : undefined}
              />
            </SectionCard>
          )}

          <SectionCard
            title="Syllabus behind schedule"
            aside={behind.length ? `${behind.length} class-subjects` : undefined}
            action={canOpen('/admin/academics') && <HeaderLink to="/admin/academics">Open academics</HeaderLink>}
          >
            {behind.length ? (
              <DataTable
                label="Syllabus behind schedule"
                data={behind}
                columns={syllabusColumns}
                getRowId={(r) => r.id}
                pagination={false}
                controls={false}
                onRowClick={canOpen('/admin/academics') ? (r) => navigate(academicsUrl(r)) : undefined}
                className={FLUSH_TABLE}
              />
            ) : syllabusHidden ? (
              <EmptyState compact module="aca" title={NOT_SHOWN} description="The school has switched Academics off for your role (Settings → Roles & permissions)." />
            ) : figures.syllabus.state === 'ready' && figures.syllabus.value.plans === 0 ? (
              <EmptyState
                compact
                module="aca"
                title="No syllabus plans yet"
                description="Classes that fall behind their syllabus plan appear here once plans are on ZoCampus."
                action={canOpen('/admin/academics') ? { label: 'Open academics', onClick: () => navigate('/admin/academics') } : undefined}
              />
            ) : (
              <EmptyState
                compact
                module="aca"
                title="Every class is on schedule"
                description="Classes that fall behind their syllabus plan appear here."
                action={canOpen('/admin/academics') ? { label: 'Open academics', onClick: () => navigate('/admin/academics') } : undefined}
              />
            )}
          </SectionCard>
        </div>

        {/* ── Row 4: recent circulars · admissions this week ── */}
        <div className={showAdmissions ? 'grid items-start gap-6 lg:grid-cols-2' : 'grid grid-cols-1 gap-6'}>
          <SectionCard title="Recent circulars" action={canOpen('/admin/communication') && <HeaderLink to="/admin/communication?tab=sent">See all</HeaderLink>}>
            {circulars.length ? (
              <RecentCirculars today={todayISO} items={circulars} onOpen={canOpen('/admin/communication') ? (a) => navigate(`/admin/communication?tab=sent&id=${a.id}`) : undefined} />
            ) : (
              <EmptyState
                compact
                module="com"
                title="No circulars sent yet"
                description="Send a circular to parents or staff and its delivery shows here."
                action={canOpen('/admin/communication') ? { label: 'Send circular', onClick: () => navigate('/admin/communication?compose=1') } : undefined}
              />
            )}
          </SectionCard>

          {showAdmissions && (
            <SectionCard title="Admissions this week" aside="From Mon" action={canOpen('/admin/admissions') && <HeaderLink to="/admin/admissions">Open pipeline</HeaderLink>}>
              <AdmissionsFunnel stages={admissionsThisWeek} onOpen={canOpen('/admin/admissions') ? (s) => navigate(`/admin/admissions?stage=${s.stage}`) : undefined} />
            </SectionCard>
          )}
        </div>
      </div>
    </>
  )
}
