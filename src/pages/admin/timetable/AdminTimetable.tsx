import { useNavigate, useSearchParams } from 'react-router-dom'
import { formatDate } from '@/lib/format'
import { countTimetableClashes, getSubstitution, getTeachersAway, getTimetable, getTimetableSections, getTimetableTeachers, getTimetableToday } from '@/mock'
import { useLiveData } from '@/store'
import { BestOnLarger, EmptyState, PageHeader, Tabs, TabsContent, TabsList, TabsTrigger, useTabParam, ViewOnlyNote } from '@/components/app'
import { LoadGate } from '@/data/LoadGate'
import { consoleRange, useAdminTimetableLoader } from '@/data/timetable/loaders'
import { useStaffAwayStatus } from '@/data/hr/loaders'
import { ClassTimetableTab } from './ClassTimetableTab'
import { SettingsTab } from './SettingsTab'
import { SubstitutionsTab } from './SubstitutionsTab'
import { TeacherTimetableTab } from './TeacherTimetableTab'
import { weekStart } from './plan'

/** /admin/timetable: Class timetable | Teacher timetable | Substitutions | Settings (?tab=, ?section=, ?teacher=). */
export default function AdminTimetable() {
  const loader = useAdminTimetableLoader()
  return (
    <LoadGate loader={loader}>
      <AdminTimetableScreen />
    </LoadGate>
  )
}

function AdminTimetableScreen() {
  useLiveData()
  // Prompt 28: who is on approved leave over the weeks the console shows (the away list), without holding up the page;
  // a role that may not read HR gets an empty list.
  const awayRange = consoleRange()
  useStaffAwayStatus(awayRange.from, awayRange.to)
  const navigate = useNavigate()
  const [tab, setTab] = useTabParam('class')
  const [params, setParams] = useSearchParams()
  // The demo opens on 10-A and Priya; a real school on its first section and teacher.
  const sectionList = getTimetableSections()
  const teachers = getTimetableTeachers()
  const sectionId = params.get('section') ?? (sectionList.some((s) => s.id === 'sec-10a') ? 'sec-10a' : sectionList[0]?.id)
  const teacherId = params.get('teacher') ?? (teachers.some((t) => t.id === 'stf-priya') ? 'stf-priya' : teachers[0]?.id)

  const go = (changes: Record<string, string | undefined>) =>
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev)
        for (const [k, v] of Object.entries(changes)) {
          if (v) next.set(k, v)
          else next.delete(k)
        }
        return next
      },
      { replace: true },
    )

  const today = getTimetableToday()
  const needCover = getTeachersAway(today)
    .flatMap((a) => a.periods)
    .filter((p) => !getSubstitution(today, p.sectionId, p.period)).length
  const onTimetable = new Set(getTimetable().map((t) => t.sectionId)).size
  const clashes = countTimetableClashes()

  if (!sectionId) {
    // A school with no classes this year has nothing to build yet.
    return (
      <>
        <PageHeader title="Timetable" module="aca" subtitle="No classes set up for this year yet" />
        <EmptyState
          module="aca"
          title="Set up classes first"
          description="The timetable is built section by section. Add this year's classes and sections in Setup, then come back to build the week."
          action={{ label: 'Open setup', onClick: () => navigate('/admin/setup') }}
        />
      </>
    )
  }

  return (
    <>
      <PageHeader
        title="Timetable"
        module="aca"
        subtitle={`Week of ${formatDate(weekStart(0))} · ${onTimetable} ${onTimetable === 1 ? 'section' : 'sections'} on the timetable · ${clashes ? `${clashes} clashes` : 'no clashes'}`}
      />
      <BestOnLarger what="The timetable builder puts a whole week and the teacher workload side by side." />
      <ViewOnlyNote action="timetable.edit" what="the timetable" />
      <Tabs value={tab} onValueChange={setTab}>
        <TabsList>
          <TabsTrigger value="class">Class timetable</TabsTrigger>
          <TabsTrigger value="teacher">Teacher timetable</TabsTrigger>
          <TabsTrigger value="substitutions" count={needCover || undefined}>
            Substitutions
          </TabsTrigger>
          <TabsTrigger value="settings">Settings</TabsTrigger>
        </TabsList>
        <TabsContent value="class">
          <ClassTimetableTab
            sectionId={sectionId}
            onSection={(id) => go({ section: id })}
            onOpenTeacher={(id) => go({ tab: 'teacher', teacher: id })}
            onOpenSettings={(id) => go({ tab: 'settings', section: id })}
          />
        </TabsContent>
        <TabsContent value="teacher">
          {teacherId ? (
            <TeacherTimetableTab teacherId={teacherId} onTeacher={(id) => go({ teacher: id })} onOpenClass={(id) => go({ tab: 'class', section: id })} />
          ) : (
            <EmptyState
              module="aca"
              title="No teachers yet"
              description="Teaching staff appear here once they're added in Staff. Then choose who teaches each subject in Settings."
              action={{ label: 'Add staff', onClick: () => navigate('/admin/staff?add=1') }}
            />
          )}
        </TabsContent>
        <TabsContent value="substitutions">
          <SubstitutionsTab onOpenClass={(id) => go({ tab: 'class', section: id })} />
        </TabsContent>
        <TabsContent value="settings">
          <SettingsTab key={sectionId} focusSectionId={sectionId} />
        </TabsContent>
      </Tabs>
    </>
  )
}
