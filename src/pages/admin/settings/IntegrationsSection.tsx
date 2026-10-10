import { useEffect, useRef, useState } from 'react'
import { Calculator, CreditCard, Fingerprint, LoaderCircle, Mail, MapPin, MessageCircle, MessageSquareText, Plug, PlugZap, Settings2, Unplug, type LucideIcon } from 'lucide-react'
import { cn } from '@/lib/utils'
import { formatDateTime } from '@/lib/format'
import { BIOMETRIC_DEVICES, DLT_TEMPLATES, INTEGRATION_NAME, TODAY_ISO, type IntegrationId, type IntegrationState } from '@/mock'
import { useDataStore } from '@/store'
import { useFeesCache } from '@/store/feesCache'
import { useDataSource } from '@/data/source'
import { ConfirmDialog, SidePanel, StatusDot, StatusPill, toast } from '@/components/app'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { gatewayConnected, PaymentGatewayCard } from './PaymentGatewayCard'
import { Field, SectionHeading } from './shared'

const ORDER: IntegrationId[] = ['whatsapp', 'sms', 'payment', 'biometric', 'gps', 'tally', 'google']

const META: Record<IntegrationId, { description: string; icon: LucideIcon; fields: { key: string; label: string; placeholder?: string }[]; testResult: (c: Record<string, string>) => string }> = {
  whatsapp: {
    description: 'Absence alerts, fee reminders and circulars on WhatsApp.',
    icon: MessageCircle,
    fields: [
      { key: 'provider', label: 'Provider' },
      { key: 'number', label: 'Business phone number' },
      { key: 'displayName', label: 'Display name' },
    ],
    testResult: (c) => `Test message sent from ${c.number || 'the business number'}`,
  },
  sms: {
    description: 'SMS for parents without the app. Every template must be registered on DLT.',
    icon: MessageSquareText,
    fields: [
      { key: 'provider', label: 'Provider' },
      { key: 'senderId', label: 'Sender ID (6 letters)' },
      { key: 'entityId', label: 'DLT entity ID' },
    ],
    testResult: (c) => `Test SMS sent from sender ID ${c.senderId || '—'}`,
  },
  payment: {
    description: 'Online fee payments from the parent app, by UPI, card and net banking.',
    icon: CreditCard,
    fields: [
      { key: 'provider', label: 'Provider' },
      { key: 'merchantId', label: 'Merchant ID' },
      { key: 'settlement', label: 'Settlement' },
    ],
    testResult: () => 'A ₹1 test payment went through and was refunded',
  },
  biometric: {
    description: 'Staff check-in devices. Punches sync into staff attendance.',
    icon: Fingerprint,
    fields: [
      { key: 'vendor', label: 'Vendor' },
      { key: 'server', label: 'Sync server' },
    ],
    testResult: () => '',
  },
  gps: {
    description: 'Live bus locations for Transport and the parent app.',
    icon: MapPin,
    fields: [
      { key: 'vendor', label: 'Vendor' },
      { key: 'buses', label: 'Buses tracked' },
    ],
    testResult: (c) => `${c.buses || 'All'} buses are sending their location`,
  },
  tally: {
    description: 'Send fee collections and expenses to Tally as vouchers.',
    icon: Calculator,
    fields: [
      { key: 'company', label: 'Tally company name', placeholder: 'e.g. Aarambh Educational Trust' },
      { key: 'server', label: 'Tally server address', placeholder: 'e.g. 192.168.1.20:9000' },
    ],
    testResult: (c) => `Tally answered${c.company ? ` for ${c.company}` : ''}`,
  },
  google: {
    description: 'Staff sign in with their school Google accounts; classes get Google Classroom links.',
    icon: Mail,
    fields: [
      { key: 'domain', label: 'Workspace domain' },
      { key: 'admin', label: 'Admin email', placeholder: 'e.g. admin@aarambhschool.in' },
    ],
    testResult: (c) => `Signed in to ${c.domain || 'the workspace'}`,
  },
}

/**
 * Integration cards: status, Configure panel, Test → spinner → toast, Connect / Disconnect. All mocked, except the
 * payment gateway in an API session (Prompt 19: PaymentGatewayCard, the school's real gateway account from the API).
 */
