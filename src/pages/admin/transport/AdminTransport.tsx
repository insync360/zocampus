import { getRouteFees, routes } from '@/mock'
import { useLiveData } from '@/store'
import { PageHeader, Tabs, TabsContent, TabsList, TabsTrigger, useTabParam } from '@/components/app'
import { RoutesTab } from './RoutesTab'
import { VehiclesTab } from './VehiclesTab'
import { LiveTab } from './LiveTab'
import { AlertsTab } from './AlertsTab'

const TABS = ['routes', 'vehicles', 'live', 'alerts']

/** /admin/transport: routes and riders, the fleet with document expiry flags, a live replay and parent alerts. ?tab=, ?route=. */
export default function AdminTransport() {
  useLiveData()
  const [param, setTab] = useTabParam('routes')
  const tab = TABS.includes(param) ? param : 'routes'
  const riders = getRouteFees().reduce((s, r) => s + r.students, 0)

  return (
    <>
      <PageHeader module="ops" title="Transport" subtitle={`${routes.length} routes · ${riders} riders from the sample sections · transport desk: Syed Imran`} />
      <Tabs value={tab} onValueChange={setTab}>
        <TabsList>
          <TabsTrigger value="routes">Routes</TabsTrigger>
          <TabsTrigger value="vehicles">Vehicles</TabsTrigger>
          <TabsTrigger value="live">Live</TabsTrigger>
          <TabsTrigger value="alerts">Alerts</TabsTrigger>
        </TabsList>
        <TabsContent value="routes">
          <RoutesTab />
        </TabsContent>
        <TabsContent value="vehicles">
          <VehiclesTab />
        </TabsContent>
        <TabsContent value="live">
          <LiveTab />
        </TabsContent>
        <TabsContent value="alerts">
          <AlertsTab />
        </TabsContent>
      </Tabs>
    </>
  )
}
