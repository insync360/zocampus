import { PageHeader, Tabs, TabsContent, TabsList, TabsTrigger, useTabParam } from '@/components/app'
import { AccessTab } from './AccessTab'
import { StatusTab } from './StatusTab'
import { TicketsTab } from './TicketsTab'

type Tab = 'access' | 'tickets' | 'status'

/**
 * /platform/support (Prompt 33; PRD BILL-5, BILL-6): support access to schools, the ticket queue, and the status page
 * with planned maintenance. One tab each (?tab=access|tickets|status).
 */
export default function PlatformSupport() {
  const [tab, setTab] = useTabParam<Tab>('access')
  return (
    <>
      <PageHeader title="Support" subtitle="View a school read-only with its consent, answer tickets, and post status and maintenance notices" />
      <Tabs value={tab} onValueChange={setTab}>
        <TabsList>
          <TabsTrigger value="access">Access</TabsTrigger>
          <TabsTrigger value="tickets">Tickets</TabsTrigger>
          <TabsTrigger value="status">Status</TabsTrigger>
        </TabsList>
        <TabsContent value="access">
          <AccessTab />
        </TabsContent>
        <TabsContent value="tickets">
          <TicketsTab />
        </TabsContent>
        <TabsContent value="status">
          <StatusTab />
        </TabsContent>
      </Tabs>
    </>
  )
}
