import { useState } from 'react'
import {
  BEDS_PER_ROOM_MAX,
  BED_LABEL_STYLES,
  QUICK_ROOMS_MAX,
  quickFloorRooms,
  type ApiHostelFloor,
  type BedLabelStyle,
} from '@shared/hostel'
import { useQuickRooms } from '@/data/hostel/hooks'
import { hostelErrorText } from '@/data/hostel/view'
import { SidePanel, toast } from '@/components/app'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'

const STYLE_LABEL: Record<BedLabelStyle, string> = { letters: 'Letters (A, B, C)', numbers: 'Numbers (1, 2, 3)' }

/** The room number after this floor's last numeric one ("112" -> 113), or the floor's usual start (101, 201). */
export function suggestedStart(floor: ApiHostelFloor, floorIndex: number): number {
  const numbers = floor.rooms.map((r) => Number(r.number)).filter((n) => Number.isInteger(n))
  return numbers.length ? Math.max(...numbers) + 1 : (floorIndex + 1) * 100 + 1
}

interface Props {
  floor: ApiHostelFloor | null
  floorIndex: number
  onClose: () => void
}

/** The quick floor setup: N rooms of M beds, numbered from X, with a preview of what will be made. */
export function QuickFloorPanel({ floor, floorIndex, onClose }: Props) {
  return (
    <SidePanel
      open={floor !== null}
      onOpenChange={(o) => !o && onClose()}
      title={floor ? `Add rooms to ${floor.name}` : 'Add rooms'}
      description="Make several bedrooms at once. You can change any room afterwards."
    >
      {floor && <QuickForm key={floor.id} floor={floor} floorIndex={floorIndex} onClose={onClose} />}
    </SidePanel>
  )
}

function QuickForm({ floor, floorIndex, onClose }: { floor: ApiHostelFloor; floorIndex: number; onClose: () => void }) {
  const quick = useQuickRooms()
  const [count, setCount] = useState('12')
  const [beds, setBeds] = useState('4')
  const [start, setStart] = useState(String(suggestedStart(floor, floorIndex)))
  const [labels, setLabels] = useState<BedLabelStyle>('letters')
  const [error, setError] = useState<string | null>(null)

  const input = { count: Number(count), bedsPerRoom: Number(beds), startNumber: Number(start), bedLabels: labels }
  let preview: { number: string; beds: string[] }[] | null = null
  try {
    preview = quickFloorRooms(input)
  } catch {
    preview = null
  }
  const first = preview?.[0]
  const last = preview?.[preview.length - 1]

  return (
    <form
      className="space-y-4 px-5 py-5"
      onSubmit={(ev) => {
        ev.preventDefault()
        if (!preview) return
        setError(null)
        quick.mutate(
          { floorId: floor.id, body: input },
          {
            onSuccess: () => {
              toast.success(`${input.count} rooms added`)
              onClose()
            },
            onError: (e) => setError(hostelErrorText(e)),
          },
        )
      }}
    >
      <div className="grid grid-cols-2 gap-3">
        <Field id="qf-count" label="Number of rooms" hint={`1 to ${QUICK_ROOMS_MAX}`} value={count} onChange={setCount} />
        <Field id="qf-beds" label="Beds in each room" hint={`1 to ${BEDS_PER_ROOM_MAX}`} value={beds} onChange={setBeds} />
        <Field id="qf-start" label="First room number" hint="Rooms are numbered one after another" value={start} onChange={setStart} />
        <div className="space-y-1.5">
          <Label htmlFor="qf-labels" className="text-ink2">Name the beds</Label>
          <Select value={labels} onValueChange={(v) => setLabels(v as BedLabelStyle)}>
            <SelectTrigger id="qf-labels" className="w-full bg-paper"><SelectValue /></SelectTrigger>
            <SelectContent>
              {BED_LABEL_STYLES.map((s) => (
                <SelectItem key={s} value={s}>{STYLE_LABEL[s]}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </div>
      <p className="rounded-control bg-hos-tint px-3 py-2.5 text-sm text-ink2" aria-live="polite">
        {first && last ? (
          <>
            Makes rooms <strong>{first.number}</strong> to <strong>{last.number}</strong>, {input.bedsPerRoom} {input.bedsPerRoom === 1 ? 'bed' : 'beds'} each ({input.count * input.bedsPerRoom} beds in all).
          </>
        ) : (
          'Enter whole numbers within the limits above.'
        )}
      </p>
      {error && (
        <p role="alert" className="rounded-control bg-bad/10 px-3 py-2 text-sm text-bad">
          {error}
        </p>
      )}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
        <Button type="submit" disabled={!preview || quick.isPending}>Add rooms</Button>
      </div>
    </form>
  )
}

function Field({ id, label, hint, value, onChange }: { id: string; label: string; hint: string; value: string; onChange: (v: string) => void }) {
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id} className="text-ink2">{label}</Label>
      <Input id={id} type="number" inputMode="numeric" min={0} value={value} onChange={(e) => onChange(e.target.value)} />
      <p className="text-xs text-ink3">{hint}</p>
    </div>
  )
}
