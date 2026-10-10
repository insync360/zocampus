import { useEffect, useState } from 'react'
import { Copy, CreditCard, LoaderCircle, PlugZap, Power, Settings2 } from 'lucide-react'
import {
  GATEWAY_LIMITS,
  keyIdMatchesMode,
  type ApiGatewayAccount,
  type ApiGatewaySettings,
  type GatewayProvider,
  type SaveGatewayBody,
} from '@shared/fee-online'
import type { PaymentMode as GatewayMode } from '@shared/uat'
import { formatDateTime } from '@/lib/format'
import { newIdempotencyKey } from '@/lib/api'
import { useCan } from '@/lib/permissions'
import { queryClient } from '@/data/queryClient'
import { actionErrorMessage } from '@/data/people/actions'
import { feesToday, istDateTime } from '@/data/fees/counter-read'
import { onlineKeys, useGatewayOfficeActions, useGatewaySettingsLoader } from '@/data/fees/online'
import { ConfirmDialog, SidePanel, StatusPill, toast } from '@/components/app'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { Field } from './shared'

const DESCRIPTION = 'Online fee payments from the parent app, by UPI, card and net banking.'

const PROVIDER_NAME: Record<GatewayProvider, string> = {
  razorpay: 'Razorpay',
  simulated: 'Simulated gateway (no real money)',
}
const PROVIDER_OPTION: Record<GatewayProvider, string> = {
  razorpay: 'Razorpay',
  simulated: 'Simulated gateway (development and demo)',
}
const MODE_NAME: Record<GatewayMode, string> = { test: 'Test', live: 'Live' }

/** Whether the school takes online payments now, as the API's settings say (the Integrations heading counts it). */
export function gatewayConnected(settings: ApiGatewaySettings | null | undefined): boolean {
  return Boolean(settings?.[settings.effectiveMode]?.enabled)
}

/**
 * Settings → Integrations → Payment gateway in an API session (Prompt 19): the school's own gateway account as the API
 * shows it (the provider, a masked key id, the webhook address, the last test), never the mock's values. The admin
 * connects it (the keys take the school's money); the principal and the accountant see that it is connected and whether
 * it works. A secret is typed once, sent once and never shown or kept here again.
 */
