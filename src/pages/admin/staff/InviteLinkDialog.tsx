// "Copy invite link" (launch fix, 9 Dec 2026): shows the one-time sign-in link the server returned, once, for the
// office to share by hand (WhatsApp). The link lives only in this dialog's state: closing it drops it, and the server
// can't show it again (it keeps only a hash). Copying again from the invite panel issues a new link and the old one
// stops working.
import { useRef } from 'react'
import { Dialog } from '@/components/app/Dialog'
import { toast } from '@/components/app/Toast'
import { Button } from '@/components/ui/button'
import { InviteLinkDetails, type InviteLinkShown } from './InviteLinkDetails'

/** Shows `invite` while it is set; closing calls onClose, which must drop it. */
export function InviteLinkDialog({ invite, onClose }: { invite: InviteLinkShown | null; onClose: () => void }) {
  const input = useRef<HTMLInputElement>(null)

  function copy() {
    if (!invite) return
    const fallback = () => {
      input.current?.focus()
      input.current?.select()
      toast.error("Couldn't copy the link", { description: 'It is selected: copy it with Ctrl+C (or long-press on a phone).' })
    }
    if (!navigator.clipboard?.writeText) return fallback()
    navigator.clipboard.writeText(invite.link).then(
      () => toast.success('Link copied', { description: `Send it only to ${invite.name}.` }),
      fallback,
    )
  }

  return (
    <Dialog
      open={invite !== null}
      onOpenChange={(o) => {
        if (!o) onClose()
      }}
      title={invite ? `Invite link for ${invite.name}` : 'Invite link'}
      footer={<Button onClick={onClose}>Done</Button>}
    >
      {invite && <InviteLinkDetails invite={invite} onCopy={copy} inputRef={input} />}
    </Dialog>
  )
}
