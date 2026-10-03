import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { CircleAlert, ImageUp } from 'lucide-react'
import type { SchoolProfileData } from '@shared/onboarding'
import { ApiError } from '@/lib/api'
import { applySchoolName } from '@/lib/schoolStatus'
import { setupApi } from '@/lib/setupApi'
import { academicYears, BOARDS, LANGUAGE_OPTIONS, type SchoolProfile } from '@/mock'
import { useDataStore, useSession } from '@/store'
import { EmptyState, Skeleton, toast } from '@/components/app'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Textarea } from '@/components/ui/textarea'
import { EMAIL_RE, Field, Panel, SectionHeading } from './shared'

type Errors = Partial<Record<'name' | 'address' | 'phone' | 'email' | 'languages', string>>

function validate(p: SchoolProfile): Errors {
  const e: Errors = {}
  if (!p.name.trim()) e.name = 'Enter the school name.'
  if (!p.address.trim()) e.address = 'Enter the address.'
  const digits = p.phone.replace(/\D/g, '')
  if (digits.length < 10 || digits.length > 12) e.phone = 'Enter a 10-digit number (landlines with the STD code).'
  if (!EMAIL_RE.test(p.email.trim())) e.email = 'Enter an email address, like office@school.in.'
  if (!p.languages.length) e.languages = 'Choose at least one language.'
  return e
}

/** The profile fields the API keeps (the logo waits for file storage, Prompt 9). */
const API_FIELDS = ['name', 'board', 'academicYear', 'address', 'phone', 'email', 'website', 'financialYear', 'languages'] as const

/**
 * The school profile form. Settings uses it on its own; the setup wizard's first step reuses it. Signed in (Prompt 8)
 * it reads and saves the school's profile on the API, and copies it into the store so the top bar shows it; the dev
 * switcher keeps the mock store.
 */
