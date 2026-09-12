import { useSearchParams } from 'react-router-dom'
import { formatDate } from '@/lib/format'
import { countTimetableClashes, getSubstitution, getTeachersAway, TODAY_ISO } from '@/mock'
import { useLiveData } from '@/store'
import { BestOnLarger, PageHeader, Tabs, TabsContent, TabsList, TabsTrigger, useTabParam } from '@/components/app'
import { ClassTimetableTab } from './ClassTimetableTab'
import { SettingsTab } from './SettingsTab'
import { SubstitutionsTab } from './SubstitutionsTab'
import { TeacherTimetableTab } from './TeacherTimetableTab'
import { weekStart } from './plan'

/** /admin/timetable: Class timetable | Teacher timetable | Substitutions | Settings (?tab=, ?section=, ?teacher=). */
export default function AdminTimetable() {
  const data = useLiveData()
  const [tab, setTab] = useTabParam('class')
  const [params, setParams] = useSearchParams()
  const sectionId = params.get('section') ?? 'sec-10a'
  const teacherId = params.get('teacher') ?? 'stf-priya'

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

  const needCover = getTeachersAway(TODAY_ISO)
    .flatMap((a) => a.periods)
    .filter((p) => !getSubstitution(TODAY_ISO, p.sectionId, p.period)).length
  const onTimetable = new Set(data.timetable.map((t) => t.sectionId)).size
  const clashes = countTimetableClashes()

  return (
    <>
      <PageHeader
        title="Timetable"
        module="aca"
        subtitle={`Week of ${formatDate(weekStart(0))} · ${onTimetable} ${onTimetable === 1 ? 'section' : 'sections'} on the timetable · ${clashes ? `${clashes} clashes` : 'no clashes'}`}
      />
      <BestOnLarger what="The timetable builder puts a whole week and the teacher workload side by side." />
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
          <TeacherTimetableTab teacherId={teacherId} onTeacher={(id) => go({ teacher: id })} onOpenClass={(id) => go({ tab: 'class', section: id })} />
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
