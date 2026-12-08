// A real school's lead asks before it becomes Admitted (lane W review I1): the owner gets the scoreboard credit, and
// it can't be reassigned while it stays Admitted. Used by the board's drop and the enquiry panel's stage stepper.
import { useState } from 'react'
import { admitCreditText } from '@/data/admissions/view'
import type { Enquiry } from '@/mock'
import { ConfirmDialog, toast } from '@/components/app'
import { admissionsErrorText, useAdmissions } from './source'

/** `ask(e)` opens the confirmation; `dialog` renders it. */
export function useAdmittedConfirm() {
  const { ownerName, updateEnquiry } = useAdmissions()
  const [lead, setLead] = useState<Enquiry | null>(null)

  async function confirm() {
    const e = lead
    setLead(null)
    if (!e) return
    try {
      await updateEnquiry(e.id, e.stage === 'lost' ? { stage: 'admitted', lostReason: undefined } : { stage: 'admitted' })
      toast.success('Marked admitted', { description: `${e.childName} · add the student in Students` })
    } catch (error) {
      toast.error('Not marked admitted', { description: admissionsErrorText(error) })
    }
  }

  const dialog = (
    <ConfirmDialog
      open={lead !== null}
      onOpenChange={(o) => !o && setLead(null)}
      title={lead ? `Mark ${lead.childName} admitted?` : 'Mark admitted?'}
      description={
        lead
          ? `${admitCreditText(ownerName(lead))} It can't be reassigned while it stays in Admitted. Add the student in Students afterwards.`
          : undefined
      }
      confirmLabel="Mark admitted"
      onConfirm={() => void confirm()}
    />
  )
  return { ask: setLead, dialog }
}
