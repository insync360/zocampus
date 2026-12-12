import { useCallback, useEffect, useState } from 'react'
import { CircleAlert, ImageUp, Send } from 'lucide-react'
import {
  BRAND_ACCENT_LABEL,
  BRAND_ACCENTS,
  formatSeriesNumber,
  MESSAGING_CHANNEL_LABEL,
  MESSAGING_CHANNELS,
  NUMBER_SERIES_KINDS,
  NUMBER_SERIES_LABEL,
  numberFormatProblem,
  ONBOARDING_YEAR,
  rupeesToPaise,
  SCHOOL_LANGUAGE_LABEL,
  SCHOOL_LANGUAGES,
  type BrandAccent,
  type PlatformSchoolSettings,
  type PlatformSchoolSettingsView,
} from '@shared/onboarding'
import type { LifecycleState } from '@shared/lifecycle'
import { GRADING_SCHEME_KEYS, GRADING_SCHEMES, type GradingSchemeKey } from '@shared/onboarding-catalog'
import { cn } from '@/lib/utils'
import { ApiError, newIdempotencyKey } from '@/lib/api'
import { platformApi } from '@/lib/platformApi'
import { Dialog, EmptyState, SectionCard, Skeleton, toast } from '@/components/app'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Textarea } from '@/components/ui/textarea'
import { EMAIL_RE, Field } from '@/pages/admin/settings/shared'
import { InviteLinkDialog } from '@/pages/admin/staff/InviteLinkDialog'
import type { InviteLinkShown } from '@/pages/admin/staff/InviteLinkDetails'
import { formatInstant } from './platformUi'
import { adminInviteErrors, adminInviteSummary, submitAdminInvite, type AdminDelivery } from './adminInviteFlow'

/** The role-accent swatches (fixed classes, so Tailwind sees them). */
const SWATCH: Record<BrandAccent, string> = {
  admin: 'bg-role-admin',
  principal: 'bg-role-principal',
  teacher: 'bg-role-teacher',
  parent: 'bg-role-parent',
  accountant: 'bg-role-accountant',
}

interface Draft {
  accent: BrandAccent
  gradingScheme: GradingSchemeKey
  formats: Record<(typeof NUMBER_SERIES_KINDS)[number], string>
  languages: string[]
  channels: string[]
  capRupees: string
  markupPct: string
  phones: string
  emails: string
  paymentMode: 'test' | 'live'
}

function draftOf(s: PlatformSchoolSettings): Draft {
  return {
    accent: s.branding.accent,
    gradingScheme: s.gradingScheme,
    formats: { ...s.numberFormats },
    languages: [...s.languages],
    channels: [...s.channels],
    capRupees: String(s.messagingCapPaise / 100),
    markupPct: String(s.markupPct),
    phones: s.uatWhitelist.phones.join('\n'),
    paymentMode: s.paymentMode,
    emails: s.uatWhitelist.emails.join('\n'),
  }
}

const lines = (text: string) =>
  text
    .split(/[\n,]/)
    .map((l) => l.trim())
    .filter(Boolean)

type Errors = Partial<Record<string, string>>

function validate(d: Draft): Errors {
  const e: Errors = {}
  for (const kind of NUMBER_SERIES_KINDS) {
    const problem = numberFormatProblem(d.formats[kind])
    if (problem) e[`numberFormats.${kind}`] = problem
  }
  if (!/^\d+(\.\d{1,2})?$/.test(d.capRupees.trim()) || Number(d.capRupees) > 100_000_000) {
    e.messagingCapPaise = 'Enter the cap in rupees, up to ₹10,00,00,000 (0 for none).'
  }
  const markup = Number(d.markupPct)
  if (!Number.isInteger(markup) || markup < 0 || markup > 100) e.markupPct = 'Enter a whole percentage from 0 to 100.'
  const badPhone = lines(d.phones).findIndex((p) => !/^(?:\+?91)?[6-9]\d{9}$/.test(p.replace(/[\s()-]/g, '')))
  if (badPhone >= 0) e.uatWhitelist_phones = `Number ${badPhone + 1} isn’t a 10-digit mobile number.`
  const badEmail = lines(d.emails).findIndex((m) => !EMAIL_RE.test(m))
  if (badEmail >= 0) e.uatWhitelist_emails = `Email ${badEmail + 1} isn’t an email address.`
  return e
}

