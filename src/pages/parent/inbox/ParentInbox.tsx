import { useNavigate, useSearchParams } from 'react-router-dom'
import { useT } from '@/i18n'
import { fullName, getChildrenOf, getInboxFor, getQueriesFor, sectionLabel } from '@/mock'
import { useLiveData, useSession } from '@/store'
import { EmptyState, PageHeader, Tabs, TabsContent, TabsList, TabsTrigger, useTabParam } from '@/components/app'
import { LoadGate } from '@/data/LoadGate'
import { combineLoaders } from '@/data/loader'
import { useCalendarLoader, useInboxLoader } from '@/data/comms/loaders'
import { useParentThreadsLoader } from '@/data/threads/loaders'
import { CircularsTab } from './CircularsTab'
import { MessagesTab } from './MessagesTab'
import { CalendarTab } from './CalendarTab'
import { GalleryTab } from './GalleryTab'
import { QueriesTab } from './QueriesTab'

const TABS = ['circulars', 'messages', 'calendar', 'gallery', 'queries'] as const
type Tab = (typeof TABS)[number]

/**
 * /parent/inbox: Circulars | Messages | Calendar | Gallery | My queries. ?tab= picks the tab;
 * ?to=<staffId> opens that teacher's thread; ?date=YYYY-MM-DD opens the calendar on that day; ?id= opens a circular.
 * Prompt 22: the circulars and the calendar come from the API in a real session; Prompt 23: messages, queries and PTMs.
 */
export default function ParentInbox() {
  const loader = combineLoaders(useInboxLoader(), useCalendarLoader(), useParentThreadsLoader())
  return (
    <LoadGate loader={loader}>
      <ParentInboxPage />
    </LoadGate>
  )
}

function ParentInboxPage() {
  const t = useT('parentInbox')
  useLiveData()
  const navigate = useNavigate()
  const [params] = useSearchParams()
  const user = useSession((s) => s.currentUser)
  const selectedId = useSession((s) => s.selectedChildId)
  const [rawTab, setTab] = useTabParam<Tab>('circulars')
  const tab: Tab = TABS.includes(rawTab) ? rawTab : 'circulars'

  const children = user ? getChildrenOf(user.id) : []
  const child = children.find((ch) => ch.id === selectedId) ?? children[0]
  if (!user || !child) {
    return (
      <EmptyState
        title={t('noChildren.title')}
        description={t('noChildren.description')}
        action={{ label: t('noChildren.action'), onClick: () => navigate('/switch') }}
      />
    )
  }

  const unread = getInboxFor(child.id).filter((a) => a.unread).length
  const openQueries = getQueriesFor(user.id).filter((q) => q.status !== 'resolved').length

  return (
    <>
      <PageHeader title={t('title')} subtitle={t('subtitle', { name: fullName(child), class: sectionLabel(child.sectionId) })} />
      <Tabs value={tab} onValueChange={setTab}>
        <TabsList>
          <TabsTrigger value="circulars" count={unread || undefined}>
            {t('tab.circulars')}
          </TabsTrigger>
          <TabsTrigger value="messages">{t('tab.messages')}</TabsTrigger>
          <TabsTrigger value="calendar">{t('tab.calendar')}</TabsTrigger>
          <TabsTrigger value="gallery">{t('tab.gallery')}</TabsTrigger>
          <TabsTrigger value="queries" count={openQueries || undefined}>
            {t('tab.queries')}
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
          <GalleryTab key={child.id} childId={child.id} childName={child.firstName} />
        </TabsContent>
        <TabsContent value="queries">
          <QueriesTab guardianId={user.id} children={children} defaultChildId={child.id} />
        </TabsContent>
      </Tabs>
    </>
  )
}
