import { useNavigate, useSearchParams } from 'react-router-dom'
import { fullName, getChildrenOf, getInboxFor, getQueriesFor, sectionLabel } from '@/mock'
import { useLiveData, useSession } from '@/store'
import { EmptyState, PageHeader, Tabs, TabsContent, TabsList, TabsTrigger, useTabParam } from '@/components/app'
import { CircularsTab } from './CircularsTab'
import { MessagesTab } from './MessagesTab'
import { CalendarTab } from './CalendarTab'
import { GalleryTab } from './GalleryTab'
import { QueriesTab } from './QueriesTab'

const TABS = ['circulars', 'messages', 'calendar', 'gallery', 'queries'] as const
type Tab = (typeof TABS)[number]

/**
 * /parent/inbox: Circulars | Messages | Calendar | Gallery | My queries. ?tab= picks the tab;
 * ?to=<staffId> opens that teacher's thread; ?date=YYYY-MM-DD opens the calendar on that day.
 */
export default function ParentInbox() {
  useLiveData()
  const navigate = useNavigate()
  const [params] = useSearchParams()
  const user = useSession((s) => s.currentUser)
  const selectedId = useSession((s) => s.selectedChildId)
  const [rawTab, setTab] = useTabParam<Tab>('circulars')
  const tab: Tab = TABS.includes(rawTab) ? rawTab : 'circulars'

  const children = user ? getChildrenOf(user.id) : []
  const child = children.find((c) => c.id === selectedId) ?? children[0]
  if (!user || !child) {
    return (
      <EmptyState
        title="No children linked yet"
        description="Ask the school office to link your child to this account."
        action={{ label: 'Switch role', onClick: () => navigate('/switch') }}
      />
    )
  }

  const unread = getInboxFor(child.id).filter((a) => a.unread).length
  const openQueries = getQueriesFor(user.id).filter((q) => q.status !== 'resolved').length

  return (
    <>
      <PageHeader title="Inbox" subtitle={`${fullName(child)} · Class ${sectionLabel(child.sectionId)}`} />
      <Tabs value={tab} onValueChange={setTab}>
        <TabsList>
          <TabsTrigger value="circulars" count={unread || undefined}>
            Circulars
          </TabsTrigger>
          <TabsTrigger value="messages">Messages</TabsTrigger>
          <TabsTrigger value="calendar">Calendar</TabsTrigger>
          <TabsTrigger value="gallery">Gallery</TabsTrigger>
          <TabsTrigger value="queries" count={openQueries || undefined}>
            My queries
          </TabsTrigger>
        </TabsList>
        {/* key={child.id} resets each tab's local selection when the child changes. */}
        <TabsContent value="circulars">
          <CircularsTab key={child.id} child={child} />
        </TabsContent>
        <TabsContent value="messages">
          <MessagesTab key={child.id} child={child} guardianId={user.id} initialStaffId={params.get('to')} />
        </TabsContent>
        <TabsContent value="calendar">
          <CalendarTab key={child.id} child={child} initialDate={params.get('date')} />
        </TabsContent>
        <TabsContent value="gallery">
          <GalleryTab />
        </TabsContent>
        <TabsContent value="queries">
          <QueriesTab guardianId={user.id} children={children} defaultChildId={child.id} />
        </TabsContent>
      </Tabs>
    </>
  )
}
