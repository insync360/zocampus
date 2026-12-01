import { useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { getQueryTickets, getScheduledCirculars, getSentCirculars } from '@/mock'
import { useLiveData } from '@/store'
import { LoadGate } from '@/data/LoadGate'
import { useConsoleCommsLoader } from '@/data/comms/loaders'
import { combineLoaders } from '@/data/loader'
import { useConsoleThreadsLoader } from '@/data/threads/loaders'
import { attendanceToday } from '@/data/attendance/today'
import { PageHeader, Tabs, TabsContent, TabsList, TabsTrigger, useTabParam, ViewOnlyNote } from '@/components/app'
import { useCan } from '@/lib/permissions'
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
      <ConsoleCommunication />
    </AdminOnly>
  )
}

/** Prompt 22: the circulars, templates, sections and calendar from the API in a real session; Prompt 23: PTMs and queries. */
function ConsoleCommunication() {
  const loader = combineLoaders(useConsoleCommsLoader(), useConsoleThreadsLoader())
  return (
    <LoadGate loader={loader}>
      <CommunicationPage />
    </LoadGate>
  )
}

function CommunicationPage() {
  useLiveData()
  const [params, setParams] = useSearchParams()
  // A role with View only reads what was sent; composing is the office's and the principal's.
  const canSend = useCan('communication.circulars.manage')
  const home: Tab = canSend ? 'compose' : 'sent'
  const [rawTab, setTab] = useTabParam<Tab>(home)
  const tab: Tab = (TABS as readonly string[]).includes(rawTab) && (canSend || rawTab !== 'compose') ? rawTab : home
  const [seed, setSeed] = useState<ComposeSeed>()

  const openQueries = getQueryTickets().filter((t) => t.query.status !== 'resolved').length
  const thisMonth = getSentCirculars().filter((a) => a.sentAt.startsWith(attendanceToday().slice(0, 7))).length
  const scheduledCount = getScheduledCirculars().length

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
        subtitle={`${thisMonth} circulars this month · ${scheduledCount} scheduled · ${openQueries} open parent ${openQueries === 1 ? 'query' : 'queries'}`}
      />
      <ViewOnlyNote action="communication.circulars.manage" what="communication" />
      <Tabs value={tab} onValueChange={(v) => setTab(v as Tab)}>
        <TabsList>
          {canSend && <TabsTrigger value="compose">Compose</TabsTrigger>}
          <TabsTrigger value="sent" count={scheduledCount || undefined}>
            Sent
          </TabsTrigger>
          <TabsTrigger value="templates">Templates</TabsTrigger>
          <TabsTrigger value="calendar">Calendar</TabsTrigger>
          <TabsTrigger value="ptm">PTM</TabsTrigger>
          <TabsTrigger value="queries" count={openQueries || undefined}>
            Queries
          </TabsTrigger>
        </TabsList>
        {canSend && (
          <TabsContent value="compose">
            <ComposeTab seed={seed} focusTitle={params.get('compose') === '1'} onSent={showSent} />
          </TabsContent>
        )}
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
