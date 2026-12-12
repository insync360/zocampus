// The platform console's "Invite admin" dialog (SchoolSettingsTab.tsx), its logic apart from the markup so it can be
// tested without a DOM.
//
// - Send: POST /platform/schools/:id/admin-invite. When nothing here can deliver on that channel (production with no
//   provider), the server refuses with channel_not_configured instead of pretending; the dialog says so under the
//   choice and suggests "Copy a link".
// - Copy a link: POST /platform/schools/:id/admin-invite/link, a fresh Idempotency-Key per click. Nothing is sent; the
//   one-time link comes back this once, for the platform owner to share by hand (InviteLinkDialog).
import type {
  AdminInviteLinkResponse,
  AdminInviteRequest,
  AdminInviteResponse,
  PlatformSchoolSettingsView,
} from '@shared/onboarding'
import { ApiError } from '@/lib/api'

export type AdminDelivery = 'send' | 'link'

export interface AdminInviteForm {
  name: string
  /** What the admin signs in with, and for a send where the link goes. */
  channel: 'email' | 'phone'
  address: string
  delivery: AdminDelivery
}

export interface AdminInviteApi {
  inviteAdmin: (id: string, body: AdminInviteRequest) => Promise<AdminInviteResponse>
  copyAdminInviteLink: (id: string, body: AdminInviteRequest, idempotencyKey?: string) => Promise<AdminInviteLinkResponse>
  newKey: () => string
}

export type AdminInviteOutcome =
  | { kind: 'sent'; name: string; channel: 'email' | 'phone' }
  | { kind: 'link'; invite: AdminInviteLinkResponse }
  /** `field`: the form field the message belongs under ('delivery' when sending can't work here). */
  | { kind: 'failed'; message: string; field?: 'name' | 'address' | 'delivery' }

const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/
const MOBILE_RE = /^(?:\+?91)?[6-9]\d{9}$/

/** The form's own checks; the server checks again. */
export function adminInviteErrors(form: AdminInviteForm): Partial<Record<'name' | 'address', string>> {
  const e: Partial<Record<'name' | 'address', string>> = {}
  if (!form.name.trim()) e.name = 'Enter the admin’s name.'
  if (form.channel === 'email' && !EMAIL_RE.test(form.address.trim())) e.address = 'Enter an email address.'
  if (form.channel === 'phone' && !MOBILE_RE.test(form.address.replace(/[\s()-]/g, '')))
    e.address = 'Enter a 10-digit mobile number.'
  return e
}

export async function submitAdminInvite(
  schoolId: string,
  form: AdminInviteForm,
  api: AdminInviteApi,
): Promise<AdminInviteOutcome> {
  const body: AdminInviteRequest = {
    name: form.name.trim(),
    channel: form.channel,
    ...(form.channel === 'email' ? { email: form.address.trim() } : { phone: form.address.trim() }),
  }
  try {
    if (form.delivery === 'link') {
      return { kind: 'link', invite: await api.copyAdminInviteLink(schoolId, body, api.newKey()) }
    }
    await api.inviteAdmin(schoolId, body)
    return { kind: 'sent', name: body.name, channel: form.channel }
  } catch (err) {
    if (err instanceof ApiError && err.code === 'channel_not_configured') {
      return { kind: 'failed', message: err.message, field: 'delivery' }
    }
    if (err instanceof ApiError && err.code === 'validation_failed' && Array.isArray(err.details)) {
      const path = (err.details as { path?: string }[])[0]?.path ?? ''
      const field = path.endsWith('name') ? 'name' : path.endsWith('email') || path.endsWith('phone') ? 'address' : undefined
      return { kind: 'failed', message: err.message, field }
    }
    return { kind: 'failed', message: err instanceof ApiError ? err.message : 'Try again.' }
  }
}

/** The "First admin" card's line for the latest invite: how it went out (sent, or a link copied), when, and expiry. */
export function adminInviteSummary(
  invite: NonNullable<PlatformSchoolSettingsView['adminInvite']>,
  formatInstant: (iso: string) => string,
): string {
  const how =
    invite.delivery === 'link'
      ? `link copied, nothing sent (signs in with ${invite.channel === 'email' ? 'email' : 'mobile'})`
      : `by ${invite.channel === 'email' ? 'email' : 'SMS'}`
  const when = `${invite.delivery === 'link' ? 'made' : 'sent'} ${formatInstant(invite.sentAt)}`
  const expires = invite.status === 'pending' ? ` · expires ${formatInstant(invite.expiresAt)}` : ''
  return `${invite.name} · ${how} · ${when}${expires}`
}