export function SchoolProfileForm({ submitLabel = 'Save profile', onSaved, leading }: { submitLabel?: string; onSaved?: () => void; leading?: ReactNode }) {
  const server = useSession((s) => s.source === 'server')
  const storeProfile = useDataStore((s) => s.schoolProfile)
  const update = useDataStore((s) => s.updateSchoolProfile)
  const setAcademicYear = useSession((s) => s.setAcademicYear)
  const [remote, setRemote] = useState<SchoolProfileData | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const profile: SchoolProfile = useMemo(
    () => (server && remote ? { ...storeProfile, ...Object.fromEntries(API_FIELDS.map((k) => [k, remote[k]])) } : storeProfile),
    [server, remote, storeProfile],
  )
  const years = server && remote ? remote.academicYears : academicYears
  const [draft, setDraft] = useState(profile)
  const [touched, setTouched] = useState(false)
  const [logoError, setLogoError] = useState('')
  const fileRef = useRef<HTMLInputElement>(null)

  const loadRemote = () => {
    setLoadError(null)
    setupApi
      .profile()
      .then(setRemote)
      .catch((e: unknown) => setLoadError(e instanceof ApiError ? e.message : 'Could not load the school profile.'))
  }
  useEffect(() => {
    if (server) loadRemote()
  }, [server])
  useEffect(() => setDraft(profile), [profile])

  const errors = touched ? validate(draft) : {}
  const dirty = JSON.stringify(draft) !== JSON.stringify(profile)
  const set = <K extends keyof SchoolProfile>(key: K, value: SchoolProfile[K]) => setDraft((d) => ({ ...d, [key]: value }))

  function pickLogo(file?: File) {
    if (!file) return
    if (!file.type.startsWith('image/')) return setLogoError(`${file.name} isn't an image. Choose a PNG, JPG or SVG.`)
    if (file.size > 1_000_000) return setLogoError(`${file.name} is over 1 MB. Choose a smaller image.`)
    setLogoError('')
    const reader = new FileReader()
    reader.onload = () => set('logoUrl', String(reader.result))
    reader.readAsDataURL(file)
  }

  function save() {
    setTouched(true)
    if (Object.keys(validate(draft)).length) return
    const patch = Object.fromEntries(
      Object.entries(draft).filter(([k, v]) => JSON.stringify(v) !== JSON.stringify(profile[k as keyof SchoolProfile])),
    ) as Partial<SchoolProfile>
    const changes = Object.keys(patch).length
    const saved = () => toast.success('School profile saved', { description: `${changes} ${changes === 1 ? 'change' : 'changes'} · shown across the app` })
    if (server) {
      const apiPatch = Object.fromEntries(Object.entries(patch).filter(([k]) => (API_FIELDS as readonly string[]).includes(k)))
      if (!Object.keys(apiPatch).length) return onSaved?.()
      setSaving(true)
      setupApi
        .saveProfile(apiPatch)
        .then((next) => {
          setRemote(next)
          update(Object.fromEntries(API_FIELDS.map((k) => [k, next[k]])) as Partial<SchoolProfile>)
          if (patch.academicYear) setAcademicYear(next.academicYear)
          // The top bar shows the server's name: apply the saved one at once (no stale in-flight /school answer).
          applySchoolName(next.name)
          saved()
          onSaved?.()
        })
        .catch((e: unknown) => toast.error('School profile not saved', { description: e instanceof ApiError ? e.message : 'Try again.' }))
        .finally(() => setSaving(false))
      return
    }
    if (changes) {
      update(patch)
      if (patch.academicYear) setAcademicYear(patch.academicYear)
      saved()
    }
    onSaved?.()
  }

  if (server && loadError) {
    return <EmptyState icon={CircleAlert} title="Could not load the school profile" description={loadError} action={{ label: 'Try again', onClick: loadRemote }} />
  }
  if (server && !remote) return <Skeleton className="h-96 w-full" />

  return (
    <form
      noValidate
      onSubmit={(e) => {
        e.preventDefault()
        save()
      }}
      className="flex flex-col gap-4"
    >
      <Panel>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field id="sp-name" label="School name" error={errors.name} className="col-span-2">
            <Input id="sp-name" value={draft.name} onChange={(e) => set('name', e.target.value.slice(0, 80))} aria-invalid={Boolean(errors.name)} />
          </Field>
          <div className="col-span-2 flex items-center gap-4">
            <img src={draft.logoUrl} alt="School logo" className="size-16 rounded-card border border-line bg-paper object-contain p-1" />
            <div>
              <p className="text-sm font-medium text-ink2">Logo</p>
              <p className="text-xs text-ink3">
                {server ? 'Logo upload arrives with file storage; the School OS team can set it for you meanwhile.' : 'Square PNG, JPG or SVG under 1 MB. Shown in the top bar, receipts and certificates.'}
              </p>
              <input
                ref={fileRef}
                type="file"
                accept="image/*"
                className="sr-only"
                aria-label="Upload logo"
                aria-invalid={Boolean(logoError) || undefined}
                aria-describedby={logoError ? 'sp-logo-error' : undefined}
                onChange={(e) => {
                  pickLogo(e.target.files?.[0])
                  e.target.value = ''
                }}
              />
              <Button type="button" variant="outline" size="sm" className="mt-2" disabled={server} onClick={() => fileRef.current?.click()}>
                <ImageUp />
                Upload logo
              </Button>
              {logoError && (
                <p id="sp-logo-error" className="mt-1.5 text-xs font-medium text-bad">
                  {logoError}
                </p>
              )}
            </div>
          </div>
          <Field id="sp-board" label="Board">
            <Select value={draft.board} onValueChange={(v) => set('board', v)}>
              <SelectTrigger id="sp-board" className="w-full bg-paper">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {BOARDS.map((b) => (
                  <SelectItem key={b} value={b}>
                    {b}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
          <Field id="sp-year" label="Academic year" hint="The year the app opens on. The top bar follows it.">
            <Select value={draft.academicYear} onValueChange={(v) => set('academicYear', v)}>
              <SelectTrigger id="sp-year" className="w-full bg-paper">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {years.map((y) => (
                  <SelectItem key={y} value={y}>
                    {y}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
          <Field id="sp-address" label="Address" error={errors.address} className="col-span-2">
            <Textarea id="sp-address" rows={2} value={draft.address} onChange={(e) => set('address', e.target.value.slice(0, 200))} aria-invalid={Boolean(errors.address)} />
          </Field>
          <Field id="sp-phone" label="Phone" error={errors.phone}>
            <Input id="sp-phone" inputMode="tel" value={draft.phone} onChange={(e) => set('phone', e.target.value.slice(0, 20))} aria-invalid={Boolean(errors.phone)} />
          </Field>
          <Field id="sp-email" label="Email" error={errors.email}>
            <Input id="sp-email" type="email" value={draft.email} onChange={(e) => set('email', e.target.value.slice(0, 80))} aria-invalid={Boolean(errors.email)} />
          </Field>
          <Field id="sp-website" label="Website">
            <Input id="sp-website" value={draft.website} onChange={(e) => set('website', e.target.value.slice(0, 80))} />
          </Field>
          <Field id="sp-fy" label="Financial year" hint="Used for fee accounts, payroll and Form 16.">
            <Select value={draft.financialYear} onValueChange={(v) => set('financialYear', v as SchoolProfile['financialYear'])}>
              <SelectTrigger id="sp-fy" className="w-full bg-paper">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="apr-mar">April to March</SelectItem>
                <SelectItem value="jan-dec">January to December</SelectItem>
              </SelectContent>
            </Select>
          </Field>
          <fieldset className="col-span-2">
            <legend className="mb-1.5 text-sm font-medium text-ink2">Languages offered</legend>
            <div className="flex flex-wrap gap-2">
              {LANGUAGE_OPTIONS.map((l) => {
                const on = draft.languages.includes(l)
                return (
                  <label key={l} className="flex cursor-pointer items-center gap-2 rounded-control border border-line bg-paper px-3 py-2 text-sm text-ink has-[:checked]:border-role has-[:checked]:bg-role-tint">
                    <Checkbox checked={on} onCheckedChange={(c) => set('languages', c === true ? [...draft.languages, l] : draft.languages.filter((x) => x !== l))} />
                    {l}
                  </label>
                )
              })}
            </div>
            {errors.languages && <p className="mt-1.5 text-xs font-medium text-bad">{errors.languages}</p>}
          </fieldset>
        </div>
      </Panel>
      <div className="flex items-center justify-end gap-2">
        {leading}
        {!onSaved && dirty && (
          <Button type="button" variant="outline" onClick={() => (setDraft(profile), setTouched(false))}>
            Discard changes
          </Button>
        )}
        <Button type="submit" disabled={saving || (!onSaved && !dirty)}>
          {submitLabel}
        </Button>
      </div>
    </form>
  )
}

export function ProfileSection() {
  return (
    <>
      <SectionHeading title="School profile" description="What parents, staff and printouts see: name, logo, board, address and contact." />
      <SchoolProfileForm />
    </>
  )
}
