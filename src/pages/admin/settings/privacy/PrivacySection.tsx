import { ShieldCheck } from 'lucide-react'
import { EmptyState, Tabs, TabsContent, TabsList, TabsTrigger, useTabParam } from '@/components/app'
import { useSession } from '@/store'
import { SectionHeading } from '../shared'
import { ConsentsPanel } from './ConsentsPanel'
import { ContactPanel } from './ContactPanel'
import { ExportsPanel } from './ExportsPanel'
import { RequestsPanel } from './RequestsPanel'
import { RetentionPanel } from './RetentionPanel'

type Tab = 'consents' | 'requests' | 'retention' | 'exports' | 'contact'

/**
 * Settings → Privacy (Prompt 35; PRD CMP-1..CMP-3): parents' consent, their requests (with the two-step erasure
 * review), the retention schedule, data exports and the grievance officer. For the admin and the principal
 * (privacy.manage); the API refuses everyone else. `?ptab=` picks the tab.
 */
export function PrivacySection() {
  const live = useSession((s) => s.source === 'server' && !s.support)
  const [tab, setTab] = useTabParam<Tab>('consents', 'ptab')
  const heading = (
    <SectionHeading
      title="Privacy"
      description="Parents’ consent, their requests about their data, how long records are kept, exports and the grievance officer."
    />
  )
  if (!live) {
    return (
      <>
        {heading}
        <EmptyState
          icon={ShieldCheck}
          title="Sign in to the school to manage privacy"
          description="Consent, requests and the retention schedule are read from the school’s own records, so they are not shown in the demo switcher or a support view."
        />
      </>
    )
  }
  return (
    <>
      {heading}
      <Tabs value={tab} onValueChange={setTab}>
        <TabsList>
          <TabsTrigger value="consents">Consents</TabsTrigger>
          <TabsTrigger value="requests">Requests</TabsTrigger>
          <TabsTrigger value="retention">Retention schedule</TabsTrigger>
          <TabsTrigger value="exports">Exports</TabsTrigger>
          <TabsTrigger value="contact">Grievance officer</TabsTrigger>
        </TabsList>
        <TabsContent value="consents" className="mt-5">
          <ConsentsPanel />
        </TabsContent>
        <TabsContent value="requests" className="mt-5">
          <RequestsPanel />
        </TabsContent>
        <TabsContent value="retention" className="mt-5">
          <RetentionPanel />
        </TabsContent>
        <TabsContent value="exports" className="mt-5">
          <ExportsPanel />
        </TabsContent>
        <TabsContent value="contact" className="mt-5">
          <ContactPanel />
        </TabsContent>
      </Tabs>
    </>
  )
}
