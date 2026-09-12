import { useEffect, useRef, useState, type ReactNode } from 'react'
import { ImageUp } from 'lucide-react'
import { academicYears, BOARDS, LANGUAGE_OPTIONS, type SchoolProfile } from '@/mock'
import { useDataStore, useSession } from '@/store'
import { toast } from '@/components/app'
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

/** The school profile form. Settings uses it on its own; the setup wizard's first step reuses it. */
export function SchoolProfileForm({ submitLabel = 'Save profile', onSaved, leading }: { submitLabel?: string; onSaved?: () => void; leading?: ReactNode }) {
  const profile = useDataStore((s) => s.schoolProfile)
  const update = useDataStore((s) => s.updateSchoolProfile)
  const setAcademicYear = useSession((s) => s.setAcademicYear)
  const [draft, setDraft] = useState(profile)
  const [touched, setTouched] = useState(false)
  const [logoError, setLogoError] = useState('')
  const fileRef = useRef<HTMLInputElement>(null)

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
    if (Object.keys(patch).length) {
      update(patch)
      if (patch.academicYear) setAcademicYear(patch.academicYear)
      toast.success('School profile saved', { description: `${Object.keys(patch).length} ${Object.keys(patch).length === 1 ? 'change' : 'changes'} · shown across the app` })
    }
    onSaved?.()
  }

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
              <p className="text-xs text-ink3">Square PNG, JPG or SVG under 1 MB. Shown in the top bar, receipts and certificates.</p>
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
              <Button type="button" variant="outline" size="sm" className="mt-2" onClick={() => fileRef.current?.click()}>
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
                {academicYears.map((y) => (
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
        <Button type="submit" disabled={!onSaved && !dirty}>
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
