// The fields a room's forms share (RoomPanel's edit form and NewRoomForm).
import { ROOM_KINDS, ROOM_NOTES_MAX, ROOM_NUMBER_MAX, type RoomKind } from '@shared/hostel'
import { formatRupeesFromPaise } from '@/lib/format'
import { useFeeCategories } from '@/data/hostel/hooks'
import { hostelErrorText, KIND_LABEL } from '@/data/hostel/view'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'

/** A failed room write: the message, and whether it is about the room number (shown under that field). */
export interface RoomError {
  text: string
  numberTaken: boolean
}

export function roomErrorOf(error: unknown): RoomError {
  return { text: hostelErrorText(error), numberTaken: (error as { code?: string } | null)?.code === 'room_number_taken' }
}

/** The room number, with room_number_taken shown under it. */
export function RoomNumberField({ id, value, onChange, error, autoFocus }: { id: string; value: string; onChange: (v: string) => void; error: RoomError | null; autoFocus?: boolean }) {
  const taken = error?.numberTaken ? error.text : null
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id} className="text-ink2">Room number</Label>
      <Input
        id={id}
        value={value}
        maxLength={ROOM_NUMBER_MAX}
        onChange={(e) => onChange(e.target.value)}
        aria-invalid={Boolean(taken)}
        aria-describedby={taken ? `${id}-err` : undefined}
        autoFocus={autoFocus}
      />
      {taken && (
        <p id={`${id}-err`} className="text-xs text-bad">
          {taken}
        </p>
      )}
    </div>
  )
}

/** Any other room error, as an alert (the number's own error shows under the field). */
export function RoomErrorAlert({ error }: { error: RoomError | null }) {
  if (!error || error.numberTaken) return null
  return (
    <p role="alert" className="rounded-control bg-bad/10 px-3 py-2 text-sm text-bad">
      {error.text}
    </p>
  )
}

export function KindSelect({ id, value, onChange }: { id: string; value: RoomKind; onChange: (k: RoomKind) => void }) {
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id} className="text-ink2">Kind of room</Label>
      <Select value={value} onValueChange={(v) => onChange(v as RoomKind)}>
        <SelectTrigger id={id} className="w-full bg-paper"><SelectValue /></SelectTrigger>
        <SelectContent>
          {ROOM_KINDS.map((k) => (
            <SelectItem key={k} value={k}>{KIND_LABEL[k]}</SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  )
}

const NO_CATEGORY = '__none'

/** The room's hostel fee category this year (what an allotment offers), or none. */
export function CategorySelect({ id, value, onChange }: { id: string; value: string | null; onChange: (v: string | null) => void }) {
  const query = useFeeCategories()
  const categories = query.data?.categories ?? []
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id} className="text-ink2">Hostel fee category</Label>
      <Select value={value ?? NO_CATEGORY} onValueChange={(v) => onChange(v === NO_CATEGORY ? null : v)} disabled={query.isPending}>
        <SelectTrigger id={id} className="w-full bg-paper"><SelectValue /></SelectTrigger>
        <SelectContent>
          <SelectItem value={NO_CATEGORY}>No category</SelectItem>
          {categories.map((c) => (
            <SelectItem key={c.id} value={c.id}>
              {c.name} · {formatRupeesFromPaise(c.amountPaise)}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {query.isSuccess && categories.length === 0 && <p className="text-xs text-ink3">No categories yet: add them in the Hostel fees tab.</p>}
    </div>
  )
}

export function Toggles({ ac, bath, onAc, onBath }: { ac: boolean; bath: boolean; onAc: (v: boolean) => void; onBath: (v: boolean) => void }) {
  return (
    <div className="flex flex-wrap gap-x-8 gap-y-3">
      <label className="flex items-center gap-2 text-sm text-ink2">
        <Switch checked={ac} onCheckedChange={onAc} aria-label="Air conditioned" /> Air conditioned
      </label>
      <label className="flex items-center gap-2 text-sm text-ink2">
        <Switch checked={bath} onCheckedChange={onBath} aria-label="Attached bathroom" /> Attached bathroom
      </label>
    </div>
  )
}

export function NotesField({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  return (
    <div className="space-y-1.5">
      <Label htmlFor="rm-notes" className="text-ink2">Notes (optional)</Label>
      <Textarea id="rm-notes" rows={2} maxLength={ROOM_NOTES_MAX} value={value} onChange={(e) => onChange(e.target.value)} />
    </div>
  )
}
