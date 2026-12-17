import { useState } from 'react'
import { BEDS_PER_ROOM_MAX, BED_LABEL_STYLES, bedLabelStyleOf, type BedLabelStyle, type RoomKind } from '@shared/hostel'
import { useCreateRoom } from '@/data/hostel/hooks'
import { toast } from '@/components/app'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { CategorySelect, KindSelect, NotesField, RoomErrorAlert, RoomNumberField, roomErrorOf, Toggles, type RoomError } from './RoomFields'

const LABEL_STYLE_LABEL: Record<BedLabelStyle, string> = { letters: 'Letters (A, B, C)', numbers: 'Numbers (1, 2, 3)' }

/** Add a single room on a floor (the quick floor setup adds many). */
export function NewRoomForm({ floorId, onDone }: { floorId: string; onDone: () => void }) {
  const create = useCreateRoom()
  const [number, setNumber] = useState('')
  const [kind, setKind] = useState<RoomKind>('bedroom')
  const [bedCount, setBedCount] = useState('4')
  const [labels, setLabels] = useState<BedLabelStyle>(bedLabelStyleOf([]))
  const [category, setCategory] = useState<string | null>(null)
  const [ac, setAc] = useState(false)
  const [bath, setBath] = useState(false)
  const [notes, setNotes] = useState('')
  const [error, setError] = useState<RoomError | null>(null)
  const beds = kind === 'bedroom' ? Number(bedCount) : 0
  const bedsValid = Number.isInteger(beds) && beds >= 0 && beds <= BEDS_PER_ROOM_MAX
  const valid = number.trim().length > 0 && bedsValid

  return (
    <form
      className="space-y-4 px-5 py-5"
      onSubmit={(ev) => {
        ev.preventDefault()
        if (!valid) return
        setError(null)
        create.mutate(
          {
            floorId,
            body: {
              number: number.trim(),
              kind,
              bedCount: beds,
              bedLabels: labels,
              ...(kind === 'bedroom' && category ? { feeCategoryId: category } : {}),
              ac,
              attachedBath: bath,
              notes: notes.trim() || null,
            },
          },
          {
            onSuccess: () => {
              toast.success('Room added')
              onDone()
            },
            onError: (e) => setError(roomErrorOf(e)),
          },
        )
      }}
    >
      <div className="grid grid-cols-2 gap-3">
        <RoomNumberField id="nr-number" value={number} onChange={setNumber} error={error} autoFocus />
        <KindSelect id="nr-kind" value={kind} onChange={setKind} />
      </div>
      {kind === 'bedroom' && (
        <>
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label htmlFor="nr-beds" className="text-ink2">Number of beds</Label>
              <Input id="nr-beds" type="number" inputMode="numeric" min={0} max={BEDS_PER_ROOM_MAX} value={bedCount} onChange={(e) => setBedCount(e.target.value)} aria-invalid={!bedsValid} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="nr-labels" className="text-ink2">Name the beds</Label>
              <Select value={labels} onValueChange={(v) => setLabels(v as BedLabelStyle)}>
                <SelectTrigger id="nr-labels" className="w-full bg-paper"><SelectValue /></SelectTrigger>
                <SelectContent>
                  {BED_LABEL_STYLES.map((s) => (
                    <SelectItem key={s} value={s}>{LABEL_STYLE_LABEL[s]}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>
          <CategorySelect id="nr-category" value={category} onChange={setCategory} />
        </>
      )}
      <Toggles ac={ac} bath={bath} onAc={setAc} onBath={setBath} />
      <NotesField value={notes} onChange={setNotes} />
      <RoomErrorAlert error={error} />
      <div className="flex justify-end gap-2">
        <Button type="button" variant="outline" onClick={onDone}>Cancel</Button>
        <Button type="submit" disabled={!valid || create.isPending}>Add room</Button>
      </div>
    </form>
  )
}
