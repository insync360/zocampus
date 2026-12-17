import { useState } from 'react'
import { isRollcallBy } from '@shared/hostel-rollcall'
import { useSetRollcallBy } from '@/data/hostel/rollcall-hooks'
import { timeLabel } from '@/data/hostel/rollcall-view'
import { hostelErrorText } from '@/data/hostel/view'
import { toast } from '@/components/app'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'

/** The admin's "roll call expected by" time: an evening or night time (5 pm to 6 am). */
export function RollcallByForm({ rollcallBy, onDone }: { rollcallBy: string; onDone: () => void }) {
  const save = useSetRollcallBy()
  const [value, setValue] = useState(rollcallBy)
  const [error, setError] = useState<string | null>(null)
  const bad = !isRollcallBy(value)
  return (
    <form
      className="flex flex-wrap items-end gap-2"
      noValidate
      onSubmit={(ev) => {
        ev.preventDefault()
        if (bad) return
        setError(null)
        save.mutate(value, {
          onSuccess: () => {
            toast.success('Time saved', { description: `Roll call expected by ${timeLabel(value)}` })
            onDone()
          },
          onError: (e) => setError(hostelErrorText(e)),
        })
      }}
    >
      <div className="space-y-1.5">
        <Label htmlFor="rc-by" className="text-ink2">
          Roll call expected by
        </Label>
        <Input
          id="rc-by"
          type="time"
          className="w-36"
          value={value}
          onChange={(e) => setValue(e.target.value)}
          aria-invalid={bad}
          aria-describedby={bad || error ? 'rc-by-err' : undefined}
        />
      </div>
      <Button type="button" variant="outline" onClick={onDone}>
        Cancel
      </Button>
      <Button type="submit" disabled={save.isPending || bad}>
        Save time
      </Button>
      {(bad || error) && (
        <p id="rc-by-err" role={error ? 'alert' : undefined} className="w-full text-xs text-bad">
          {error ?? 'Pick a time between 5 pm and 6 am.'}
        </p>
      )}
    </form>
  )
}
