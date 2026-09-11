import { useEffect, useState } from 'react'
import { getEnquiry, LOST_REASONS } from '@/mock'
import { useDataStore } from '@/store'
import { Dialog, toast } from '@/components/app'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Textarea } from '@/components/ui/textarea'

interface LostDialogProps {
  enquiryId?: string
  open: boolean
  onOpenChange: (open: boolean) => void
}

/** "Mark lost" with a reason. Remembers the stage it was lost from (for the funnel and "Reopen"). */
export function LostDialog({ enquiryId, open, onOpenChange }: LostDialogProps) {
  const update = useDataStore((s) => s.updateEnquiry)
  const addNote = useDataStore((s) => s.addEnquiryNote)
  const e = enquiryId ? getEnquiry(enquiryId) : undefined
  const [reason, setReason] = useState(LOST_REASONS[0])
  const [note, setNote] = useState('')

  useEffect(() => {
    if (!open) return
    setReason(LOST_REASONS[0])
    setNote('')
  }, [open])

  function markLost() {
    if (!e) return
    update(e.id, { stage: 'lost', lostReason: reason, lostFromStage: e.stage === 'lost' ? e.lostFromStage : e.stage })
    addNote(e.id, `Marked lost: ${reason}${note.trim() ? ` · ${note.trim()}` : ''}.`)
    toast.info('Marked lost', { description: `${e.childName} · ${reason}` })
    onOpenChange(false)
  }

  return (
    <Dialog
      open={open && Boolean(e)}
      onOpenChange={onOpenChange}
      title={e ? `Mark ${e.childName} as lost?` : 'Mark as lost?'}
      description="The card moves to the Lost column. You can reopen it later."
      footer={
        <>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button variant="destructive" onClick={markLost}>
            Mark lost
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="lost-reason" className="text-ink2">
            Reason
          </Label>
          <Select value={reason} onValueChange={setReason}>
            <SelectTrigger id="lost-reason" className="w-full bg-paper">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {LOST_REASONS.map((r) => (
                <SelectItem key={r} value={r}>
                  {r}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="lost-note" className="text-ink2">
            Note <span className="font-normal text-ink3">(optional)</span>
          </Label>
          <Textarea id="lost-note" rows={2} value={note} onChange={(ev) => setNote(ev.target.value.slice(0, 200))} placeholder="e.g. Took admission at a school in Jayanagar" />
        </div>
      </div>
    </Dialog>
  )
}
