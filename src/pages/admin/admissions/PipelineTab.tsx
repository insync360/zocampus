import { useEffect, useRef, useState, type DragEvent, type ReactNode } from 'react'
import { useSearchParams } from 'react-router-dom'
import { CalendarClock, ChevronLeft, ChevronRight, FileCheck } from 'lucide-react'
import { cn } from '@/lib/utils'
import { formatDayMonth, formatRelativeDay, formatTime, parseISODate } from '@/lib/format'
import { getSeasonTotals, getStudent, type Enquiry, type EnquiryStage } from '@/mock'
import { Avatar, StatusPill, toast } from '@/components/app'
import { BOARD_STAGES, classLabel, SOURCE_META, STAGE_LABEL } from './meta'
import { admissionsErrorText, useAdmissions } from './source'
import { stageMove } from '@/data/admissions/view'
import { useAdmittedConfirm } from './AdmittedConfirm'

interface PipelineTabProps {
  onOpen: (id: string) => void
  onAdmit: (id: string) => void
  onLose: (id: string) => void
}

const followUpKey = (e: Enquiry) => `${e.nextFollowUp}T${e.followUpTime ?? '23:59'}`
const capitalise = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)

/**
 * Kanban board: New → … → Admitted, then a collapsed Lost column. Drag a card to change its stage; dropping on Lost asks
 * for a reason. On Admitted, the demo opens the Admit dialog and a real school asks first, naming who gets the credit.
 * ?stage= highlights a column.
 */
