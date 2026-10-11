import { useCallback, useEffect, useState } from 'react'
import { CircleAlert } from 'lucide-react'
import {
  SUPPLIER_FIELD_LABEL,
  SUPPLIER_LIMITS,
  SUPPLIER_REQUIRED,
  supplierFieldProblems,
  tidySupplier,
  type SupplierSettings,
  type SupplierSettingsView,
  type SupplierTextField,
} from '@shared/billing'
import { INDIAN_STATES } from '@shared/onboarding-catalog'
import { ApiError } from '@/lib/api'
import { billingApi } from '@/lib/platformApi'
import { EmptyState, Skeleton, toast } from '@/components/app'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Field, Panel } from '@/pages/admin/settings/shared'
import { formatInstant } from '../platformUi'

type Draft = Record<SupplierTextField, string> & { paymentTermsDays: string; graceDays: string }
type Errors = Partial<Record<keyof Draft, string>>

const TEXT_FIELDS: SupplierTextField[] = [
  'legalName',
  'tradeName',
  'address',
  'city',
  'state',
  'pincode',
  'gstin',
  'email',
  'phone',
  'bankAccountName',
  'bankName',
  'bankAccountNumber',
  'bankIfsc',
  'bankBranch',
  'sacSubscription',
  'sacMessaging',
]

function draftOf(s: SupplierSettings): Draft {
  const text = Object.fromEntries(TEXT_FIELDS.map((f) => [f, s[f] ?? ''])) as Record<SupplierTextField, string>
  return { ...text, paymentTermsDays: String(s.paymentTermsDays), graceDays: String(s.graceDays) }
}

function settingsOf(d: Draft): SupplierSettings {
  const text = Object.fromEntries(TEXT_FIELDS.map((f) => [f, d[f].trim() === '' ? null : d[f]])) as Record<SupplierTextField, string | null>
  return tidySupplier({ ...text, paymentTermsDays: Number(d.paymentTermsDays), graceDays: Number(d.graceDays) })
}

const HINT: Partial<Record<keyof Draft, string>> = {
  legalName: 'The registered name of the company that issues the invoices, exactly as on its GST registration.',
  tradeName: 'Optional: the name schools know it by.',
  gstin: 'Checked for its format, check digit and state only. Nothing here looks it up on the GST portal.',
  email: 'Printed on invoices: where a school writes about one.',
  sacSubscription: 'The Services Accounting Code your accountant confirmed for the software subscription.',
  sacMessaging: 'The Services Accounting Code your accountant confirmed for the billed SMS and WhatsApp messages.',
  paymentTermsDays: 'Days from the invoice date to the due date.',
  graceDays: 'Days after the due date before a school may be suspended for an unpaid invoice.',
  bankAccountNumber: 'Printed on every invoice so schools can pay by bank transfer.',
}

/**
 * Billing → Supplier details (Prompt 32): the company's own details as they print on every invoice. Entered by a
 * platform owner, audited, and never invented: until they are complete an invoice can be drafted but not issued.
 */
