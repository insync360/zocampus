import { useState } from 'react'
import { Building2, Plus } from 'lucide-react'
import {
  BUILDING_NAME_MAX,
  FLOOR_NAME_MAX,
  HOSTEL_GENDERS,
  type ApiHostelBuilding,
  type ApiHostelFloor,
  type ApiHostelLayout,
  type HostelGender,
} from '@shared/hostel'
import { useCreateBuilding, useCreateFloor, usePatchBuilding, usePatchFloor } from '@/data/hostel/hooks'
import { GENDER_LABEL, hostelErrorText, occupancyOf, occupancyText } from '@/data/hostel/view'
import { ConfirmDialog, Dialog, EmptyState, SectionCard, SidePanel, StatusPill, toast } from '@/components/app'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { QuickFloorPanel } from './QuickFloorPanel'
import { WardensPanel } from './WardensPanel'
import type { RoomTarget } from './RoomPanel'

const FLOOR_NAMES = ['Ground floor', 'First floor', 'Second floor', 'Third floor', 'Fourth floor', 'Fifth floor']

type Floor = { building: ApiHostelBuilding; floor: ApiHostelFloor; index: number }

/** The layout designer (the admin): buildings, their wardens, floors and rooms. Writes go through src/data/hostel. */
export function LayoutEditor({ layout, onOpenRoom }: { layout: ApiHostelLayout; onOpenRoom: (target: RoomTarget) => void }) {
  const [building, setBuilding] = useState<{ edit: ApiHostelBuilding | null } | null>(null)
  const [wardens, setWardens] = useState<ApiHostelBuilding | null>(null)
  const [newFloor, setNewFloor] = useState<ApiHostelBuilding | null>(null)
  const [quick, setQuick] = useState<Floor | null>(null)
  const [rename, setRename] = useState<Floor | null>(null)
  const [retire, setRetire] = useState<Floor | null>(null)
  /** A refused retire, shown under its floor (as well as the toast). */
  const [retireError, setRetireError] = useState<{ floorId: string; text: string } | null>(null)
  const patchFloor = usePatchFloor()

  return (
    <div className="space-y-5">
      <div className="flex justify-end">
        <Button onClick={() => setBuilding({ edit: null })}>
          <Plus className="size-4" aria-hidden /> Add building
        </Button>
      </div>
      {layout.buildings.length === 0 ? (
        <EmptyState
          module="hos"
          icon={Building2}
          title="Start with a building"
          description="Add a building such as Boys Block A, then its floors, then the rooms with their beds."
          action={{ label: 'Add building', onClick: () => setBuilding({ edit: null }), icon: Plus }}
        />
      ) : (
        layout.buildings.map((b) => (
          <SectionCard
            key={b.id}
            title={b.name}
            aside={`${GENDER_LABEL[b.gender]} · ${occupancyText(occupancyOf(b))}`}
            action={
              <div className="flex flex-wrap items-center gap-2">
                {!b.active && <StatusPill variant="neutral">Not in use</StatusPill>}
                <Button size="sm" variant="outline" onClick={() => setBuilding({ edit: b })}>Edit building</Button>
                <Button size="sm" variant="outline" onClick={() => setWardens(b)}>
                  {b.wardens.length ? `Wardens (${b.wardens.length})` : 'Add wardens'}
                </Button>
                <Button size="sm" onClick={() => setNewFloor(b)}>Add floor</Button>
              </div>
            }
          >
            {b.wardens.length > 0 && (
              <p className="border-b border-line px-5 py-2.5 text-sm text-ink2">Wardens: {b.wardens.map((w) => w.name).join(', ')}</p>
            )}
            {b.floors.length === 0 ? (
              <p className="px-5 py-6 text-sm text-ink3">No floors yet. Add the first floor, then fill it with rooms.</p>
            ) : (
              <ul className="divide-y divide-line">
                {b.floors.map((f, index) => (
                  <li key={f.id} className="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5">
                    <div className="min-w-0">
                      <p className="text-sm font-bold text-ink">{f.name}</p>
                      <p className="text-sm text-ink3 tabular-nums">
                        {f.rooms.length} {f.rooms.length === 1 ? 'room' : 'rooms'} · {occupancyText(occupancyOf(f))}
                      </p>
                      {f.rooms.length > 0 && (
                        <p className="mt-1.5 flex flex-wrap gap-1.5">
                          {f.rooms.map((r) => (
                            <button
                              key={r.id}
                              type="button"
                              onClick={() => onOpenRoom({ roomId: r.id })}
                              className="rounded-sm border border-line bg-paper px-2 py-0.5 text-xs font-semibold text-ink2 hover:border-hos hover:bg-hos-tint"
                              aria-label={`Edit room ${r.number}`}
                            >
                              {r.number}
                            </button>
                          ))}
                        </p>
                      )}
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <Button size="sm" onClick={() => setQuick({ building: b, floor: f, index })}>Add rooms</Button>
                      <Button size="sm" variant="outline" onClick={() => onOpenRoom({ floorId: f.id })}>Add one room</Button>
                      <Button size="sm" variant="ghost" onClick={() => setRename({ building: b, floor: f, index })}>Rename</Button>
                      <Button size="sm" variant="ghost" onClick={() => setRetire({ building: b, floor: f, index })}>Retire floor</Button>
                    </div>
                    {retireError?.floorId === f.id && (
                      <p role="alert" className="w-full rounded-control bg-bad/10 px-3 py-2 text-sm text-bad">
                        {retireError.text}
                      </p>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </SectionCard>
        ))
      )}

      <BuildingPanel state={building} onClose={() => setBuilding(null)} />
      <WardensPanel building={wardens} onClose={() => setWardens(null)} />
      <FloorDialog mode="add" building={newFloor} onClose={() => setNewFloor(null)} />
      <FloorDialog mode="rename" building={rename?.building ?? null} floor={rename?.floor} onClose={() => setRename(null)} />
      <QuickFloorPanel floor={quick?.floor ?? null} floorIndex={quick?.index ?? 0} onClose={() => setQuick(null)} />
      <ConfirmDialog
        open={retire !== null}
        onOpenChange={(o) => !o && setRetire(null)}
        title={retire ? `Retire ${retire.floor.name}?` : 'Retire floor?'}
        description="The floor, its rooms and beds leave the map but stay in the history of past boarders. Refused while anyone sleeps there."
        confirmLabel="Retire floor"
        tone="destructive"
        onConfirm={() => {
          if (!retire) return
          const floorId = retire.floor.id
          setRetireError(null)
          patchFloor.mutate(
            { id: floorId, body: { retired: true } },
            {
              onSuccess: () => toast.success('Floor retired'),
              onError: (e) => {
                const text = hostelErrorText(e)
                setRetireError({ floorId, text })
                toast.error('Floor not retired', { description: text })
              },
            },
          )
        }}
      />
    </div>
  )
}

/** Add a building, or edit one: name, who it is for, and whether it is in use. */
function BuildingPanel({ state, onClose }: { state: { edit: ApiHostelBuilding | null } | null; onClose: () => void }) {
  return (
    <SidePanel
      open={state !== null}
      onOpenChange={(o) => !o && onClose()}
      title={state?.edit ? `Edit ${state.edit.name}` : 'Add a building'}
      description="A hostel block. Floors and rooms come next."
    >
      {state && <BuildingForm key={state.edit?.id ?? 'new'} building={state.edit} onClose={onClose} />}
    </SidePanel>
  )
}

function BuildingForm({ building, onClose }: { building: ApiHostelBuilding | null; onClose: () => void }) {
  const create = useCreateBuilding()
  const patch = usePatchBuilding()
  const [name, setName] = useState(building?.name ?? '')
  const [gender, setGender] = useState<HostelGender>(building?.gender ?? 'boys')
  const [active, setActive] = useState(building?.active ?? true)
  const [error, setError] = useState<string | null>(null)
  const pending = create.isPending || patch.isPending
  const changed = !building || name.trim() !== building.name || gender !== building.gender || active !== building.active
  const done = (msg: string) => ({ onSuccess: () => { toast.success(msg); onClose() }, onError: (e: unknown) => setError(hostelErrorText(e)) })

  return (
    <form
      className="space-y-4 px-5 py-5"
      onSubmit={(ev) => {
        ev.preventDefault()
        if (!name.trim() || !changed) return
        setError(null)
        if (building) patch.mutate({ id: building.id, body: { name: name.trim(), gender, active } }, done('Building saved'))
        else create.mutate({ name: name.trim(), gender }, done('Building added'))
      }}
    >
      <div className="space-y-1.5">
        <Label htmlFor="bd-name" className="text-ink2">Building name</Label>
        <Input id="bd-name" value={name} maxLength={BUILDING_NAME_MAX} placeholder="Boys Block A" onChange={(e) => setName(e.target.value)} autoFocus />
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="bd-gender" className="text-ink2">Who stays here</Label>
        <Select value={gender} onValueChange={(v) => setGender(v as HostelGender)}>
          <SelectTrigger id="bd-gender" className="w-full bg-paper"><SelectValue /></SelectTrigger>
          <SelectContent>
            {HOSTEL_GENDERS.map((g) => (
              <SelectItem key={g} value={g}>{GENDER_LABEL[g]}</SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      {building && (
        <label className="flex items-center gap-2 text-sm text-ink2">
          <Switch checked={active} onCheckedChange={setActive} aria-label="In use" /> In use (turn off when the building is closed; refused while anyone boards there)
        </label>
      )}
      {error && (
        <p role="alert" className="rounded-control bg-bad/10 px-3 py-2 text-sm text-bad">
          {error}
        </p>
      )}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
        <Button type="submit" disabled={!name.trim() || !changed || pending}>{building ? 'Save building' : 'Add building'}</Button>
      </div>
    </form>
  )
}

/** Name for a new floor (suggested from the floors there are), or a floor's new name. */
function FloorDialog({ mode, building, floor, onClose }: { mode: 'add' | 'rename'; building: ApiHostelBuilding | null; floor?: ApiHostelFloor; onClose: () => void }) {
  return (
    <Dialog
      open={building !== null}
      onOpenChange={(o) => !o && onClose()}
      size="sm"
      title={mode === 'add' ? `Add a floor to ${building?.name ?? ''}` : `Rename ${floor?.name ?? 'floor'}`}
    >
      {building && <FloorForm key={floor?.id ?? building.id} mode={mode} building={building} floor={floor} onClose={onClose} />}
    </Dialog>
  )
}

function FloorForm({ mode, building, floor, onClose }: { mode: 'add' | 'rename'; building: ApiHostelBuilding; floor?: ApiHostelFloor; onClose: () => void }) {
  const create = useCreateFloor()
  const patch = usePatchFloor()
  const [name, setName] = useState(mode === 'rename' ? (floor?.name ?? '') : (FLOOR_NAMES[building.floors.length] ?? `Floor ${building.floors.length + 1}`))
  const [error, setError] = useState<string | null>(null)
  const done = (msg: string) => ({ onSuccess: () => { toast.success(msg); onClose() }, onError: (e: unknown) => setError(hostelErrorText(e)) })
  return (
    <form
      className="space-y-4"
      onSubmit={(ev) => {
        ev.preventDefault()
        if (!name.trim()) return
        setError(null)
        if (mode === 'rename' && floor) patch.mutate({ id: floor.id, body: { name: name.trim() } }, done('Floor renamed'))
        else create.mutate({ buildingId: building.id, body: { name: name.trim() } }, done('Floor added'))
      }}
    >
      <div className="space-y-1.5">
        <Label htmlFor="fl-name" className="text-ink2">Floor name</Label>
        <Input id="fl-name" value={name} maxLength={FLOOR_NAME_MAX} onChange={(e) => setName(e.target.value)} autoFocus />
      </div>
      {error && (
        <p role="alert" className="rounded-control bg-bad/10 px-3 py-2 text-sm text-bad">
          {error}
        </p>
      )}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
        <Button type="submit" disabled={!name.trim() || create.isPending || patch.isPending}>{mode === 'add' ? 'Add floor' : 'Rename floor'}</Button>
      </div>
    </form>
  )
}