export function PipelineTab({ onOpen, onAdmit, onLose }: PipelineTabProps) {
  const [params] = useSearchParams()
  const focus = params.get('stage') as EnquiryStage | null
  const [lostOpen, setLostOpen] = useState(focus === 'lost')
  const [over, setOver] = useState<EnquiryStage | null>(null)
  const [dragging, setDragging] = useState<string | null>(null)
  const columns = useRef<Partial<Record<EnquiryStage, HTMLElement | null>>>({})
  const view = useAdmissions()
  const { real, updateEnquiry, addEnquiryNote: addNote, isFollowUpOverdue } = view
  const admitted = useAdmittedConfirm()

  const all = view.getEnquiries()
  // A real school's season is its leads on the board; the demo's adds the closed enquiries from earlier in the season.
  const season = real
    ? { total: all.length, admitted: all.filter((e) => e.stage === 'admitted').length, lost: all.filter((e) => e.stage === 'lost').length }
    : getSeasonTotals()
  const open = all.filter((e) => e.stage !== 'admitted' && e.stage !== 'lost').length
  // Overdue follow-ups first, then the soonest follow-up.
  const cardsIn = (stage: EnquiryStage) =>
    all
      .filter((e) => e.stage === stage)
      .sort((a, b) => Number(isFollowUpOverdue(b)) - Number(isFollowUpOverdue(a)) || followUpKey(a).localeCompare(followUpKey(b)))

  useEffect(() => {
    if (focus) columns.current[focus]?.scrollIntoView({ block: 'nearest', inline: 'center' })
  }, [focus])

  async function move(id: string, stage: EnquiryStage) {
    const e = all.find((x) => x.id === id)
    if (!e) return
    // A real lead asks before it becomes Admitted and may leave it again; the demo's admitted enquiries stay put.
    switch (stageMove({ real, from: e.stage, to: stage })) {
      case 'none':
        return
      case 'locked':
        toast.info('Already admitted', { description: `${e.childName} stays in Admitted.` })
        return
      case 'admit-form':
        return onAdmit(id)
      case 'confirm-admitted':
        return admitted.ask(e)
      case 'lost-reason':
        return onLose(id)
      case 'save':
        break
    }
    try {
      await updateEnquiry(id, e.stage === 'lost' ? { stage, lostReason: undefined } : { stage })
      // The API audits stage changes itself; only the mock keeps a note of them.
      if (!real) await addNote(id, `Moved to ${STAGE_LABEL[stage]}.`)
      toast.success(`Moved to ${STAGE_LABEL[stage]}`, { description: e.stage === 'admitted' ? `${e.childName} · no longer admitted: it can be reassigned` : e.childName })
    } catch (error) {
      toast.error('Stage not changed', { description: admissionsErrorText(error) })
    }
  }

  const dropTarget = (stage: EnquiryStage) => ({
    onDragOver: (ev: DragEvent<HTMLElement>) => {
      ev.preventDefault()
      ev.dataTransfer.dropEffect = 'move'
      if (over !== stage) setOver(stage)
    },
    onDragLeave: (ev: DragEvent<HTMLElement>) => {
      if (!ev.currentTarget.contains(ev.relatedTarget as Node | null)) setOver(null)
    },
    onDrop: (ev: DragEvent<HTMLElement>) => {
      ev.preventDefault()
      setOver(null)
      setDragging(null)
      const id = ev.dataTransfer.getData('text/plain')
      if (id) void move(id, stage)
    },
  })

  function column(stage: EnquiryStage, headerAction?: ReactNode) {
    const cards = cardsIn(stage)
    return (
      <section
        key={stage}
        ref={(el) => {
          columns.current[stage] = el
        }}
        aria-labelledby={`col-${stage}`}
        data-stage={stage}
        {...dropTarget(stage)}
        className={cn(
          'flex w-72 shrink-0 snap-start flex-col rounded-card bg-paper2 ring-1 ring-line ring-inset transition-shadow',
          over === stage && 'bg-role-tint ring-2 ring-role',
          focus === stage && over !== stage && 'ring-2 ring-adm',
        )}
      >
        <header className="flex items-center gap-2 px-3 pt-3 pb-2">
          <h3 id={`col-${stage}`} className="flex-1 text-sm font-bold text-ink">
            {STAGE_LABEL[stage]}
          </h3>
          {/* Counts the cards open in this column. The dashboard's funnel counts enquiries received this week instead. */}
          <span
            data-count={cards.length}
            title={`${cards.length} ${stage === 'admitted' || stage === 'lost' ? 'in' : 'open in'} ${STAGE_LABEL[stage]}`}
            aria-label={`${cards.length} ${stage === 'admitted' || stage === 'lost' ? 'in' : 'open in'} ${STAGE_LABEL[stage]}`}
            className="rounded-full bg-paper px-2 py-0.5 text-xs font-bold text-ink2 tabular-nums ring-1 ring-line ring-inset"
          >
            {cards.length}
          </span>
          {headerAction}
        </header>
        <div className="flex max-h-[calc(100vh-340px)] min-h-28 flex-1 flex-col gap-2 overflow-y-auto px-2 pb-2">
          {cards.length === 0 ? (
            <p className="rounded-control border border-dashed border-line px-3 py-6 text-center text-xs text-ink3">Drop an enquiry here</p>
          ) : (
            cards.map((e) => (
              <EnquiryCard
                key={e.id}
                e={e}
                dragging={dragging === e.id}
                onOpen={onOpen}
                onDragStart={setDragging}
                onDragEnd={() => {
                  setDragging(null)
                  setOver(null)
                }}
              />
            ))
          )}
        </div>
      </section>
    )
  }

  const lost = cardsIn('lost')

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-baseline justify-between gap-3">
        <p className="text-sm text-ink2">
          <span className="font-bold text-ink">Season total: {season.total} enquiries</span> · {season.admitted} admitted · {season.lost} lost ·{' '}
          {open} open on the board
        </p>
        <p className="text-xs text-ink3">
          {real ? 'Drag a card to change its stage. Admitted cards: add the student in Students.' : 'Drag a card to change its stage. Dropping on Admitted opens the admit form.'}
        </p>
      </div>
      {/* Snap points so a tablet or phone lands on a whole column when swiping (Prompt 35). */}
      <div className="flex snap-x snap-proximity items-start gap-3 overflow-x-auto pb-3" aria-label="Admissions pipeline">
        {BOARD_STAGES.map((s) => column(s))}
        {lostOpen ? (
          column(
            'lost',
            <button type="button" aria-label="Collapse the Lost column" onClick={() => setLostOpen(false)} className="cursor-pointer rounded-sm p-0.5 text-ink3 hover:text-ink">
              <ChevronRight className="size-4" aria-hidden />
            </button>,
          )
        ) : (
          <button
            type="button"
            data-stage="lost"
            onClick={() => setLostOpen(true)}
            {...dropTarget('lost')}
            aria-label={`Lost, ${lost.length} enquiries. Show the column`}
            className={cn(
              'flex w-12 shrink-0 snap-start cursor-pointer flex-col items-center gap-2 self-stretch rounded-card bg-paper2 py-3 ring-1 ring-line ring-inset hover:bg-line/40',
              over === 'lost' && 'bg-role-tint ring-2 ring-role',
            )}
          >
            <ChevronLeft className="size-4 text-ink3" aria-hidden />
            <span data-count={lost.length} className="rounded-full bg-paper px-1.5 py-0.5 text-xs font-bold text-ink2 tabular-nums ring-1 ring-line ring-inset">
              {lost.length}
            </span>
            <span className="text-sm font-bold text-ink2 [writing-mode:vertical-rl]">Lost</span>
          </button>
        )}
      </div>
      {admitted.dialog}
    </div>
  )
}

