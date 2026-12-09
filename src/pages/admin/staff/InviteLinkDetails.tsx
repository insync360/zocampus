// The body of the "Copy invite link" dialog (InviteLinkDialog.tsx): the one-time link with a Copy button, who it's for,
// when it expires (India time), and the warning. Kept apart from the dialog so it renders without a DOM (tests).
import type { Ref } from 'react'
import { Copy, ShieldAlert } from 'lucide-react'
import { istLocal } from '@/data/admissions/view'
import type { StaffInviteLink } from '@/data/people/invites'
import { formatDate, formatTime, parseISODate } from '@/lib/format'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'

export type InviteLinkShown = Pick<StaffInviteLink, 'link' | 'name' | 'expiresAt' | 'channel'>

/** "Wed, 16 Dec 2026, 6:15 PM", in India time. */
function expiresText(iso: string): string {
  const at = istLocal(iso)
  return `${formatDate(parseISODate(at.slice(0, 10)), { year: true })}, ${formatTime(at.slice(11, 16))}`
}

/** The dialog's body: the link with a Copy button, who it's for, when it expires, and the warning. */
export function InviteLinkDetails({ invite, onCopy, inputRef }: { invite: InviteLinkShown; onCopy: () => void; inputRef?: Ref<HTMLInputElement> }) {
  const signInWith = invite.channel === 'phone' ? 'their phone number' : 'their email address'
  return (
    <div className="flex flex-col gap-4 text-sm text-ink2">
      <p>
        Send this link to <span className="font-semibold text-ink">{invite.name}</span> yourself, for example on WhatsApp. They open it, set a password,
        and from then on sign in with {signInWith} on their staff record and that password.
      </p>
      <div className="flex gap-2">
        <Input
          ref={inputRef}
          readOnly
          autoComplete="off"
          value={invite.link}
          aria-label={`Invite link for ${invite.name}`}
          onFocus={(e) => e.currentTarget.select()}
          className="min-w-0 flex-1 font-mono text-xs"
        />
        <Button type="button" onClick={onCopy}>
          <Copy aria-hidden />
          Copy link
        </Button>
      </div>
      <p>
        Expires {expiresText(invite.expiresAt)}. It works once. This is the only time it is shown: if it is lost, get a new one from the invite panel,
        and this one stops working.
      </p>
      <div className="flex items-start gap-2 rounded-card border border-line bg-paper2 px-3 py-2.5 text-ink">
        <ShieldAlert aria-hidden className="mt-0.5 size-4 shrink-0 text-warn" />
        <p>
          Anyone with this link can set this person's password: send it only to {invite.name}.
        </p>
      </div>
    </div>
  )
}
