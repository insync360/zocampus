import { useCallback, useEffect, useMemo, useState, Fragment } from 'react'
import { Link, useOutletContext } from 'react-router-dom'
import { AlertTriangle, CheckCircle2, Clock, Download, EyeOff, LifeBuoy, Lock, Minus, Send, StickyNote } from 'lucide-react'
import {
  TICKET_BODY_MAX,
  TICKET_CATEGORY_LABEL,
  TICKET_PRIORITIES,
  TICKET_STATUS_LABEL,
  TICKET_STATUSES,
  ticketStatusAllowed,
  type PlatformTicketDto,
  type PlatformTicketList,
  type PlatformTicketSummaryDto,
  type TicketPriority,
  type TicketStatus,
  type TicketTimer,
} from '@shared/support'
import { cn } from '@/lib/utils'
import type { StatusKey } from '@/lib/design'
import { formatTime } from '@/lib/format'
import { ApiError, newIdempotencyKey } from '@/lib/api'
import { ticketsApi } from '@/lib/ticketsApi'
import { openFetchedLink } from '@/data/openLink'
import { DataTable, EmptyState, FilterBar, SidePanel, Skeleton, StatusPill, toast, type Column, type FilterDef, type FilterValues } from '@/components/app'
import { formatWhen } from '@/components/support/supportUi'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'
import type { PlatformOutletContext } from '../PlatformShell'

const POLL_MS = 30_000
const message = (e: unknown) => (e instanceof ApiError ? e.message : 'Try again.')

const STATUS_VARIANT: Record<TicketStatus, StatusKey> = {
  open: 'bad', // nobody has answered yet
  in_progress: 'warn',
  waiting_school: 'neutral',
  resolved: 'good',
  closed: 'neutral',
}
const ROLE_LABEL: Record<string, string> = {
  admin: 'Admin',
  principal: 'Principal',
  teacher: 'Teacher',
  accountant: 'Accountant',
  staff: 'Staff',
  front_office: 'Front office',
  counsellor: 'Counsellor',
}
const NONE = '__none'
const KEEP = '__keep'

/** "2 h", "35 min", "3 d". */
function span(ms: number): string {
  const minutes = Math.max(1, Math.round(Math.abs(ms) / 60_000))
  if (minutes < 60) return `${minutes} min`
  const hours = Math.round(minutes / 60)
  return hours < 48 ? `${hours} h` : `${Math.round(hours / 24)} d`
}

/** One target as words and an icon (never colour alone): running, overdue, met, or missed. */
function Timer({ label, state, due, done, now }: { label: string; state: TicketTimer; due: string; done: string | null; now: number }) {
  const dueAt = Date.parse(due)
  let Icon = Clock
  let text: string
  let tone = 'text-ink2'
  if (state === 'none') {
    Icon = Minus
    text = 'Closed'
    tone = 'text-ink3'
  } else if (state === 'met') {
    Icon = CheckCircle2
    text = 'Met'
    tone = 'text-good'
  } else if (state === 'overdue') {
    Icon = AlertTriangle
    tone = 'text-bad'
    text = done ? `Missed by ${span(Date.parse(done) - dueAt)}` : `Overdue by ${span(now - dueAt)}`
  } else {
    const sameDay = new Date(dueAt).toDateString() === new Date(now).toDateString()
    text = sameDay ? `By ${formatTime(new Date(dueAt))}` : `In ${span(dueAt - now)}`
  }
  return (
    <span className={cn('flex items-center gap-1.5 text-xs font-semibold whitespace-nowrap', tone)}>
      <Icon className="size-3.5 shrink-0" aria-hidden />
      <span className="font-medium text-ink3">{label}:</span> {text}
    </span>
  )
}

function Timers({ t, now }: { t: PlatformTicketSummaryDto; now: number }) {
  return (
    <span className="flex flex-col gap-0.5 py-1">
      <Timer label="Respond" state={t.timers.firstResponse} due={t.firstResponseDueAt} done={t.firstRespondedAt} now={now} />
      <Timer label="Resolve" state={t.timers.resolve} due={t.resolveDueAt} done={t.resolvedAt} now={now} />
    </span>
  )
}

function PriorityPill({ priority }: { priority: TicketPriority }) {
  return priority === 'urgent' ? (
    <StatusPill size="sm" variant="bad">
      Urgent
    </StatusPill>
  ) : (
    <span className="text-xs text-ink3">Normal</span>
  )
}

