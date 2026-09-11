import { useNavigate } from 'react-router-dom'
import { fullName, getChildrenOf, getHomework, sectionLabel, TODAY_ISO } from '@/mock'
import { useLiveData, useSession } from '@/store'
import { EmptyState, PageHeader, Tabs, TabsContent, TabsList, TabsTrigger, useTabParam } from '@/components/app'
import { HomeworkTab } from './HomeworkTab'
import { TimetableTab } from './TimetableTab'
import { MarksTab } from './MarksTab'
import { ReportsTab } from './ReportsTab'

const TABS = ['homework', 'timetable', 'marks', 'reports'] as const
type Tab = (typeof TABS)[number]

/** /parent/learning: Homework | Timetable | Marks | Reports for the selected child. ?tab= selects the tab. */
export default function ParentLearning() {
  const data = useLiveData()
  const navigate = useNavigate()
  const user = useSession((s) => s.currentUser)
  const selectedId = useSession((s) => s.selectedChildId)
  const [rawTab, setTab] = useTabParam<Tab>('homework')
  const tab: Tab = TABS.includes(rawTab) ? rawTab : 'homework'

  const children = user ? getChildrenOf(user.id) : []
  const child = children.find((c) => c.id === selectedId) ?? children[0]
  if (!child) {
    return (
      <EmptyState
        title="No children linked yet"
        description="Ask the school office to link your child to this account."
        action={{ label: 'Switch role', onClick: () => navigate('/switch') }}
      />
    )
  }

  const pending = getHomework(child.sectionId).filter((h) => h.dueDate >= TODAY_ISO && !data.homeworkDone.includes(`${child.id}:${h.id}`)).length

  return (
    <>
      <PageHeader title="Learning" subtitle={`${fullName(child)} · Class ${sectionLabel(child.sectionId)} · Roll ${child.rollNo}`} />
      <Tabs value={tab} onValueChange={setTab}>
        <TabsList>
          <TabsTrigger value="homework" count={pending || undefined}>
            Homework
          </TabsTrigger>
          <TabsTrigger value="timetable">Timetable</TabsTrigger>
          <TabsTrigger value="marks">Marks</TabsTrigger>
          <TabsTrigger value="reports">Reports</TabsTrigger>
        </TabsList>
        {/* key={child.id} resets each tab's local selection when the child changes. */}
        <TabsContent value="homework">
          <HomeworkTab key={child.id} child={child} />
        </TabsContent>
        <TabsContent value="timetable">
          <TimetableTab key={child.id} child={child} />
        </TabsContent>
        <TabsContent value="marks">
          <MarksTab key={child.id} child={child} />
        </TabsContent>
        <TabsContent value="reports">
          <ReportsTab key={child.id} child={child} />
        </TabsContent>
      </Tabs>
    </>
  )
}
