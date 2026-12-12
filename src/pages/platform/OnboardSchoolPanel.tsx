import { useEffect, useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { CircleAlert, CircleCheck, LoaderCircle } from 'lucide-react'
import {
  BOARD_LABEL,
  BOARDS,
  CLASS_TEMPLATES,
  classTemplate,
  defaultGradingFor,
  GRADING_SCHEMES,
  holidaysFor,
  INDIAN_STATES,
  subjectsFor,
  type BoardKey,
} from '@shared/onboarding-catalog'
import {
  DEFAULT_MONTHLY_PRICE_RUPEES,
  gstinProblem,
  MAX_ANNUAL_DISCOUNT_PCT,
  ONBOARDING_YEAR,
  rupeesToPaise,
  subdomainProblem,
  suggestSubdomain,
  type OnboardSchoolRequest,
  type SubdomainAvailability,
} from '@shared/onboarding'
import { MODULE_KEYS, V1_1_MODULES } from '@shared/modules'
import { DEFAULT_MESSAGE_TEMPLATES } from '@shared/message-templates'
import { formatRupeesFromPaise } from '@shared/format'
import { cn } from '@/lib/utils'
import { MODULES, type ModuleKey } from '@/lib/design'
import { ApiError, newIdempotencyKey } from '@/lib/api'
import { platformApi } from '@/lib/platformApi'
import { SidePanel, StepIndicator, toast } from '@/components/app'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'
import { EMAIL_RE, Field } from '@/pages/admin/settings/shared'

const STEPS = ['Details', 'Subdomain', 'Plan', 'Modules', 'Review']

interface Form {
  name: string
  board: BoardKey
  city: string
  state: string
  address: string
  gstin: string
  contactPhone: string
  contactEmail: string
  classTemplate: string
  adminName: string
  adminChannel: 'email' | 'phone'
  adminAddress: string
  subdomain: string
  subdomainEdited: boolean
  plan: 'monthly' | 'annual'
  priceRupees: string
  discountPct: string
  modulesOff: ModuleKey[]
  startSetup: boolean
}

const EMPTY: Form = {
  name: '',
  board: 'cbse',
  city: '',
  state: 'Karnataka',
  address: '',
  gstin: '',
  contactPhone: '',
  contactEmail: '',
  classTemplate: CLASS_TEMPLATES[0]!.id,
  adminName: '',
  adminChannel: 'email',
  adminAddress: '',
  subdomain: '',
  subdomainEdited: false,
  plan: 'monthly',
  priceRupees: String(DEFAULT_MONTHLY_PRICE_RUPEES),
  discountPct: '10',
  modulesOff: [],
  startSetup: true,
}

type Errors = Partial<Record<string, string>>

const MOBILE_RE = /^(?:\+?91)?[6-9]\d{9}$/
const isMobile = (v: string) => MOBILE_RE.test(v.replace(/[\s()-]/g, ''))

/** Which step each field is on, so a server error lands where it can be fixed. */
const STEP_OF: Record<string, number> = {
  name: 0,
  board: 0,
  city: 0,
  state: 0,
  address: 0,
  gstin: 0,
  contactPhone: 0,
  contactEmail: 0,
  classTemplate: 0,
  admin: 0,
  'admin.name': 0,
  'admin.email': 0,
  'admin.phone': 0,
  subdomain: 1,
  plan: 2,
  monthlyPricePaise: 2,
  annualDiscountPct: 2,
  modulesOff: 3,
}
const FORM_KEY: Record<string, string> = {
  'admin.name': 'adminName',
  'admin.email': 'adminAddress',
  'admin.phone': 'adminAddress',
  monthlyPricePaise: 'priceRupees',
  annualDiscountPct: 'discountPct',
}

function validate(step: number, f: Form): Errors {
  const e: Errors = {}
  if (step === 0) {
    if (!f.name.trim()) e.name = 'Enter the school’s name.'
    if (!f.city.trim()) e.city = 'Enter the city.'
    if (!f.address.trim()) e.address = 'Enter the address.'
    if (f.gstin.trim()) {
      const problem = gstinProblem(f.gstin, f.state)
      if (problem) e.gstin = problem
    }
    if (!isMobile(f.contactPhone)) e.contactPhone = 'Enter a 10-digit mobile number.'
    if (!EMAIL_RE.test(f.contactEmail.trim())) e.contactEmail = 'Enter an email address, like office@school.in.'
    if (!f.adminName.trim()) e.adminName = 'Enter the admin’s name.'
    if (f.adminChannel === 'email' && !EMAIL_RE.test(f.adminAddress.trim())) e.adminAddress = 'Enter the admin’s email address.'
    if (f.adminChannel === 'phone' && !isMobile(f.adminAddress)) e.adminAddress = 'Enter the admin’s 10-digit mobile number.'
  }
  if (step === 1) {
    const problem = subdomainProblem(f.subdomain)
    if (problem) e.subdomain = problem
  }
  if (step === 2) {
    const price = Number(f.priceRupees)
    if (!/^\d+(\.\d{1,2})?$/.test(f.priceRupees.trim())) e.priceRupees = 'Enter rupees, with at most two decimals (paise).'
    else if (price < 1 || price > 1_000_000) e.priceRupees = 'Enter a monthly price from ₹1 to ₹10,00,000.'
    const discount = Number(f.discountPct)
    if (f.plan === 'annual' && (!Number.isInteger(discount) || discount < 0 || discount > MAX_ANNUAL_DISCOUNT_PCT)) e.discountPct = `Enter a whole percentage from 0 to ${MAX_ANNUAL_DISCOUNT_PCT}.`
  }
  return e
}

function requestOf(f: Form, schoolId: string): OnboardSchoolRequest {
  const address = f.adminAddress.trim()
  return {
    schoolId,
    name: f.name.trim(),
    board: f.board,
    city: f.city.trim(),
    state: f.state,
    address: f.address.trim(),
    gstin: f.gstin.trim() || undefined,
    contactPhone: f.contactPhone.trim(),
    contactEmail: f.contactEmail.trim(),
    subdomain: f.subdomain,
    plan: f.plan,
    monthlyPricePaise: rupeesToPaise(Number(f.priceRupees)),
    annualDiscountPct: f.plan === 'annual' ? Number(f.discountPct) : 0,
    modulesOff: f.modulesOff,
    classTemplate: f.classTemplate,
    admin: { name: f.adminName.trim(), channel: f.adminChannel, ...(f.adminChannel === 'email' ? { email: address } : { phone: address }) },
    startSetup: f.startSetup,
  }
}

/**
 * Platform → Schools → Onboard school (Prompt 8; PLAT-4): a wide panel in five steps. Create makes the school in
 * Draft with its seed (year, classes, subjects, holidays, templates, permissions, number series), optionally moves it
 * to Setup, and invites the first admin. A retried Create (same panel) finds the school it already made.
 */
export function OnboardSchoolPanel({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const navigate = useNavigate()
  const [step, setStep] = useState(0)
  const [form, setForm] = useState<Form>(EMPTY)
  const [errors, setErrors] = useState<Errors>({})
  const [busy, setBusy] = useState(false)
  // One school id and one idempotency key per opening (made when it opens): a retried Create finds the same school.
  const [schoolId, setSchoolId] = useState('')
  const [writeKey, setWriteKey] = useState('')
  const [availability, setAvailability] = useState<SubdomainAvailability | 'checking' | null>(null)

  useEffect(() => {
    if (!open) return
    setStep(0)
    setForm(EMPTY)
    setErrors({})
    setAvailability(null)
    setSchoolId(newIdempotencyKey())
    setWriteKey(newIdempotencyKey())
  }, [open])

  const set = <K extends keyof Form>(key: K, value: Form[K]) => {
    setForm((f) => {
      const next = { ...f, [key]: value }
      if (key === 'name' && !f.subdomainEdited) next.subdomain = suggestSubdomain(String(value))
      return next
    })
    setErrors((e) => ({ ...e, [key]: undefined }))
  }

  // The live availability check, a moment after the last key.
  useEffect(() => {
    if (!open) return
    const name = form.subdomain
    if (subdomainProblem(name)) {
      setAvailability(null)
      return
    }
    setAvailability('checking')
    const controller = new AbortController()
    const id = window.setTimeout(() => {
      platformApi
        .subdomainAvailability(name, controller.signal)
        .then(setAvailability)
        .catch((e: unknown) => {
          if (!(e instanceof ApiError && e.code === 'aborted')) setAvailability(null)
        })
    }, 300)
    return () => {
      window.clearTimeout(id)
      controller.abort()
    }
  }, [form.subdomain, open])

  const template = classTemplate(form.classTemplate)!
  const seedPreview = useMemo(
    () => ({
      classes: template.classes.length,
      sections: template.classes.length * template.sections.length,
      subjects: subjectsFor(form.board, form.state, template.classes),
      holidays: holidaysFor(form.state, ONBOARDING_YEAR).length,
      grading: GRADING_SCHEMES[defaultGradingFor(form.board)].label,
    }),
    [template, form.board, form.state],
  )

  function next() {
    const e = validate(step, form)
    if (step === 1 && availability && availability !== 'checking' && !availability.available) e.subdomain = availability.problem ?? 'That subdomain is taken.'
    setErrors(e)
    if (Object.keys(e).length) return
    setStep(step + 1)
  }

  async function create() {
    for (let s = 0; s < 3; s++) {
      const e = validate(s, form)
      if (Object.keys(e).length) {
        setErrors(e)
        setStep(s)
        return
      }
    }
    setBusy(true)
    try {
      const body = requestOf(form, schoolId)
      let retried = false
      const r = await platformApi.onboard(body, writeKey).catch((e: unknown) => {
        // The form changed after an attempt whose answer was lost: a new key, same school id (a retry finds it).
        if (!(e instanceof ApiError && e.code === 'idempotency_key_reused')) throw e
        const fresh = newIdempotencyKey()
        setWriteKey(fresh)
        retried = true
        return platformApi.onboard(body, fresh)
      })
      toast.success(r.created ? 'School onboarded' : 'School already onboarded', {
        description: !r.created && retried
          ? `${form.name.trim()} was created by the earlier attempt; changes made since weren't applied. Edit them on its page.`
          : r.inviteNotSent
          ? `${form.name.trim()} is in Setup. No invite sent: nothing can send ${form.adminChannel === 'email' ? 'email' : 'SMS'} here yet. Use “Copy a link to share myself” under First admin on the school's Settings tab.`
          : r.invite
          ? `${form.name.trim()} · invite sent to ${form.adminName.trim()} by ${form.adminChannel === 'email' ? 'email' : 'SMS'}`
          : r.lifecycleState === 'draft'
            ? `${form.name.trim()} is in Draft. Move it to Setup, then invite the admin from Settings.`
            : `${form.name.trim()} · if the admin's invite didn't arrive, send a new one from Settings.`,
      })
      onOpenChange(false)
      navigate(`/platform/schools/${r.schoolId}`)
    } catch (e) {
      if (e instanceof ApiError && e.code === 'conflict' && (e.details as { schoolId?: string } | undefined)?.schoolId === schoolId) {
        // The earlier attempt made this school (then the subdomain was edited): open it.
        toast.info('School already onboarded', { description: e.message })
        onOpenChange(false)
        navigate(`/platform/schools/${schoolId}`)
      } else if (e instanceof ApiError && (e.code === 'validation_failed' || e.code === 'subdomain_taken')) {
        const details = Array.isArray(e.details) ? (e.details as { path?: string; message?: string }[]) : []
        const first = details[0]
        const path = first?.path ?? (e.code === 'subdomain_taken' ? 'subdomain' : '')
        const key = FORM_KEY[path] ?? path
        setErrors({ [key]: first?.message ?? e.message })
        setStep(STEP_OF[path] ?? STEP_OF[path.split('.')[0]!] ?? 0)
        // The request was refused, so the next attempt is a new write.
        setWriteKey(newIdempotencyKey())
      } else {
        toast.error('Could not onboard the school', { description: e instanceof ApiError ? e.message : 'Try again.' })
      }
    } finally {
      setBusy(false)
    }
  }

  const price = Number(form.priceRupees)
  const pricePaise = Number.isFinite(price) && price > 0 ? rupeesToPaise(price) : 0
  const discount = form.plan === 'annual' ? Number(form.discountPct) || 0 : 0
  const annualPaise = Math.round(pricePaise * 12 * (1 - discount / 100))

  return (
    <SidePanel
      open={open}
      onOpenChange={onOpenChange}
      size="wide"
      title="Onboard school"
      description={`Creates the school in Draft for ${ONBOARDING_YEAR} and invites its first admin.`}
      footer={
        <>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          {step > 0 && (
            <Button variant="outline" disabled={busy} onClick={() => setStep(step - 1)}>
              Back
            </Button>
          )}
          {step < STEPS.length - 1 ? (
            <Button onClick={next}>Next</Button>
          ) : (
            <Button disabled={busy} onClick={() => void create()}>
              {busy && <LoaderCircle className="animate-spin" />}
              Create school
            </Button>
          )}
        </>
      }
    >
      <StepIndicator steps={STEPS} current={step} className="mb-6" />

      {step === 0 && (
        <div className="grid gap-4 sm:grid-cols-2">
          <Field id="ob-name" label="School name" error={errors.name} className="sm:col-span-2">
            <Input id="ob-name" value={form.name} maxLength={200} onChange={(e) => set('name', e.target.value)} aria-invalid={Boolean(errors.name)} autoFocus />
          </Field>
          <Field id="ob-board" label="Board">
            <Select value={form.board} onValueChange={(v) => set('board', v as BoardKey)}>
              <SelectTrigger id="ob-board" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {BOARDS.map((b) => (
                  <SelectItem key={b.key} value={b.key}>
                    {b.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
          <Field id="ob-classes" label="Classes and sections" hint="The school can change these later.">
            <Select value={form.classTemplate} onValueChange={(v) => set('classTemplate', v)}>
              <SelectTrigger id="ob-classes" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {CLASS_TEMPLATES.map((t) => (
                  <SelectItem key={t.id} value={t.id}>
                    {t.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
          <Field id="ob-city" label="City" error={errors.city}>
            <Input id="ob-city" value={form.city} maxLength={100} onChange={(e) => set('city', e.target.value)} aria-invalid={Boolean(errors.city)} />
          </Field>
          <Field id="ob-state" label="State" hint="Sets the holidays and the regional language.">
            <Select value={form.state} onValueChange={(v) => set('state', v)}>
              <SelectTrigger id="ob-state" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {INDIAN_STATES.map((s) => (
                  <SelectItem key={s.name} value={s.name}>
                    {s.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
          <Field id="ob-address" label="Address" error={errors.address} className="sm:col-span-2">
            <Textarea id="ob-address" rows={2} value={form.address} maxLength={300} onChange={(e) => set('address', e.target.value)} aria-invalid={Boolean(errors.address)} />
          </Field>
          <Field id="ob-gstin" label="GSTIN (optional)" error={errors.gstin} hint="15 characters; checked against the state.">
            <Input id="ob-gstin" value={form.gstin} maxLength={15} onChange={(e) => set('gstin', e.target.value.toUpperCase())} aria-invalid={Boolean(errors.gstin)} className="font-mono" />
          </Field>
          <div className="hidden sm:block" />
          <Field id="ob-phone" label="School mobile" error={errors.contactPhone}>
            <Input id="ob-phone" inputMode="tel" value={form.contactPhone} maxLength={20} onChange={(e) => set('contactPhone', e.target.value)} aria-invalid={Boolean(errors.contactPhone)} />
          </Field>
          <Field id="ob-email" label="School email" error={errors.contactEmail}>
            <Input id="ob-email" type="email" value={form.contactEmail} maxLength={254} onChange={(e) => set('contactEmail', e.target.value)} aria-invalid={Boolean(errors.contactEmail)} />
          </Field>

          <div className="mt-2 border-t border-line pt-4 sm:col-span-2">
            <h3 className="text-sm font-bold text-ink">First admin</h3>
            <p className="text-xs text-ink3">They get an invite link to set a password and finish the school’s setup.</p>
          </div>
          <Field id="ob-admin-name" label="Admin’s name" error={errors.adminName} className="sm:col-span-2">
            <Input id="ob-admin-name" value={form.adminName} maxLength={100} onChange={(e) => set('adminName', e.target.value)} aria-invalid={Boolean(errors.adminName)} />
          </Field>
          <Field id="ob-admin-channel" label="Send the invite by">
            <Select value={form.adminChannel} onValueChange={(v) => set('adminChannel', v as Form['adminChannel'])}>
              <SelectTrigger id="ob-admin-channel" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="email">Email</SelectItem>
                <SelectItem value="phone">SMS to a mobile</SelectItem>
              </SelectContent>
            </Select>
          </Field>
          <Field id="ob-admin-address" label={form.adminChannel === 'email' ? 'Admin’s email' : 'Admin’s mobile'} error={errors.adminAddress}>
            <Input
              id="ob-admin-address"
              type={form.adminChannel === 'email' ? 'email' : 'tel'}
              inputMode={form.adminChannel === 'email' ? 'email' : 'tel'}
              value={form.adminAddress}
              maxLength={254}
              onChange={(e) => set('adminAddress', e.target.value)}
              aria-invalid={Boolean(errors.adminAddress)}
            />
          </Field>
        </div>
      )}

      {step === 1 && (
        <div className="space-y-4">
          <Field id="ob-subdomain" label="Subdomain" error={errors.subdomain} hint="The first part of the school’s web address: parents and staff open the school there.">
            <div>
              <Input
                id="ob-subdomain"
                value={form.subdomain}
                maxLength={40}
                className="font-mono"
                onChange={(e) => {
                  setForm((f) => ({ ...f, subdomain: e.target.value.trim().toLowerCase(), subdomainEdited: true }))
                  setErrors((er) => ({ ...er, subdomain: undefined }))
                }}
                aria-invalid={Boolean(errors.subdomain)}
                aria-describedby="ob-subdomain-status"
                autoFocus
              />
            </div>
          </Field>
          <p id="ob-subdomain-status" className="flex items-center gap-2 text-sm" aria-live="polite">
            {availability === 'checking' ? (
              <>
                <LoaderCircle className="size-4 animate-spin text-ink3" aria-hidden />
                <span className="text-ink3">Checking…</span>
              </>
            ) : availability ? (
              availability.available ? (
                <>
                  <CircleCheck className="size-4 text-good" aria-hidden />
                  <span className="text-ink2">
                    <span className="font-mono font-semibold text-ink">{availability.subdomain}</span> is available
                  </span>
                </>
              ) : (
                <>
                  <CircleAlert className="size-4 text-bad" aria-hidden />
                  <span className="text-bad">{availability.problem}</span>
                </>
              )
            ) : (
              form.subdomain && subdomainProblem(form.subdomain) && <span className="text-ink3">{subdomainProblem(form.subdomain)}</span>
            )}
          </p>
          <ul className="list-disc space-y-1 pl-5 text-xs text-ink3">
            <li>3 to 40 characters: lowercase letters, digits and hyphens.</li>
            <li>Starts and ends with a letter or digit; no two hyphens in a row.</li>
            <li>Not a reserved word such as www, api, app, admin or platform.</li>
          </ul>
        </div>
      )}

      {step === 2 && (
        <div className="grid gap-4 sm:grid-cols-2">
          <Field id="ob-price" label="Monthly price (₹)" error={errors.priceRupees} hint="Before GST. Stored in paise.">
            <Input id="ob-price" inputMode="decimal" value={form.priceRupees} onChange={(e) => set('priceRupees', e.target.value.replace(/[^\d.]/g, ''))} aria-invalid={Boolean(errors.priceRupees)} />
          </Field>
          <Field id="ob-plan" label="Billing">
            <Select value={form.plan} onValueChange={(v) => set('plan', v as Form['plan'])}>
              <SelectTrigger id="ob-plan" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="monthly">Monthly</SelectItem>
                <SelectItem value="annual">Annual prepay</SelectItem>
              </SelectContent>
            </Select>
          </Field>
          {form.plan === 'annual' && (
            <Field id="ob-discount" label="Annual prepay discount (%)" error={errors.discountPct}>
              <Input id="ob-discount" inputMode="numeric" value={form.discountPct} onChange={(e) => set('discountPct', e.target.value.replace(/\D/g, ''))} aria-invalid={Boolean(errors.discountPct)} />
            </Field>
          )}
          <div className="rounded-card bg-paper2 p-4 text-sm sm:col-span-2">
            <p className="text-ink2">
              {pricePaise ? formatRupeesFromPaise(pricePaise) : '—'} a month
              {form.plan === 'annual' && pricePaise ? ` · ${formatRupeesFromPaise(annualPaise)} a year, prepaid (${discount}% off)` : ''}
            </p>
            <p className="mt-1 text-xs text-ink3">GST is added on the invoice.</p>
          </div>
        </div>
      )}

      {step === 3 && (
        <div className="space-y-3">
          <p className="text-sm text-ink2">Modules the school starts with. The school can switch v1 modules off and on later.</p>
          <ul className="divide-y divide-line rounded-card border border-line">
            {MODULE_KEYS.map((k) => {
              const later = (V1_1_MODULES as readonly string[]).includes(k)
              const on = !later && !form.modulesOff.includes(k)
              return (
                <li key={k} className="flex items-center gap-3 px-4 py-3">
                  <span className={cn('size-2.5 shrink-0 rounded-[3px]', MODULES[k].bg)} aria-hidden />
                  <label htmlFor={`ob-mod-${k}`} className="min-w-0 flex-1 text-sm font-semibold text-ink">
                    {MODULES[k].name}
                    {later && <span className="ml-2 text-xs font-medium text-ink3">Coming in v1.1</span>}
                  </label>
                  <Switch
                    id={`ob-mod-${k}`}
                    checked={on}
                    disabled={later}
                    onCheckedChange={(v) => set('modulesOff', v ? form.modulesOff.filter((m) => m !== k) : [...form.modulesOff, k])}
                  />
                </li>
              )
            })}
          </ul>
        </div>
      )}

      {step === 4 && (
        <div className="space-y-5 text-sm">
          <dl className="grid grid-cols-[150px_1fr] gap-x-4 gap-y-2">
            <dt className="text-ink3">School</dt>
            <dd className="text-ink">{form.name}</dd>
            <dt className="text-ink3">Board</dt>
            <dd className="text-ink">{BOARD_LABEL[form.board]}</dd>
            <dt className="text-ink3">Place</dt>
            <dd className="text-ink">
              {form.city}, {form.state}
            </dd>
            <dt className="text-ink3">GSTIN</dt>
            <dd className="font-mono text-ink">{form.gstin || '—'}</dd>
            <dt className="text-ink3">Subdomain</dt>
            <dd className="font-mono text-ink">{form.subdomain}</dd>
            <dt className="text-ink3">Plan</dt>
            <dd className="text-ink">
              {pricePaise ? formatRupeesFromPaise(pricePaise) : '—'} / month · {form.plan === 'annual' ? `Annual prepay, ${discount}% off` : 'Monthly'}
            </dd>
            <dt className="text-ink3">Modules off</dt>
            <dd className="text-ink">{form.modulesOff.length ? form.modulesOff.map((m) => MODULES[m].name).join(', ') : 'None'} (v1.1 modules stay off)</dd>
            <dt className="text-ink3">First admin</dt>
            <dd className="text-ink">
              {form.adminName} · {form.adminAddress}
            </dd>
          </dl>
          <section className="rounded-card bg-paper2 p-4" aria-labelledby="ob-seed">
            <h3 id="ob-seed" className="text-sm font-bold text-ink">
              What the school starts with
            </h3>
            <ul className="mt-2 list-disc space-y-1 pl-5 text-ink2">
              <li>Academic year {ONBOARDING_YEAR}, April to March</li>
              <li>
                {seedPreview.classes} classes, {seedPreview.sections} sections ({template.label})
              </li>
              <li>
                {seedPreview.subjects.length} subjects: {seedPreview.subjects.map((s) => s.name).join(', ')}
              </li>
              <li>Grading: {seedPreview.grading}</li>
              <li>
                {seedPreview.holidays} holidays for {form.state}
              </li>
              <li>{DEFAULT_MESSAGE_TEMPLATES.length} message templates in English, Hindi, Kannada and Telugu</li>
              <li>The default roles and permissions, and receipt, TC and invoice number series</li>
            </ul>
          </section>
          <label className="flex cursor-pointer items-start gap-3">
            <Checkbox className="mt-0.5" checked={form.startSetup} onCheckedChange={(v) => set('startSetup', v === true)} />
            <span>
              <span className="block font-semibold text-ink">Start setup now</span>
              <span className="block text-xs text-ink2">Moves the school from Draft to Setup and sends the admin's invite. Left in Draft, invite the admin from Settings after moving it.</span>
            </span>
          </label>
        </div>
      )}
    </SidePanel>
  )
}
