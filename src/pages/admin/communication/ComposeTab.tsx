import { useEffect, useRef, useState, type DragEvent } from 'react'
import { CalendarClock, Paperclip, Send, Upload, Users, X } from 'lucide-react'
import { cn } from '@/lib/utils'
import { formatDate, formatDayMonth, formatINR, formatINRPaise, formatMonthYear, formatNumber, formatTime, parseISODate } from '@/lib/format'
import { instalmentRemaining } from '@/lib/fees'
import {
  COMPOSE_VARIABLES,
  fullName,
  getAudienceReach,
  getFeeAccount,
  getTemplates,
  isForStudent,
  MESSAGE_RATES,
  NOW_TIME,
  routes,
  school,
  schoolSections,
  sectionLabel,
  TODAY_ISO,
  type Announcement,
  type Channel,
  type TemplateLang,
} from '@/mock'
import { useDataStore, useLiveData } from '@/store'
import { ConfirmDialog, SectionCard, toast } from '@/components/app'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'
import { Field } from '../students/studentsUi'
import { addDaysISO } from '../academics/academicsUi'
import { CLASS_NAMES, GENERIC_VALUES, LANGS, renderVars } from './commsUi'

type Kind = 'all_parents' | 'all_staff' | 'class' | 'section' | 'route' | 'custom'
const KINDS: { id: Kind; label: string }[] = [
  { id: 'all_parents', label: 'All parents' },
  { id: 'all_staff', label: 'All staff' },
  { id: 'class', label: 'Class…' },
  { id: 'section', label: 'Section…' },
  { id: 'route', label: 'Route…' },
  { id: 'custom', label: 'Custom list' },
]
const SECTION_OPTIONS = [...schoolSections].sort((a, b) => (Number(b.className) || 0) - (Number(a.className) || 0) || a.sectionName.localeCompare(b.sectionName))
const FILE_TYPES = /\.(pdf|jpe?g|png)$/i
const MAX_BYTES = 10 * 1024 * 1024
const UNIT = { parents: 'parents', staff: 'staff', numbers: 'numbers' } as const
/** Whole rupees, or paise for small totals ("₹0.30"). */
const rupees = (x: number) => (x < 10 ? formatINRPaise(x) : formatINR(Math.round(x)))
/** "August" when today is in September: the {month} a fee or report circular usually refers to. */
const LAST_MONTH = (() => {
  const d = parseISODate(TODAY_ISO)
  d.setDate(1)
  d.setMonth(d.getMonth() - 1)
  return formatMonthYear(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`).split(' ')[0]
})()

/** What a template's non-student variables are worth when the circular is sent; dates are reformatted per language. */
const SENT_VARS: Record<string, string> = { date: TODAY_ISO, month: LAST_MONTH }

/** "98450 12345" or "+91 9845012345" → "9845012345"; anything that isn't an Indian mobile → null. */
function phoneOf(raw: string) {
  const d = raw.replace(/\D/g, '').replace(/^(91|0)(?=\d{10}$)/, '')
  return /^[6-9]\d{9}$/.test(d) ? d : null
}

/** The audience text parents' inboxes match on ("Class 10 parents", "Class 10-A parents", "Route 3 parents"). */
function audienceOf(kind: Kind, value: string, numbers: number) {
  switch (kind) {
    case 'all_parents':
      return 'All parents'
    case 'all_staff':
      return 'All staff'
    case 'class':
      return value ? `Class ${value} parents` : ''
    case 'section':
      return value ? `Class ${sectionLabel(value)} parents` : ''
    case 'route': {
      const r = routes.find((x) => x.id === value)
      return r ? `${r.name} parents` : ''
    }
    case 'custom':
      return numbers ? `Custom list · ${numbers} ${numbers === 1 ? 'number' : 'numbers'}` : ''
  }
}

const fileSize = (b: number) => (b >= 1024 * 1024 ? `${(b / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`)

export interface ComposeSeed {
  templateId: string
  nonce: number
}

/** Compose: form (60%) and a live preview in English, Hindi and Kannada (40%). Send now or schedule. */
export function ComposeTab({ seed, focusTitle, onSent }: { seed?: ComposeSeed; focusTitle?: boolean; onSent: (id: string) => void }) {
  const data = useLiveData()
  const sendCircular = useDataStore((s) => s.sendCircular)
  const scheduleCircular = useDataStore((s) => s.scheduleCircular)
  const templates = getTemplates()
  const [title, setTitle] = useState('')
  const [body, setBody] = useState('')
  const [templateId, setTemplateId] = useState('')
  const [file, setFile] = useState<{ name: string; size: number } | null>(null)
  const [fileError, setFileError] = useState('')
  const [dragging, setDragging] = useState(false)
  const [kind, setKind] = useState<Kind>('all_parents')
  const [value, setValue] = useState('')
  const [numbersText, setNumbersText] = useState('')
  const [whatsapp, setWhatsapp] = useState(true)
  const [sms, setSms] = useState(true)
  const [lang, setLang] = useState<TemplateLang>('en')
  const [scheduling, setScheduling] = useState(false)
  const [schedDate, setSchedDate] = useState(addDaysISO(TODAY_ISO, 1))
  const [schedTime, setSchedTime] = useState('08:00')
  const [confirmOpen, setConfirmOpen] = useState(false)
  const [tried, setTried] = useState(false)
  const titleRef = useRef<HTMLInputElement>(null)
  const bodyRef = useRef<HTMLTextAreaElement>(null)

  useEffect(() => {
    if (focusTitle) titleRef.current?.focus()
  }, [focusTitle])

  // "Use template" on the Templates tab.
  useEffect(() => {
    if (!seed) return
    const t = getTemplates().find((x) => x.id === seed.templateId)
    if (!t) return
    setTemplateId(t.id)
    setTitle(t.title)
    setBody(t.bodies.en)
    setLang('en')
    titleRef.current?.focus()
  }, [seed])

  const lines = numbersText.split(/[\n,;]+/).map((l) => l.trim()).filter(Boolean)
  const numbers = [...new Set(lines.map(phoneOf).filter((x): x is string => Boolean(x)))]
  const badNumbers = lines.filter((l) => !phoneOf(l)).length
  const audience = audienceOf(kind, value, numbers.length)
  const reach = audience ? getAudienceReach(audience) : undefined
  const waCount = whatsapp && reach ? reach.whatsapp : 0
  const smsCount = sms && reach ? reach.sms : 0
  const channels: Channel[] = ['push', ...(whatsapp ? (['whatsapp'] as const) : []), ...(sms ? (['sms'] as const) : [])]
  const costParts = [
    waCount ? `${rupees(waCount * MESSAGE_RATES.whatsapp)} for ${formatNumber(waCount)} WhatsApp ${waCount === 1 ? 'message' : 'messages'}` : '',
    smsCount ? `${rupees(smsCount * MESSAGE_RATES.sms)} for ${formatNumber(smsCount)} SMS` : '',
  ].filter(Boolean)
  const costLine = costParts.length ? `≈ ${costParts.join(' + ')}` : 'Push notifications in the app are free'
  const audienceLabel = audience === 'All parents' ? 'Whole school' : /^Custom list/.test(audience) ? 'Custom list' : audience.replace(/ parents$/, '')
  const reachLine = reach && audience ? `${audienceLabel} · ${formatNumber(reach.recipients)} ${UNIT[reach.unit]}` : ''

  // Preview with a real family from the audience (Rahul when he's in it).
  const candidates = audience && kind !== 'all_staff' && kind !== 'custom' ? data.students.filter((s) => isForStudent({ audience } as Announcement, s)) : []
  const sample = candidates.find((s) => s.id === 'stu-rahul') ?? candidates[0]
  const due = sample ? getFeeAccount(sample.id)?.instalments.find((i) => i.status !== 'paid') : undefined
  const values: Record<string, string> = sample
    ? {
        student_name: fullName(sample),
        class: sectionLabel(sample.sectionId),
        due_amount: formatINR(due ? instalmentRemaining(due) : 0),
        due_date: due ? formatDayMonth(parseISODate(due.dueDate)) : 'no dues',
        date: formatDate(parseISODate(TODAY_ISO)),
        month: LAST_MONTH,
        receipt_no: 'AY26-0306',
      }
    : GENERIC_VALUES
  const template = templates.find((t) => t.id === templateId)
  const fromTemplate = Boolean(template && body === template.bodies.en)
  const previewText = lang === 'en' || !fromTemplate || !template ? body : template.bodies[lang]
  const langName = LANGS.find((l) => l.id === lang)?.name
  const used = [...new Set([...body.matchAll(/\{(\w+)\}/g)].map((m) => m[1]))]

  const errors = {
    title: !title.trim() ? 'Add a title.' : title.trim().length > 120 ? 'Keep the title under 120 characters.' : '',
    body: body.trim() ? '' : 'Write the message.',
    audience: audience ? '' : kind === 'custom' ? 'Add at least one mobile number.' : 'Choose who it goes to.',
    schedule: `${schedDate}T${schedTime}` <= `${TODAY_ISO}T${NOW_TIME}` ? 'Pick a time later than now.' : '',
  }
  const e = (k: keyof typeof errors) => (tried ? errors[k] : '')

  function insertVar(v: string) {
    const el = bodyRef.current
    const token = `{${v}}`
    const start = el?.selectionStart ?? body.length
    const end = el?.selectionEnd ?? body.length
    setBody(body.slice(0, start) + token + body.slice(end))
    requestAnimationFrame(() => {
      el?.focus()
      el?.setSelectionRange(start + token.length, start + token.length)
    })
  }

  function pickFile(f?: File | null) {
    setDragging(false)
    if (!f) return
    if (!FILE_TYPES.test(f.name)) return setFileError(`${f.name} isn't a PDF, JPG or PNG. Attach one of those.`)
    if (f.size > MAX_BYTES) return setFileError(`${f.name} is ${fileSize(f.size)}. Attach a file up to 10 MB.`)
    setFileError('')
    setFile({ name: f.name, size: f.size })
  }

  function applyTemplate(id: string) {
    const t = templates.find((x) => x.id === id)
    if (!t) return
    setTemplateId(id)
    setTitle(t.title)
    setBody(t.bodies.en)
  }

  function reset() {
    setTitle('')
    setBody('')
    setTemplateId('')
    setFile(null)
    setFileError('')
    setNumbersText('')
    setScheduling(false)
    setTried(false)
    setLang('en')
  }

  /** The in-app circular: variables filled with the class where the audience gives one, otherwise "your child". */
  const appBody = () => renderVars(body.trim(), { ...GENERIC_VALUES, ...(kind === 'class' ? { class: value } : kind === 'section' ? { class: sectionLabel(value) } : {}) })

  /** A circular still in its template's words keeps the link, so parents get "Translate" on it (Prompt 33). */
  const templateLink = () =>
    fromTemplate && template
      ? { templateId: template.id, templateVars: Object.fromEntries(used.filter((v) => v in SENT_VARS).map((v) => [v, SENT_VARS[v]])) }
      : {}

  function openSend() {
    setTried(true)
    if (errors.title || errors.body || errors.audience) return
    setConfirmOpen(true)
  }

  function send() {
    if (!reach) return
    const a = sendCircular({ title: title.trim(), body: appBody(), audience, channels, attachmentName: file?.name, sentBy: 'Office', ...templateLink(), reach: { recipients: reach.recipients, whatsapp: reach.whatsapp, sms: reach.sms } })
    toast.success('Circular sent', { description: `${audience} · ${formatNumber(reach.recipients)} ${UNIT[reach.unit]}` })
    reset()
    onSent(a.id)
  }

  function schedule() {
    setTried(true)
    if (errors.title || errors.body || errors.audience || errors.schedule || !reach) return
    const c = scheduleCircular({
      title: title.trim(),
      body: appBody(),
      audience,
      channels,
      attachmentName: file?.name,
      sentBy: 'Office',
      ...templateLink(),
      scheduledFor: `${schedDate}T${schedTime}`,
      reach: { recipients: reach.recipients, whatsapp: reach.whatsapp, sms: reach.sms },
    })
    toast.success('Circular scheduled', { description: `${audience} · ${formatDate(parseISODate(schedDate))}, ${formatTime(schedTime)}` })
    reset()
    onSent(c.id)
  }

  return (
    <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
      <SectionCard
        title="New circular"
        aside="In the app, on WhatsApp and by SMS"
        action={
          <Select value={templateId} onValueChange={applyTemplate}>
            <SelectTrigger aria-label="Start from a template" className="h-9 w-52">
              <SelectValue placeholder="Start from a template" />
            </SelectTrigger>
            <SelectContent>
              {templates.map((t) => (
                <SelectItem key={t.id} value={t.id}>
                  {t.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        }
      >
        <div className="flex flex-col gap-5 p-5">
          <Field label="Title" htmlFor="circ-title" error={e('title')}>
            <Input ref={titleRef} id="circ-title" value={title} onChange={(ev) => setTitle(ev.target.value)} placeholder="e.g. Term 3 fees due on 15 September" aria-invalid={Boolean(e('title')) || undefined} />
          </Field>

          <div className="flex flex-col gap-1.5">
            <label htmlFor="circ-body" className="text-sm font-medium text-ink2">
              Message
            </label>
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-xs text-ink3">Insert:</span>
              {COMPOSE_VARIABLES.map((v) => (
                <button
                  key={v}
                  type="button"
                  onClick={() => insertVar(v)}
                  className="rounded-full bg-com-tint px-2.5 py-0.5 font-mono text-xs font-semibold text-com ring-1 ring-com/20 ring-inset hover:ring-com/50"
                >
                  {`{${v}}`}
                </button>
              ))}
            </div>
            <Textarea
              ref={bodyRef}
              id="circ-body"
              rows={7}
              value={body}
              onChange={(ev) => setBody(ev.target.value)}
              placeholder="Write the circular. Variables are filled in for each family."
              aria-invalid={Boolean(e('body')) || undefined}
            />
            {e('body') ? (
              <p className="text-xs font-medium text-bad">{e('body')}</p>
            ) : (
              <p className="text-xs text-ink3">WhatsApp and SMS carry each family's details. In the app, the circular reads "your child".</p>
            )}
          </div>

          <div className="flex flex-col gap-1.5">
            <span className="text-sm font-medium text-ink2">Attachment</span>
            {file ? (
              <div className="flex items-center gap-3 rounded-card bg-paper2 px-3 py-2.5">
                <Paperclip className="size-4 text-ink3" aria-hidden />
                <span className="min-w-0 flex-1 truncate text-sm font-semibold text-ink">{file.name}</span>
                <span className="text-xs text-ink3">{fileSize(file.size)}</span>
                <Button variant="ghost" size="icon-sm" aria-label={`Remove ${file.name}`} onClick={() => setFile(null)}>
                  <X />
                </Button>
              </div>
            ) : (
              <label
                onDragOver={(ev: DragEvent) => {
                  ev.preventDefault()
                  setDragging(true)
                }}
                onDragLeave={() => setDragging(false)}
                onDrop={(ev: DragEvent) => {
                  ev.preventDefault()
                  pickFile(ev.dataTransfer.files[0])
                }}
                className={cn(
                  'flex cursor-pointer flex-col items-center justify-center gap-1 rounded-card border-2 border-dashed px-4 py-5 text-center transition-colors',
                  dragging ? 'border-role bg-role-tint' : 'border-line hover:bg-paper2',
                )}
              >
                <Upload className="size-5 text-ink3" aria-hidden />
                <span className="text-sm font-semibold text-ink">Drop a file here or choose one</span>
                <span className="text-xs text-ink3">PDF, JPG or PNG · up to 10 MB · one file per circular</span>
                <input
                  type="file"
                  accept=".pdf,.jpg,.jpeg,.png"
                  className="sr-only"
                  aria-invalid={Boolean(fileError) || undefined}
                  aria-describedby={fileError ? 'circ-file-error' : undefined}
                  onChange={(ev) => {
                    pickFile(ev.target.files?.[0])
                    ev.target.value = ''
                  }}
                />
              </label>
            )}
            {!file && fileError && (
              <p id="circ-file-error" className="text-xs font-medium text-bad">
                {fileError}
              </p>
            )}
          </div>

          <fieldset className="flex flex-col gap-3">
            <legend className="mb-2 text-sm font-medium text-ink2">Audience</legend>
            <div role="radiogroup" aria-label="Audience" className="flex flex-wrap gap-2">
              {KINDS.map((k) => (
                <button
                  key={k.id}
                  type="button"
                  role="radio"
                  aria-checked={kind === k.id}
                  onClick={() => {
                    setKind(k.id)
                    setValue('')
                  }}
                  className={cn(
                    'h-8 rounded-full px-3.5 text-sm font-semibold ring-1 transition-colors ring-inset',
                    kind === k.id ? 'bg-role-tint text-role ring-role/40' : 'bg-paper text-ink2 ring-line hover:bg-paper2',
                  )}
                >
                  {k.label}
                </button>
              ))}
            </div>
            {kind === 'class' && (
              <Select value={value} onValueChange={setValue}>
                <SelectTrigger aria-label="Class" className="w-52">
                  <SelectValue placeholder="Choose a class" />
                </SelectTrigger>
                <SelectContent className="max-h-72">
                  {CLASS_NAMES.map((c) => (
                    <SelectItem key={c} value={c}>
                      Class {c}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
            {kind === 'section' && (
              <Select value={value} onValueChange={setValue}>
                <SelectTrigger aria-label="Section" className="w-52">
                  <SelectValue placeholder="Choose a section" />
                </SelectTrigger>
                <SelectContent className="max-h-72">
                  {SECTION_OPTIONS.map((s) => (
                    <SelectItem key={s.id} value={s.id}>
                      {s.className}-{s.sectionName}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
            {kind === 'route' && (
              <Select value={value} onValueChange={setValue}>
                <SelectTrigger aria-label="Route" className="w-72">
                  <SelectValue placeholder="Choose a route" />
                </SelectTrigger>
                <SelectContent>
                  {routes.map((r) => (
                    <SelectItem key={r.id} value={r.id}>
                      {r.name} · {r.area}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
            {kind === 'custom' && (
              <Field label="Mobile numbers, one per line" htmlFor="circ-numbers" hint={badNumbers ? `${badNumbers} ${badNumbers === 1 ? 'line isn’t' : 'lines aren’t'} a 10-digit mobile number and will be skipped` : 'Indian mobile numbers; +91 is optional'}>
                <Textarea id="circ-numbers" rows={4} value={numbersText} onChange={(ev) => setNumbersText(ev.target.value)} placeholder={'98450 12345\n99001 23456'} className="font-mono text-sm" />
              </Field>
            )}
            <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm" aria-live="polite">
              <Users className="size-4 text-ink3" aria-hidden />
              {reach && reachLine ? (
                <>
                  <span className="font-semibold text-ink">{reachLine}</span>
                  {reach.unit !== 'staff' && (
                    <span className="text-ink3">
                      · {formatNumber(reach.whatsapp)} on WhatsApp · {formatNumber(reach.sms)} without WhatsApp
                    </span>
                  )}
                </>
              ) : (
                <span className="text-ink3">Choose who it goes to</span>
              )}
            </p>
            {e('audience') && <p className="text-xs font-medium text-bad">{e('audience')}</p>}
          </fieldset>

          <fieldset className="flex flex-col gap-2">
            <legend className="mb-2 text-sm font-medium text-ink2">Channels</legend>
            <div className="divide-y divide-line rounded-card ring-1 ring-line ring-inset">
              <ChannelRow id="ch-push" label="Push notification" hint="Always on · free" checked disabled />
              <ChannelRow id="ch-whatsapp" label="WhatsApp" hint={`${formatINRPaise(MESSAGE_RATES.whatsapp)} a message`} checked={whatsapp} onChange={setWhatsapp} />
              <ChannelRow
                id="ch-sms"
                label="SMS fallback"
                hint={reach?.unit === 'staff' ? 'Every staff member is on WhatsApp' : `For parents without WhatsApp · ${formatINRPaise(MESSAGE_RATES.sms)} a message`}
                checked={sms}
                onChange={setSms}
              />
            </div>
            <p className="text-sm font-semibold text-ink tabular-nums" aria-live="polite" data-testid="cost-line">
              {costLine}
            </p>
          </fieldset>
        </div>

        <footer className="flex flex-wrap items-center justify-end gap-2 border-t border-line px-5 py-4">
          {scheduling ? (
            <>
              {e('schedule') && <p className="mr-auto text-xs font-medium text-bad">{e('schedule')}</p>}
              <Input type="date" aria-label="Send on" className="w-40" min={TODAY_ISO} value={schedDate} onChange={(ev) => setSchedDate(ev.target.value)} />
              <Input type="time" aria-label="Send at" className="w-32" value={schedTime} onChange={(ev) => setSchedTime(ev.target.value)} />
              <Button variant="outline" onClick={() => setScheduling(false)}>
                Cancel
              </Button>
              <Button onClick={schedule}>
                <CalendarClock />
                Schedule
              </Button>
            </>
          ) : (
            <>
              <Button variant="outline" onClick={() => setScheduling(true)}>
                <CalendarClock />
                Schedule
              </Button>
              <Button onClick={openSend}>
                <Send />
                Send now
              </Button>
            </>
          )}
        </footer>
      </SectionCard>

      <SectionCard title="Preview" aside={sample ? `As ${fullName(sample)}'s parents see it` : undefined}>
        <div className="p-5">
          <div role="tablist" aria-label="Language" className="mb-4 inline-flex rounded-control bg-paper2 p-1">
            {LANGS.map((l) => (
              <button
                key={l.id}
                type="button"
                role="tab"
                aria-selected={lang === l.id}
                aria-label={l.name}
                onClick={() => setLang(l.id)}
                className={cn('h-8 min-w-12 rounded-control px-3 text-sm font-bold transition-colors', lang === l.id ? 'bg-paper text-role shadow-sm' : 'text-ink2 hover:text-ink')}
              >
                {l.label}
              </button>
            ))}
          </div>
          <div className="rounded-card bg-paper2 p-4">
            <article className="rounded-card bg-paper p-4 shadow-sm ring-1 ring-line" lang={lang}>
              <p className="text-xs font-semibold text-com">{school.name}</p>
              <p className="mt-1 text-base font-bold text-ink">{title.trim() || 'Title'}</p>
              <p className="mt-2 text-sm whitespace-pre-line text-ink2">{previewText.trim() ? renderVars(previewText, values) : 'Your message appears here.'}</p>
              {file && (
                <p className="mt-3 inline-flex items-center gap-1.5 rounded-control bg-paper2 px-2.5 py-1.5 text-xs font-semibold text-ink2">
                  <Paperclip className="size-3.5" aria-hidden />
                  {file.name}
                </p>
              )}
            </article>
          </div>
          <p className="mt-3 text-xs text-ink3">
            <span className="font-semibold text-ink2">Translation preview.</span>{' '}
            {lang === 'en'
              ? 'Parents who chose हिन्दी or ಕನ್ನಡ in the app get the message in their language.'
              : fromTemplate
                ? `Parents who chose ${langName} get this version of the template.`
                : `Your own text is translated into ${langName} when it's sent. Start from a template to check the ${langName} text here.`}
          </p>
          {used.length > 0 && (
            <dl className="mt-4 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs">
              {used.map((v) => (
                <div key={v} className="contents">
                  <dt className="font-mono text-com">{`{${v}}`}</dt>
                  <dd className="text-ink2">{values[v] ?? 'not filled in'}</dd>
                </div>
              ))}
            </dl>
          )}
        </div>
      </SectionCard>

      <ConfirmDialog
        open={confirmOpen}
        onOpenChange={setConfirmOpen}
        title={`Send "${title.trim()}" now?`}
        description={
          reach
            ? `${audience} · ${formatNumber(reach.recipients)} ${UNIT[reach.unit]} · ${channels.map((c) => (c === 'push' ? 'app' : c === 'whatsapp' ? 'WhatsApp' : 'SMS fallback')).join(', ')} · ${costLine}`
            : ''
        }
        confirmLabel="Send now"
        onConfirm={send}
      />
    </div>
  )
}

function ChannelRow({ id, label, hint, checked, disabled, onChange }: { id: string; label: string; hint: string; checked: boolean; disabled?: boolean; onChange?: (v: boolean) => void }) {
  return (
    <div className="flex items-center justify-between gap-4 px-4 py-3">
      <label htmlFor={id} className="min-w-0">
        <span className="block text-sm font-semibold text-ink">{label}</span>
        <span className="block text-xs text-ink3">{hint}</span>
      </label>
      <Switch id={id} checked={checked} disabled={disabled} onCheckedChange={onChange} />
    </div>
  )
}
