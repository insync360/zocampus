import { formatDate, parseISODate } from '@/lib/format'
import { useT } from '@/i18n'
import { getStaff, getSubject, getTeacherTimetable, sectionLabel, sections } from '@/mock'
import { useLiveData, useSession } from '@/store'
import { Avatar, PageHeader, Tabs, TabsContent, TabsList, TabsTrigger, useTabParam } from '@/components/app'
import PlaceholderPage from '@/pages/PlaceholderPage'
import { LoadGate } from '@/data/LoadGate'
import { useMyTimetableLoader } from '@/data/timetable/loaders'
import { combineLoaders } from '@/data/loader'
import { useMyHrLoader } from '@/data/hr/loaders'
import { useMyPayslipsLoader } from '@/data/payroll/loaders'
import { ClaimsTab } from './ClaimsTab'
import { LeaveTab } from './LeaveTab'
import { MyTimetable } from './MyTimetable'
import { PayslipsTab } from './PayslipsTab'

const TABS = ['leave', 'payslips', 'claims', 'timetable'] as const
type Tab = (typeof TABS)[number]

/** /staff/me (?tab=leave|payslips|claims|timetable): the signed-in staff member's profile, leave, pay, claims and week. */
export default function StaffMe() {
  const role = useSession((s) => s.currentRole)
  // A teacher's week comes from the API in a real session (whether to show the Timetable tab depends on it).
  const timetable = useMyTimetableLoader()
  // Prompt 28: their own leave (balances, requests, the calendar days are counted on) and claims.
  const hr = useMyHrLoader()
  // Prompt 29: their own published payslips.
  const payslips = useMyPayslipsLoader()
  return role === 'teacher' || role === 'staff' ? (
    <LoadGate loader={combineLoaders(timetable, hr, payslips)}>
      <MePage />
    </LoadGate>
  ) : (
    <PlaceholderPage />
  )
}

function MePage() {
  useLiveData()
  const t = useT('me')
  const c = useT('common')
  const user = useSession((s) => s.currentUser)
  const [rawTab, setTab] = useTabParam<Tab>('leave')
  const person = getStaff(user?.id ?? '')
  if (!person) return null

  const hasTimetable = getTeacherTimetable(person.id).length > 0
  const tabs: readonly Tab[] = hasTimetable ? TABS : TABS.filter((t) => t !== 'timetable')
  const tab: Tab = tabs.includes(rawTab) ? rawTab : 'leave'
  const ownClass = sections.find((s) => s.classTeacherId === person.id)
  const subjects = person.subjectIds.map((id) => getSubject(id)?.shortName ?? getSubject(id)?.name).filter(Boolean)
  const headline = [subjects.length ? subjects.join(', ') : person.designation, ownClass && t('profile.classTeacher', { section: sectionLabel(ownClass.id) })]
    .filter(Boolean)
    .join(' · ')

  return (
    <>
      <PageHeader module="hr" title={t('title')} subtitle={t('subtitle')} />

      <section aria-label={t('profile.aria')} className="mb-6 flex flex-wrap items-center gap-5 rounded-card border border-line bg-paper p-5">
        <Avatar name={person.name} size="xl" />
        <div className="min-w-0 flex-1">
          <h2 className="text-xl font-bold text-ink">{person.name}</h2>
          <p className="text-sm text-ink2">{headline}</p>
          <p className="mt-1 text-xs text-ink3">
            {/* Someone only HR's responses named has no joining date here: the line leaves it out. */}
            {person.joiningDate
              ? t('profile.meta', { id: person.employeeId, designation: person.designation, date: formatDate(parseISODate(person.joiningDate), { year: true }) })
              : t('profile.metaNoDate', { id: person.employeeId, designation: person.designation })}
          </p>
        </div>
        <dl className="flex flex-wrap gap-x-8 gap-y-2 text-sm">
          <div>
            <dt className="text-xs font-semibold text-ink3">{c('attendance')}</dt>
            <dd className="mt-0.5 text-lg font-bold text-ink tabular-nums">{person.attendanceDays === 0 ? '—' : `${person.attendancePct}%`}</dd>
          </div>
          {person.sectionIds.length > 0 && (
            <div>
              <dt className="text-xs font-semibold text-ink3">{t('profile.classes')}</dt>
              <dd className="mt-0.5 text-lg font-bold text-ink">{person.sectionIds.map(sectionLabel).join(', ')}</dd>
            </div>
          )}
        </dl>
      </section>

      <Tabs value={tab} onValueChange={setTab}>
        <TabsList>
          <TabsTrigger value="leave">{t('tabs.leave')}</TabsTrigger>
          <TabsTrigger value="payslips">{t('tabs.payslips')}</TabsTrigger>
          <TabsTrigger value="claims">{t('tabs.claims')}</TabsTrigger>
          {hasTimetable && <TabsTrigger value="timetable">{c('timetable')}</TabsTrigger>}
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
