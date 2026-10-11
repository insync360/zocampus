import { useEffect, useState } from 'react'
import { annualPrepay, EMAIL_SHAPE, parseBillingRupees, type SchoolBillingProfile } from '@shared/billing'
import { gstinProblem, normalizeGstin } from '@shared/onboarding'
import type { SchoolPlan } from '@shared/platform'
import { formatPaise } from '@shared/usage'
import { ApiError } from '@/lib/api'
import { billingApi } from '@/lib/platformApi'
import { SidePanel, Skeleton, toast } from '@/components/app'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Field } from '@/pages/admin/settings/shared'
import { formatDay } from '../platformUi'

interface Draft {
  plan: SchoolPlan
  price: string
  discount: string
  email: string
  gstin: string
}

const rupees = (paise: number | null) => (paise === null ? '' : (paise / 100).toFixed(2).replace(/\.00$/, ''))

const draftOf = (p: SchoolBillingProfile): Draft => ({
  plan: p.plan ?? 'monthly',
  price: rupees(p.monthlyPricePaise),
  discount: String(p.annualDiscountPct),
  email: p.billingEmail ?? '',
  gstin: p.gstin ?? '',
})

/**
 * A school's plan (Prompt 32; BILL-3): monthly, or annual prepay with a discount; the monthly price; where its
 * invoices go; its GSTIN. Owners edit, support reads. Saved changes are audited and never touch an issued invoice.
 */