export function PaymentGatewayCard() {
  const canView = useCan('settings.gateway.view')
  const canEdit = useCan('settings.gateway.edit')
  const { data, loading, failed } = useGatewaySettingsLoader(canView)
  const { saveGateway, testGateway } = useGatewayOfficeActions()
  const [configure, setConfigure] = useState(false)
  const [confirmOff, setConfirmOff] = useState(false)
  const [testing, setTesting] = useState(false)
  const [switching, setSwitching] = useState(false)

  const account = data ? data[data.effectiveMode] : null
  const status: { variant: 'good' | 'warn' | 'neutral'; label: string } | null = !data
    ? null
    : !account
      ? { variant: 'neutral', label: 'Not connected' }
      : account.enabled
        ? { variant: 'good', label: 'Connected' }
        : { variant: 'warn', label: 'Connected · switched off' }

  async function test() {
    if (!account || testing) return
    setTesting(true)
    try {
      const result = await testGateway(account.mode)
      if (result.ok) toast.success('Test passed', { description: result.message })
      else toast.error('Test failed', { description: result.message })
    } catch (error) {
      toast.error('Test failed', { description: actionErrorMessage(error) })
    } finally {
      setTesting(false)
    }
  }

  /** "Switch on" / "Switch off": the same account with `enabled` flipped, and no secrets. */
  async function setEnabled(enabled: boolean) {
    if (!account || switching) return
    setSwitching(true)
    try {
      await saveGateway(account.mode, { provider: account.provider, enabled })
      toast.success(enabled ? 'Online payments switched on' : 'Online payments switched off')
    } catch (error) {
      toast.error(enabled ? 'Could not switch on online payments' : 'Could not switch off online payments', {
        description: actionErrorMessage(error),
      })
    } finally {
      setSwitching(false)
    }
  }

  async function copyWebhook(url: string) {
    try {
      await navigator.clipboard.writeText(url)
      toast.success('Webhook address copied')
    } catch {
      toast.error('Could not copy the webhook address', { description: 'Select the address and copy it yourself.' })
    }
  }

  return (
    <li data-integration="payment" className="flex flex-col rounded-card border border-line bg-paper p-5">
      <div className="flex items-start gap-3">
        <span className="flex size-10 shrink-0 items-center justify-center rounded-control bg-paper2 text-ink2" aria-hidden>
          <CreditCard className="size-5" />
        </span>
        <div className="min-w-0 flex-1">
          <h3 className="text-sm font-bold text-ink">Payment gateway</h3>
          <p className="mt-0.5 text-xs text-ink2">{DESCRIPTION}</p>
        </div>
        {status && (
          <StatusPill variant={status.variant} size="sm">
            {status.label}
          </StatusPill>
        )}
      </div>

      {!canView ? (
        <p className="mt-3 text-xs text-ink2">Your role can&apos;t see the payment gateway&apos;s settings.</p>
      ) : !data ? (
        failed ? (
          <div className="mt-3 flex flex-wrap items-center gap-2 text-xs text-ink2">
            <span>Could not load the payment gateway&apos;s settings.</span>
            <Button size="sm" variant="outline" onClick={() => void queryClient.invalidateQueries({ queryKey: onlineKeys.gateway })}>
              Try again
            </Button>
          </div>
        ) : loading ? (
          <p role="status" className="mt-3 flex items-center gap-2 text-xs text-ink3">
            <LoaderCircle className="size-3.5 animate-spin" aria-hidden />
            Loading…
          </p>
        ) : (
          // The API refused (403): nothing of the gateway is shown.
          <p className="mt-3 text-xs text-ink2">Your role can&apos;t see the payment gateway&apos;s settings.</p>
        )
      ) : (
        <>
          <dl className="mt-3 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs">
            {account && (
              <>
                <dt className="text-ink3">Provider</dt>
                <dd className="truncate font-medium text-ink">{PROVIDER_NAME[account.provider]}</dd>
                <dt className="text-ink3">Key ID</dt>
                <dd className="truncate font-medium text-ink tabular-nums">{account.keyIdMasked}</dd>
              </>
            )}
            <dt className="text-ink3">Mode</dt>
            <dd className="font-medium text-ink">
              {data.effectiveMode === 'test' ? 'The school is in test mode: no real money moves' : 'Live'}
            </dd>
          </dl>

          {account ? (
            <div className="mt-3 flex flex-col gap-1.5">
              <label htmlFor="gateway-webhook" className="text-xs font-semibold text-ink2">
                Webhook address
              </label>
              <div className="flex gap-2">
                <Input id="gateway-webhook" readOnly value={account.webhookUrl} className="min-w-0 flex-1 text-xs" onFocus={(e) => e.currentTarget.select()} />
                <Button variant="outline" onClick={() => void copyWebhook(account.webhookUrl)}>
                  <Copy />
                  Copy
                </Button>
              </div>
            </div>
          ) : (
            <p className="mt-3 text-xs text-ink2">
              No gateway is connected for {data.effectiveMode === 'test' ? 'test mode' : 'live payments'}. Parents pay at the fees counter until
              one is.
            </p>
          )}

          <p className="mt-3 text-xs text-ink3">
            {account?.lastTestedAt ? (
              <>
                Last tested {formatDateTime(istDateTime(account.lastTestedAt), feesToday())} ·{' '}
                <span className={account.lastTestOk ? 'font-semibold text-ink2' : 'font-semibold text-bad'}>{account.lastTestOk ? 'passed' : 'failed'}</span>
                {account.lastTestMessage ? `: ${account.lastTestMessage}` : ''}
              </>
            ) : (
              'Not tested yet'
            )}
          </p>

          {canEdit && (
            <div className="mt-auto flex flex-wrap gap-2 pt-4">
              <Button size="sm" variant="outline" onClick={() => setConfigure(true)}>
                <Settings2 />
                Configure
              </Button>
              <Button size="sm" variant="outline" disabled={!account || testing} onClick={() => void test()} title={account ? undefined : 'Connect it first'}>
                {testing ? <LoaderCircle className="animate-spin" /> : <PlugZap />}
                {testing ? 'Testing…' : 'Test'}
              </Button>
              {account &&
                (account.enabled ? (
                  <Button size="sm" variant="ghost" className="ml-auto" disabled={switching} onClick={() => setConfirmOff(true)}>
                    <Power />
                    Switch off
                  </Button>
                ) : (
                  <Button size="sm" className="ml-auto" disabled={switching} onClick={() => void setEnabled(true)}>
                    <Power />
                    Switch on
                  </Button>
                ))}
            </div>
          )}
        </>
      )}

      {data && canEdit && <GatewayPanel open={configure} onClose={() => setConfigure(false)} settings={data} />}
      <ConfirmDialog
        open={confirmOff}
        onOpenChange={setConfirmOff}
        title="Switch off online payments?"
        description="Parents can't pay online until you switch it on again; they pay at the fees counter. Payments already made are kept, and so are the keys."
        confirmLabel="Switch off"
        tone="destructive"
        onConfirm={() => {
          setConfirmOff(false)
          void setEnabled(false)
        }}
      />
    </li>
  )
}

