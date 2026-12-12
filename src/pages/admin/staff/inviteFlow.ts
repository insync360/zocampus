// What "Invite to sign in" does on the staff card (AppAccessCard.tsx), kept apart from the panel so it can be tested
// without a DOM.
//
// - Send (SMS or email): POST /v1/auth/invites. At the demo school (and in a dev-switcher session) it is only pretended:
//   the demo never messages anyone.
// - Copy a link: POST /v1/auth/invites/link, at any school with a signed-in session, the demo school included (12 Dec
//   2026): nothing is sent, so there is nothing to fake, and the office gets a real link to try. Only a dev-switcher
//   session (no server) can't make one. The link binds to the staff record's phone unless the office picks email.
import type { SchoolRole } from '@shared/auth'
import type { StaffInviteInput, StaffInviteLink, StaffInviteLinkInput, StaffInviteResult } from '@/data/people/invites'

export type Delivery = 'phone' | 'email' | 'link'

export interface InviteRequest {
  delivery: Delivery
  /** For a copied link: what they will sign in with (the record's phone by default). */
  signInWith?: 'phone' | 'email'
  /** A signed-in session talking to the server (not the dev switcher). */
  serverSession: boolean
  /** A real (non-demo) school. */
  real: boolean
  /** The server's id for the staff member (bridged demo records have mock ids), or undefined when it has none. */
  staffId: string | undefined
  roles: SchoolRole[]
  name: string
  /** The roles' labels, for the toast. */
  label: string
  /** The form's Idempotency-Key for a send. */
  sendKey: string
}

export interface InviteDeps {
  send: (input: StaffInviteInput, key: string) => Promise<StaffInviteResult>
  copy: (input: StaffInviteLinkInput, key: string) => Promise<StaffInviteLink>
  newKey: () => string
  toast: {
    success: (message: string, opts?: { description?: string }) => void
    info: (message: string, opts?: { description?: string }) => void
    error: (message: string, opts?: { description?: string }) => void
  }
}

/** What happened: done (close the panel), the copied link to show once, or a failure (keep the panel open). */
export type InviteOutcome = { kind: 'done' } | { kind: 'link'; invite: StaffInviteLink } | { kind: 'failed' }

const reason = (error: unknown) =>
  error instanceof Error && error.message ? error.message : 'Check the connection and try again.'

export async function runStaffInvite(req: InviteRequest, deps: InviteDeps): Promise<InviteOutcome> {
  if (req.delivery === 'link') {
    if (!req.serverSession) {
      deps.toast.info('Invite link not made', { description: `${req.name} · ${req.label} · sign in to make a real link.` })
      return { kind: 'done' }
    }
    if (!req.staffId) {
      deps.toast.error('Invite link not made', { description: `${req.name} isn't on the server yet.` })
      return { kind: 'failed' }
    }
    try {
      // A fresh key each time: every copy is a new link (the server keeps no answer to replay).
      const invite = await deps.copy(
        { staffId: req.staffId, roles: req.roles, ...(req.signInWith ? { channel: req.signInWith } : {}) },
        deps.newKey(),
      )
      return { kind: 'link', invite }
    } catch (error) {
      deps.toast.error('Invite link not made', { description: reason(error) })
      return { kind: 'failed' }
    }
  }
  if (!req.real) {
    // The demo school (and the dev switcher) never messages anyone.
    deps.toast.success('Invite sent', { description: `${req.name} · ${req.label}` })
    return { kind: 'done' }
  }
  if (!req.staffId) {
    deps.toast.error('Invite not sent', { description: `${req.name} isn't on the server yet.` })
    return { kind: 'failed' }
  }
  try {
    await deps.send({ staffId: req.staffId, roles: req.roles, channel: req.delivery }, req.sendKey)
    deps.toast.success('Invite sent', {
      description: `${req.name} · ${req.label} · by ${req.delivery === 'phone' ? 'SMS' : 'email'}`,
    })
    return { kind: 'done' }
  } catch (error) {
    deps.toast.error('Invite not sent', { description: reason(error) })
    return { kind: 'failed' }
  }
}