/** The server's field path → the draft field the message goes under. */
function errorKey(path: string): string {
  if (path.startsWith('uatWhitelist.phones')) return 'uatWhitelist_phones'
  if (path.startsWith('uatWhitelist.emails')) return 'uatWhitelist_emails'
  return path
}

/**
 * School detail → Settings (Prompt 8; PLAT-5): what the platform sets per school. Owners edit; support reads. Every
 * save is audited in the platform audit (school.settings_changed).
 */
export function SchoolSettingsTab({
  schoolId,
  canEdit,
  hasAdmin,
  lifecycleState,
  onInvited,
}: {
  schoolId: string
  canEdit: boolean
  hasAdmin: boolean
  /** Invites go out only once people can sign in: not in Draft, suspended or offboarded. */
  lifecycleState: LifecycleState
  onInvited: () => void
}) {
  const [view, setView] = useState<PlatformSchoolSettingsView | null>(null)
  const [loadError, setLoadError] = useState<string>()
  const [draft, setDraft] = useState<Draft | null>(null)
  const [errors, setErrors] = useState<Errors>({})
  const [saving, setSaving] = useState(false)
  const [inviting, setInviting] = useState(false)
  // The copied link, only while its dialog is open: closing drops it, and the server can't show it again.
  const [copied, setCopied] = useState<InviteLinkShown | null>(null)

  const load = useCallback(() => {
    setLoadError(undefined)
    platformApi
      .settings(schoolId)
      .then((v) => {
        setView(v)
        setDraft(draftOf(v.settings))
      })
      .catch((e: unknown) => setLoadError(e instanceof ApiError ? e.message : 'Could not load the settings.'))
  }, [schoolId])
  useEffect(load, [load])

  if (loadError) {
    return <EmptyState icon={CircleAlert} title="Could not load the settings" description={loadError} action={{ label: 'Try again', onClick: load }} compact />
  }
  if (!view || !draft) return <Skeleton className="h-96 w-full" />

  const set = <K extends keyof Draft>(key: K, value: Draft[K]) => setDraft((d) => (d ? { ...d, [key]: value } : d))
  const dirty = JSON.stringify(draft) !== JSON.stringify(draftOf(view.settings))
  const toggle = (list: string[], value: string, on: boolean) => (on ? [...list, value] : list.filter((v) => v !== value))

  async function save() {
    if (!draft) return
    const e = validate(draft)
    setErrors(e)
    if (Object.keys(e).length) return
    setSaving(true)
    try {
      // Only what changed, so two people editing different parts don't undo each other.
      const was = draftOf(view!.settings)
      const changed = (k: keyof Draft) => JSON.stringify(draft[k]) !== JSON.stringify(was[k])
      const next = await platformApi.saveSettings(schoolId, {
        ...(changed('accent') && { branding: { accent: draft.accent } }),
        ...(changed('gradingScheme') && { gradingScheme: draft.gradingScheme }),
        ...(changed('formats') && { numberFormats: draft.formats }),
        ...(changed('languages') && { languages: SCHOOL_LANGUAGES.filter((l) => draft.languages.includes(l)) }),
        ...(changed('channels') && { channels: MESSAGING_CHANNELS.filter((c) => draft.channels.includes(c)) }),
        ...(changed('capRupees') && { messagingCapPaise: rupeesToPaise(Number(draft.capRupees)) }),
        ...(changed('markupPct') && { markupPct: Number(draft.markupPct) }),
        ...(changed('paymentMode') && { paymentMode: draft.paymentMode }),
        ...((changed('phones') || changed('emails')) && {
          uatWhitelist: { phones: lines(draft.phones), emails: lines(draft.emails) },
        }),
      })
      setView(next)
      setDraft(draftOf(next.settings))
      toast.success('Settings saved', { description: 'Recorded in the platform audit.' })
    } catch (err) {
      if (err instanceof ApiError && err.code === 'validation_failed' && Array.isArray(err.details)) {
        const first = (err.details as { path?: string; message?: string }[])[0]
        if (first?.path) setErrors({ [errorKey(first.path)]: first.message ?? err.message })
      }
      toast.error('Settings not saved', { description: err instanceof ApiError ? err.message : 'Try again.' })
    } finally {
      setSaving(false)
    }
  }

  const invite = view.adminInvite
  const canInvite = !['draft', 'suspended', 'offboarded'].includes(lifecycleState)
  const inputsOff = !canEdit || saving

  return (
    <div className="space-y-6">
      <SectionCard
        title="First admin"
        aside={invite ? `${invite.status === 'accepted' ? 'Signed up' : invite.status === 'pending' ? 'Invite pending' : 'Invite expired'}` : 'Not invited yet'}
        action={
          canEdit && !hasAdmin && canInvite ? (
            <Button size="sm" variant="outline" onClick={() => setInviting(true)}>
              <Send />
              {invite ? 'Send a new invite' : 'Invite admin'}
            </Button>
          ) : undefined
        }
      >
        <p className="p-4 text-sm text-ink2">
          {invite
            ? adminInviteSummary(invite, formatInstant)
            : 'Invite the person who will run ZoCampus at the school. They set a password from the link.'}
          {lifecycleState === 'draft' && !hasAdmin && ' Move the school to Setup to invite its admin: nobody can sign in to a Draft school.'}
        </p>
      </SectionCard>

      <div className="grid gap-6 lg:grid-cols-2">
        <SectionCard title="Branding">
          <div className="space-y-4 p-4">
            <fieldset>
              <legend className="mb-2 text-sm font-medium text-ink2">Colour</legend>
              <div className="flex flex-wrap gap-2">
                {BRAND_ACCENTS.map((a) => (
                  <label key={a} className={cn('flex cursor-pointer items-center gap-2 rounded-control border px-3 py-2 text-sm text-ink', draft.accent === a ? 'border-role bg-role-tint' : 'border-line bg-paper', inputsOff && 'cursor-not-allowed opacity-70')}>
                    <input type="radio" name="accent" className="sr-only" checked={draft.accent === a} disabled={inputsOff} onChange={() => set('accent', a)} />
                    <span className={cn('size-4 rounded-full', SWATCH[a])} aria-hidden />
                    {BRAND_ACCENT_LABEL[a]}
                  </label>
                ))}
              </div>
              <p className="mt-1.5 text-xs text-ink3">Only the design system’s role colours, so every screen stays readable.</p>
            </fieldset>
            <div className="flex items-center gap-3">
              <div className="flex size-14 items-center justify-center rounded-card border border-dashed border-line bg-paper2 text-xs text-ink3">Logo</div>
              <div>
                <Button size="sm" variant="outline" disabled>
                  <ImageUp />
                  Upload logo
                </Button>
                <p className="mt-1 text-xs text-ink3">Logo upload arrives with file storage (Prompt 9).</p>
              </div>
            </div>
          </div>
        </SectionCard>

        <SectionCard title="Grading and languages">
          <div className="space-y-4 p-4">
            <Field id="st-grading" label="Grading scheme">
              <Select value={draft.gradingScheme} onValueChange={(v) => set('gradingScheme', v as GradingSchemeKey)} disabled={inputsOff}>
                <SelectTrigger id="st-grading" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {GRADING_SCHEME_KEYS.map((k) => (
                    <SelectItem key={k} value={k}>
                      {GRADING_SCHEMES[k].label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
            <fieldset>
              <legend className="mb-1.5 text-sm font-medium text-ink2">Languages</legend>
              <div className="flex flex-wrap gap-2">
                {SCHOOL_LANGUAGES.map((l) => (
                  <label key={l} className="flex cursor-pointer items-center gap-2 rounded-control border border-line bg-paper px-3 py-2 text-sm text-ink has-[:checked]:border-role has-[:checked]:bg-role-tint">
                    <Checkbox checked={draft.languages.includes(l)} disabled={inputsOff || l === 'en'} onCheckedChange={(v) => set('languages', toggle(draft.languages, l, v === true))} />
                    {SCHOOL_LANGUAGE_LABEL[l]}
                  </label>
                ))}
              </div>
              <p className="mt-1.5 text-xs text-ink3">English is always on.</p>
            </fieldset>
          </div>
        </SectionCard>
      </div>

      <SectionCard title="Number series" aside={`Example numbers for ${ONBOARDING_YEAR}`}>
        <div className="grid gap-4 p-4 sm:grid-cols-3">
          {NUMBER_SERIES_KINDS.map((kind) => {
            const error = errors[`numberFormats.${kind}`]
            return (
              <Field key={kind} id={`st-fmt-${kind}`} label={NUMBER_SERIES_LABEL[kind]} error={error} hint={numberFormatProblem(draft.formats[kind]) ? undefined : `First: ${formatSeriesNumber(draft.formats[kind], ONBOARDING_YEAR, 1)}`}>
                <Input id={`st-fmt-${kind}`} className="font-mono" value={draft.formats[kind]} maxLength={30} disabled={inputsOff} onChange={(e) => set('formats', { ...draft.formats, [kind]: e.target.value.toUpperCase() })} aria-invalid={Boolean(error)} />
              </Field>
            )
          })}
          <p className="text-xs text-ink3 sm:col-span-3">
            Parts: <span className="font-mono">{'{YY}'}</span> 26, <span className="font-mono">{'{YYYY}'}</span> 2026, <span className="font-mono">{'{FY}'}</span> 2026-27, <span className="font-mono">{'{SEQ4}'}</span> 0001.
          </p>
        </div>
      </SectionCard>

      <SectionCard title="Messaging" aside="Push and in-app messages are always on and free">
        <div className="grid gap-4 p-4 sm:grid-cols-3">
          <fieldset className="sm:col-span-3">
            <legend className="mb-1.5 text-sm font-medium text-ink2">Paid channels</legend>
            <div className="flex flex-wrap gap-2">
              {MESSAGING_CHANNELS.map((c) => (
                <label key={c} className="flex cursor-pointer items-center gap-2 rounded-control border border-line bg-paper px-3 py-2 text-sm text-ink has-[:checked]:border-role has-[:checked]:bg-role-tint">
                  <Checkbox checked={draft.channels.includes(c)} disabled={inputsOff} onCheckedChange={(v) => set('channels', toggle(draft.channels, c, v === true))} />
                  {MESSAGING_CHANNEL_LABEL[c]}
                </label>
              ))}
            </div>
          </fieldset>
          <Field id="st-cap" label="Monthly cap (₹)" error={errors.messagingCapPaise} hint="SMS and WhatsApp stop at this cost in a month.">
            <Input id="st-cap" inputMode="decimal" value={draft.capRupees} disabled={inputsOff} onChange={(e) => set('capRupees', e.target.value.replace(/[^\d.]/g, ''))} aria-invalid={Boolean(errors.messagingCapPaise)} />
          </Field>
          <Field id="st-markup" label="Markup (%)" error={errors.markupPct} hint="Added to the provider’s cost.">
            <Input id="st-markup" inputMode="numeric" value={draft.markupPct} disabled={inputsOff} onChange={(e) => set('markupPct', e.target.value.replace(/\D/g, ''))} aria-invalid={Boolean(errors.markupPct)} />
          </Field>
        </div>
      </SectionCard>

      <SectionCard
        title="Payment gateway"
        aside={view.paymentModeEffective === 'live' ? 'Running live: real payments' : 'Running in test mode: no real money moves'}
      >
        <div className="flex flex-wrap items-center gap-3 p-4" data-testid="payment-mode">
          {(['test', 'live'] as const).map((mode) => (
            <label key={mode} className="flex cursor-pointer items-center gap-2 rounded-control border border-line bg-paper px-3 py-2 text-sm text-ink has-[:checked]:border-role has-[:checked]:bg-role-tint">
              <input
                type="radio"
                name="st-payment-mode"
                checked={draft.paymentMode === mode}
                disabled={inputsOff || (mode === 'live' && view.isTraining)}
                onChange={() => set('paymentMode', mode)}
              />
              {mode === 'test' ? 'Test mode' : 'Live'}
            </label>
          ))}
          <p className="text-sm text-ink2">
            {view.isTraining
              ? 'A training sandbox always runs payments in test mode.'
              : 'Live takes effect only once the school is live: UAT and handover always run in test mode.'}
          </p>
        </div>
      </SectionCard>

      <SectionCard title="UAT whitelist" aside="UAT, handover and training sandboxes send only to these">
        <div className="grid gap-4 p-4 sm:grid-cols-2">
          <Field id="st-phones" label="Mobile numbers, one per line" error={errors.uatWhitelist_phones}>
            <Textarea id="st-phones" rows={4} value={draft.phones} disabled={inputsOff} onChange={(e) => set('phones', e.target.value)} aria-invalid={Boolean(errors.uatWhitelist_phones)} />
          </Field>
          <Field id="st-emails" label="Emails, one per line" error={errors.uatWhitelist_emails}>
            <Textarea id="st-emails" rows={4} value={draft.emails} disabled={inputsOff} onChange={(e) => set('emails', e.target.value)} aria-invalid={Boolean(errors.uatWhitelist_emails)} />
          </Field>
        </div>
      </SectionCard>

      {canEdit && (
        <div className="flex justify-end gap-2">
          <Button variant="outline" disabled={!dirty || saving} onClick={() => (setDraft(draftOf(view.settings)), setErrors({}))}>
            Discard changes
          </Button>
          <Button disabled={!dirty || saving} onClick={() => void save()}>
            Save settings
          </Button>
        </div>
      )}

      {inviting && (
        <InviteAdminDialog
          schoolId={schoolId}
          onClose={() => setInviting(false)}
          onSent={(link) => {
            setInviting(false)
            if (link) setCopied(link)
            load()
            onInvited()
          }}
        />
      )}
      <InviteLinkDialog invite={copied} onClose={() => setCopied(null)} />
    </div>
  )
}

const DELIVERY_LABEL: Record<AdminDelivery, string> = {
  send: 'Send it to them',
  link: 'Copy a link to share myself (for example on WhatsApp)',
}

function InviteAdminDialog({
  schoolId,
  onClose,
  onSent,
}: {
  schoolId: string
  onClose: () => void
  /** After a send (no link) or a copy (the one-time link, to show once). */
  onSent: (link?: InviteLinkShown) => void
}) {
  const [name, setName] = useState('')
  const [channel, setChannel] = useState<'email' | 'phone'>('email')
  const [address, setAddress] = useState('')
  const [delivery, setDelivery] = useState<AdminDelivery>('send')
  const [errors, setErrors] = useState<Errors>({})
  const [busy, setBusy] = useState(false)

  async function submit() {
    const form = { name, channel, address, delivery }
    const e: Errors = adminInviteErrors(form)
    setErrors(e)
    if (Object.keys(e).length) return
    setBusy(true)
    try {
      const outcome = await submitAdminInvite(schoolId, form, {
        inviteAdmin: platformApi.inviteAdmin,
        copyAdminInviteLink: platformApi.copyAdminInviteLink,
        newKey: newIdempotencyKey,
      })
      if (outcome.kind === 'sent') {
        toast.success('Invite sent', { description: `${outcome.name} · by ${outcome.channel === 'email' ? 'email' : 'SMS'}` })
        onSent()
      } else if (outcome.kind === 'link') {
        onSent(outcome.invite)
      } else {
        if (outcome.field) setErrors({ [outcome.field]: outcome.message })
        toast.error(delivery === 'link' ? 'Invite link not made' : 'Invite not sent', { description: outcome.message })
      }
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => !open && onClose()}
      title="Invite the school’s admin"
      description="A new invite replaces any earlier one nobody has used."
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button disabled={busy} onClick={() => void submit()}>
            {delivery === 'link' ? 'Get link' : 'Send invite'}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <Field id="inv-name" label="Name" error={errors.name}>
          <Input id="inv-name" value={name} maxLength={100} onChange={(e) => setName(e.target.value)} aria-invalid={Boolean(errors.name)} autoFocus />
        </Field>
        <Field id="inv-channel" label="They sign in with">
          <Select value={channel} onValueChange={(v) => setChannel(v as 'email' | 'phone')}>
            <SelectTrigger id="inv-channel" className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="email">Email</SelectItem>
              <SelectItem value="phone">Mobile number</SelectItem>
            </SelectContent>
          </Select>
        </Field>
        <Field id="inv-address" label={channel === 'email' ? 'Email' : 'Mobile'} error={errors.address}>
          <Input id="inv-address" value={address} maxLength={254} onChange={(e) => setAddress(e.target.value)} aria-invalid={Boolean(errors.address)} />
        </Field>
        <fieldset className="flex flex-col gap-2">
          <legend className="mb-1 text-sm font-medium text-ink2">How the link reaches them</legend>
          {(['send', 'link'] as const).map((d) => (
            <label key={d} className="flex cursor-pointer items-center gap-2 text-sm text-ink">
              <input
                type="radio"
                name="inv-delivery"
                value={d}
                checked={delivery === d}
                onChange={() => (setDelivery(d), setErrors((x) => ({ ...x, delivery: undefined })))}
                className="accent-role"
              />
              {d === 'send' ? `${DELIVERY_LABEL.send} by ${channel === 'email' ? 'email' : 'SMS'}` : DELIVERY_LABEL.link}
            </label>
          ))}
          {delivery === 'link' && (
            <p className="text-xs text-ink3">
              Nothing is sent. You get the link once, to copy and send to the admin only. Getting it again makes a new link and the old one stops working.
            </p>
          )}
          {errors.delivery && (
            <p role="alert" className="text-xs font-medium text-bad">
              {errors.delivery}
            </p>
          )}
        </fieldset>
      </div>
    </Dialog>
  )
}
