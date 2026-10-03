import { useState, type ReactNode } from 'react'
import { formatNumber } from '@/lib/format'
import { getAudienceReach, getCircularSections, getCircularStats } from '@/mock'
import { useCommsActions } from '@/data/comms/actions'
import { useSendCircularLoader } from '@/data/comms/loaders'
import { actionErrorMessage } from '@/data/people/actions'
import { useDataSource } from '@/data/source'
import { audienceSpecOf, useCircularEstimate } from '@/data/comms/audience'
import { formatINRPaise } from '@/lib/format'
import { useT, type Key } from '@/i18n'
import { SidePanel, toast } from '@/components/app'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Textarea } from '@/components/ui/textarea'
import { Button } from '@/components/ui/button'

/**
 * Audience values are the English text circulars are stored and matched with (as in Communication → Compose, and the
 * parent inbox's audience matching); the select shows them translated.
 */
function audiences(): { value: string; key: Key<'principal'>; section?: string }[] {
  return [
    { value: 'All parents', key: 'circular.audience.allParents' }, // i18n-ignore
    { value: 'All staff', key: 'circular.audience.allStaff' }, // i18n-ignore
    // Prompt 22: the school's sections (the API's in a real session).
    ...getCircularSections().map((s) => {
      const label = `${s.className}-${s.sectionName}`
      return { value: `Class ${label} parents`, key: 'circular.audience.class' as const, section: label } // i18n-ignore
    }),
  ]
}

/** Quick actions → Send circular. It goes out in the app and on WhatsApp and appears in the parents' (or staff) inbox. */
export function SendCircularPanel({ open, onOpenChange, sentBy }: { open: boolean; onOpenChange: (open: boolean) => void; sentBy: string }) {
  const t = useT('principal')
  const tc = useT('common')
  const { sendCircular } = useCommsActions()
  const fromApi = useDataSource() === 'api'
  useSendCircularLoader(open)
  const AUDIENCES = audiences()
  const [saving, setSaving] = useState(false)
  const [audience, setAudience] = useState(AUDIENCES[0]!.value)
  const [title, setTitle] = useState('')
  const [body, setBody] = useState('')
  const [tried, setTried] = useState(false)
  // Prompt 22: what it will bill, before it goes (the gateway's own estimate; push and the app are free).
  const estimate = useCircularEstimate(fromApi && open ? audienceSpecOf(audience) : null, ['push', 'whatsapp'], title)
  const costLine = estimate.reach
    ? estimate.reach.estimatedPaise > 0
      ? t('circular.cost', { cost: formatINRPaise(estimate.reach.estimatedPaise / 100) })
      : t('circular.costFree')
    : ''
  const titleError = tried && !title.trim() ? t('circular.titleError') : undefined
  const bodyError = tried && !body.trim() ? t('circular.bodyError') : undefined

  const audienceLabel = (value: string) => {
    const a = AUDIENCES.find((x) => x.value === value)
    return a ? t(a.key, { section: a.section ?? '' }) : value
  }

  async function send() {
    setTried(true)
    if (!title.trim() || !body.trim()) return
    // Same action as Communication → Compose: the circular arrives unread, with delivery figures and an audit entry.
    const reach = getAudienceReach(audience)
    setSaving(true)
    try {
      const sent = await sendCircular({ title: title.trim(), body: body.trim(), audience, channels: ['push', 'whatsapp'], sentBy, reach: { recipients: reach.recipients, whatsapp: reach.whatsapp, sms: reach.sms } })
      onOpenChange(false)
      // The API counts who it really reached; the mock sizes it from the audience.
      const count = formatNumber(fromApi ? (getCircularStats(sent.id)?.recipients ?? 0) : reach.recipients)
      const unit = audience === 'All staff' ? 'staff' : reach.unit
      const reachText = unit === 'staff' ? t('circular.reach.staff', { count }) : unit === 'numbers' ? t('circular.reach.numbers', { count }) : t('circular.reach.parents', { count })
      toast.success(t('circular.sent'), { description: t('circular.sentDesc', { audience: audienceLabel(audience), reach: reachText }) })
    } catch (error) {
      toast.error(actionErrorMessage(error))
    } finally {
      setSaving(false)
    }
  }

  return (
    <SidePanel
      open={open}
      onOpenChange={onOpenChange}
      title={t('circular.title')}
      description={t('circular.description')}
      footer={
        <>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            {tc('cancel')}
          </Button>
          <Button onClick={() => void send()} disabled={saving}>
            {t('circular.title')}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-5">
        <Field label={t('circular.to')} htmlFor="circular-audience">
          <Select value={audience} onValueChange={setAudience}>
            <SelectTrigger id="circular-audience" className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {AUDIENCES.map((a) => (
                <SelectItem key={a.value} value={a.value}>
                  {audienceLabel(a.value)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Field>
        {costLine && <p className="-mt-3 text-xs text-ink3">{costLine}</p>}
        <Field label={t('circular.titleLabel')} htmlFor="circular-title" error={titleError}>
          <Input id="circular-title" value={title} onChange={(e) => setTitle(e.target.value)} placeholder={t('circular.titlePlaceholder')} aria-invalid={Boolean(titleError)} />
        </Field>
        <Field label={t('circular.message')} htmlFor="circular-body" error={bodyError}>
          <Textarea id="circular-body" rows={6} value={body} onChange={(e) => setBody(e.target.value)} placeholder={t('circular.bodyPlaceholder')} aria-invalid={Boolean(bodyError)} />
        </Field>
      </div>
    </SidePanel>
  )
}

function Field({ label, htmlFor, error, children }: { label: string; htmlFor: string; error?: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-2">
      <Label htmlFor={htmlFor} className="text-ink">
        {label}
      </Label>
      {children}
      {error && <p className="text-xs font-medium text-bad">{error}</p>}
    </div>
  )
}