export function SchoolBillingPanel({ schoolId, canEdit, onClose, onSaved }: { schoolId: string; canEdit: boolean; onClose: () => void; onSaved: () => void }) {
  const [profile, setProfile] = useState<SchoolBillingProfile | null>(null)
  const [draft, setDraft] = useState<Draft | null>(null)
  const [errors, setErrors] = useState<Partial<Record<keyof Draft, string>>>({})
  const [loadError, setLoadError] = useState<string>()
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    let live = true
    billingApi
      .school(schoolId)
      .then((p) => {
        if (!live) return
        setProfile(p)
        setDraft(draftOf(p))
      })
      .catch((e: unknown) => live && setLoadError(e instanceof ApiError ? e.message : 'Could not load the school’s plan.'))
    return () => {
      live = false
    }
  }, [schoolId])

  const editable = canEdit && profile?.billable === true
  const set = <K extends keyof Draft>(key: K, value: Draft[K]) => {
    setDraft((d) => (d ? { ...d, [key]: value } : d))
    setErrors((e) => ({ ...e, [key]: undefined }))
  }
  const pricePaise = draft ? parseBillingRupees(draft.price) : null
  const discount = draft ? Number(draft.discount) : 0

  async function save() {
    if (!draft || !profile) return
    const found: Partial<Record<keyof Draft, string>> = {}
    if (pricePaise === null || pricePaise > 100_000_000) found.price = 'Enter the monthly price in rupees, up to ₹10,00,000.'
    if (draft.plan === 'annual' && (!Number.isInteger(discount) || discount < 0 || discount > 50)) found.discount = 'A whole percentage from 0 to 50.'
    const email = draft.email.trim()
    if (email && !EMAIL_SHAPE.test(email)) found.email = 'Enter an email address, like accounts@school.in.'
    const gstin = draft.gstin.trim() ? normalizeGstin(draft.gstin) : ''
    if (gstin) {
      const problem = gstinProblem(gstin, profile.state ?? undefined)
      if (problem) found.gstin = problem
    }
    setErrors(found)
    if (Object.keys(found).length || pricePaise === null) return
    setSaving(true)
    try {
      const next = await billingApi.saveSchool(schoolId, {
        plan: draft.plan,
        monthlyPricePaise: pricePaise,
        annualDiscountPct: draft.plan === 'annual' ? discount : 0,
        billingEmail: email || null,
        gstin: gstin || null,
      })
      setProfile(next)
      setDraft(draftOf(next))
      toast.success('Plan saved', { description: `${next.name} · recorded in the platform audit.` })
      onSaved()
    } catch (e) {
      const first = e instanceof ApiError && Array.isArray(e.details) ? (e.details as { path?: string; message?: string }[])[0] : undefined
      const key = ({ monthlyPricePaise: 'price', annualDiscountPct: 'discount', billingEmail: 'email', gstin: 'gstin' } as Record<string, keyof Draft>)[first?.path ?? '']
      if (key) setErrors({ [key]: first?.message })
      else toast.error('Plan not saved', { description: e instanceof ApiError ? e.message : 'Try again.' })
    } finally {
      setSaving(false)
    }
  }

  const annual = draft?.plan === 'annual' && pricePaise !== null && Number.isInteger(discount) && discount >= 0 && discount <= 50 ? annualPrepay(pricePaise, discount) : null

  return (
    <SidePanel
      open
      onOpenChange={(o) => !o && onClose()}
      title={profile?.name ?? 'School plan'}
      description="Plan, price and where the invoices go"
      footer={
        editable ? (
          <>
            <Button variant="outline" onClick={onClose}>
              Close
            </Button>
            <Button disabled={saving || !draft || JSON.stringify(draft) === JSON.stringify(profile ? draftOf(profile) : null)} onClick={() => void save()}>
              Save plan
            </Button>
          </>
        ) : (
          <Button variant="outline" onClick={onClose}>
            Close
          </Button>
        )
      }
    >
      {loadError ? (
        <p className="text-sm text-bad">{loadError}</p>
      ) : !profile || !draft ? (
        <Skeleton className="h-72 w-full" />
      ) : (
        <div className="space-y-5">
          {!profile.billable && (
            <p className="rounded-card bg-paper2 p-3 text-sm text-ink2">The demo school and training sandboxes are never billed, so they have no plan.</p>
          )}
          {profile.billable && !canEdit && <p className="rounded-card bg-paper2 p-3 text-sm text-ink2">Only a platform owner changes a school’s plan.</p>}
          <Field id="bill-plan" label="Plan">
            <Select value={draft.plan} onValueChange={(v) => set('plan', v as SchoolPlan)} disabled={!editable}>
              <SelectTrigger id="bill-plan">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="monthly">Monthly: invoiced every month</SelectItem>
                <SelectItem value="annual">Annual prepay: 12 months invoiced at once</SelectItem>
              </SelectContent>
            </Select>
          </Field>
          <Field id="bill-price" label="Monthly price (₹, before GST)" error={errors.price} hint="GST at 18% is added on the invoice.">
            <Input id="bill-price" inputMode="decimal" value={draft.price} disabled={!editable} onChange={(e) => set('price', e.target.value.replace(/[^\d.,]/g, ''))} aria-invalid={Boolean(errors.price)} />
          </Field>
          {draft.plan === 'annual' && (
            <Field
              id="bill-discount"
              label="Annual prepay discount (%)"
              error={errors.discount}
              hint={annual ? `12 months = ${formatPaise(annual.grossPaise)}; after the discount ${formatPaise(annual.amountPaise)} before GST, invoiced with the first month of each term.` : undefined}
            >
              <Input id="bill-discount" inputMode="numeric" value={draft.discount} disabled={!editable} onChange={(e) => set('discount', e.target.value.replace(/\D/g, ''))} aria-invalid={Boolean(errors.discount)} />
            </Field>
          )}
          <Field id="bill-email" label="Billing email" error={errors.email} hint="Invoices and reminders are sent here.">
            <Input id="bill-email" type="email" value={draft.email} disabled={!editable} placeholder="accounts@school.in" onChange={(e) => set('email', e.target.value)} aria-invalid={Boolean(errors.email)} />
          </Field>
          <Field id="bill-gstin" label="School’s GSTIN (optional)" error={errors.gstin} hint="Leave empty for a school that is not registered for GST. It must be registered in the school’s state.">
            <Input id="bill-gstin" value={draft.gstin} maxLength={15} disabled={!editable} placeholder="29ABCDE1234F1Z5" onChange={(e) => set('gstin', e.target.value.toUpperCase())} aria-invalid={Boolean(errors.gstin)} />
          </Field>
          <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-2 border-t border-line pt-4 text-sm">
            <dt className="text-ink3">Billing starts</dt>
            <dd className="text-ink">{profile.billingStartsOn ? formatDay(profile.billingStartsOn) : 'When the school goes live (the handover sign-off sets it)'}</dd>
            <dt className="text-ink3">Place of supply</dt>
            <dd className="text-ink">{profile.state ?? 'State not set'}</dd>
            <dt className="text-ink3">Address</dt>
            <dd className="text-ink">{[profile.address, profile.city].filter(Boolean).join(', ') || 'Not set'}</dd>
          </dl>
          <p className="text-xs text-ink3">
            The name, address and state come from the school’s own profile (Settings → School profile in the school’s console). A change here applies to
            invoices issued from now on: an issued invoice keeps what it said.
          </p>
        </div>
      )}
    </SidePanel>
  )
}
