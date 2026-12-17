// The staff profile's app card (native app Phase 4): the "Admissions visits" switch, and "Invite to sign in" with the
// roles a person can be given, Sales executive among them.
//
// - The switch (PUT /admissions/staff/:id/field, admissions.field.manage: admin only) shows an Admissions tab in
//   the person's ZoCampus app. Turning it off sends their open leads back to Unassigned. It needs the Admissions module
//   on, and an app role (422 not_app_user otherwise).
// - Its state is `fieldSwitch` from GET /admissions/assignees (staff.admissions_field). A sales executive does field
//   visits by role (`field` with the switch off): the card says so and the switch is not offered.
// - The invite is POST /auth/invites { staffId, roles, channel }; the server decides which roles the inviter may give.
//   "Copy a link" is POST /auth/invites/link { staffId, roles, channel? }: nothing is sent, and the one-time link comes
//   back once for the office to share by hand (InviteLinkDialog); copying again makes a new link and the old one stops
//   working. The office picks what the person signs in with (phone by default, or email).
// The demo school keeps "Send" on the page only (it never messages anyone) but copies a REAL link, since nothing is
// sent (inviteFlow.ts). A dev-switcher session keeps both on the page only, like the rest of the mock.
// The switch can't be saved in the demo school (it's off the server path there), so a signed-in demo session shows it
// off and greyed out with a note, rather than a switch that says "switched on" and is off again after a refresh.
import { useState } from 'react'
import type { SchoolRole } from '@shared/auth'
import { ADMISSIONS_ERRORS } from '@shared/admissions-field'
import type { Staff } from '@/mock'
import { ApiError, newIdempotencyKey } from '@/lib/api'
import { copyStaffInviteLink, sendStaffInvite, type StaffInviteLink } from '@/data/people/invites'
import { apiIdOf } from '@/data/people/read'
import { useDataSource } from '@/data/source'
import { useCan } from '@/lib/permissions'
import { useIsRealSchool } from '@/lib/schoolStatus'
import { useSession } from '@/store'
import { useAdmissionsActions, useAssigneesQuery } from '@/data/admissions/hooks'
import { SectionCard, SidePanel, toast } from '@/components/app'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { InviteLinkDialog } from './InviteLinkDialog'
import { runStaffInvite, type Delivery } from './inviteFlow'

/**
 * The roles an invite can give, in the order the picker lists them. `principalMay`: the principal may give it too.
 * Mirrors the server's GRANTABLE (server/src/auth/invites.ts), which decides; keep the two in step.
 */
export const INVITE_ROLES: { role: SchoolRole; label: string; hint?: string; principalMay: boolean }[] = [
  { role: 'teacher', label: 'Teacher', principalMay: true },
  { role: 'staff', label: 'Non-teaching staff', principalMay: true },
  { role: 'sales_executive', label: 'Sales executive', hint: 'The ZoCampus app only: records admissions home visits. No website menus.', principalMay: true },
  { role: 'warden', label: 'Warden', hint: 'The ZoCampus app only: takes the night roll call in the hostel buildings listed against them. No website menus.', principalMay: true },
  { role: 'front_office', label: 'Front office', principalMay: true },
  { role: 'counsellor', label: 'Counsellor', principalMay: true },
  { role: 'principal', label: 'Principal', principalMay: false },
  { role: 'accountant', label: 'Accountant', principalMay: false },
  { role: 'admin', label: 'Admin', principalMay: false },
]

