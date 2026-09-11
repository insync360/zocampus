import { formatDate, parseISODate } from '@/lib/format'
import { getStaff, getSubject, getTeacherTimetable, sectionLabel, sections } from '@/mock'
import { useLiveData, useSession } from '@/store'
import { Avatar, PageHeader, Tabs, TabsContent, TabsList, TabsTrigger, useTabParam } from '@/components/app'
import PlaceholderPage from '@/pages/PlaceholderPage'
import { ClaimsTab } from './ClaimsTab'
import { LeaveTab } from './LeaveTab'
import { MyTimetable } from './MyTimetable'
import { PayslipsTab } from './PayslipsTab'

const TABS = ['leave', 'payslips', 'claims', 'timetable'] as const
type Tab = (typeof TABS)[number]

/** /staff/me (?tab=leave|payslips|claims|timetable): the signed-in staff member's profile, leave, pay, claims and week. */
export default function StaffMe() {
  const role = useSession((s) => s.currentRole)
  return role === 'teacher' || role === 'staff' ? <MePage /> : <PlaceholderPage />
}

function MePage() {
  useLiveData()
  const user = useSession((s) => s.currentUser)
  const [rawTab, setTab] = useTabParam<Tab>('leave')
  const person = getStaff(user?.id ?? '')
  if (!person) return null

  const hasTimetable = getTeacherTimetable(person.id).length > 0
  const tabs: readonly Tab[] = hasTimetable ? TABS : TABS.filter((t) => t !== 'timetable')
  const tab: Tab = tabs.includes(rawTab) ? rawTab : 'leave'
  const ownClass = sections.find((s) => s.classTeacherId === person.id)
  const subjects = person.subjectIds.map((id) => getSubject(id)?.shortName ?? getSubject(id)?.name).filter(Boolean)
  const headline = [subjects.length ? subjects.join(', ') : person.designation, ownClass && `Class teacher ${sectionLabel(ownClass.id)}`].filter(Boolean).join(' · ')

  return (
    <>
      <PageHeader module="hr" title="Me" subtitle="Your leave, payslips, claims and timetable" />

      <section aria-label="Profile" className="mb-6 flex flex-wrap items-center gap-5 rounded-card border border-line bg-paper p-5">
        <Avatar name={person.name} size="xl" />
        <div className="min-w-0 flex-1">
          <h2 className="text-xl font-bold text-ink">{person.name}</h2>
          <p className="text-sm text-ink2">{headline}</p>
          <p className="mt-1 text-xs text-ink3">
            Employee ID {person.employeeId} · {person.designation} · Joined {formatDate(parseISODate(person.joiningDate), { year: true })}
          </p>
        </div>
        <dl className="flex gap-8 text-sm">
          <div>
            <dt className="text-xs font-semibold text-ink3">Attendance</dt>
            <dd className="mt-0.5 text-lg font-bold text-ink tabular-nums">{person.attendancePct}%</dd>
          </div>
          {person.sectionIds.length > 0 && (
            <div>
              <dt className="text-xs font-semibold text-ink3">Classes</dt>
              <dd className="mt-0.5 text-lg font-bold text-ink">{person.sectionIds.map(sectionLabel).join(', ')}</dd>
            </div>
          )}
        </dl>
      </section>

      <Tabs value={tab} onValueChange={setTab}>
        <TabsList>
          <TabsTrigger value="leave">Leave</TabsTrigger>
          <TabsTrigger value="payslips">Payslips</TabsTrigger>
          <TabsTrigger value="claims">Claims</TabsTrigger>
          {hasTimetable && <TabsTrigger value="timetable">Timetable</TabsTrigger>}
        </TabsList>
        <TabsContent value="leave">
          <LeaveTab staffId={person.id} />
        </TabsContent>
        <TabsContent value="payslips">
          <PayslipsTab staffId={person.id} />
        </TabsContent>
        <TabsContent value="claims">
          <ClaimsTab staffId={person.id} />
        </TabsContent>
        {hasTimetable && (
          <TabsContent value="timetable">
            <MyTimetable teacherId={person.id} />
          </TabsContent>
        )}
      </Tabs>
    </>
  )
}