export function IntegrationsSection() {
  const integrations = useDataStore((s) => s.integrations)
  const setConnected = useDataStore((s) => s.setIntegrationConnected)
  const recordTest = useDataStore((s) => s.recordIntegrationTest)
  const [configure, setConfigure] = useState<IntegrationId | null>(null)
  const [disconnect, setDisconnect] = useState<IntegrationId | null>(null)
  const [testing, setTesting] = useState<IntegrationId | null>(null)
  const timer = useRef<number | undefined>(undefined)

  useEffect(() => () => window.clearTimeout(timer.current), [])

  // In an API session the payment gateway is the API's, never the mock's Razorpay values.
  const apiGateway = useDataSource() === 'api'
  const gatewayOn = useFeesCache((s) => gatewayConnected(s.gatewaySettings))
  const connectedCount = integrations.filter((i) => (apiGateway && i.id === 'payment' ? gatewayOn : i.connected)).length

  function test(s: IntegrationState) {
    setTesting(s.id)
    timer.current = window.setTimeout(() => {
      setTesting(null)
      recordTest(s.id)
      if (s.id === 'biometric') {
        const offline = BIOMETRIC_DEVICES.filter((d) => !d.online)
        toast.info(`${BIOMETRIC_DEVICES.length - offline.length} of ${BIOMETRIC_DEVICES.length} devices responded`, {
          description: offline.map((d) => `${d.name}: last synced ${formatDateTime(d.lastSync, TODAY_ISO)}`).join(' · '),
        })
      } else toast.success('Test passed', { description: META[s.id].testResult(s.config) })
    }, 1200)
  }

  return (
    <>
      <SectionHeading title="Integrations" description={`${connectedCount} of ${integrations.length} connected. Test runs a harmless check against each service.`} />
      <ul className="grid grid-cols-[repeat(auto-fill,minmax(340px,1fr))] gap-4">
        {ORDER.map((id) => {
          const s = integrations.find((i) => i.id === id)!
          const meta = META[id]
          const name = INTEGRATION_NAME[id]
          if (apiGateway && id === 'payment') return <PaymentGatewayCard key={id} />
          return (
            <li key={id} data-integration={id} className="flex flex-col rounded-card border border-line bg-paper p-5">
              <div className="flex items-start gap-3">
                <span className="flex size-10 shrink-0 items-center justify-center rounded-control bg-paper2 text-ink2" aria-hidden>
                  <meta.icon className="size-5" />
                </span>
                <div className="min-w-0 flex-1">
                  <h3 className="text-sm font-bold text-ink">{name}</h3>
                  <p className="mt-0.5 text-xs text-ink2">{meta.description}</p>
                </div>
                <StatusPill variant={s.connected ? 'good' : 'neutral'} size="sm">
                  {s.connected ? 'Connected' : 'Not connected'}
                </StatusPill>
              </div>

              {s.connected && (
                <dl className="mt-3 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs">
                  {meta.fields
                    .filter((f) => s.config[f.key])
                    .map((f) => (
                      <div key={f.key} className="contents">
                        <dt className="text-ink3">{f.label}</dt>
                        <dd className="truncate font-medium text-ink">{s.config[f.key]}</dd>
                      </div>
                    ))}
                </dl>
              )}

              {id === 'sms' && (
                <div className="mt-3">
                  <p className="text-xs font-semibold text-ink2">DLT templates</p>
                  <ul className="mt-1 divide-y divide-line rounded-control border border-line text-xs">
                    {DLT_TEMPLATES.map((t) => (
                      <li key={t.id} className="flex items-center justify-between gap-2 px-2.5 py-1.5">
                        <span className="min-w-0">
                          <span className="block font-medium text-ink">{t.name}</span>
                          <span className="block text-ink3 tabular-nums">{t.id}</span>
                        </span>
                        <StatusPill variant={t.status === 'approved' ? 'good' : 'warn'} size="sm">
                          {t.status === 'approved' ? 'Approved' : 'Awaiting approval'}
                        </StatusPill>
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {id === 'biometric' && (
                <div className="mt-3">
                  <p className="text-xs font-semibold text-ink2">Devices</p>
                  <ul className="mt-1 divide-y divide-line rounded-control border border-line text-xs">
                    {BIOMETRIC_DEVICES.map((d) => (
                      <li key={d.id} className="flex items-center justify-between gap-2 px-2.5 py-1.5">
                        <span className="flex min-w-0 items-center gap-2">
                          <StatusDot variant={d.online ? 'good' : 'bad'} />
                          <span>
                            <span className="block font-medium text-ink">{d.name}</span>
                            <span className="block text-ink3">{d.model}</span>
                          </span>
                        </span>
                        <span className={cn('text-right', d.online ? 'text-ink2' : 'font-semibold text-bad')}>
                          {d.online ? 'Synced' : 'Offline · synced'} {formatDateTime(d.lastSync, TODAY_ISO)}
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              <p className="mt-3 text-xs text-ink3">{s.lastTested ? `Last tested ${formatDateTime(s.lastTested, TODAY_ISO)}` : 'Not tested yet'}</p>
              <div className="mt-auto flex flex-wrap gap-2 pt-4">
                <Button size="sm" variant="outline" onClick={() => setConfigure(id)}>
                  <Settings2 />
                  Configure
                </Button>
                <Button size="sm" variant="outline" disabled={!s.connected || testing === id} onClick={() => test(s)} title={s.connected ? undefined : 'Connect it first'}>
                  {testing === id ? <LoaderCircle className="animate-spin" /> : <PlugZap />}
                  {testing === id ? 'Testing…' : 'Test'}
                </Button>
                {s.connected ? (
                  <Button size="sm" variant="ghost" className="ml-auto" onClick={() => setDisconnect(id)}>
                    <Unplug />
                    Disconnect
                  </Button>
                ) : (
                  <Button
                    size="sm"
                    className="ml-auto"
                    onClick={() => {
                      setConnected(id, true)
                      toast.success(`${name} connected`)
                    }}
                  >
                    <Plug />
                    Connect
                  </Button>
                )}
              </div>
            </li>
          )
        })}
      </ul>
      <ConfigurePanel id={configure} onClose={() => setConfigure(null)} />
      <ConfirmDialog
        open={Boolean(disconnect)}
        onOpenChange={(o) => !o && setDisconnect(null)}
        title={disconnect ? `Disconnect ${INTEGRATION_NAME[disconnect]}?` : ''}
        description="Anything that uses it stops working until you connect it again. Settings are kept."
        confirmLabel="Disconnect"
        tone="destructive"
        onConfirm={() => {
          if (!disconnect) return
          setConnected(disconnect, false)
          toast.success(`${INTEGRATION_NAME[disconnect]} disconnected`)
          setDisconnect(null)
        }}
      />
    </>
  )
}

function ConfigurePanel({ id, onClose }: { id: IntegrationId | null; onClose: () => void }) {
  const state = useDataStore((s) => s.integrations.find((i) => i.id === id))
  const save = useDataStore((s) => s.saveIntegrationConfig)
  const [values, setValues] = useState<Record<string, string>>({})

  // Load the saved values each time the panel opens for an integration.
  useEffect(() => {
    if (state) setValues(state.config)
  }, [id]) // eslint-disable-line react-hooks/exhaustive-deps -- only on open, so typing isn't overwritten

  const meta = id ? META[id] : undefined
  return (
    <SidePanel
      open={Boolean(id)}
      onOpenChange={(o) => !o && onClose()}
      title={id ? `Configure ${INTEGRATION_NAME[id]}` : ''}
      description="Demo settings: nothing is sent to the service."
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button
            onClick={() => {
              if (!id) return
              save(id, Object.fromEntries(Object.entries(values).map(([k, v]) => [k, v.trim()])))
              toast.success('Settings saved', { description: INTEGRATION_NAME[id] })
              onClose()
            }}
          >
            Save settings
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        {meta?.fields.map((f) => (
          <Field key={f.key} id={`cfg-${f.key}`} label={f.label}>
            <Input id={`cfg-${f.key}`} value={values[f.key] ?? ''} placeholder={f.placeholder} onChange={(e) => setValues({ ...values, [f.key]: e.target.value.slice(0, 80) })} />
          </Field>
        ))}
      </div>
    </SidePanel>
  )
}
