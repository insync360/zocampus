import { useNavigate } from 'react-router-dom'
import { useT } from '@/i18n'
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
  const t = useT('parentLearn')
  const c = useT('common')
  const data = useLiveData()
  const navigate = useNavigate()
  const user = useSession((s) => s.currentUser)
  const selectedId = useSession((s) => s.selectedChildId)
  const [rawTab, setTab] = useTabParam<Tab>('homework')
  const tab: Tab = TABS.includes(rawTab) ? rawTab : 'homework'

  const children = user ? getChildrenOf(user.id) : []
  const child = children.find((ch) => ch.id === selectedId) ?? children[0]
  if (!child) {
    return (
      <EmptyState
        title={t('noChildren.title')}
        description={t('noChildren.description')}
        action={{ label: t('noChildren.action'), onClick: () => navigate('/switch') }}
      />
    )
  }

  const pending = getHomework(child.sectionId).filter((h) => h.dueDate >= TODAY_ISO && !data.homeworkDone.includes(`${child.id}:${h.id}`)).length

  return (
    <>
      <PageHeader title={t('title')} subtitle={t('subtitle', { name: fullName(child), class: sectionLabel(child.sectionId), roll: child.rollNo })} />
      <Tabs value={tab} onValueChange={setTab}>
        <TabsList>
          <TabsTrigger value="homework" count={pending || undefined}>
            {c('homework')}
          </TabsTrigger>
          <TabsTrigger value="timetable">{c('timetable')}</TabsTrigger>
          <TabsTrigger value="marks">{c('marks')}</TabsTrigger>
          <TabsTrigger value="reports">{t('tab.reports')}</TabsTrigger>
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