interface EnquiryCardProps {
  e: Enquiry
  dragging: boolean
  onOpen: (id: string) => void
  onDragStart: (id: string) => void
  onDragEnd: () => void
}

function EnquiryCard({ e, dragging, onOpen, onDragStart, onDragEnd }: EnquiryCardProps) {
  const { real, today, isFollowUpOverdue, ownerName } = useAdmissions()
  const overdue = isFollowUpOverdue(e)
  const source = SOURCE_META[e.source]
  const docs = e.documents.filter((d) => d.received).length
  const counsellor = ownerName(e) ?? 'Unassigned'
  // The demo's admitted enquiry is a mock student; a real lead's student isn't read here (review M4).
  const student = !real && e.admittedStudentId ? getStudent(e.admittedStudentId) : undefined

  return (
    <div
      role="button"
      tabIndex={0}
      draggable
      data-enquiry={e.id}
      onDragStart={(ev) => {
        ev.dataTransfer.setData('text/plain', e.id)
        ev.dataTransfer.effectAllowed = 'move'
        onDragStart(e.id)
      }}
      onDragEnd={onDragEnd}
      onClick={() => onOpen(e.id)}
      onKeyDown={(ev) => {
        if (ev.key === 'Enter' || ev.key === ' ') {
          ev.preventDefault()
          onOpen(e.id)
        }
      }}
      aria-label={`${e.childName}, ${classLabel(e.classApplying)}${overdue ? ', follow-up overdue' : ''}. Open details`}
      className={cn(
        'cursor-grab rounded-control border border-line bg-paper p-3 text-left transition-colors hover:border-ink3/40 active:cursor-grabbing',
        dragging && 'opacity-40',
      )}
    >
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-bold text-ink">{e.childName}</p>
          <p className="truncate text-xs text-ink3">
            {classLabel(e.classApplying)} · {e.guardianName}
          </p>
        </div>
        <span title={`Assigned to: ${counsellor}`}>
          <Avatar name={counsellor} size="sm" />
        </span>
      </div>
      <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
        <Chip title={`Source: ${source.label}`}>
          <source.icon className="size-3.5" aria-hidden />
          {source.label}
        </Chip>
        {!real && (
          <Chip title="Documents received">
            <FileCheck className="size-3.5" aria-hidden />
            {docs}/{e.documents.length}
          </Chip>
        )}
        {e.lead?.area && <Chip title="Area">{e.lead.area}</Chip>}
        {e.lead?.reopened && <StatusPill variant="neutral" size="sm">Reopened</StatusPill>}
        {e.lead?.visitedByOthers && <StatusPill variant="warn" size="sm">Visited by another person</StatusPill>}
      </div>
      <div className="mt-2 text-xs">
        {e.stage === 'admitted' ? (
          <span className="text-ink2">{student ? `Admitted · ${student.admissionNo}` : real ? 'Admitted · add the student in Students' : 'Admission confirmed'}</span>
        ) : e.stage === 'lost' ? (
          <span className="text-ink3">{e.lostReason ?? 'Closed'}</span>
        ) : overdue ? (
          <StatusPill variant="bad" size="sm">
            Follow-up overdue · {formatDayMonth(parseISODate(e.nextFollowUp))}
          </StatusPill>
        ) : !e.nextFollowUp ? (
          <span className="text-ink3">No follow-up set</span>
        ) : (
          <span className="inline-flex items-center gap-1 text-ink2">
            <CalendarClock className="size-3.5 text-ink3" aria-hidden />
            {capitalise(formatRelativeDay(e.nextFollowUp, today))}
            {e.followUpTime ? `, ${formatTime(e.followUpTime)}` : ''}
          </span>
        )}
      </div>
    </div>
  )
}

function Chip({ children, title }: { children: ReactNode; title?: string }) {
  return (
    <span title={title} className="inline-flex items-center gap-1 rounded-full bg-paper2 px-2 py-0.5 text-[11px] font-semibold text-ink2 tabular-nums">
      {children}
    </span>
  )
}