export function AppAccessCard({ member }: { member: Staff }) {
  const real = useIsRealSchool()
  const serverSession = useDataSource() === 'api'
  const admissionsOn = useSession((s) => s.activeModules.adm !== false)
  const serverRole = useSession((s) => s.serverRole)
  const canManage = useCan('admissions.field.manage')
  const canInvite = useCan('users.invite')
  const assignees = useAssigneesQuery(real && admissionsOn && canManage)
  const actions = useAdmissionsActions()
  const [mockOn, setMockOn] = useState(false)
  const [saving, setSaving] = useState(false)
  const [inviting, setInviting] = useState(false)
  // The copied link, only while its dialog is open: closing drops it, and the server can't show it again.
  const [copied, setCopied] = useState<StaffInviteLink | null>(null)

  const listed = assignees.data?.find((a) => a.id === member.id)
  // Someone not listed (no account, or left) has their switch off as far as anyone can act on it.
  const switchOn = real ? Boolean(listed?.fieldSwitch) : mockOn
  // Field visits by role (a sales executive): always on, whatever the switch.
  const byRole = real && Boolean(listed?.field) && !listed?.fieldSwitch
  const on = switchOn || byRole
  const known = !real || assignees.data !== undefined
  // A signed-in session on the demo school: the switch isn't saved there.
  const demoSchool = serverSession && !real
  const disabled = demoSchool || !canManage || !admissionsOn || saving || !known || byRole

  async function toggle(next: boolean) {
    if (!real) {
      setMockOn(next)
      toast.success(next ? 'Admissions visits switched on' : 'Admissions visits switched off', { description: member.name })
      return
    }
    setSaving(true)
    try {
      const result = await actions.setStaffField(member.id, next)
      toast.success(next ? 'Admissions visits switched on' : 'Admissions visits switched off', {
        description: next
          ? `${member.name} gets an Admissions tab in the ZoCampus app.`
          : result.unassigned
            ? `${result.unassigned} open ${result.unassigned === 1 ? 'enquiry' : 'enquiries'} went back to Unassigned.`
            : member.name,
      })
    } catch (error) {
      const code: string | null = error instanceof ApiError ? error.code : null
      toast.error(next ? "Admissions visits weren't switched on" : "Admissions visits weren't switched off", {
        description:
          code === ADMISSIONS_ERRORS.notAppUser
            ? `${member.name} can't use the app yet. Invite them to sign in as a teacher, non-teaching staff, principal or sales executive first.`
            : error instanceof Error && error.message
              ? error.message
              : 'Check the connection and try again.',
      })
    } finally {
      setSaving(false)
    }
  }

  return (
    <SectionCard title="ZoCampus app">
      <div className="flex flex-col divide-y divide-line">
        <div className="flex items-start gap-4 px-5 py-4">
          <div className="min-w-0 flex-1">
            <Label htmlFor="adm-field" className="text-sm font-semibold text-ink">
              Admissions visits
            </Label>
            <p className="mt-0.5 text-xs text-ink2">
              Shows an Admissions tab in their app, to record home visits with a photo and the location. Turning it off sends their open enquiries back
              to Unassigned.
            </p>
            {byRole && <p className="mt-1 text-xs text-ink3">Always on: their Sales executive role records visits.</p>}
            {demoSchool && (
              <p className="mt-1 text-xs text-ink3">Demo school: this switch isn't saved. A Sales executive records visits by their role anyway.</p>
            )}
            {!demoSchool && !admissionsOn && <p className="mt-1 text-xs text-ink3">Switch on Admissions in Settings → Modules first.</p>}
            {!demoSchool && admissionsOn && !canManage && <p className="mt-1 text-xs text-ink3">Only the admin or the principal can change this.</p>}
          </div>
          <Switch id="adm-field" checked={on} disabled={disabled} onCheckedChange={(v) => void toggle(v)} aria-label={`Admissions visits for ${member.name}`} className="mt-1" />
        </div>
        {canInvite && (
          <div className="flex flex-wrap items-center gap-3 px-5 py-4">
            <p className="min-w-0 flex-1 text-xs text-ink2">Send a sign-in link by SMS or email, or copy it to share yourself, with the roles they get.</p>
            <Button size="sm" variant="outline" onClick={() => setInviting(true)}>
              Invite to sign in
            </Button>
          </div>
        )}
      </div>
      <InvitePanel member={member} open={inviting} onOpenChange={setInviting} real={real} serverSession={serverSession} principal={serverRole === 'principal'} onLink={setCopied} />
      <InviteLinkDialog invite={copied} onClose={() => setCopied(null)} />
    </SectionCard>
  )
}

const DELIVERY_LABEL: Record<Delivery, string> = {
  phone: 'SMS to their phone',
  email: 'Email',
  link: 'Copy a link to share myself (for example on WhatsApp)',
}

