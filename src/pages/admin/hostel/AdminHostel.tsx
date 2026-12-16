import { useState } from 'react'
import type { ApiHostelLayout } from '@shared/hostel'
import { useCan } from '@/lib/permissions'
import { LoadGate } from '@/data/LoadGate'
import { fromQuery } from '@/data/loader'
import { useHostelLayout } from '@/data/hostel/hooks'
import { occupancyText } from '@/data/hostel/view'
import { PageHeader, Tabs, TabsContent, TabsList, TabsTrigger, useTabParam } from '@/components/app'
import { BedMap } from './BedMap'
import { LayoutEditor } from './LayoutEditor'
import { RoomPanel, type RoomTarget } from './RoomPanel'

/**
 * /admin/hostel. The bed map (everyone who may open Hostel) and the layout designer (the admin only: hostel.layout.edit).
 * ?tab=map|layout. Hostel reads the API in every school; later tasks add the allotment and roll call tabs.
 */
export default function AdminHostel() {
  const query = useHostelLayout()
  return <LoadGate loader={fromQuery(query)}>{query.data && <HostelScreen layout={query.data} />}</LoadGate>
}

function HostelScreen({ layout }: { layout: ApiHostelLayout }) {
  const canEdit = useCan('hostel.layout.edit')
  const [param, setTab] = useTabParam<'map' | 'layout'>('map')
  const tab = param === 'layout' && canEdit ? 'layout' : 'map'
  const [room, setRoom] = useState<RoomTarget | null>(null)

  return (
    <>
      <PageHeader module="hos" title="Hostel" subtitle={layout.buildings.length ? occupancyText(layout.occupancy) : 'Set up your buildings, floors and rooms.'} />
      <Tabs value={tab} onValueChange={setTab}>
        <TabsList>
          <TabsTrigger value="map">Bed map</TabsTrigger>
          {canEdit && <TabsTrigger value="layout">Layout</TabsTrigger>}
        </TabsList>
        <TabsContent value="map" className="pt-5">
          <BedMap layout={layout} canEdit={canEdit} onOpenRoom={(roomId) => setRoom({ roomId })} onDesign={() => setTab('layout')} />
        </TabsContent>
        {canEdit && (
          <TabsContent value="layout" className="pt-5">
            <LayoutEditor layout={layout} onOpenRoom={(target) => setRoom(target)} />
          </TabsContent>
        )}
      </Tabs>
      <RoomPanel layout={layout} target={room} canEdit={canEdit} onClose={() => setRoom(null)} />
    </>
  )
}
