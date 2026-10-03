import { useEffect, useState } from 'react'
import { CalendarPlus, ChevronLeft, ChevronRight, Download } from 'lucide-react'
import { cn } from '@/lib/utils'
import { EVENT_STYLE, type EventTypeKey } from '@/lib/design'
import { formatDate, formatINRPaise, formatMonthYear, parseISODate } from '@/lib/format'
import { getCalendarEvents, getCircularClasses, getEventAudience, getHolidaysToImport, isConsoleEvent, school, TODAY_ISO } from '@/mock'
import { useDataStore, useLiveData } from '@/store'
import { useCommsActions } from '@/data/comms/actions'
import { useCircularEstimate } from '@/data/comms/audience'
import { eventNoticeAudience } from '@shared/circulars'
import { actionErrorMessage } from '@/data/people/actions'
import { ConfirmDialog, EmptyState, SidePanel, toast } from '@/components/app'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { Field } from '../students/studentsUi'
import { addDaysISO } from '../academics/academicsUi'

const FIRST_MONTH = '2026-06'
const LAST_MONTH = '2027-03'
const WEEK = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']
const TYPES = Object.keys(EVENT_STYLE) as EventTypeKey[]
/** Who an event is for: the whole school, parents, staff, or one class (the school's classes). */
const audiencesOf = (classes: string[]) => ['Whole school', 'All parents', 'All staff', ...classes.map((c) => `Class ${c} parents`)]

const iso = (y: number, m: number, d: number) => `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`
function shiftMonth(month: string, n: number) {
  const [y, m] = month.split('-').map(Number)
  const d = new Date(y, m - 1 + n, 1)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
}
const whenText = (from: string, to?: string) => (to ? `${formatDate(parseISODate(from))} to ${formatDate(parseISODate(to))}` : formatDate(parseISODate(from)))

