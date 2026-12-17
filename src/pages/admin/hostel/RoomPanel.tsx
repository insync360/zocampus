import { useState } from 'react'
import {
  BEDS_PER_ROOM_MAX,
  ROOM_STATUSES,
  type ApiHostelBed,
  type ApiHostelLayout,
  type ApiHostelRoom,
  type RoomKind,
  type RoomPatchInput,
  type RoomStatus,
} from '@shared/hostel'
import { usePatchBed, usePatchRoom } from '@/data/hostel/hooks'
import { hostelErrorText, KIND_LABEL } from '@/data/hostel/view'
import { ConfirmDialog, SidePanel, StatusPill, toast } from '@/components/app'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { NewRoomForm } from './NewRoomForm'
import { CategorySelect, KindSelect, NotesField, RoomErrorAlert, RoomNumberField, roomErrorOf, Toggles, type RoomError } from './RoomFields'

/** A room to look at (its id), or a new room to add on a floor. */
export type RoomTarget = { roomId: string } | { floorId: string }

const STATUS_LABEL: Record<RoomStatus, string> = { in_use: 'In use', repair: 'Under repair' }

function locate(layout: ApiHostelLayout, roomId: string): ApiHostelRoom | null {
  for (const b of layout.buildings) for (const f of b.floors) for (const r of f.rooms) if (r.id === roomId) return r
  return null
}

/** What a bed in the list offers (Task 9): Allot for an empty bed, the boarder's details for a filled one. */
interface BedActions {
  /** hostel.allot (admin, front office). */
  canAllot: boolean
  onAllot: (bedId: string) => void
  onOpenBoarder: (bedId: string) => void
}

interface Props extends BedActions {
  layout: ApiHostelLayout
  target: RoomTarget | null
  canEdit: boolean
  onClose: () => void
}

/** One room: who sleeps where (everyone), and its facts, bed count and beds (the admin). Also adds a single room. */
export function RoomPanel({ layout, target, canEdit, onClose, ...actions }: Props) {
  const room = target && 'roomId' in target ? locate(layout, target.roomId) : null
  const creating = target !== null && 'floorId' in target
  const open = creating || room !== null
  const key = target ? ('roomId' in target ? target.roomId : `new-${target.floorId}`) : 'none'
  return (
    <SidePanel
      open={open}
      onOpenChange={(o) => !o && onClose()}
      title={creating ? 'Add a room' : room ? `Room ${room.number}` : 'Room'}
      description={room ? (room.kind === 'bedroom' ? 'Who sleeps where, and what the room has.' : KIND_LABEL[room.kind]) : undefined}
    >
      {creating && target && 'floorId' in target && <NewRoomForm key={key} floorId={target.floorId} onDone={onClose} />}
      {room && <RoomBody key={key} room={room} canEdit={canEdit} onClose={onClose} actions={actions} />}
    </SidePanel>
  )
}

function RoomBody({ room, canEdit, onClose, actions }: { room: ApiHostelRoom; canEdit: boolean; onClose: () => void; actions: BedActions }) {
  return (
    <div className="space-y-6 px-5 py-5">
      <BedList room={room} canEdit={canEdit} actions={actions} />
      {canEdit && <EditForm room={room} onClose={onClose} />}
    </div>
  )
}