interface Form {
  mode: GatewayMode
  provider: GatewayProvider
  keyId: string
  keySecret: string
  webhookSecret: string
  enabled: boolean
}

/** The providers a mode may use: the simulated gateway never takes live payments. */
const providersFor = (settings: ApiGatewaySettings, mode: GatewayMode) =>
  settings.providers.filter((p) => mode === 'test' || p !== 'simulated')

function formFor(settings: ApiGatewaySettings, mode: GatewayMode): Form {
  const saved = settings[mode]
  const offered = providersFor(settings, mode)
  const provider = saved && offered.includes(saved.provider) ? saved.provider : (offered[0] ?? 'razorpay')
  return { mode, provider, keyId: '', keySecret: '', webhookSecret: '', enabled: saved?.enabled ?? true }
}

/**
 * The Configure panel. The two secrets live in this component's state only while it is open: they are never put in a
 * store or a cache, never pre-filled, and cleared when the panel closes.
 */
function GatewayPanel({ open, onClose, settings }: { open: boolean; onClose: () => void; settings: ApiGatewaySettings }) {
  const { saveGateway } = useGatewayOfficeActions()
  const [form, setForm] = useState<Form>(() => formFor(settings, settings.effectiveMode))
  const [key, setKey] = useState(newIdempotencyKey)
  const [touched, setTouched] = useState(false)
  const [saving, setSaving] = useState(false)

  // A fresh, empty form at every opening; nothing typed outlives the panel.
  useEffect(() => {
    setForm(formFor(settings, settings.effectiveMode))
    setKey(newIdempotencyKey())
    setTouched(false)
    setSaving(false)
  }, [open]) // eslint-disable-line react-hooks/exhaustive-deps -- only on open and close, so typing isn't overwritten

  const saved: ApiGatewayAccount | null = settings[form.mode]
  // The saved account for this mode and provider keeps its keys when the fields are left blank.
  const keeps = Boolean(saved) && saved!.provider === form.provider
  const razorpay = form.provider === 'razorpay'
  const keyId = form.keyId.trim()
  const errors = {
    keyId: !razorpay
      ? ''
      : !keyId
        ? keeps
          ? ''
          : 'Enter the key ID.'
        : keyIdMatchesMode('razorpay', form.mode, keyId)
          ? ''
          : `A ${form.mode} key ID starts with rzp_${form.mode}_.`,
    keySecret: !razorpay ? '' : secretError(form.keySecret, keeps, 'key secret'),
    webhookSecret: !razorpay ? '' : secretError(form.webhookSecret, keeps, 'webhook secret'),
  }
  const invalid = Boolean(errors.keyId || errors.keySecret || errors.webhookSecret)
  const set = (patch: Partial<Form>) => setForm((f) => ({ ...f, ...patch }))

  async function save() {
    if (saving) return
    setTouched(true)
    if (invalid) return
    setSaving(true)
    // A secret goes out only when it was typed.
    const body: SaveGatewayBody = {
      provider: form.provider,
      enabled: form.enabled,
      ...(razorpay && keyId ? { keyId } : {}),
      ...(razorpay && form.keySecret.trim() ? { keySecret: form.keySecret.trim() } : {}),
      ...(razorpay && form.webhookSecret.trim() ? { webhookSecret: form.webhookSecret.trim() } : {}),
    }
    try {
      await saveGateway(form.mode, body, key)
      toast.success('Payment gateway saved', { description: `${PROVIDER_NAME[form.provider]} · ${MODE_NAME[form.mode].toLowerCase()} mode` })
      onClose()
    } catch (error) {
      toast.error('Could not save the payment gateway', { description: actionErrorMessage(error) })
      // The same form may be sent again after a change: a new key, so the server doesn't answer with the refusal.
      setKey(newIdempotencyKey())
      setSaving(false)
    }
  }

  const secretPlaceholder = keeps ? 'Saved. Leave blank to keep it' : undefined
  return (
    <SidePanel
      open={open}
      onOpenChange={(o) => !o && !saving && onClose()}
      title="Configure Payment gateway"
      description="The school's own gateway account: fees paid online settle to the school's bank."
      footer={
        <>
          <Button variant="outline" onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          <Button onClick={() => void save()} disabled={saving}>
            {saving ? 'Saving…' : 'Save settings'}
          </Button>
        </>
      }
    >
      <form
        className="flex flex-col gap-4"
        autoComplete="off"
        onSubmit={(e) => {
          e.preventDefault()
          void save()
        }}
      >
        <Field
          id="gw-mode"
          label="Mode"
          hint={
            settings.effectiveMode === 'test'
              ? 'The school is in test mode: parents’ payments use the test account. The live account is used once the school is live.'
              : 'The school is live: parents’ payments use the live account.'
          }
        >
          <Select value={form.mode} onValueChange={(v) => setForm({ ...formFor(settings, v as GatewayMode) })}>
            <SelectTrigger id="gw-mode" className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="test">Test (no real money)</SelectItem>
              <SelectItem value="live">Live</SelectItem>
            </SelectContent>
          </Select>
        </Field>

        <Field id="gw-provider" label="Provider">
          <Select value={form.provider} onValueChange={(v) => set({ provider: v as GatewayProvider, keyId: '', keySecret: '', webhookSecret: '' })}>
            <SelectTrigger id="gw-provider" className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {providersFor(settings, form.mode).map((p) => (
                <SelectItem key={p} value={p}>
                  {PROVIDER_OPTION[p]}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Field>

        {razorpay ? (
          <>
            <Field
              id="gw-key-id"
              label="Key ID"
              error={touched ? errors.keyId : ''}
              hint={keeps ? `Saved: ${saved!.keyIdMasked}. Leave blank to keep it.` : `From the gateway's dashboard, e.g. rzp_${form.mode}_…`}
            >
              <Input
                id="gw-key-id"
                autoComplete="off"
                spellCheck={false}
                value={form.keyId}
                aria-invalid={Boolean(touched && errors.keyId)}
                onChange={(e) => set({ keyId: e.target.value.replace(/\s/g, '').slice(0, GATEWAY_LIMITS.keyId) })}
              />
            </Field>
            <Field id="gw-key-secret" label="Key secret" error={touched ? errors.keySecret : ''}>
              <Input
                id="gw-key-secret"
                type="password"
                // A gateway secret is not a sign-in password: the browser and password managers must neither offer to
                // save it nor fill the admin's own password into it.
                autoComplete="new-password"
                data-1p-ignore
                data-lpignore="true"
                data-form-type="other"
                value={form.keySecret}
                placeholder={secretPlaceholder}
                aria-invalid={Boolean(touched && errors.keySecret)}
                onChange={(e) => set({ keySecret: e.target.value.slice(0, GATEWAY_LIMITS.secret) })}
              />
            </Field>
            <Field id="gw-webhook-secret" label="Webhook secret" error={touched ? errors.webhookSecret : ''}>
              <Input
                id="gw-webhook-secret"
                type="password"
                // A gateway secret is not a sign-in password: the browser and password managers must neither offer to
                // save it nor fill the admin's own password into it.
                autoComplete="new-password"
                data-1p-ignore
                data-lpignore="true"
                data-form-type="other"
                value={form.webhookSecret}
                placeholder={secretPlaceholder}
                aria-invalid={Boolean(touched && errors.webhookSecret)}
                onChange={(e) => set({ webhookSecret: e.target.value.slice(0, GATEWAY_LIMITS.secret) })}
              />
            </Field>
          </>
        ) : (
          <p className="rounded-control border border-line px-3 py-2 text-xs text-ink2">
            The simulated gateway makes its own keys. No real money moves: it stands in for a bank&apos;s payment page in development and the demo.
          </p>
        )}

        <label htmlFor="gw-enabled" className="flex cursor-pointer items-center justify-between gap-3 rounded-control border border-line px-3 py-2.5">
          <span className="min-w-0">
            <span className="block text-sm font-semibold text-ink">Take online payments</span>
            <span className="block text-xs text-ink3">{form.enabled ? 'On: parents can pay from the app.' : 'Off: parents pay at the fees counter.'}</span>
          </span>
          <Switch id="gw-enabled" checked={form.enabled} onCheckedChange={(enabled) => set({ enabled })} />
        </label>

        <p className="text-xs text-ink3">
          Paste the webhook address into the gateway&apos;s dashboard and use the same webhook secret here. Keys are stored encrypted and are never
          shown again.
        </p>
        {/* Enter in a field saves, as the button does. */}
        <button type="submit" hidden />
      </form>
    </SidePanel>
  )
}

/** A secret is required for a first save (at least 8 characters, as the API checks); optional to keep a saved one. */
function secretError(value: string, keeps: boolean, name: string): string {
  const typed = value.trim()
  if (!typed) return keeps ? '' : `Enter the ${name}.`
  return typed.length < 8 ? `The ${name} is at least 8 characters.` : ''
}
