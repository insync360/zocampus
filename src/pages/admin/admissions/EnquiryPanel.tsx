import { useState, type ReactNode } from 'react'
import { useNavigate } from 'react-router-dom'
import { CalendarPlus, MessageCircle, Phone, RotateCcw, UserPlus } from 'lucide-react'
import { cn } from '@/lib/utils'
import type { StatusKey } from '@/lib/design'
import { formatDate, formatDateTime, formatTime, parseISODate } from '@/lib/format'
import {
  COUNSELLOR_IDS,
  enquiryReceivedOn,
  getEnquiry,
  getStaff,
  getStudent,
  isFollowUpOverdue,
  sectionLabel,
  TODAY_ISO,
  TOMORROW_ISO,
  type Enquiry,
  type EnquiryStage,
} from '@/mock'
import { useDataStore } from '@/store'
import { SidePanel, StatusPill, toast } from '@/components/app'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Textarea } from '@/components/ui/textarea'
import { BOARD_STAGES, classLabel, SOURCE_META, STAGE_LABEL } from './meta'

interface EnquiryPanelProps {
  enquiryId?: string
  open: boolean
  onOpenChange: (open: boolean) => void
  onAdmit: (id: string) => void
  onLose: (id: string) => void
}

const when = (date: string, time?: string) => `${formatDate(parseISODate(date))}${time ? `, ${formatTime(time)}` : ''}`

/** Enquiry detail (wide SidePanel): contact, counsellor, stage, follow-up, WhatsApp templates, documents, application, assessment, notes. */
export function EnquiryPanel({ enquiryId, open, onOpenChange, onAdmit, onLose }: EnquiryPanelProps) {
  const e = enquiryId ? getEnquiry(enquiryId) : undefined
  const closed = e?.stage === 'admitted' || e?.stage === 'lost'

  return (
    <SidePanel
      open={open && Boolean(e)}
      onOpenChange={onOpenChange}
      size="wide"
      title={e?.childName ?? 'Enquiry'}
      description={e ? `${classLabel(e.classApplying)} · ${e.id.toUpperCase()} · received ${formatDate(parseISODate(enquiryReceivedOn(e)))}` : undefined}
      footer={
        e &&
        (closed ? (
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Close
          </Button>
        ) : (
          <>
            <Button variant="outline" onClick={() => onLose(e.id)}>
              Mark lost
            </Button>
            <Button onClick={() => onAdmit(e.id)}>
              <UserPlus />
              Admit
            </Button>
          </>
        ))
      }
    >
      {e ? <EnquiryDetail key={e.id} e={e} onAdmit={onAdmit} /> : null}
    </SidePanel>
  )
}

