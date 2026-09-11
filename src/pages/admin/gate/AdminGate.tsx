import { getEarlyExits, getStaffCheckInCount, getVisitors } from '@/mock'
import { useLiveData } from '@/store'
import { PageHeader, Tabs, TabsContent, TabsList, TabsTrigger, useTabParam } from '@/components/app'
import { PickupTab } from './PickupTab'
import { EarlyExitTab } from './EarlyExitTab'
import { VisitorsTab } from './VisitorsTab'

const TABS = ['pickup', 'early-exit', 'visitors']

/** /admin/gate: who may collect each student, early-exit passes, and the visitor log. ?tab=, ?student=. */
export default function AdminGate() {
  useLiveData()
  const [param, setTab] = useTabParam('pickup')
  const tab = TABS.includes(param) ? param : 'pickup'
  const inside = getVisitors().filter((v) => !v.outAt).length
  const waiting = getEarlyExits().filter((p) => p.status === 'requested' || p.status === 'approved').length
  const staff = getStaffCheckInCount()

  return (
    <>
      <PageHeader
        module="ops"
        title="Gate"
        subtitle={`Today · ${inside} ${inside === 1 ? 'visitor' : 'visitors'} inside · ${waiting} ${waiting === 1 ? 'early exit' : 'early exits'} pending · staff checked in ${staff.checkedIn} of ${staff.total}`}
      />
      <Tabs value={tab} onValueChange={setTab}>
        <TabsList>
          <TabsTrigger value="pickup">Pickup persons</TabsTrigger>
          <TabsTrigger value="early-exit" count={waiting || undefined}>
            Early exit
          </TabsTrigger>
          <TabsTrigger value="visitors" count={inside || undefined}>
            Visitors
          </TabsTrigger>
        </TabsList>
        <TabsContent value="pickup">
          <PickupTab />
        </TabsContent>
        <TabsContent value="early-exit">
          <EarlyExitTab />
        </TabsContent>
        <TabsContent value="visitors">
          <VisitorsTab />
        </TabsContent>
      </Tabs>
    </>
  )
}
