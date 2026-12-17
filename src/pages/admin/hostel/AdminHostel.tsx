import { useState } from 'react'
import type { ApiHostelBed, ApiHostelLayout } from '@shared/hostel'
import { useCan } from '@/lib/permissions'
import { LoadGate } from '@/data/LoadGate'
import { fromQuery } from '@/data/loader'
import { useHostelLayout } from '@/data/hostel/hooks'
import { boardersOf, occupancyText } from '@/data/hostel/view'
import { PageHeader, Tabs, TabsContent, TabsList, TabsTrigger, useTabParam } from '@/components/app'
import { AllotPanel } from './AllotPanel'
import { BedMap } from './BedMap'
import { BoarderPanel } from './BoarderPanel'
import { BoardersTab } from './BoardersTab'
import { FeeCategoriesTab } from './FeeCategoriesTab'
import { LayoutEditor } from './LayoutEditor'
import { RollcallTab } from './RollcallTab'
import { MovePanel, type MoveTarget } from './MovePanel'
import { RoomPanel, type RoomTarget } from './RoomPanel'
import { VacateDialog, type VacateTarget } from './VacateDialog'

type Tab = 'map' | 'boarders' | 'rollcall' | 'layout' | 'fees'

/**
 * /admin/hostel, ?tab=map|boarders|rollcall|layout|fees. The bed map, the boarders and the night roll call (everyone who
 * may open Hostel; the admin corrects a roll call and sets its time: hostel.rollcall.correct), the layout
 * designer (the admin: hostel.layout.edit) and the hostel fee categories (the admin and the accountant:
 * hostel.fees.edit). The admin and the front office allot, move and vacate (hostel.allot). Hostel reads the API in
 * every school.
 */
export default function AdminHostel() {
  const query = useHostelLayout()
  return <LoadGate loader={fromQuery(query)}>{query.data && <HostelScreen layout={query.data} />}</LoadGate>
}

function HostelScreen({ layout }: { layout: ApiHostelLayout }) {
  const canEdit = useCan('hostel.layout.edit')
  const canAllot = useCan('hostel.allot')
  const canFees = useCan('hostel.fees.edit')
  const canCorrect = useCan('hostel.rollcall.correct')
  const [param, setTab] = useTabParam<Tab>('map')
  const tab: Tab = (param === 'layout' && !canEdit) || (param === 'fees' && !canFees) ? 'map' : param
  const [room, setRoom] = useState<RoomTarget | null>(null)
  const [allot, setAllot] = useState<{ bedId: string | null } | null>(null)
  const [boarderBed, setBoarderBed] = useState<string | null>(null)
  const [move, setMove] = useState<MoveTarget | null>(null)
  const [vacate, setVacate] = useState<VacateTarget | null>(null)

  /** A bed on the map: its boarder, Allot for an empty bed (hostel.allot), otherwise the room. */
  function openBed(roomId: string, bed: ApiHostelBed) {
    if (bed.current) setBoarderBed(bed.id)
    else if (canAllot && bed.status === 'in_use') setAllot({ bedId: bed.id })
    else setRoom({ roomId })
  }

  return (
    <>
      <PageHeader module="hos" title="Hostel" subtitle={layout.buildings.length ? occupancyText(layout.occupancy) : 'Set up your buildings, floors and rooms.'} />
      <Tabs value={tab} onValueChange={(v) => setTab(v as Tab)}>
        <TabsList>
          <TabsTrigger value="map">Bed map</TabsTrigger>
          <TabsTrigger value="boarders" count={boardersOf(layout).length}>
            Boarders
          </TabsTrigger>
          <TabsTrigger value="rollcall">Roll call</TabsTrigger>
          {canEdit && <TabsTrigger value="layout">Layout</TabsTrigger>}
          {canFees && <TabsTrigger value="fees">Hostel fees</TabsTrigger>}
        </TabsList>
        <TabsContent value="map" className="pt-5">
          <BedMap layout={layout} canEdit={canEdit} onOpenRoom={(roomId) => setRoom({ roomId })} onBed={openBed} onDesign={() => setTab('layout')} />
        </TabsContent>
        <TabsContent value="boarders" className="pt-5">
          <BoardersTab layout={layout} canAllot={canAllot} onAllot={() => setAllot({ bedId: null })} onOpenBoarder={setBoarderBed} />
        </TabsContent>
        <TabsContent value="rollcall" className="pt-5">
          <RollcallTab canCorrect={canCorrect} onDesign={() => setTab(canEdit ? 'layout' : 'map')} />
        </TabsContent>
        {canEdit && (
          <TabsContent value="layout" className="pt-5">
            <LayoutEditor layout={layout} onOpenRoom={(target) => setRoom(target)} />
          </TabsContent>
        )}
        {canFees && (
          <TabsContent value="fees" className="pt-5">
            <FeeCategoriesTab layout={layout} />
          </TabsContent>
        )}
      </Tabs>
      <RoomPanel
        layout={layout}
        target={room}
        canEdit={canEdit}
        canAllot={canAllot}
        onAllot={(bedId) => (setRoom(null), setAllot({ bedId }))}
        onOpenBoarder={(bedId) => (setRoom(null), setBoarderBed(bedId))}
        onClose={() => setRoom(null)}
      />
      <AllotPanel layout={layout} target={allot} onClose={() => setAllot(null)} />
      <BoarderPanel
        layout={layout}
        bedId={boarderBed}
        canAllot={canAllot}
        canFees={canFees}
        onMove={(t) => (setBoarderBed(null), setMove(t))}
        onVacate={(t) => (setBoarderBed(null), setVacate(t))}
        onClose={() => setBoarderBed(null)}
      />
      <MovePanel layout={layout} target={move} onClose={() => setMove(null)} />
      <VacateDialog target={vacate} onClose={() => setVacate(null)} />
    </>
  )
}
