import { BedDouble } from 'lucide-react'
import type { ApiHostelBed, ApiHostelBuilding, ApiHostelFloor, ApiHostelLayout, ApiHostelRoom } from '@shared/hostel'
import { cn } from '@/lib/utils'
import { GENDER_LABEL, KIND_LABEL, occupancyOf, occupancyText } from '@/data/hostel/view'
import { EmptyState, SectionCard, StatusPill } from '@/components/app'

interface BedMapProps {
  layout: ApiHostelLayout
  canEdit: boolean
  onOpenRoom: (roomId: string) => void
  /** A bed clicked (Task 9): an empty one to allot, a filled one for its boarder. */
  onBed: (roomId: string, bed: ApiHostelBed) => void
  /** The empty state's action for the admin: go to the layout designer. */
  onDesign: () => void
}

/** The bed map: per building and floor, rooms as cards with one box per bed. */
export function BedMap({ layout, canEdit, onOpenRoom, onBed, onDesign }: BedMapProps) {
  if (layout.buildings.length === 0) {
    return (
      <EmptyState
        module="hos"
        title="No hostel buildings yet"
        description={canEdit ? 'Add your first building and its rooms in the layout designer.' : 'The admin adds the buildings and rooms in the layout designer. Beds will show here.'}
        action={canEdit ? { label: 'Design the layout', onClick: onDesign } : undefined}
      />
    )
  }
  return (
    <div className="space-y-5">
      <Legend />
      {layout.buildings.map((b) => (
        <BuildingMap key={b.id} building={b} open={{ onOpenRoom, onBed }} />
      ))}
    </div>
  )
}

function Legend() {
  return (
    <ul className="flex flex-wrap items-center gap-x-5 gap-y-1 text-sm text-ink2" aria-label="Bed colours">
      <li className="flex items-center gap-2">
        <span className="size-4 rounded-sm bg-hos" aria-hidden /> Filled
      </li>
      <li className="flex items-center gap-2">
        <span className="size-4 rounded-sm border-2 border-hos bg-paper" aria-hidden /> Empty
      </li>
      <li className="flex items-center gap-2">
        <span className="flex size-4 items-center justify-center rounded-sm border border-line bg-paper2 text-[9px] font-bold text-ink3 line-through" aria-hidden>
          A
        </span>{' '}
        Out of order
      </li>
    </ul>
  )
}

interface Open {
  onOpenRoom: (roomId: string) => void
  onBed: (roomId: string, bed: ApiHostelBed) => void
}

function BuildingMap({ building, open }: { building: ApiHostelBuilding; open: Open }) {
  return (
    <SectionCard
      title={building.name}
      aside={`${GENDER_LABEL[building.gender]} · ${occupancyText(occupancyOf(building))}`}
      action={building.active ? undefined : <StatusPill variant="neutral">Not in use</StatusPill>}
    >
      {building.floors.length === 0 ? (
        <p className="px-5 py-6 text-sm text-ink3">No floors yet. The admin adds them in the layout designer.</p>
      ) : (
        <div className="divide-y divide-line">
          {building.floors.map((f) => (
            <FloorMap key={f.id} floor={f} open={open} />
          ))}
        </div>
      )}
    </SectionCard>
  )
}

function FloorMap({ floor, open }: { floor: ApiHostelFloor; open: Open }) {
  return (
    <div className="px-5 py-4">
      <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="text-sm font-bold text-ink">{floor.name}</h3>
        <p className="text-sm text-ink3 tabular-nums">{occupancyText(occupancyOf(floor))}</p>
      </div>
      {floor.rooms.length === 0 ? (
        <p className="text-sm text-ink3">No rooms on this floor yet.</p>
      ) : (
        <ul className="grid grid-cols-[repeat(auto-fill,minmax(9.5rem,1fr))] gap-3">
          {floor.rooms.map((r) => (
            <li key={r.id}>
              <RoomCard room={r} open={open} />
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

/** A room: its number opens the room, each bed opens its boarder (or allots an empty bed). */
function RoomCard({ room, open }: { room: ApiHostelRoom; open: Open }) {
  const bedroom = room.kind === 'bedroom'
  const filled = room.beds.filter((b) => b.current).length
  return (
    <div className="flex h-full w-full flex-col gap-2 rounded-control border border-line bg-paper p-3 transition-colors hover:border-hos">
      <button
        type="button"
        onClick={() => open.onOpenRoom(room.id)}
        aria-label={bedroom ? `Room ${room.number}, ${filled} of ${room.beds.length} beds filled` : `Room ${room.number}, ${KIND_LABEL[room.kind]}`}
        className="-m-1 flex items-center justify-between gap-2 rounded-sm p-1 text-left hover:bg-hos-tint focus-visible:outline-2"
      >
        <span className="text-sm font-bold text-ink">{room.number}</span>
        {room.status === 'repair' && <StatusPill variant="warn">Repair</StatusPill>}
      </button>
      {bedroom ? (
        room.beds.length > 0 ? (
          <span className="flex flex-wrap gap-1.5">
            {room.beds.map((b) => (
              <BedBox key={b.id} bed={b} roomNumber={room.number} onClick={() => open.onBed(room.id, b)} />
            ))}
          </span>
        ) : (
          <span className="text-xs text-ink3">No beds</span>
        )
      ) : (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-ink2">
          <BedDouble className="size-3.5 text-ink3" aria-hidden />
          {KIND_LABEL[room.kind]}
        </span>
      )}
    </div>
  )
}

function BedBox({ bed, roomNumber, onClick }: { bed: ApiHostelBed; roomNumber: string; onClick: () => void }) {
  const out = bed.status === 'out_of_order'
  const state = out ? 'out of order' : bed.current ? bed.current.name : 'empty'
  return (
    <button
      type="button"
      onClick={onClick}
      title={`Bed ${bed.label}: ${state}`}
      aria-label={`Room ${roomNumber}, bed ${bed.label}: ${state}`}
      className={cn(
        'flex size-7 items-center justify-center rounded-sm text-[11px] font-bold focus-visible:outline-2 focus-visible:outline-offset-2',
        out && 'border border-line bg-paper2 text-ink3 line-through',
        !out && bed.current && 'bg-hos text-white hover:opacity-85',
        !out && !bed.current && 'border-2 border-hos bg-paper text-hos hover:bg-hos-tint',
      )}
    >
      {bed.label}
    </button>
  )
}