export function SupplierSettingsTab({ owner }: { owner: boolean }) {
  const [view, setView] = useState<SupplierSettingsView | null>(null)
  const [draft, setDraft] = useState<Draft | null>(null)
  const [errors, setErrors] = useState<Errors>({})
  const [loadError, setLoadError] = useState<string>()
  const [saving, setSaving] = useState(false)

  const load = useCallback(() => {
    setLoadError(undefined)
    billingApi
      .settings()
      .then((v) => {
        setView(v)
        setDraft(draftOf(v.settings))
      })
      .catch((e: unknown) => setLoadError(e instanceof ApiError ? e.message : 'Could not load the supplier details.'))
  }, [])
  useEffect(load, [load])

  if (loadError) return <EmptyState icon={CircleAlert} title="Could not load the supplier details" description={loadError} action={{ label: 'Try again', onClick: load }} compact />
  if (!view || !draft) return <Skeleton className="h-96 w-full" />

  const set = (key: keyof Draft, value: string) => {
    setDraft((d) => (d ? { ...d, [key]: value } : d))
    setErrors((e) => ({ ...e, [key]: undefined }))
  }
  const dirty = JSON.stringify(draft) !== JSON.stringify(draftOf(view.settings))

  async function save() {
    if (!draft) return
    const found: Errors = {}
    for (const field of ['paymentTermsDays', 'graceDays'] as const) {
      const { min, max } = SUPPLIER_LIMITS[field]
      if (!/^\d+$/.test(draft[field]) || Number(draft[field]) < min || Number(draft[field]) > max) found[field] = `A whole number of days from ${min} to ${max}.`
    }
    const next = settingsOf(draft)
    Object.assign(found, { ...supplierFieldProblems(next), ...found })
    setErrors(found)
    if (Object.keys(found).length) return
    setSaving(true)
    try {
      const saved = await billingApi.saveSettings(next)
      setView(saved)
      setDraft(draftOf(saved.settings))
      toast.success('Supplier details saved', { description: saved.missing.length ? 'Some details are still missing: invoices can’t be issued yet.' : 'Invoices can now be issued.' })
    } catch (e) {
      if (e instanceof ApiError && e.code === 'validation_failed' && Array.isArray(e.details)) {
        const fromServer: Errors = {}
        for (const d of e.details as { path?: string; message?: string }[]) if (d.path && d.path in draft) fromServer[d.path as keyof Draft] = d.message
        if (Object.keys(fromServer).length) {
          setErrors(fromServer)
          return
        }
      }
      toast.error('Supplier details not saved', { description: e instanceof ApiError ? e.message : 'Try again.' })
    } finally {
      setSaving(false)
    }
  }

  const input = (key: keyof Draft, extra: { placeholder?: string; maxLength?: number; inputMode?: 'numeric' | 'email' | 'tel'; upper?: boolean } = {}) => {
    const required = (SUPPLIER_REQUIRED as readonly string[]).includes(key)
    return (
      <Field id={`sup-${key}`} label={`${SUPPLIER_FIELD_LABEL[key]}${required ? '' : ' (optional)'}`} error={errors[key]} hint={HINT[key]}>
        <Input
          id={`sup-${key}`}
          value={draft[key]}
          disabled={!owner}
          placeholder={extra.placeholder}
          maxLength={extra.maxLength}
          inputMode={extra.inputMode}
          onChange={(e) => set(key, extra.upper ? e.target.value.toUpperCase() : e.target.value)}
          aria-invalid={Boolean(errors[key])}
        />
      </Field>
    )
  }

  return (
    <div className="space-y-6">
      <div className="rounded-card bg-paper p-4 text-sm text-ink2 ring-1 ring-line" data-testid="supplier-status">
        {view.missing.length ? (
          <>
            <strong className="font-semibold text-ink">Invoices can be drafted but not issued yet.</strong> Still to enter: {view.missing.join('; ')}.
          </>
        ) : (
          <>
            <strong className="font-semibold text-ink">Complete: invoices can be issued.</strong> An issued invoice keeps the details it was issued with; a
            change here applies from the next invoice.
          </>
        )}
        {view.updatedAt && (
          <>
            {' '}
            Last changed {formatInstant(view.updatedAt)}
            {view.updatedBy ? ` by ${view.updatedBy}` : ''}.
          </>
        )}
        {!owner && <> Only a platform owner changes them.</>}
      </div>

      <Panel title="The company that issues the invoices" description="Printed at the top of every invoice and credit note. Enter them from the GST registration certificate: nothing is filled in for you.">
        <div className="grid gap-4 lg:grid-cols-2">
          {input('legalName', { maxLength: 200 })}
          {input('tradeName', { maxLength: 200 })}
          {input('gstin', { maxLength: 15, placeholder: '15 characters', upper: true })}
          <Field id="sup-state" label={SUPPLIER_FIELD_LABEL.state} error={errors.state} hint="Decides CGST + SGST (a school in this state) or IGST (any other state).">
            <Select value={draft.state || undefined} onValueChange={(v) => set('state', v)} disabled={!owner}>
              <SelectTrigger id="sup-state" aria-invalid={Boolean(errors.state)}>
                <SelectValue placeholder="Choose the state" />
              </SelectTrigger>
              <SelectContent>
                {INDIAN_STATES.map((s) => (
                  <SelectItem key={s.name} value={s.name}>
                    {s.name} ({s.gstCode})
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
          {input('address', { maxLength: 300 })}
          {input('city', { maxLength: 100 })}
          {input('pincode', { maxLength: 6, inputMode: 'numeric' })}
          {input('email', { maxLength: 254, inputMode: 'email' })}
          {input('phone', { maxLength: 20, inputMode: 'tel' })}
        </div>
      </Panel>

      <Panel title="Bank account" description="Where schools pay. Printed on every invoice.">
        <div className="grid gap-4 lg:grid-cols-2">
          {input('bankAccountName', { maxLength: 200 })}
          {input('bankName', { maxLength: 100 })}
          {input('bankAccountNumber', { maxLength: 18, inputMode: 'numeric' })}
          {input('bankIfsc', { maxLength: 11, upper: true })}
          {input('bankBranch', { maxLength: 100 })}
        </div>
      </Panel>

      <Panel title="GST codes and payment terms" description="GST is charged at 18% on every line. The SAC codes are yours to confirm with your accountant; none is assumed.">
        <div className="grid gap-4 lg:grid-cols-2">
          {input('sacSubscription', { maxLength: 6, inputMode: 'numeric', placeholder: 'Six digits, starting 99' })}
          {input('sacMessaging', { maxLength: 6, inputMode: 'numeric', placeholder: 'Six digits, starting 99' })}
          {input('paymentTermsDays', { maxLength: 2, inputMode: 'numeric' })}
          {input('graceDays', { maxLength: 2, inputMode: 'numeric' })}
        </div>
      </Panel>

      {owner && (
        <div className="flex items-center gap-3">
          <Button disabled={!dirty || saving} onClick={() => void save()}>
            Save supplier details
          </Button>
          {dirty && (
            <Button variant="outline" onClick={() => (setDraft(draftOf(view.settings)), setErrors({}))}>
              Discard changes
            </Button>
          )}
        </div>
      )}
    </div>
  )
}