/** The ticket queue (Prompt 33, BILL-6): what schools raised from Help, who has each, and how its targets stand. */
export function TicketsTab() {
  const { user } = useOutletContext<PlatformOutletContext>()
  const [data, setData] = useState<PlatformTicketList | null>(null)
  const [error, setError] = useState<string>()
  const [filters, setFilters] = useState<FilterValues>({})
  const [openId, setOpenId] = useState<string | null>(null)

  const load = useCallback(async () => {
    try {
      setData(await ticketsApi.queue())
      setError(undefined)
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not load the tickets.')
    }
  }, [])

  useEffect(() => {
    void load()
    const timer = window.setInterval(() => void load(), POLL_MS)
    const onFocus = () => void load()
    window.addEventListener('focus', onFocus)
    return () => {
      window.clearInterval(timer)
      window.removeEventListener('focus', onFocus)
    }
  }, [load])

  const now = data ? Date.parse(data.now) : Date.now()
  const tickets = useMemo(() => data?.tickets ?? [], [data])
  const schools = useMemo(() => [...new Map(tickets.map((t) => [t.school.id, t.school.name])).entries()].sort((a, b) => a[1].localeCompare(b[1])), [tickets])

  const filterDefs: FilterDef[] = [
    { type: 'search', id: 'q', label: 'Search', placeholder: 'Number, subject or person' },
    { type: 'select', id: 'status', label: 'Status', options: TICKET_STATUSES.map((s) => ({ value: s, label: TICKET_STATUS_LABEL[s] })) },
    { type: 'select', id: 'school', label: 'School', allLabel: 'All schools', options: schools.map(([value, label]) => ({ value, label })) },
    {
      type: 'select',
      id: 'assignee',
      label: 'Assignee',
      options: [{ value: NONE, label: 'Unassigned' }, ...(data?.team ?? []).map((m) => ({ value: m.id, label: m.name }))],
    },
    { type: 'toggle', id: 'mine', label: 'Mine' },
  ]
  const q = typeof filters.q === 'string' ? filters.q.trim().toLowerCase() : ''
  const visible = tickets.filter(
    (t) =>
      (!filters.status || t.status === filters.status) &&
      (!filters.school || t.school.id === filters.school) &&
      (!filters.assignee || (filters.assignee === NONE ? !t.assignee : t.assignee?.id === filters.assignee)) &&
      (!filters.mine || t.assignee?.id === user.id) &&
      (!q || `${t.number} ${t.subject} ${t.raisedBy.name} ${t.school.name}`.toLowerCase().includes(q)),
  )

  const columns: Column<PlatformTicketSummaryDto>[] = [
    { id: 'number', header: 'Ticket', width: '84px', cell: (t) => <span className="font-semibold text-ink tabular-nums">{t.number}</span> },
    {
      id: 'school',
      header: 'School',
      cell: (t) => (
        <span className="block py-1 leading-tight">
          <span className="block font-semibold text-ink">{t.school.name}</span>
          <span className="block text-xs text-ink3">
            {t.raisedBy.name} · {ROLE_LABEL[t.raisedBy.role] ?? t.raisedBy.role}
          </span>
        </span>
      ),
    },
    {
      id: 'subject',
      header: 'Subject',
      cell: (t) => (
        <span className="block py-1 leading-tight">
          <span className="line-clamp-1 block text-ink">{t.subject}</span>
          <span className="block text-xs text-ink3">{TICKET_CATEGORY_LABEL[t.category]}</span>
        </span>
      ),
    },
    {
      id: 'status',
      header: 'Status',
      width: '170px',
      cell: (t) => (
        <span className="flex flex-col items-start gap-1 py-1">
          <StatusPill size="sm" variant={STATUS_VARIANT[t.status]}>
            {TICKET_STATUS_LABEL[t.status]}
          </StatusPill>
          {t.awaitingMe && t.status !== 'closed' && <span className="text-[11px] font-bold text-ink2">The school is waiting</span>}
        </span>
      ),
    },
    { id: 'priority', header: 'Priority', width: '90px', cell: (t) => <PriorityPill priority={t.priority} /> },
    { id: 'assignee', header: 'Assignee', width: '130px', cell: (t) => <span className={t.assignee ? 'text-ink2' : 'text-ink3'}>{t.assignee?.name ?? 'Unassigned'}</span> },
    { id: 'timers', header: 'Targets', width: '210px', cell: (t) => <Timers t={t} now={now} /> },
  ]

  if (!data && !error) return <Skeleton className="h-96 w-full" />

  return (
    <>
      <p className="mb-3 text-sm text-ink3">
        Tickets schools raise from Help. Targets: an urgent ticket is answered within 2 hours and resolved within 8; any other within 8 and 72.
      </p>
      {error && <p className="mb-4 rounded-card bg-paper p-4 text-sm text-bad ring-1 ring-line">{error}</p>}
      <DataTable
        label="Support tickets"
        // Below 768 px the table becomes cards: every column stays, and the card says how to act on the ticket
        // (reply, note, status, assignee and priority are all in the panel it opens).
        mobileCard={(row: PlatformTicketSummaryDto) => (
          <div className="flex flex-col gap-2 text-sm" data-testid="support-card">
            <div className="flex items-baseline gap-2">
              {columns.find((c) => c.id === 'number')?.cell?.(row)}
              <span className="min-w-0 flex-1">{columns.find((c) => c.id === 'subject')?.cell?.(row)}</span>
            </div>
            <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1.5">
              {columns
                .filter((c) => ['school', 'status', 'priority', 'assignee', 'timers'].includes(c.id))
                .map((c) => (
                  <Fragment key={c.id}>
                    <dt className="text-xs font-semibold text-ink3">{c.header}</dt>
                    <dd className="min-w-0 text-ink">{c.cell?.(row)}</dd>
                  </Fragment>
                ))}
            </dl>
            <div>
              <Button
                size="sm"
                onClick={(e) => {
                  e.stopPropagation()
                  setOpenId(row.id)
                }}
              >
                Open ticket
              </Button>
            </div>
          </div>
        )}
        data={visible}
        columns={columns}
        getRowId={(t) => t.id}
        onRowClick={(t) => setOpenId(t.id)}
        pagination={false}
        toolbar={<FilterBar filters={filterDefs} values={filters} onChange={setFilters} />}
        emptyState={
          tickets.length ? (
            <EmptyState compact icon={LifeBuoy} title="No tickets match these filters" description="Clear the filters to see the whole queue." action={{ label: 'Clear filters', onClick: () => setFilters({}) }} />
          ) : (
            <EmptyState compact icon={LifeBuoy} title="No tickets yet" description="When someone at a school raises a ticket from Help, it appears here." action={{ label: 'Refresh', onClick: () => void load() }} />
          )
        }
      />
      {openId && (
        <TicketPanel
          key={openId}
          id={openId}
          team={data?.team ?? []}
          myId={user.id}
          onOpenChange={(open) => !open && setOpenId(null)}
          onChanged={() => void load()}
        />
      )}
    </>
  )
}