/** The school calendar (the same events parents see), with Add event and the Karnataka holiday import. */
export function EventsCalendar() {
  useLiveData()
  const addCalendarEvents = useDataStore((s) => s.addCalendarEvents)
  const [month, setMonth] = useState(TODAY_ISO.slice(0, 7))
  const [selected, setSelected] = useState<string | null>(null)
  const [addOpen, setAddOpen] = useState(false)
  const [importOpen, setImportOpen] = useState(false)

  const events = getCalendarEvents()
  const toImport = getHolidaysToImport()
  const eventsOn = (day: string) => events.filter((e) => e.date <= day && day <= (e.endDate ?? e.date))
  const [y, m] = month.split('-').map(Number)
  const daysIn = new Date(y, m, 0).getDate()
  const offset = (new Date(y, m - 1, 1).getDay() + 6) % 7
  const days = Array.from({ length: daysIn }, (_, i) => iso(y, m, i + 1))
  const seen = new Set<string>()
  const agenda = days.flatMap((day) => eventsOn(day).filter((e) => !seen.has(e.id) && seen.add(e.id)))
  const shown = selected ? agenda.filter((e) => e.date <= selected && selected <= (e.endDate ?? e.date)) : agenda

  function importHolidays() {
    const added = addCalendarEvents(
      toImport.map((h) => ({ title: h.name, date: h.date, endDate: h.endDate, type: 'holiday' as const })),
      'Whole school',
    )
    toast.success(`${added.length} holidays imported`, { description: "They're on parents' calendars and Parent Home" })
  }

  return (
    <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_340px]">
      <section aria-label="School calendar" className="overflow-hidden rounded-card border border-line bg-paper">
        <header className="flex flex-wrap items-center justify-between gap-3 border-b border-line px-4 py-2.5">
          <div className="flex items-center gap-1">
            <Button variant="ghost" size="icon-sm" aria-label="Previous month" disabled={month <= FIRST_MONTH} onClick={() => setMonth(shiftMonth(month, -1))}>
              <ChevronLeft />
            </Button>
            <h3 className="min-w-40 text-center text-base font-bold text-ink" aria-live="polite">
              {formatMonthYear(month)}
            </h3>
            <Button variant="ghost" size="icon-sm" aria-label="Next month" disabled={month >= LAST_MONTH} onClick={() => setMonth(shiftMonth(month, 1))}>
              <ChevronRight />
            </Button>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" size="sm" onClick={() => setImportOpen(true)} disabled={!toImport.length}>
              <Download />
              {toImport.length ? `Import Karnataka holidays ${school.academicYear}` : 'Karnataka holidays imported'}
            </Button>
            <Button size="sm" onClick={() => setAddOpen(true)}>
              <CalendarPlus />
              Add event
            </Button>
          </div>
        </header>
        <div className="p-3">
          <div className="grid grid-cols-7 gap-1">
            {WEEK.map((d) => (
              <div key={d} className="pb-1 text-center text-xs font-semibold text-ink3">
                {d}
              </div>
            ))}
            {Array.from({ length: offset }, (_, i) => (
              <div key={`blank-${i}`} aria-hidden />
            ))}
            {days.map((day) => {
              const list = eventsOn(day)
              const d = parseISODate(day)
              const isSelected = day === selected
              return (
                <button
                  key={day}
                  type="button"
                  onClick={() => setSelected(isSelected ? null : day)}
                  aria-pressed={isSelected}
                  aria-label={`${formatDate(d)}${list.length ? `: ${list.map((e) => e.title).join(', ')}` : ''}`}
                  className={cn(
                    'flex min-h-24 cursor-pointer flex-col gap-1 rounded-control p-1.5 text-left hover:bg-paper2',
                    d.getDay() === 0 && 'bg-paper2/60',
                    isSelected && 'bg-role-tint hover:bg-role-tint',
                    day === TODAY_ISO && 'ring-2 ring-role ring-inset',
                  )}
                >
                  <span className={cn('text-xs font-bold tabular-nums', day === TODAY_ISO ? 'text-role' : d.getDay() === 0 ? 'text-ink3' : 'text-ink2')}>{d.getDate()}</span>
                  {list.slice(0, 2).map((e) => (
                    <span key={e.id} className={cn('truncate rounded-sm px-1.5 py-0.5 text-[11px] leading-tight font-semibold', EVENT_STYLE[e.type].chip)}>
                      {e.title}
                    </span>
                  ))}
                  {list.length > 2 && <span className="px-1 text-[11px] text-ink3">+{list.length - 2} more</span>}
                </button>
              )
            })}
          </div>
          <ul className="mt-3 flex flex-wrap gap-x-4 gap-y-1.5 border-t border-line pt-3 text-xs text-ink2" aria-label="Legend">
            {TYPES.map((k) => (
              <li key={k} className="flex items-center gap-1.5">
                <span aria-hidden className={cn('size-2.5 rounded-sm', EVENT_STYLE[k].dot)} />
                {EVENT_STYLE[k].label}
              </li>
            ))}
          </ul>
        </div>
      </section>

      <section aria-labelledby="console-agenda" className="overflow-hidden rounded-card border border-line bg-paper">
        <header className="flex items-baseline justify-between gap-2 border-b border-line px-5 py-3.5">
          <h3 id="console-agenda" className="text-base font-bold text-ink">
            {selected ? formatDate(parseISODate(selected)) : 'Agenda'}
          </h3>
          {selected ? (
            <button type="button" className="text-sm font-semibold text-role" onClick={() => setSelected(null)}>
              Whole month
            </button>
          ) : (
            <span className="text-sm text-ink3">{formatMonthYear(month)}</span>
          )}
        </header>
        {shown.length === 0 ? (
          <EmptyState
            compact
            module="com"
            title={selected ? 'Nothing on this day' : `No events in ${formatMonthYear(month)}`}
            description="Add an event, and parents see it in their calendar."
            action={{ label: 'Add event', onClick: () => setAddOpen(true) }}
          />
        ) : (
          <ul className="divide-y divide-line">
            {shown.map((e) => {
              const d = parseISODate(e.date)
              return (
                <li key={e.id} className="flex gap-3 px-5 py-3.5">
                  <span className="flex w-11 shrink-0 flex-col items-center rounded-control bg-paper2 py-1">
                    <span className="text-[10px] font-bold text-ink3 uppercase">{formatDate(d).slice(0, 3)}</span>
                    <span className="text-lg leading-none font-extrabold text-ink tabular-nums">{d.getDate()}</span>
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className={cn('inline-block rounded-sm px-1.5 py-0.5 text-[11px] font-semibold', EVENT_STYLE[e.type].chip)}>{EVENT_STYLE[e.type].label}</span>
                    <span className="mt-1 block text-sm font-semibold text-ink">{e.title}</span>
                    <span className="block text-xs text-ink3">
                      {whenText(e.date, e.endDate)} · {getEventAudience(e.id)}
                      {isConsoleEvent(e.id) ? ' · added here' : ''}
                    </span>
                  </span>
                </li>
              )
            })}
          </ul>
        )}
      </section>

      <AddEventPanel
        open={addOpen}
        onOpenChange={setAddOpen}
        onAdded={(date) => {
          setMonth(date.slice(0, 7))
          setSelected(date)
        }}
      />
      <ConfirmDialog
        open={importOpen}
        onOpenChange={setImportOpen}
        title={`Import ${toImport.length} Karnataka ${toImport.length === 1 ? 'holiday' : 'holidays'}?`}
        description={`${toImport.map((h) => `${h.name} (${formatDate(parseISODate(h.date))})`).join(', ')}. From the ${school.academicYear} holiday list. Parents see them in their calendar.`}
        confirmLabel="Import holidays"
        onConfirm={importHolidays}
      />
    </div>
  )
}