function EnquiryDetail({ e, onAdmit }: { e: Enquiry; onAdmit: (id: string) => void }) {
  const navigate = useNavigate()
  const update = useDataStore((s) => s.updateEnquiry)
  const addNote = useDataStore((s) => s.addEnquiryNote)
  const [scheduling, setScheduling] = useState(false)
  const [date, setDate] = useState(e.nextFollowUp > TODAY_ISO ? e.nextFollowUp : TOMORROW_ISO)
  const [time, setTime] = useState(e.followUpTime ?? '11:00')
  const [followUpError, setFollowUpError] = useState('')
  const [note, setNote] = useState('')
  const [slot, setSlot] = useState(e.testSlot ?? '')
  const [result, setResult] = useState(e.testResult ?? '')

  const stageIndex = BOARD_STAGES.indexOf(e.stage)
  const overdue = isFollowUpOverdue(e)
  const student = e.admittedStudentId ? getStudent(e.admittedStudentId) : undefined
  const received = e.documents.filter((d) => d.received).length
  const source = SOURCE_META[e.source]
  const appNo = `APP-26-${e.id.replace(/\D/g, '').padStart(3, '0')}`
  const reached = (stage: EnquiryStage) => stageIndex >= BOARD_STAGES.indexOf(stage)
  const application: { variant: StatusKey; label: string; detail: string } =
    e.stage === 'admitted'
      ? { variant: 'good', label: 'Admitted', detail: student ? `Admission no. ${student.admissionNo} · ${sectionLabel(student.sectionId)}` : 'Admission confirmed' }
      : e.stage === 'lost'
        ? { variant: 'neutral', label: 'Closed', detail: e.lostReason ?? 'Enquiry closed' }
        : reached('offered')
          ? { variant: 'good', label: 'Offer sent', detail: `${appNo} · waiting for the family to confirm` }
          : reached('test')
            ? { variant: 'warn', label: 'Assessment', detail: `${appNo} · ${e.testSlot ? formatDateTime(e.testSlot, TODAY_ISO) : 'slot not set yet'}` }
            : reached('applied')
              ? { variant: 'neutral', label: 'Submitted', detail: `${appNo} · ${received} of ${e.documents.length} documents in` }
              : { variant: 'neutral', label: 'Not applied yet', detail: 'The form is shared after the campus visit.' }

  function goTo(stage: EnquiryStage) {
    if (stage === 'admitted') return onAdmit(e.id)
    update(e.id, { stage })
    addNote(e.id, `Moved to ${STAGE_LABEL[stage]}.`)
    toast.success(`Moved to ${STAGE_LABEL[stage]}`, { description: e.childName })
  }

  function reopen() {
    const stage = e.lostFromStage ?? 'new'
    update(e.id, { stage, lostReason: undefined })
    addNote(e.id, `Reopened at ${STAGE_LABEL[stage]}.`)
    toast.success('Enquiry reopened', { description: `${e.childName} · ${STAGE_LABEL[stage]}` })
  }

  function saveFollowUp() {
    if (!date || date < TODAY_ISO) {
      setFollowUpError(date ? 'Pick today or a later date.' : 'Pick a date.')
      return
    }
    setFollowUpError('')
    update(e.id, { nextFollowUp: date, followUpTime: time || undefined })
    addNote(e.id, `Follow-up scheduled for ${when(date, time)}.`)
    toast.success('Follow-up saved', { description: when(date, time) })
    setScheduling(false)
  }

  function sendTemplate(label: string) {
    addNote(e.id, `${label} sent on WhatsApp.`)
    toast.success(`${label} sent`, { description: `WhatsApp to ${e.guardianName} · ${e.phone}` })
  }

  function toggleDocument(index: number, isReceived: boolean) {
    update(e.id, { documents: e.documents.map((d, i) => (i === index ? { ...d, received: isReceived } : d)) })
    toast.success(isReceived ? 'Document received' : 'Marked as pending', { description: e.documents[index].name })
  }

  function saveAssessment() {
    update(e.id, { testSlot: slot || undefined, testResult: result.trim() || undefined })
    addNote(e.id, slot ? `Assessment set for ${formatDateTime(slot)}${result.trim() ? ` · result: ${result.trim()}` : ''}.` : 'Assessment details cleared.')
    toast.success('Assessment saved', { description: slot ? formatDateTime(slot) : undefined })
  }

  function addTimelineNote() {
    const text = note.trim()
    if (!text) return
    addNote(e.id, text)
    setNote('')
    toast.success('Note added')
  }

  return (
    <div className="flex flex-col">
      <Block title="Contact">
        <div className="grid grid-cols-2 gap-4">
          <div>
            <p className="text-sm font-semibold text-ink">{e.guardianName}</p>
            <p className="text-sm text-ink3 tabular-nums">{e.phone}</p>
            <div className="mt-2 flex gap-2">
              <Button size="sm" variant="outline" onClick={() => toast.info(`Calling ${e.guardianName}`, { description: e.phone })}>
                <Phone />
                Call
              </Button>
              <Button size="sm" variant="outline" onClick={() => toast.success('WhatsApp chat opened', { description: `${e.guardianName} · ${e.phone}` })}>
                <MessageCircle />
                WhatsApp
              </Button>
            </div>
          </div>
          <div className="flex flex-col gap-2">
            <p className="flex items-center gap-1.5 text-sm text-ink2">
              <source.icon className="size-4 text-ink3" aria-hidden />
              Came in by {source.label.toLowerCase()}
            </p>
            <div className="flex flex-col gap-1">
              <Label htmlFor="enq-counsellor" className="text-xs text-ink3">
                Counsellor
              </Label>
              <Select
                value={e.counsellorId}
                onValueChange={(v) => {
                  const name = getStaff(v)?.name ?? v
                  update(e.id, { counsellorId: v })
                  addNote(e.id, `Counsellor changed to ${name}.`)
                  toast.success('Counsellor changed', { description: `${e.childName} · ${name}` })
                }}
              >
                <SelectTrigger id="enq-counsellor" size="sm" className="w-full bg-paper">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {COUNSELLOR_IDS.map((id) => (
                    <SelectItem key={id} value={id}>
                      {getStaff(id)?.name} · {getStaff(id)?.designation}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>
        </div>
      </Block>

      <Block title="Stage" aside={e.stage === 'lost' ? undefined : `${stageIndex + 1} of ${BOARD_STAGES.length}`}>
        {e.stage === 'lost' ? (
          <div className="flex flex-wrap items-center gap-3">
            <StatusPill variant="neutral">Lost · {e.lostReason ?? 'no reason given'}</StatusPill>
            <Button size="sm" variant="outline" onClick={reopen}>
              <RotateCcw />
              Reopen
            </Button>
          </div>
        ) : (
          <ol className="flex flex-wrap gap-1.5" aria-label="Move to stage">
            {BOARD_STAGES.map((s, i) => {
              const current = s === e.stage
              const done = i < stageIndex
              return (
                <li key={s}>
                  <button
                    type="button"
                    aria-current={current ? 'step' : undefined}
                    disabled={current || e.stage === 'admitted'}
                    onClick={() => goTo(s)}
                    className={cn(
                      'cursor-pointer rounded-full px-3 py-1 text-xs font-semibold ring-1 ring-inset disabled:cursor-default',
                      current ? 'bg-role text-white ring-role' : done ? 'bg-role-tint text-role ring-role/30' : 'bg-paper text-ink2 ring-line hover:bg-paper2',
                    )}
                  >
                    {i + 1}. {STAGE_LABEL[s]}
                  </button>
                </li>
              )
            })}
          </ol>
        )}
      </Block>

      {e.stage !== 'admitted' && e.stage !== 'lost' && (
        <Block title="Follow-up">
          <div className="flex flex-wrap items-center gap-3">
            <p className="text-sm text-ink2">
              Next: <span className="font-semibold text-ink">{when(e.nextFollowUp, e.followUpTime)}</span>
            </p>
            {overdue && <StatusPill variant="bad">Overdue</StatusPill>}
            {!scheduling && (
              <Button size="sm" variant="outline" className="ml-auto" onClick={() => setScheduling(true)}>
                <CalendarPlus />
                Schedule follow-up
              </Button>
            )}
          </div>
          {scheduling && (
            <div className="mt-3 flex flex-wrap items-end gap-2 rounded-control bg-paper2 p-3">
              <div className="flex flex-col gap-1">
                <Label htmlFor="fu-date" className="text-xs text-ink3">
                  Date
                </Label>
                <Input
                  id="fu-date"
                  type="date"
                  min={TODAY_ISO}
                  value={date}
                  onChange={(ev) => setDate(ev.target.value)}
                  aria-invalid={Boolean(followUpError) || undefined}
                  aria-describedby={followUpError ? 'fu-date-error' : undefined}
                  className="w-40 bg-paper"
                />
              </div>
              <div className="flex flex-col gap-1">
                <Label htmlFor="fu-time" className="text-xs text-ink3">
                  Time
                </Label>
                <Input id="fu-time" type="time" value={time} onChange={(ev) => setTime(ev.target.value)} className="w-32 bg-paper" />
              </div>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => {
                  setScheduling(false)
                  setFollowUpError('')
                }}
              >
                Cancel
              </Button>
              <Button size="sm" onClick={saveFollowUp}>
                Save follow-up
              </Button>
              {followUpError && (
                <p id="fu-date-error" className="basis-full text-xs font-medium text-bad">
                  {followUpError}
                </p>
              )}
            </div>
          )}
          <div className="mt-3 flex flex-wrap gap-2">
            <Button size="sm" variant="outline" onClick={() => sendTemplate('Visit reminder')}>
              <MessageCircle />
              Send visit reminder
            </Button>
            <Button size="sm" variant="outline" onClick={() => sendTemplate('Documents pending reminder')}>
              <MessageCircle />
              Documents pending
            </Button>
          </div>
        </Block>
      )}

      <Block title="Documents" aside={`${received} of ${e.documents.length} received`}>
        <ul className="grid grid-cols-2 gap-x-4 gap-y-2">
          {e.documents.map((d, i) => (
            <li key={d.name}>
              <label className="flex cursor-pointer items-center gap-2 text-sm text-ink2">
                <Checkbox checked={d.received} onCheckedChange={(c) => toggleDocument(i, c === true)} />
                <span className={d.received ? 'text-ink' : ''}>{d.name}</span>
              </label>
            </li>
          ))}
        </ul>
      </Block>

      <Block title="Application">
        <div className="flex flex-wrap items-center gap-3">
          <StatusPill variant={application.variant}>{application.label}</StatusPill>
          <span className="text-sm text-ink2">{application.detail}</span>
          {student && (
            <Button size="sm" variant="outline" className="ml-auto" onClick={() => navigate(`/admin/students/${student.id}`)}>
              Open student profile
            </Button>
          )}
        </div>
      </Block>

      <Block title="Test / interaction">
        <div className="flex flex-wrap items-end gap-2">
          <div className="flex flex-col gap-1">
            <Label htmlFor="test-slot" className="text-xs text-ink3">
              Slot
            </Label>
            <Input id="test-slot" type="datetime-local" value={slot} onChange={(ev) => setSlot(ev.target.value)} className="w-56 bg-paper" />
          </div>
          <div className="flex min-w-48 flex-1 flex-col gap-1">
            <Label htmlFor="test-result" className="text-xs text-ink3">
              Result
            </Label>
            <Input id="test-result" placeholder="e.g. Cleared" value={result} onChange={(ev) => setResult(ev.target.value.slice(0, 120))} className="bg-paper" />
          </div>
          <Button size="sm" variant="outline" onClick={saveAssessment}>
            Save assessment
          </Button>
        </div>
      </Block>

      <Block title="Notes" aside={`${e.notes.length}`}>
        <div className="flex gap-2">
          <Textarea
            aria-label="New note"
            rows={2}
            placeholder="Add a note, e.g. what the parent asked on the call"
            value={note}
            onChange={(ev) => setNote(ev.target.value.slice(0, 400))}
          />
          <Button variant="outline" className="self-end" disabled={!note.trim()} onClick={addTimelineNote}>
            Add note
          </Button>
        </div>
        <ol className="mt-4 flex flex-col gap-3 border-l border-line pl-4">
          {[...e.notes].reverse().map((n, i) => (
            <li key={`${n.at}-${i}`} className="relative">
              <span aria-hidden className="absolute top-1.5 -left-[21px] size-2 rounded-full bg-ink3/50 ring-2 ring-paper" />
              <p className="text-sm text-ink">{n.text}</p>
              <p className="text-xs text-ink3">{formatDateTime(n.at, TODAY_ISO)}</p>
            </li>
          ))}
        </ol>
      </Block>
    </div>
  )
}

function Block({ title, aside, children }: { title: string; aside?: ReactNode; children: ReactNode }) {
  return (
    <section className="border-b border-line py-4 first:pt-0 last:border-0">
      <div className="mb-2.5 flex items-baseline justify-between gap-2">
        <h3 className="text-sm font-bold text-ink">{title}</h3>
        {aside && <span className="text-xs text-ink3">{aside}</span>}
      </div>
      {children}
    </section>
  )
}