function TicketPanel({
  id,
  team,
  myId,
  onOpenChange,
  onChanged,
}: {
  id: string
  team: PlatformTicketList['team']
  myId: string
  onOpenChange: (open: boolean) => void
  onChanged: () => void
}) {
  const [ticket, setTicket] = useState<PlatformTicketDto | null>(null)
  const [error, setError] = useState<string>()
  const [text, setText] = useState('')
  const [internal, setInternal] = useState(false)
  const [andStatus, setAndStatus] = useState<string>(KEEP)
  const [key, setKey] = useState(newIdempotencyKey)
  const [saving, setSaving] = useState(false)

  const load = useCallback(async () => {
    try {
      setTicket(await ticketsApi.platformGet(id))
      setError(undefined)
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not load the ticket.')
    }
  }, [id])

  useEffect(() => {
    void load()
    const timer = window.setInterval(() => void load(), POLL_MS)
    return () => window.clearInterval(timer)
  }, [load])

  async function update(change: { status?: TicketStatus; priority?: TicketPriority; assigneeId?: string | null }, done: string, failed: string) {
    if (saving) return
    setSaving(true)
    try {
      setTicket(await ticketsApi.platformUpdate(id, change))
      toast.success(done, { description: ticket?.number })
      onChanged()
    } catch (e) {
      toast.error(failed, { description: message(e) })
      await load()
    } finally {
      setSaving(false)
    }
  }

  async function send() {
    if (!text.trim() || saving) return
    setSaving(true)
    const status = !internal && andStatus !== KEEP ? (andStatus as TicketStatus) : undefined
    try {
      setTicket(await ticketsApi.platformReply(id, { body: text.trim(), internal, ...(status ? { status } : {}) }, key))
      toast.success(internal ? 'Internal note added' : 'Reply sent', {
        description: internal ? 'Only the platform team can see it.' : 'The school is told in the app and by email.',
      })
      setText('')
      setAndStatus(KEEP)
      setKey(newIdempotencyKey())
      onChanged()
    } catch (e) {
      toast.error(internal ? 'Internal note not added' : 'Reply not sent', { description: message(e) })
    } finally {
      setSaving(false)
    }
  }

  const allowed = ticket ? TICKET_STATUSES.filter((s) => s === ticket.status || ticketStatusAllowed(ticket.status, s, 'platform')) : []
  const context = ticket?.context

  return (
    <SidePanel
      open
      onOpenChange={onOpenChange}
      size="wide"
      title={ticket ? `${ticket.number} · ${ticket.subject}` : 'Ticket'}
      description={
        ticket
          ? `${ticket.school.name} · ${TICKET_CATEGORY_LABEL[ticket.category]} · raised by ${ticket.raisedBy.name} (${ROLE_LABEL[ticket.raisedBy.role] ?? ticket.raisedBy.role}) on ${formatWhen(ticket.createdAt)}`
          : undefined
      }
      footer={
        <>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Close
          </Button>
          <Button onClick={() => void send()} disabled={!ticket || !text.trim() || saving} variant={internal ? 'outline' : 'default'}>
            {internal ? <StickyNote /> : <Send />}
            {internal ? 'Add internal note' : 'Send reply'}
          </Button>
        </>
      }
    >
      {error && <p className="mb-4 rounded-card bg-paper p-4 text-sm text-bad ring-1 ring-line">{error}</p>}
      {!ticket ? (
        !error && <Skeleton className="h-80 w-full" />
      ) : (
        <div className="flex flex-col gap-5">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="t-status" className="text-ink2">
                Status
              </Label>
              <Select
                value={ticket.status}
                disabled={saving}
                onValueChange={(v) => v !== ticket.status && void update({ status: v as TicketStatus }, `Marked ${TICKET_STATUS_LABEL[v as TicketStatus].toLowerCase()}`, 'Status not changed')}
              >
                <SelectTrigger id="t-status" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {allowed.map((s) => (
                    <SelectItem key={s} value={s}>
                      {TICKET_STATUS_LABEL[s]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="t-assignee" className="text-ink2">
                Assigned to
              </Label>
              <Select
                value={ticket.assignee?.id ?? NONE}
                disabled={saving}
                onValueChange={(v) => {
                  const name = team.find((m) => m.id === v)?.name
                  void update({ assigneeId: v === NONE ? null : v }, name ? `Assigned to ${name}` : 'Unassigned', 'Not assigned')
                }}
              >
                <SelectTrigger id="t-assignee" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={NONE}>Unassigned</SelectItem>
                  {team.map((m) => (
                    <SelectItem key={m.id} value={m.id}>
                      {m.name}
                      {m.id === myId ? ' (me)' : ''}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="t-priority" className="text-ink2">
                Priority
              </Label>
              <Select
                value={ticket.priority}
                disabled={saving}
                onValueChange={(v) => v !== ticket.priority && void update({ priority: v as TicketPriority }, v === 'urgent' ? 'Marked urgent' : 'Marked normal', 'Priority not changed')}
              >
                <SelectTrigger id="t-priority" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {TICKET_PRIORITIES.map((p) => (
                    <SelectItem key={p} value={p}>
                      {p === 'urgent' ? 'Urgent' : 'Normal'}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3">
            <Timers t={ticket} now={Date.now()} />
            <Link to={`/platform/support?tab=access&school=${ticket.school.id}`} className="text-sm font-semibold text-role underline-offset-2 hover:underline">
              Request access to this school
            </Link>
          </div>

          <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1 rounded-card bg-paper2 p-3 text-xs">
            <dt className="font-semibold text-ink3">Page</dt>
            <dd className="break-all text-ink2">{context?.page ?? 'Not recorded'}</dd>
            <dt className="font-semibold text-ink3">Browser</dt>
            <dd className="break-words text-ink2">{context?.userAgent ?? 'Not recorded'}</dd>
            <dt className="font-semibold text-ink3">Window</dt>
            <dd className="text-ink2">{[context?.viewport, context?.language, context?.release].filter(Boolean).join(' · ') || 'Not recorded'}</dd>
          </dl>

          <ol aria-label="Conversation" className="flex flex-col gap-3 rounded-card bg-paper2/60 p-4">
            {ticket.messages.map((m) => {
              const ours = m.author.type === 'platform'
              const attachment = m.attachment && (
                <Button
                  variant="outline"
                  size="sm"
                  className="mt-1.5 max-w-full"
                  onClick={() =>
                    openFetchedLink(
                      async () => (await ticketsApi.platformAttachmentLink(ticket.id, m.id)).url,
                      (e) => toast.error('File not opened', { description: message(e) }),
                    )
                  }
                >
                  <Download />
                  <span className="truncate">Download {m.attachment.fileName}</span>
                </Button>
              )
              if (m.internal) {
                return (
                  <li key={m.id} className="rounded-card border-2 border-dashed border-warn bg-paper p-3" data-internal="true">
                    <p className="mb-1 flex items-center gap-1.5 text-[11px] font-bold tracking-wide text-ink uppercase">
                      <EyeOff className="size-3.5 text-warn" aria-hidden />
                      Internal note: the school never sees this
                    </p>
                    <p className="text-[11px] font-semibold text-ink3">
                      {m.author.name} · {formatWhen(m.createdAt)}
                    </p>
                    <p className="mt-1 text-sm break-words whitespace-pre-line text-ink">{m.body}</p>
                    {attachment}
                  </li>
                )
              }
              return (
                <li key={m.id} className={cn('flex max-w-[85%] flex-col', ours ? 'items-end self-end' : 'items-start')}>
                  <span className="mb-0.5 px-1 text-[11px] font-semibold text-ink3">
                    {m.author.name} · {ours ? 'Platform team' : 'School'} · {formatWhen(m.createdAt)}
                  </span>
                  <span className={cn('rounded-card px-3.5 py-2.5 text-sm break-words whitespace-pre-line text-ink', ours ? 'bg-role-tint' : 'bg-paper ring-1 ring-line ring-inset')}>{m.body}</span>
                  {attachment}
                </li>
              )
            })}
          </ol>

          <div className={cn('flex flex-col gap-3 rounded-card border p-4', internal ? 'border-2 border-dashed border-warn bg-paper' : 'border-line bg-paper')} data-composer={internal ? 'internal' : 'reply'}>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <Label htmlFor="t-reply" className="flex items-center gap-1.5 text-sm font-bold text-ink">
                {internal ? (
                  <>
                    <Lock className="size-4 text-warn" aria-hidden />
                    Internal note: the school never sees this
                  </>
                ) : (
                  <>Reply to the school</>
                )}
              </Label>
              <label className="flex cursor-pointer items-center gap-2 text-sm font-medium text-ink2">
                <Switch checked={internal} onCheckedChange={setInternal} disabled={saving} />
                Internal note
              </label>
            </div>
            <Textarea
              id="t-reply"
              rows={4}
              value={text}
              maxLength={TICKET_BODY_MAX}
              disabled={saving}
              onChange={(e) => setText(e.target.value)}
              placeholder={internal ? 'A note for the platform team only' : `Write to ${ticket.raisedBy.name}`}
            />
            {internal ? (
              <p className="text-xs text-ink3">A note changes nothing the school can see: no notification, no email, no status change.</p>
            ) : (
              <div className="flex flex-wrap items-center gap-3">
                <Label htmlFor="t-and-status" className="text-xs text-ink2">
                  and set status
                </Label>
                <Select value={andStatus} onValueChange={setAndStatus} disabled={saving}>
                  <SelectTrigger id="t-and-status" className="w-56">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={KEEP}>{ticket.status === 'open' ? 'In progress (default)' : 'Leave as it is'}</SelectItem>
                    {TICKET_STATUSES.filter((s) => ticketStatusAllowed(ticket.status, s, 'platform')).map((s) => (
                      <SelectItem key={s} value={s}>
                        {TICKET_STATUS_LABEL[s]}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <span className="text-xs text-ink3">The school is told in the app and by email.</span>
              </div>
            )}
          </div>
        </div>
      )}
    </SidePanel>
  )
}
