import { useEffect, useState } from 'react'
import { assigneeOptions, splitForAssign } from '@/data/admissions/view'
import { Dialog, toast } from '@/components/app'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { admissionsErrorText, useAdmissions } from './source'

const UNASSIGNED = 'unassigned'

/**
 * "Assign to" for the selected enquiries (Phase 4). A real school's choices are GET /assignees: field people first,
 * marked "field visits" (the owner gets a push in the app), then the office. Unassigned takes them back. Admitted
 * enquiries in the selection are left out and named: they keep their owner (the server refuses the whole batch).
 */
export function AssignDialog({ leadIds, open, onOpenChange }: { leadIds: string[]; open: boolean; onOpenChange: (open: boolean) => void }) {
  const { owners, assign, getEnquiries } = useAdmissions()
  const { assignable, admitted } = splitForAssign(getEnquiries(), leadIds)
  const count = (n: number) => `${n} ${n === 1 ? 'enquiry' : 'enquiries'}`
  const options = assigneeOptions(owners)
  const [owner, setOwner] = useState('')
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    if (open) setOwner('')
  }, [open])

  async function save() {
    if (!owner || saving || !assignable.length) return
    setSaving(true)
    try {
      await assign(assignable, owner === UNASSIGNED ? null : owner)
      const name = owner === UNASSIGNED ? 'Unassigned' : (owners.find((o) => o.id === owner)?.name ?? '')
      toast.success(owner === UNASSIGNED ? 'Enquiries unassigned' : 'Enquiries assigned', {
        description: `${count(assignable.length)} · ${name}${admitted.length ? ` · ${count(admitted.length)} admitted kept their owner` : ''}`,
      })
      onOpenChange(false)
    } catch (error) {
      toast.error('Not assigned', { description: admissionsErrorText(error) })
    } finally {
      setSaving(false)
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={`Assign ${count(assignable.length)}`}
      description="Field people see the families in their ZoCampus app."
      footer={
        <>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button onClick={() => void save()} disabled={!owner || saving || !assignable.length}>
            Assign
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-1.5">
        {admitted.length > 0 && (
          <p className="mb-2 rounded-control bg-paper2 px-3 py-2 text-xs text-ink2">
            {admitted.length === leadIds.length ? 'Nothing to assign: ' : 'Left out: '}
            {admitted.map((e) => e.childName).join(', ')} {admitted.length === 1 ? 'is' : 'are'} admitted and keep{admitted.length === 1 ? 's' : ''} the
            owner who has the credit.
          </p>
        )}
        <Label htmlFor="assign-to" className="text-ink2">
          Assign to
        </Label>
        <Select value={owner} onValueChange={setOwner}>
          <SelectTrigger id="assign-to" className="w-full bg-paper">
            <SelectValue placeholder="Choose a person" />
          </SelectTrigger>
          <SelectContent>
            {options.map((o) => (
              <SelectItem key={o.value} value={o.value}>
                {o.label}
              </SelectItem>
            ))}
            <SelectItem value={UNASSIGNED}>Unassigned</SelectItem>
          </SelectContent>
        </Select>
        {options.length === 0 && (
          <p className="text-xs text-ink3">Nobody can own enquiries yet. Turn on "Admissions visits" on a staff profile, or invite a sales executive.</p>
        )}
      </div>
    </Dialog>
  )
}
