import { useEffect, useState } from 'react'
import { Plus, Send } from 'lucide-react'
import { cn } from '@/lib/utils'
import { formatDate, formatDateTime, formatNumber, formatTime, parseISODate } from '@/lib/format'
import { getAudienceReach, getHoliday, getPtmGrid, getPtmSetups, getStaff, PTM, sectionLabel, sections, TEACHING, TODAY_ISO } from '@/mock'
import { useDataStore, useLiveData } from '@/store'
import { ConfirmDialog, SidePanel, StatusPill, toast } from '@/components/app'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Field } from '../students/studentsUi'
import { addDaysISO, sectionsText } from '../academics/academicsUi'

const CLASS_TEACHERS = sections.map((s) => s.classTeacherId)
/** Class teachers first, then everyone else who teaches the sample classes. */
const TEACHER_OPTIONS = [...new Set([...CLASS_TEACHERS, ...Object.values(TEACHING).flatMap((m) => Object.values(m))])]
const minutes = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3))

/** PTM: a teachers × slots grid (booked by which family, or free), Create PTM and Send invites. */
export function PtmTab() {
  useLiveData()
  const sendCircular = useDataStore((s) => s.sendCircular)
  const markPtmInvited = useDataStore((s) => s.markPtmInvited)
  const setups = getPtmSetups()
  const [eventId, setEventId] = useState(PTM.eventId)
  const [createOpen, setCreateOpen] = useState(false)
  const [inviteOpen, setInviteOpen] = useState(false)
  const grid = getPtmGrid(eventId) ?? getPtmGrid(PTM.eventId)
  if (!grid) return null
  const { setup } = grid

  const audiences = setup.fixture ? ['All parents'] : setup.sectionIds.map((id) => `Class ${sectionLabel(id)} parents`)
  const inviteTotal = audiences.reduce((n, a) => n + getAudienceReach(a).recipients, 0)
  const when = `${formatDate(parseISODate(setup.date))}, ${formatTime(setup.start)} to ${formatTime(setup.end)}`

  function sendInvites() {
    for (const audience of audiences) {
      const label = audience.match(/^Class (.+) parents$/)?.[1]
      const reach = getAudienceReach(audience)
      sendCircular({
        title: `Parent-teacher meeting: ${formatDate(parseISODate(setup.date))}`,
        body: `Dear parent, the parent-teacher meeting${label ? ` for Class ${label}` : ''} is on ${when}. Book a ${setup.slotMinutes}-minute slot with the class teacher from Inbox → Calendar in the app.`,
        audience,
        channels: ['push', 'whatsapp'],
        sentBy: 'Office',
        reach: { recipients: reach.recipients, whatsapp: reach.whatsapp, sms: reach.sms },
      })
    }
    markPtmInvited(setup.eventId)
    toast.success('Invites sent', { description: `${formatNumber(inviteTotal)} parents · ${audiences.join(', ')}` })
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div role="radiogroup" aria-label="PTM" className="flex flex-wrap gap-2">
          {setups.map((p) => (
            <button
              key={p.eventId}
              type="button"
              role="radio"
              aria-checked={p.eventId === setup.eventId}
              onClick={() => setEventId(p.eventId)}
              className={cn(
                'h-9 rounded-full px-4 text-sm font-semibold ring-1 ring-inset',
                p.eventId === setup.eventId ? 'bg-role-tint text-role ring-role/40' : 'bg-paper text-ink2 ring-line hover:bg-paper2',
              )}
            >
              {formatDate(parseISODate(p.date))} · {formatTime(p.start)}–{formatTime(p.end)}
            </button>
          ))}
        </div>
        <div className="flex gap-2">
          <Button variant="outline" onClick={() => setInviteOpen(true)}>
            <Send />
            {setup.invitedAt ? 'Send invites again' : 'Send invites'}
          </Button>
          <Button onClick={() => setCreateOpen(true)}>
            <Plus />
            Create PTM
          </Button>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-sm">
        <span className="font-semibold text-ink tabular-nums">
          {grid.booked} of {grid.total} slots booked
        </span>
        <span className="text-ink3">
          {grid.inApp} booked in the app · {setup.slotMinutes}-minute slots · {sectionsText(setup.sectionIds)}
        </span>
        {setup.invitedAt ? (
          <StatusPill size="sm" variant="good">
            Invites sent {formatDateTime(setup.invitedAt, TODAY_ISO)}
          </StatusPill>
        ) : (
          <StatusPill size="sm" variant="warn">
            Invites not sent
          </StatusPill>
        )}
      </div>

      <div className="overflow-x-auto rounded-card bg-paper ring-1 ring-line ring-inset">
        <table className="w-full border-separate border-spacing-1 text-sm">
          <caption className="sr-only">
            PTM on {when}: each teacher's slots, booked or free
          </caption>
          <thead>
            <tr>
              <th scope="col" className="sticky left-0 z-10 min-w-48 bg-paper px-3 py-2 text-left text-xs font-bold text-ink2">
                Teacher
              </th>
              {grid.times.map((t) => (
                <th key={t} scope="col" className="min-w-[112px] px-1 py-2 text-left text-xs font-bold whitespace-nowrap text-ink2">
                  {formatTime(t)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {grid.rows.map((r) => (
              <tr key={r.staffId}>
                <th scope="row" className="sticky left-0 z-10 bg-paper px-3 py-1 text-left align-middle">
                  <span className="block font-semibold text-ink">{r.name}</span>
                  <span className="block text-xs font-normal text-ink3">{r.classLabel ? `Class teacher, ${r.classLabel}` : (getStaff(r.staffId)?.designation ?? '')}</span>
                </th>
                {r.slots.map((s) => (
                  <td key={s.time} className="p-0 align-top">
                    <div
                      className={cn('flex h-16 flex-col justify-center rounded-control px-2 text-xs', s.booked ? 'bg-com-tint ring-1 ring-com/25 ring-inset' : 'bg-paper2/70')}
                      title={s.booked ? `${formatTime(s.time)} · ${s.parent} (${s.student})` : `${formatTime(s.time)} · free`}
                    >
                      {s.booked ? (
                        <>
                          <span className="block truncate font-semibold text-ink">{s.parent}</span>
                          <span className="block truncate text-ink3">{s.student}</span>
                          {s.inApp && <span className="block text-[10px] font-bold text-com">Booked in the app</span>}
                        </>
                      ) : (
                        <span className="text-ink3">Free</span>
                      )}
                    </div>
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="text-xs text-ink3">Parents book from Inbox → Calendar in the app. Each family books one slot with the class teacher.</p>

      <CreatePtmPanel open={createOpen} onOpenChange={setCreateOpen} onCreated={setEventId} />
      <ConfirmDialog
        open={inviteOpen}
        onOpenChange={setInviteOpen}
        title="Send PTM invites?"
        description={`A circular to ${audiences.join(', ')} (${formatNumber(inviteTotal)} parents) in the app and on WhatsApp: the meeting on ${when} and how to book a slot.`}
        confirmLabel="Send invites"
        onConfirm={sendInvites}
      />
    </div>
  )
}

function CreatePtmPanel({ open, onOpenChange, onCreated }: { open: boolean; onOpenChange: (open: boolean) => void; onCreated: (eventId: string) => void }) {
  const createPtm = useDataStore((s) => s.createPtm)
  const [date, setDate] = useState(addDaysISO(TODAY_ISO, 16))
  const [start, setStart] = useState('09:00')
  const [end, setEnd] = useState('12:30')
  const [slot, setSlot] = useState('15')
  const [teacherIds, setTeacherIds] = useState<string[]>(CLASS_TEACHERS)
  const [sectionIds, setSectionIds] = useState<string[]>(sections.map((s) => s.id))
  const [tried, setTried] = useState(false)

  useEffect(() => {
    if (!open) return
    setDate(addDaysISO(TODAY_ISO, 16))
    setStart('09:00')
    setEnd('12:30')
    setSlot('15')
    setTeacherIds(CLASS_TEACHERS)
    setSectionIds(sections.map((s) => s.id))
    setTried(false)
  }, [open])

  const slots = start && end ? Math.floor((minutes(end) - minutes(start)) / Number(slot)) : 0
  const closed = date ? (parseISODate(date).getDay() === 0 ? 'Sunday' : getHoliday(date)) : undefined
  const errors = {
    date: !date ? 'Choose the date.' : date <= TODAY_ISO ? 'Pick a date after today.' : closed ? `School is closed that day (${closed}).` : '',
    time: slots < 1 ? 'The end time must leave room for at least one slot.' : '',
    teachers: teacherIds.length ? '' : 'Choose at least one teacher.',
    classes: sectionIds.length ? '' : 'Choose at least one class.',
  }
  const e = (k: keyof typeof errors) => (tried ? errors[k] : '')
  const toggle = (list: string[], id: string, on: boolean) => (on ? [...list, id] : list.filter((x) => x !== id))

  function create() {
    setTried(true)
    if (Object.values(errors).some(Boolean)) return
    const ordered = sections.map((s) => s.id).filter((id) => sectionIds.includes(id))
    const p = createPtm(
      { date, start, end, slotMinutes: Number(slot), teacherIds: TEACHER_OPTIONS.filter((id) => teacherIds.includes(id)), sectionIds: ordered },
      ordered.length === sections.length ? 'All parents' : `Parents of ${sectionsText(ordered)}`,
    )
    onOpenChange(false)
    toast.success('PTM created', { description: `${formatDate(parseISODate(date))} · ${slots} slots per teacher · on parents' calendars` })
    onCreated(p.eventId)
  }

  return (
    <SidePanel
      open={open}
      onOpenChange={onOpenChange}
      size="wide"
      title="Create PTM"
      description="Slots are generated for each teacher. Send invites once it's set up."
      footer={
        <>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button onClick={create}>Create PTM</Button>
        </>
      }
    >
      <div className="flex flex-col gap-5">
        <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
          <Field label="Date" htmlFor="ptm-date" error={e('date')} className="col-span-2">
            <Input id="ptm-date" type="date" min={addDaysISO(TODAY_ISO, 1)} max="2027-03-31" value={date} onChange={(ev) => setDate(ev.target.value)} />
          </Field>
          <Field label="Slot length" htmlFor="ptm-slot" className="col-span-2">
            <Select value={slot} onValueChange={setSlot}>
              <SelectTrigger id="ptm-slot" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {['10', '15', '20'].map((m) => (
                  <SelectItem key={m} value={m}>
                    {m} minutes
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
          <Field label="Starts" htmlFor="ptm-start" error={e('time')} className="col-span-2">
            <Input id="ptm-start" type="time" value={start} onChange={(ev) => setStart(ev.target.value)} />
          </Field>
          <Field label="Ends" htmlFor="ptm-end" className="col-span-2" hint={slots > 0 ? `${slots} slots per teacher` : undefined}>
            <Input id="ptm-end" type="time" value={end} onChange={(ev) => setEnd(ev.target.value)} />
          </Field>
        </div>

        <fieldset>
          <legend className="mb-2 text-sm font-medium text-ink2">Classes</legend>
          <div className="grid grid-cols-4 gap-2">
            {sections.map((s) => (
              <label key={s.id} className="flex cursor-pointer items-center gap-2.5 rounded-control px-3 py-2.5 ring-1 ring-line ring-inset">
                <Checkbox checked={sectionIds.includes(s.id)} onCheckedChange={(v) => setSectionIds((l) => toggle(l, s.id, v === true))} />
                <span className="text-sm font-semibold text-ink">{sectionLabel(s.id)}</span>
              </label>
            ))}
          </div>
          {e('classes') && <p className="mt-1.5 text-xs font-medium text-bad">{e('classes')}</p>}
        </fieldset>

        <fieldset>
          <legend className="mb-2 text-sm font-medium text-ink2">Teachers</legend>
          <div className="grid max-h-72 grid-cols-2 gap-2 overflow-y-auto">
            {TEACHER_OPTIONS.map((id) => {
              const own = sections.find((s) => s.classTeacherId === id)
              return (
                <label key={id} className="flex cursor-pointer items-center gap-2.5 rounded-control px-3 py-2 ring-1 ring-line ring-inset">
                  <Checkbox checked={teacherIds.includes(id)} onCheckedChange={(v) => setTeacherIds((l) => toggle(l, id, v === true))} />
                  <span className="min-w-0 text-sm leading-tight">
                    <span className="block truncate font-semibold text-ink">{getStaff(id)?.name ?? id}</span>
                    <span className="block truncate text-xs text-ink3">{own ? `Class teacher, ${sectionLabel(own.id)}` : getStaff(id)?.designation}</span>
                  </span>
                </label>
              )
            })}
          </div>
          {e('teachers') && <p className="mt-1.5 text-xs font-medium text-bad">{e('teachers')}</p>}
        </fieldset>
      </div>
    </SidePanel>
  )
}
