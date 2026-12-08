import { useEffect, useState } from 'react'
import { assigneeOptions } from '@/data/admissions/view'
import { Dialog, toast } from '@/components/app'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { admissionsErrorText, useAdmissions } from './source'

const UNASSIGNED = 'unassigned'

/**
 * "Assign to" for the selected enquiries (Phase 4). A real school's choices are GET /assignees: field people first,
 * marked "field visits" (the owner gets a push in the app), then the office. Unassigned takes them back.
 */
export function AssignDialog({ leadIds, open, onOpenChange }: { leadIds: string[]; open: boolean; onOpenChange: (open: boolean) => void }) {
  const { owners, assign } = useAdmissions()
  const options = assigneeOptions(owners)
  const [owner, setOwner] = useState('')
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    if (open) setOwner('')
  }, [open])

  async function save() {
    if (!owner || saving) return
    setSaving(true)
    try {
      await assign(leadIds, owner === UNASSIGNED ? null : owner)
      const name = owner === UNASSIGNED ? 'Unassigned' : (owners.find((o) => o.id === owner)?.name ?? '')
      toast.success(owner === UNASSIGNED ? 'Enquiries unassigned' : 'Enquiries assigned', {
        description: `${leadIds.length} ${leadIds.length === 1 ? 'enquiry' : 'enquiries'} · ${name}`,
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
      title={`Assign ${leadIds.length} ${leadIds.length === 1 ? 'enquiry' : 'enquiries'}`}
      description="Field people see the families in their ZoCampus app. Admitted enquiries keep their owner."
      footer={
        <>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button onClick={() => void save()} disabled={!owner || saving}>
            Assign
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-1.5">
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
