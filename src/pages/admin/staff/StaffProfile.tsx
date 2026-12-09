import { Link, useNavigate, useParams } from 'react-router-dom'
import { ArrowLeft } from 'lucide-react'
import { formatDate, parseISODate } from '@/lib/format'
import { getStaff, getStaffLeaveRequests, getStaffProfile, isNewStaff } from '@/mock'
import { useLiveData } from '@/store'
import { LoadGate } from '@/data/LoadGate'
import { useStaffProfileLoader } from '@/data/people/loaders'
import { useStaffFiguresStatus } from '@/data/dashboards/loaders'
import { useHrOfficeStatus } from '@/data/hr/loaders'
import { Avatar, EmptyState, PageHeader, StatusPill, Tabs, TabsContent, TabsList, TabsTrigger, useTabParam } from '@/components/app'
import { AttendanceTab, DocumentsTab, OverviewTab, StaffLeaveTab } from './StaffTabsA'
import { AppraisalTab, PayrollTab, TimetableTab } from './StaffTabsB'
import { EMPLOYMENT_STATUS, useStaffNameLoads, yearsOfService } from './staffUi'

const TABS = [
  ['overview', 'Overview'],
  ['documents', 'Documents'],
  ['attendance', 'Attendance'],
  ['leave', 'Leave'],
  ['timetable', 'Timetable & workload'],
  ['payroll', 'Payroll'],
  ['appraisal', 'Appraisal'],
] as const

/** /admin/staff/:id: a staff member's file, in tabs (?tab=). HR and payroll screens link here. */
export default function StaffProfile() {
  const { id = '' } = useParams()
  const loader = useStaffProfileLoader(id)
  return (
    <LoadGate loader={loader}>
      <StaffProfileScreen id={id} />
    </LoadGate>
  )
}

function StaffProfileScreen({ id }: { id: string }) {
  useLiveData()
  // Prompt 27: this year's attendance figure from the API (fills in when it arrives).
  useStaffFiguresStatus()
  // Prompt 28: the school's leave requests and balances (this person's Leave tab), without holding up the page.
  useHrOfficeStatus()
  // The Teaches card's names (the school's sections, the timetable's subjects), without holding up the page, each
  // only when the role may read it.
  useStaffNameLoads()
  const navigate = useNavigate()
  const [tab, setTab] = useTabParam('overview')
  const member = getStaff(id)
  const profile = getStaffProfile(id)

  if (!member) {
    return (
      <>
        <PageHeader title="Staff member not found" back={{ to: '/admin/staff', label: 'Staff' }} />
        <EmptyState module="hr" title="This person isn't on ZoCampus" description="The link may be wrong. Find them in the staff list." action={{ label: 'Back to staff', onClick: () => navigate('/admin/staff') }} />
      </>
    )
  }

  const years = yearsOfService(member.joiningDate)
  const pending = getStaffLeaveRequests(member.id).filter((r) => r.status === 'pending').length
  const facts: [string, string][] = [
    ['Employee ID', member.employeeId],
    ['Department', member.department],
    ['Type', member.type === 'teaching' ? 'Teaching' : 'Non-teaching'],
    ['Joined', `${formatDate(parseISODate(member.joiningDate), { year: true })}${years > 0 ? ` · ${years} ${years === 1 ? 'year' : 'years'}` : ''}`],
  ]

  return (
    <>
      <Link to="/admin/staff" className="mb-3 inline-flex items-center gap-1 rounded-sm text-sm font-medium text-ink3 hover:text-ink">
        <ArrowLeft className="size-4" aria-hidden />
        Staff
      </Link>

      <section aria-label="Staff member" className="mb-6 flex flex-wrap items-center gap-5 rounded-card bg-hr-tint px-6 py-5 ring-1 ring-hr/20 ring-inset">
        <Avatar name={member.name} size="xl" />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-2xl font-bold tracking-tight text-ink">{member.name}</h1>
            {isNewStaff(member.id) && <StatusPill variant="good">New</StatusPill>}
            {profile && <StatusPill variant={EMPLOYMENT_STATUS[profile.status]}>{profile.status}</StatusPill>}
          </div>
          <p className="text-sm font-medium text-ink2">{member.designation}</p>
          <dl className="mt-2 flex flex-wrap gap-x-6 gap-y-1 text-sm">
            {facts.map(([k, v]) => (
              <div key={k} className="flex gap-1.5">
                <dt className="text-ink3">{k}</dt>
                <dd className="font-semibold text-ink tabular-nums">{v}</dd>
              </div>
            ))}
          </dl>
        </div>
      </section>

      <Tabs value={tab} onValueChange={setTab}>
        <TabsList className="overflow-x-auto">
          {TABS.map(([value, label]) => (
            <TabsTrigger key={value} value={value} count={value === 'leave' && pending ? pending : undefined}>
              {label}
            </TabsTrigger>
          ))}
        </TabsList>
        <TabsContent value="overview">
          <OverviewTab member={member} onOpenTab={setTab} />
        </TabsContent>
        <TabsContent value="documents">
          <DocumentsTab member={member} />
        </TabsContent>
        <TabsContent value="attendance">
          <AttendanceTab member={member} />
        </TabsContent>
        <TabsContent value="leave">
          <StaffLeaveTab member={member} />
        </TabsContent>
        <TabsContent value="timetable">
          <TimetableTab member={member} />
        </TabsContent>
        <TabsContent value="payroll">
          <PayrollTab member={member} />
        </TabsContent>
        <TabsContent value="appraisal">
          <AppraisalTab member={member} />
        </TabsContent>
      </Tabs>
    </>
  )
}