function BedList({ room, canEdit, actions }: { room: ApiHostelRoom; canEdit: boolean; actions: BedActions }) {
  const bookable = room.kind === 'bedroom' && room.status === 'in_use'
  const patch = usePatchBed()
  const [error, setError] = useState<string | null>(null)
  const [retire, setRetire] = useState<ApiHostelBed | null>(null)
  if (room.kind !== 'bedroom' && room.beds.length === 0) return null

  const run = (id: string, body: { status?: 'in_use' | 'out_of_order'; retired?: true }, done: string) => {
    setError(null)
    patch.mutate(
      { id, body },
      { onSuccess: () => toast.success(done), onError: (e) => setError(hostelErrorText(e)) },
    )
  }

  return (
    <section aria-labelledby="beds-h">
      <h3 id="beds-h" className="mb-2 text-sm font-bold text-ink">
        Beds
      </h3>
      {room.beds.length === 0 ? (
        <p className="text-sm text-ink3">{canEdit ? 'This room has no beds. Set a bed count below.' : 'This room has no beds.'}</p>
      ) : (
        <ul className="divide-y divide-line rounded-control border border-line">
          {room.beds.map((b) => (
            <li key={b.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2.5">
              <span className="flex size-7 shrink-0 items-center justify-center rounded-sm bg-hos-tint text-xs font-bold text-hos">{b.label}</span>
              <span className="min-w-0 flex-1 text-sm text-ink">
                {b.status === 'out_of_order' ? (
                  <StatusPill variant="neutral">Out of order</StatusPill>
                ) : b.current ? (
                  <button
                    type="button"
                    onClick={() => actions.onOpenBoarder(b.id)}
                    className="rounded-sm text-left hover:underline focus-visible:outline-2"
                    aria-label={`${b.current.name}: details`}
                  >
                    <span className="font-semibold">{b.current.name}</span>
                    {b.current.classLabel && <span className="text-ink3"> · {b.current.classLabel}</span>}
                  </button>
                ) : (
                  <span className="text-ink3">Empty</span>
                )}
              </span>
              {actions.canAllot && bookable && b.status === 'in_use' && !b.current && (
                <Button size="sm" onClick={() => actions.onAllot(b.id)} aria-label={`Allot bed ${b.label}`}>
                  Allot
                </Button>
              )}
              {canEdit && (
                <span className="flex gap-1">
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={patch.isPending}
                    onClick={() => run(b.id, { status: b.status === 'out_of_order' ? 'in_use' : 'out_of_order' }, b.status === 'out_of_order' ? 'Bed back in use' : 'Bed marked out of order')}
                  >
                    {b.status === 'out_of_order' ? 'Back in use' : 'Mark out of order'}
                  </Button>
                  <Button size="sm" variant="ghost" disabled={patch.isPending} onClick={() => setRetire(b)}>
                    Retire bed
                  </Button>
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
      {error && (
        <p role="alert" className="mt-2 rounded-control bg-bad/10 px-3 py-2 text-sm text-bad">
          {error}
        </p>
      )}
      <ConfirmDialog
        open={retire !== null}
        onOpenChange={(o) => !o && setRetire(null)}
        title={retire ? `Retire bed ${retire.label}?` : 'Retire bed?'}
        description="The bed leaves the map but stays in the history of past boarders. This cannot be undone."
        confirmLabel="Retire bed"
        tone="destructive"
        onConfirm={() => retire && run(retire.id, { retired: true }, 'Bed retired')}
      />
    </section>
  )
}

function EditForm({ room, onClose }: { room: ApiHostelRoom; onClose: () => void }) {
  const patch = usePatchRoom()
  const [number, setNumber] = useState(room.number)
  const [kind, setKind] = useState<RoomKind>(room.kind)
  const [bedCount, setBedCount] = useState(String(room.beds.length))
  const [ac, setAc] = useState(room.ac)
  const [bath, setBath] = useState(room.attachedBath)
  const [notes, setNotes] = useState(room.notes ?? '')
  const [status, setStatus] = useState<RoomStatus>(room.status)
  // This year's category (the server resolves last year's by name after the rollover), else the one the room names.
  const roomCategory = room.category !== undefined ? (room.category?.id ?? null) : room.feeCategoryId
  const [category, setCategory] = useState<string | null>(roomCategory)
  const [error, setError] = useState<RoomError | null>(null)
  const [retire, setRetire] = useState(false)

  const beds = Number(bedCount)
  const bedsValid = Number.isInteger(beds) && beds >= 0 && beds <= BEDS_PER_ROOM_MAX
  const body: RoomPatchInput = {}
  if (number.trim() !== room.number) body.number = number.trim()
  if (kind !== room.kind) body.kind = kind
  if (bedsValid && beds !== room.beds.length) body.bedCount = beds
  if (ac !== room.ac) body.ac = ac
  if (bath !== room.attachedBath) body.attachedBath = bath
  if (notes.trim() !== (room.notes ?? '')) body.notes = notes.trim()
  if (status !== room.status) body.status = status
  if (category !== roomCategory) body.feeCategoryId = category
  const changed = Object.keys(body).length > 0
  const valid = number.trim().length > 0 && bedsValid

  const send = (b: RoomPatchInput, done: string, close: boolean) => {
    setError(null)
    patch.mutate(
      { id: room.id, body: b },
      {
        onSuccess: () => {
          toast.success(done)
          if (close) onClose()
        },
        onError: (e) => setError(roomErrorOf(e)),
      },
    )
  }

  return (
    <form
      className="space-y-4"
      onSubmit={(ev) => {
        ev.preventDefault()
        if (changed && valid) send(body, 'Room saved', false)
      }}
    >
      <h3 className="text-sm font-bold text-ink">Room details</h3>
      <div className="grid grid-cols-2 gap-3">
        <RoomNumberField id="rm-number" value={number} onChange={setNumber} error={error} />
        <KindSelect id="rm-kind" value={kind} onChange={setKind} />
      </div>
      <div className="grid grid-cols-2 gap-3">
        <div className="space-y-1.5">
          <Label htmlFor="rm-beds" className="text-ink2">Number of beds</Label>
          <Input id="rm-beds" type="number" inputMode="numeric" min={0} max={BEDS_PER_ROOM_MAX} value={bedCount} onChange={(e) => setBedCount(e.target.value)} aria-invalid={!bedsValid} />
          {!bedsValid && <p className="text-xs text-bad">A whole number from 0 to {BEDS_PER_ROOM_MAX}.</p>}
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="rm-status" className="text-ink2">Status</Label>
          <Select value={status} onValueChange={(v) => setStatus(v as RoomStatus)}>
            <SelectTrigger id="rm-status" className="w-full bg-paper"><SelectValue /></SelectTrigger>
            <SelectContent>
              {ROOM_STATUSES.map((s) => (
                <SelectItem key={s} value={s}>{STATUS_LABEL[s]}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </div>
      {kind === 'bedroom' && <CategorySelect id="rm-category" value={category} onChange={setCategory} />}
      <Toggles ac={ac} bath={bath} onAc={setAc} onBath={setBath} />
      <NotesField value={notes} onChange={setNotes} />
      <RoomErrorAlert error={error} />
      <div className="flex flex-wrap justify-between gap-2 pt-1">
        <Button type="button" variant="outline" onClick={() => setRetire(true)} disabled={patch.isPending}>
          Retire room
        </Button>
        <Button type="submit" disabled={!changed || !valid || patch.isPending}>
          Save room
        </Button>
      </div>
      <ConfirmDialog
        open={retire}
        onOpenChange={setRetire}
        title={`Retire room ${room.number}?`}
        description="The room and its beds leave the map but stay in the history of past boarders. Refused while someone sleeps in it."
        confirmLabel="Retire room"
        tone="destructive"
        onConfirm={() => send({ retired: true }, 'Room retired', true)}
      />
    </form>
  )
}
