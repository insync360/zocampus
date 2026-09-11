import { useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { TODAY_ISO } from '@/mock'
import { useLiveData } from '@/store'
import { PageHeader, Tabs, TabsContent, TabsList, TabsTrigger, useTabParam } from '@/components/app'
import { AdminOnly } from '../academics/academicsUi'
import { markFresh } from './commsUi'
import { ComposeTab, type ComposeSeed } from './ComposeTab'
import { ConsoleQueries } from './ConsoleQueries'
import { EventsCalendar } from './EventsCalendar'
import { PtmTab } from './PtmTab'
import { SentTab } from './SentTab'
import { TemplatesTab } from './TemplatesTab'

const TABS = ['compose', 'sent', 'templates', 'calendar', 'ptm', 'queries'] as const
type Tab = (typeof TABS)[number]

/**
 * /admin/communication (?tab=compose|sent|templates|calendar|ptm|queries). The dashboard links ?compose=1 (Send circular)
 * and ?tab=sent&id=<announcementId> (a recent circular).
 */
export default function AdminCommunication() {
  return (
    <AdminOnly>
      <CommunicationPage />
    </AdminOnly>
  )
}

function CommunicationPage() {
  const data = useLiveData()
  const [params, setParams] = useSearchParams()
  const [rawTab, setTab] = useTabParam<Tab>('compose')
  const tab: Tab = (TABS as readonly string[]).includes(rawTab) ? rawTab : 'compose'
  const [seed, setSeed] = useState<ComposeSeed>()

  const openQueries = data.queries.filter((q) => q.status !== 'resolved').length
  const thisMonth = data.announcements.filter((a) => a.sentAt.startsWith(TODAY_ISO.slice(0, 7))).length

  function showSent(id: string) {
    markFresh(id)
    setParams(new URLSearchParams({ tab: 'sent' }))
  }

  function useTemplate(templateId: string) {
    setSeed((s) => ({ templateId, nonce: (s?.nonce ?? 0) + 1 }))
    setParams(new URLSearchParams({ tab: 'compose' }))
  }

  return (
    <>
      <PageHeader
        title="Communication"
        module="com"
        subtitle={`${thisMonth} circulars this month · ${data.scheduledCirculars.length} scheduled · ${openQueries} open parent ${openQueries === 1 ? 'query' : 'queries'}`}
      />
      <Tabs value={tab} onValueChange={(v) => setTab(v as Tab)}>
        <TabsList>
          <TabsTrigger value="compose">Compose</TabsTrigger>
          <TabsTrigger value="sent" count={data.scheduledCirculars.length || undefined}>
            Sent
          </TabsTrigger>
          <TabsTrigger value="templates">Templates</TabsTrigger>
          <TabsTrigger value="calendar">Calendar</TabsTrigger>
          <TabsTrigger value="ptm">PTM</TabsTrigger>
          <TabsTrigger value="queries" count={openQueries || undefined}>
            Queries
          </TabsTrigger>
        </TabsList>
        <TabsContent value="compose">
          <ComposeTab seed={seed} focusTitle={params.get('compose') === '1'} onSent={showSent} />
        </TabsContent>
        <TabsContent value="sent">
          <SentTab />
        </TabsContent>
        <TabsContent value="templates">
          <TemplatesTab onUse={useTemplate} />
        </TabsContent>
        <TabsContent value="calendar">
          <EventsCalendar />
        </TabsContent>
        <TabsContent value="ptm">
          <PtmTab />
        </TabsContent>
        <TabsContent value="queries">
          <ConsoleQueries />
        </TabsContent>
      </Tabs>
    </>
  )
}
