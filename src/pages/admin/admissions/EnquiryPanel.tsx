import { useState } from 'react'
import { CalendarPlus, MessageCircle, Phone, RotateCcw, UserPlus } from 'lucide-react'
import { cn } from '@/lib/utils'
import { formatDate, formatDateTime, formatTime, parseISODate } from '@/lib/format'
import { enquiryReceivedOn, type Enquiry, type EnquiryStage } from '@/mock'
import { stageMove } from '@/data/admissions/view'
import { SidePanel, StatusPill, toast } from '@/components/app'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Textarea } from '@/components/ui/textarea'
import { BOARD_STAGES, classLabel, SOURCE_META, STAGE_LABEL } from './meta'
import { admissionsErrorText, useAdmissions } from './source'
import { LeadVisits } from './VisitList'
import { useAdmittedConfirm } from './AdmittedConfirm'
import { DemoApplicationBlocks, DemoTemplates, RealAdmittedBlock } from './EnquiryDemoBlocks'
import { Block } from './PanelBlock'

const UNASSIGNED = 'unassigned'
/** The day after `iso` (YYYY-MM-DD). */
const nextDay = (iso: string) => {
  const d = new Date(`${iso}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + 1)
  return d.toISOString().slice(0, 10)
}

interface EnquiryPanelProps {
  enquiryId?: string
  open: boolean
  onOpenChange: (open: boolean) => void
  onAdmit: (id: string) => void
  onLose: (id: string) => void
}

const when = (date: string, time?: string) => (date ? `${formatDate(parseISODate(date))}${time ? `, ${formatTime(time)}` : ''}` : 'Not set')

/**
 * Enquiry detail (wide SidePanel): contact, who it's assigned to, stage, follow-up, WhatsApp templates, documents,
 * application, assessment, notes. A real school's lead (Phase 4) has no documents, assessment or Admit yet, and shows
 * its field visits (photo, time, person, outcome, flags and the place) to those who may see them.
 */
export function EnquiryPanel({ enquiryId, open, onOpenChange, onAdmit, onLose }: EnquiryPanelProps) {
  const { real, getEnquiry } = useAdmissions()
  const e = enquiryId ? getEnquiry(enquiryId) : undefined
  const closed = e?.stage === 'admitted' || e?.stage === 'lost'

  return (
    <SidePanel
      open={open && Boolean(e)}
      onOpenChange={onOpenChange}
      size="wide"
      title={e?.childName ?? 'Enquiry'}
      description={
        e
          ? `${classLabel(e.classApplying)} · ${real ? `for ${e.lead?.admissionYear ?? ''}` : e.id.toUpperCase()} · received ${formatDate(parseISODate(enquiryReceivedOn(e)))}`
          : undefined
      }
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
            {!real && (
              <Button onClick={() => onAdmit(e.id)}>
                <UserPlus />
                Admit
              </Button>
            )}
          </>
        ))
      }
    >
      {e ? <EnquiryDetail key={e.id} e={e} onAdmit={onAdmit} onLose={onLose} /> : null}
    </SidePanel>
  )
}

function EnquiryDetail({ e, onAdmit, onLose }: { e: Enquiry; onAdmit: (id: string) => void; onLose: (id: string) => void }) {
  const admitted = useAdmittedConfirm()
  const { real, today, owners, canAssign, canVisits, isFollowUpOverdue, ownerName, updateEnquiry, addEnquiryNote, assign } = useAdmissions()
  // A write that fails says so and leaves the panel as it was (the mock's never fail).
  const update = (id: string, patch: Parameters<typeof updateEnquiry>[1]) => updateEnquiry(id, patch)
  const addNote = (id: string, text: string) => (real ? Promise.resolve() : addEnquiryNote(id, text))
  const failed = (what: string) => (error: unknown) => toast.error(what, { description: admissionsErrorText(error) })
  const [scheduling, setScheduling] = useState(false)
  const tomorrow = nextDay(today)
  const [date, setDate] = useState(e.nextFollowUp > today ? e.nextFollowUp : tomorrow)
  const [time, setTime] = useState(e.followUpTime ?? '11:00')
  const [followUpError, setFollowUpError] = useState('')
  const [note, setNote] = useState('')

  const stageIndex = BOARD_STAGES.indexOf(e.stage)
  const overdue = isFollowUpOverdue(e)
  const source = SOURCE_META[e.source]

  function goTo(stage: EnquiryStage) {
    switch (stageMove({ real, from: e.stage, to: stage })) {
      case 'none':
      case 'locked':
        return
      case 'admit-form':
        return onAdmit(e.id)
      case 'confirm-admitted':
        return admitted.ask(e)
      case 'lost-reason':
        return onLose(e.id)
      case 'save':
        break
    }
    update(e.id, { stage })
      .then(() => addNote(e.id, `Moved to ${STAGE_LABEL[stage]}.`))
      .then(() =>
        toast.success(`Moved to ${STAGE_LABEL[stage]}`, {
          description: e.stage === 'admitted' ? `${e.childName} · no longer admitted: it can be reassigned` : e.childName,
        }),
      )
      .catch(failed('Stage not changed'))
  }

  function reopen() {
    const stage = e.lostFromStage ?? 'new'
    update(e.id, { stage, lostReason: undefined })
      .then(() => addNote(e.id, `Reopened at ${STAGE_LABEL[stage]}.`))
      .then(() => toast.success('Enquiry reopened', { description: `${e.childName} · ${STAGE_LABEL[stage]}` }))
      .catch(failed('Not reopened'))
  }

  function changeOwner(value: string) {
    const ownerId = value === UNASSIGNED ? null : value
    const name = ownerId ? (owners.find((o) => o.id === ownerId)?.name ?? ownerId) : 'Unassigned'
    assign([e.id], ownerId)
      .then(() => addNote(e.id, `Assigned to ${name}.`))
      .then(() => toast.success(ownerId ? 'Assigned' : 'Unassigned', { description: `${e.childName} · ${name}` }))
      .catch(failed('Not assigned'))
  }

  function saveFollowUp() {
    if (!date || date < today) {
      setFollowUpError(date ? 'Pick today or a later date.' : 'Pick a date.')
      return
    }
    setFollowUpError('')
    update(e.id, { nextFollowUp: date, followUpTime: time || undefined })
      .then(() => addNote(e.id, `Follow-up scheduled for ${when(date, time)}.`))
      .then(() => {
        toast.success('Follow-up saved', { description: when(date, time) })
        setScheduling(false)
      })
      .catch(failed('Follow-up not saved'))
  }

  function addTimelineNote() {
    const text = note.trim()
    if (!text) return
    addEnquiryNote(e.id, text)
      .then(() => {
        setNote('')
        toast.success('Note added')
      })
      .catch(failed('Note not added'))
  }

  return (
    <div className="flex flex-col">
      <Block title="Contact">
        <div className="grid grid-cols-2 gap-4">
          <div>
            <p className="text-sm font-semibold text-ink">{e.guardianName}</p>
            <p className="text-sm text-ink3 tabular-nums">{e.phone}</p>
            {real ? (
              <div className="mt-2 flex gap-2">
                <Button size="sm" variant="outline" asChild>
                  <a href={`tel:${e.phone.replace(/\s/g, '')}`}>
                    <Phone />
                    Call
                  </a>
                </Button>
                <Button size="sm" variant="outline" asChild>
                  <a href={`https://wa.me/${e.phone.replace(/\D/g, '')}`} target="_blank" rel="noreferrer">
                    <MessageCircle />
                    WhatsApp
                  </a>
                </Button>
              </div>
            ) : (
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
            )}
            {e.lead && (e.lead.area || e.lead.address || e.lead.pinCode || e.lead.currentSchool) && (
              <dl className="mt-3 flex flex-col gap-0.5 text-xs">
                {(e.lead.address || e.lead.area || e.lead.pinCode) && (
                  <div>
                    <dt className="sr-only">Address</dt>
                    <dd className="text-ink2">{[e.lead.address, e.lead.area, e.lead.pinCode].filter(Boolean).join(', ')}</dd>
                  </div>
                )}
                {e.lead.currentSchool && (
                  <div>
                    <dt className="sr-only">Current school</dt>
                    <dd className="text-ink3">Now at {e.lead.currentSchool}</dd>
                  </div>
                )}
              </dl>
            )}
          </div>
          <div className="flex flex-col gap-2">
            <p className="flex items-center gap-1.5 text-sm text-ink2">
              <source.icon className="size-4 text-ink3" aria-hidden />
              Came in by {source.label.toLowerCase()}
              {e.lead && <span className="text-ink3"> · added by {e.lead.createdByName}</span>}
            </p>
            {(e.lead?.reopened || e.lead?.visitedByOthers) && (
              <div className="flex flex-wrap gap-1.5">
                {e.lead.reopened && <StatusPill variant="neutral" size="sm">Reopened</StatusPill>}
                {e.lead.visitedByOthers && (
                  <StatusPill variant="warn" size="sm">
                    Visited by another person
                  </StatusPill>
                )}
              </div>
            )}
            <div className="flex flex-col gap-1">
              <Label htmlFor="enq-owner" className="text-xs text-ink3">
                Assigned to
              </Label>
              {canAssign ? (
                <Select value={e.counsellorId || UNASSIGNED} onValueChange={changeOwner} disabled={real && e.stage === 'admitted'}>
                  <SelectTrigger id="enq-owner" size="sm" className="w-full bg-paper">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {real && <SelectItem value={UNASSIGNED}>Unassigned</SelectItem>}
                    {/* An owner the list doesn't have (someone who has since lost the right) still shows by name. */}
                    {e.counsellorId && !owners.some((o) => o.id === e.counsellorId) && <SelectItem value={e.counsellorId}>{ownerName(e) ?? 'Someone else'}</SelectItem>}
                    {owners.map((o) => (
                      <SelectItem key={o.id} value={o.id}>
                        {o.name}
                        {o.detail ? ` · ${o.detail}` : o.field ? ' · field visits' : ''}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              ) : (
                <p id="enq-owner" className="text-sm text-ink">
                  {ownerName(e) ?? 'Unassigned'}
                </p>
              )}
              {real && e.stage === 'admitted' && (
                <p className="text-xs text-ink3">Admitted: the credit stays with this person. Move it back a stage to reassign it.</p>
              )}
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
                    // The demo's admitted enquiry is a student now; a real one may move back (review I1).
                    disabled={current || (!real && e.stage === 'admitted')}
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
                  min={today}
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
          {!real && <DemoTemplates e={e} />}
        </Block>
      )}

      {real && canVisits && (
        <Block title="Visits">
          <LeadVisits leadId={e.id} />
        </Block>
      )}

      {real ? e.stage === 'admitted' && <RealAdmittedBlock /> : <DemoApplicationBlocks e={e} />}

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
              <p className="text-xs text-ink3">
                {formatDateTime(n.at, today)}
                {n.by ? ` · ${n.by}` : ''}
              </p>
            </li>
          ))}
        </ol>
      </Block>
      {admitted.dialog}
    </div>
  )
}
