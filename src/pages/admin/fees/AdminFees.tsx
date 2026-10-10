import { formatDateLong, formatTime } from '@/lib/format'
import { getConcessionRequests, getDayClosing, getFeeDefaulters, school, TODAY } from '@/mock'
import { useLiveData } from '@/store'
import { useCounterDayStatus } from '@/data/fees/counter-loaders'
import { useConcessionsStatus } from '@/data/fees/concessions'
import { useDefaultersStatus } from '@/data/fees/reports'
import { PageHeader, StatusPill, Tabs, TabsContent, TabsList, TabsTrigger, useTabParam } from '@/components/app'
import { CounterTab } from './CounterTab'
import { StructureTab } from './StructureTab'
import { ConcessionsTab } from './ConcessionsTab'
import { DefaultersTab } from './DefaultersTab'
import { ReportsTab } from './ReportsTab'
import { DayEndTab } from './DayEndTab'

const TABS = ['counter', 'structure', 'concessions', 'defaulters', 'reports', 'day-end']

/**
 * /admin/fees, the fees office (the accountant lands here). Tabs live in ?tab=; ?student=<id> preselects
 * a student at the counter.
 */
export default function AdminFees() {
  useLiveData()
  // API sessions (Prompt 17): whether today's counter is closed, for the header.
  useCounterDayStatus()
  // Prompt 18: the Concessions tab's pending count.
  useConcessionsStatus()
  // Prompt 20: the Defaulters tab's count, from the server's list.
  useDefaultersStatus()
  const [param, setTab] = useTabParam('counter')
  const tab = TABS.includes(param) ? param : 'counter'
  const closing = getDayClosing()
  const pending = getConcessionRequests().filter((r) => r.status === 'pending').length
  const defaulters = getFeeDefaulters().length

  return (
    <>
      <PageHeader
        title="Fees"
        subtitle={`${formatDateLong(TODAY)} · Academic year ${school.academicYear}`}
        actions={
          closing ? (
            <StatusPill variant="neutral">Day closed at {formatTime(closing.closedAt)}</StatusPill>
          ) : (
            <StatusPill variant="good">Counter open</StatusPill>
          )
        }
      />
      <Tabs value={tab} onValueChange={setTab}>
        <TabsList>
          <TabsTrigger value="counter">Counter</TabsTrigger>
          <TabsTrigger value="structure">Structure</TabsTrigger>
          <TabsTrigger value="concessions" count={pending || undefined}>
            Concessions
          </TabsTrigger>
          <TabsTrigger value="defaulters" count={defaulters || undefined}>
            Defaulters
          </TabsTrigger>
          <TabsTrigger value="reports">Reports</TabsTrigger>
          <TabsTrigger value="day-end">Day-end</TabsTrigger>
        </TabsList>
        <TabsContent value="counter">
          <CounterTab />
        </TabsContent>
        <TabsContent value="structure">
          <StructureTab />
        </TabsContent>
        <TabsContent value="concessions">
          <ConcessionsTab />
        </TabsContent>
        <TabsContent value="defaulters">
          <DefaultersTab />
        </TabsContent>
        <TabsContent value="reports">
          <ReportsTab />
        </TabsContent>
        <TabsContent value="day-end">
          <DayEndTab />
        </TabsContent>
      </Tabs>
    </>
  )
}