function InvitePanel({
  member,
  open,
  onOpenChange,
  real,
  serverSession,
  principal,
  onLink,
}: {
  member: Staff
  open: boolean
  onOpenChange: (o: boolean) => void
  real: boolean
  serverSession: boolean
  principal: boolean
  onLink: (invite: StaffInviteLink) => void
}) {
  const [roles, setRoles] = useState<SchoolRole[]>([])
  const [channel, setChannel] = useState<Delivery>('phone')
  const [signInWith, setSignInWith] = useState<'phone' | 'email'>('phone')
  const [saving, setSaving] = useState(false)
  const [key, setKey] = useState('')
  const [touched, setTouched] = useState(false)
  const choices = INVITE_ROLES.filter((r) => !principal || r.principalMay)

  function reset(o: boolean) {
    if (o) {
      setRoles([])
      setChannel('phone')
      setSignInWith('phone')
      setTouched(false)
      setKey(newIdempotencyKey())
    }
    onOpenChange(o)
  }

  async function send() {
    setTouched(true)
    if (!roles.length || saving) return
    const label = roles.map((r) => INVITE_ROLES.find((c) => c.role === r)?.label ?? r).join(', ')
    setSaving(true)
    try {
      const outcome = await runStaffInvite(
        {
          delivery: channel,
          // Phone is the server's own default: sent only when the office picked email.
          signInWith: signInWith === 'email' ? 'email' : undefined,
          serverSession,
          real,
          staffId: apiIdOf(member.id),
          roles,
          name: member.name,
          label,
          sendKey: key,
        },
        { send: sendStaffInvite, copy: copyStaffInviteLink, newKey: newIdempotencyKey, toast },
      )
      if (outcome.kind === 'link') onLink(outcome.invite)
      if (outcome.kind !== 'failed') onOpenChange(false)
    } finally {
      setSaving(false)
    }
  }

  return (
    <SidePanel
      open={open}
      onOpenChange={reset}
      title={`Invite ${member.name}`}
      description="They set a password from the link (valid 7 days). App roles sign in to the ZoCampus app; office roles use the website."
      footer={
        <>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button onClick={() => void send()} disabled={saving}>
            {channel === 'link' ? 'Get link' : 'Send invite'}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-5">
        <fieldset className="flex flex-col gap-2">
          <legend className="mb-1 text-sm font-semibold text-ink2">Roles</legend>
          {choices.map((c) => (
            <label key={c.role} className="flex cursor-pointer items-start gap-2 text-sm text-ink">
              <Checkbox
                className="mt-0.5"
                checked={roles.includes(c.role)}
                onCheckedChange={(v) => setRoles((rs) => (v === true ? [...rs, c.role] : rs.filter((r) => r !== c.role)))}
              />
              <span>
                {c.label}
                {c.hint && <span className="block text-xs text-ink3">{c.hint}</span>}
              </span>
            </label>
          ))}
          {touched && !roles.length && <p className="text-xs font-medium text-bad">Pick at least one role.</p>}
        </fieldset>
        <fieldset className="flex flex-col gap-2">
          <legend className="mb-1 text-sm font-semibold text-ink2">Send the link by</legend>
          {(['phone', 'email', 'link'] as const).map((c) => (
            <label key={c} className="flex cursor-pointer items-center gap-2 text-sm text-ink">
              <input type="radio" name="invite-channel" value={c} checked={channel === c} onChange={() => setChannel(c)} className="accent-role" />
              {DELIVERY_LABEL[c]}
            </label>
          ))}
          {channel === 'link' && (
            <p className="text-xs text-ink3">Nothing is sent. You get the link once, to copy and send to {member.name} only. Getting it again makes a new link and the old one stops working.</p>
          )}
        </fieldset>
        {channel === 'link' && (
          <fieldset className="flex flex-col gap-2">
            <legend className="mb-1 text-sm font-semibold text-ink2">They sign in with</legend>
            {(['phone', 'email'] as const).map((w) => (
              <label key={w} className="flex cursor-pointer items-center gap-2 text-sm text-ink">
                <input type="radio" name="invite-sign-in-with" value={w} checked={signInWith === w} onChange={() => setSignInWith(w)} className="accent-role" />
                {w === 'phone' ? 'The phone number on their staff record' : 'The email address on their staff record'}
              </label>
            ))}
          </fieldset>
        )}
      </div>
    </SidePanel>
  )
}