function AddEventPanel({ open, onOpenChange, onAdded }: { open: boolean; onOpenChange: (open: boolean) => void; onAdded: (date: string) => void }) {
  const { addCalendarEvent } = useCommsActions()
  const audiences = audiencesOf(getCircularClasses())
  const [saving, setSaving] = useState(false)
  const [title, setTitle] = useState('')
  const [type, setType] = useState<EventTypeKey>('event')
  const [from, setFrom] = useState(addDaysISO(TODAY_ISO, 1))
  const [to, setTo] = useState('')
  const [audience, setAudience] = useState('Whole school')
  const [notify, setNotify] = useState(true)
  const [tried, setTried] = useState(false)

  useEffect(() => {
    if (!open) return
    setTitle('')
    setType('event')
    setFrom(addDaysISO(TODAY_ISO, 1))
    setTo('')
    setAudience('Whole school')
    setNotify(true)
    setTried(false)
  }, [open])

  const staffOnly = audience === 'All staff'
  // Prompt 22: the notice's billed estimate (WhatsApp), shown before it goes.
  // The notice's own title, as the server words it (its length sets an SMS's segments).
  const noticeTitle = title.trim() && from ? `${title.trim()}: ${whenText(from, to && to !== from ? to : undefined)}`.slice(0, 120) : ''
  const estimate = useCircularEstimate(open && notify && !staffOnly ? eventNoticeAudience(audience) : null, ['push', 'whatsapp'], noticeTitle)
  const noticeCost = estimate.reach ? (estimate.reach.estimatedPaise > 0 ? ` About ${formatINRPaise(estimate.reach.estimatedPaise / 100)} for WhatsApp.` : ' Free: the app only.') : ''
  const errors = {
    title: title.trim() ? '' : 'Add a title.',
    from: from ? '' : 'Choose the date.',
    to: to && from && to < from ? 'The end date is before the start date.' : '',
  }
  const e = (k: keyof typeof errors) => (tried ? errors[k] : '')

  async function save() {
    setTried(true)
    if (Object.values(errors).some(Boolean)) return
    const endDate = to && to !== from ? to : undefined
    const when = whenText(from, endDate)
    const parents = audience === 'Whole school' ? 'All parents' : audience
    setSaving(true)
    try {
      // One call: the event (a holiday joins the school's holiday list) and, when asked, the circular to its parents.
      const { notified } = await addCalendarEvent({ title: title.trim(), date: from, endDate, type }, audience, notify && !staffOnly)
      onOpenChange(false)
      toast.success('Event added', { description: notified ? `${when} · ${parents} notified` : when })
      onAdded(from)
    } catch (error) {
      toast.error("Couldn't add the event", { description: actionErrorMessage(error) })
    } finally {
      setSaving(false)
    }
  }

  return (
    <SidePanel
      open={open}
      onOpenChange={onOpenChange}
      title="Add event"
      description="It goes on the school calendar parents see in the app."
      footer={
        <>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button onClick={() => void save()} disabled={saving}>
            Add event
          </Button>
        </>
      }
    >
      <div className="grid grid-cols-2 gap-4">
        <Field label="Title" htmlFor="ev-title" error={e('title')} className="col-span-2">
          <Input id="ev-title" value={title} onChange={(ev) => setTitle(ev.target.value)} placeholder="e.g. Annual sports day" />
        </Field>
        <Field label="Type" htmlFor="ev-type" className="col-span-2">
          <Select value={type} onValueChange={(v) => setType(v as EventTypeKey)}>
            <SelectTrigger id="ev-type" className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {TYPES.map((t) => (
                <SelectItem key={t} value={t}>
                  <span className={cn('size-2.5 rounded-sm', EVENT_STYLE[t].dot)} aria-hidden />
                  {EVENT_STYLE[t].label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Field>
        <Field label="From" htmlFor="ev-from" error={e('from')}>
          <Input id="ev-from" type="date" min="2026-06-01" max="2027-03-31" value={from} onChange={(ev) => setFrom(ev.target.value)} />
        </Field>
        <Field label="To (optional)" htmlFor="ev-to" error={e('to')}>
          <Input id="ev-to" type="date" min={from} max="2027-03-31" value={to} onChange={(ev) => setTo(ev.target.value)} />
        </Field>
        <Field label="Audience" htmlFor="ev-audience" className="col-span-2">
          <Select value={audience} onValueChange={setAudience}>
            <SelectTrigger id="ev-audience" className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent className="max-h-72">
              {audiences.map((a) => (
                <SelectItem key={a} value={a}>
                  {a}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Field>
        <div className="col-span-2 flex items-start justify-between gap-4 rounded-card bg-paper2 px-4 py-3.5">
          <label htmlFor="ev-notify">
            <span className="block text-sm font-semibold text-ink">Notify parents</span>
            <span className="block text-sm text-ink3">{staffOnly ? 'Staff events are not sent to parents.' : `Sends a circular in the app and on WhatsApp.${noticeCost}`}</span>
          </label>
          <Switch id="ev-notify" checked={notify && !staffOnly} disabled={staffOnly} onCheckedChange={setNotify} />
        </div>
      </div>
    </SidePanel>
  )
}
