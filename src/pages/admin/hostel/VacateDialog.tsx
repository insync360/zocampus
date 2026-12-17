import { useState } from 'react'
import { ALLOTMENT_NOTE_MAX, VACATE_REASONS, type VacateReason } from '@shared/hostel'
import { useVacate } from '@/data/hostel/hooks'
import { allotErrorText, VACATE_REASON_LABEL } from '@/data/hostel/view'
import { feesToday } from '@/data/fees/counter-read'
import { formatDate, parseISODate } from '@/lib/format'
import { Dialog, toast } from '@/components/app'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Textarea } from '@/components/ui/textarea'

/** The stay to end: its allotment, the boarder, and the day it began (the earliest day they can leave). */
export interface VacateTarget {
  allotmentId: string
  name: string
  bedLabel: string
  /** null while the stay is still loading: any day up to today. */
  from: string | null
}

/** Vacate a bed: the boarder leaves it on a day (today or earlier, not before they came), with a reason. */
export function VacateDialog({ target, onClose }: { target: VacateTarget | null; onClose: () => void }) {
  return (
    <Dialog
      open={target !== null}
      onOpenChange={(o) => !o && onClose()}
      title={target ? `Vacate bed ${target.bedLabel}?` : 'Vacate bed?'}
      description={target ? `${target.name} leaves the bed. The stay stays in the history.` : undefined}
    >
      {target && <VacateForm key={target.allotmentId} target={target} onDone={onClose} />}
    </Dialog>
  )
}

function VacateForm({ target, onDone }: { target: VacateTarget; onDone: () => void }) {
  const vacate = useVacate()
  const today = feesToday()
  const [reason, setReason] = useState<VacateReason>('left_hostel')
  const [on, setOn] = useState(today)
  const [note, setNote] = useState('')
  const [error, setError] = useState<string | null>(null)
  const dateBad = !/^\d{4}-\d{2}-\d{2}$/.test(on) || on > today || (target.from !== null && on < target.from)

  return (
    <form
      className="space-y-4"
      noValidate
      onSubmit={(ev) => {
        ev.preventDefault()
        if (dateBad) return
        setError(null)
        vacate.mutate(
          { id: target.allotmentId, body: { reason, on, ...(note.trim() ? { note: note.trim() } : {}) } },
          {
            onSuccess: () => {
              toast.success('Bed vacated', { description: target.name })
              onDone()
            },
            onError: (e) => setError(allotErrorText(e)),
          },
        )
      }}
    >
      <div className="grid grid-cols-2 gap-3">
        <div className="space-y-1.5">
          <Label htmlFor="vc-reason" className="text-ink2">Reason</Label>
          <Select value={reason} onValueChange={(v) => setReason(v as VacateReason)}>
            <SelectTrigger id="vc-reason" className="w-full bg-paper"><SelectValue /></SelectTrigger>
            <SelectContent>
              {VACATE_REASONS.map((r) => (
                <SelectItem key={r} value={r}>{VACATE_REASON_LABEL[r]}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="vc-on" className="text-ink2">Left on</Label>
          <Input
            id="vc-on"
            type="date"
            value={on}
            max={today}
            min={target.from ?? undefined}
            onChange={(e) => setOn(e.target.value)}
            aria-invalid={dateBad}
            aria-describedby={dateBad ? 'vc-on-err' : undefined}
          />
          {dateBad && (
            <p id="vc-on-err" className="text-xs text-bad">
              {target.from ? `Choose a day from ${formatDate(parseISODate(target.from), { year: true })} to today.` : 'Choose today or an earlier day.'}
            </p>
          )}
        </div>
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="vc-note" className="text-ink2">Note (optional)</Label>
        <Textarea id="vc-note" rows={2} maxLength={ALLOTMENT_NOTE_MAX} value={note} onChange={(e) => setNote(e.target.value)} />
      </div>
      <p className="text-sm text-ink3">The hostel fee already charged stays on the fee account. Give a concession there if part of it should not be paid.</p>
      {error && (
        <p role="alert" className="rounded-control bg-bad/10 px-3 py-2 text-sm text-bad">
          {error}
        </p>
      )}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="outline" onClick={onDone}>Cancel</Button>
        <Button type="submit" variant="destructive" disabled={vacate.isPending || dateBad}>
          Vacate bed
        </Button>
      </div>
    </form>
  )
}
