import { useEffect, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { CalendarClock, Paperclip, RotateCcw, Send } from 'lucide-react'
import { formatDateTime, formatINR, formatINRPaise, formatNumber } from '@/lib/format'
import { cn } from '@/lib/utils'
import {
  getCircularRecipients,
  getCircularStats,
  getScheduledCirculars,
  getSentCirculars,
  TODAY_ISO,
  type Announcement,
  type Channel,
  type CircularRecipient,
  type ScheduledCircular,
} from '@/mock'
import { useLiveData } from '@/store'
import { useCommsActions } from '@/data/comms/actions'
import { useRecipientsLoader } from '@/data/comms/loaders'
import { actionErrorMessage } from '@/data/people/actions'
import { Avatar, DataTable, EmptyState, FilterBar, SidePanel, StatusPill, toast, type Column, type FilterDef, type FilterValues } from '@/components/app'
import { Button } from '@/components/ui/button'
import { ChannelIcons, Figure, isFresh, markFresh, RECIPIENT_STATUS, useCountUp } from './commsUi'

interface Row {
  id: string
  scheduled?: ScheduledCircular
  announcement?: Announcement
  title: string
  sentBy: string
  audience: string
  channels: Channel[]
  at: string
  recipients: number
  delivered: number
  read: number
  failed: number
  stage: 'scheduled' | 'sending' | 'failed' | 'delivered'
}

const unitOf = (audience: string) => (audience === 'All staff' ? 'staff' : /^Custom list/.test(audience) ? 'numbers' : 'parents')

/** Sent: every circular with delivered and read figures, scheduled ones first. ?id= opens one (the dashboard links here). */
export function SentTab() {
  useLiveData()
  const [params, setParams] = useSearchParams()
  const [filters, setFilters] = useState<FilterValues>({})
  const openId = params.get('id')

  const rows: Row[] = [
    ...getScheduledCirculars()
      .slice()
      .sort((a, b) => a.scheduledFor.localeCompare(b.scheduledFor))
      .map((c) => ({ id: c.id, scheduled: c, title: c.title, sentBy: c.sentBy, audience: c.audience, channels: c.channels, at: c.scheduledFor, recipients: c.reach.recipients, delivered: 0, read: 0, failed: 0, stage: 'scheduled' as const })),
    ...getSentCirculars().map((a) => {
      const st = getCircularStats(a.id)
      const failed = st?.failed ?? 0
      return {
        id: a.id,
        announcement: a,
        title: a.title,
        sentBy: a.sentBy,
        audience: a.audience,
        channels: a.channels,
        at: a.sentAt,
        recipients: st?.recipients ?? 0,
        delivered: a.delivered,
        read: a.read,
        failed,
        stage: (a.delivered === 0 && failed === 0) || st?.settling ? ('sending' as const) : failed > 0 ? ('failed' as const) : ('delivered' as const),
      }
    }),
  ]

  const q = typeof filters.q === 'string' ? filters.q.trim().toLowerCase() : ''
  const visible = rows.filter((r) => (!filters.stage || r.stage === filters.stage) && (!q || `${r.title} ${r.audience} ${r.sentBy}`.toLowerCase().includes(q)))
  const open = rows.find((r) => r.id === openId)

  const setOpen = (id: string | null) =>
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev)
        next.set('tab', 'sent')
        if (id) next.set('id', id)
        else next.delete('id')
        return next
      },
      { replace: true },
    )

  const filterDefs: FilterDef[] = [
    { type: 'search', id: 'q', label: 'Search', placeholder: 'Title, audience or sender' },
    {
      type: 'select',
      id: 'stage',
      label: 'Status',
      options: [
        { value: 'delivered', label: 'Delivered' },
        { value: 'failed', label: 'Some failed' },
        { value: 'scheduled', label: 'Scheduled' },
      ],
    },
  ]

  const columns: Column<Row>[] = [
    {
      id: 'title',
      header: 'Title',
      hideable: false,
      sortable: true,
      accessor: (r) => r.title,
      cell: (r) => (
        <span className="block py-1 leading-tight">
          <span className="flex items-center gap-1.5 font-semibold text-ink">
            {r.title}
            {r.announcement?.attachmentName && <Paperclip className="size-3.5 shrink-0 text-ink3" aria-label="Has an attachment" />}
          </span>
          <span className="block text-xs text-ink3">By {r.sentBy}</span>
        </span>
      ),
    },
    { id: 'audience', header: 'Audience', sortable: true, accessor: (r) => r.audience, cell: (r) => <span className="text-ink2">{r.audience}</span> },
    { id: 'channels', header: 'Channels', width: '100px', cell: (r) => <ChannelIcons channels={r.channels} /> },
    {
      id: 'at',
      header: 'Sent at',
      width: '170px',
      sortable: true,
      accessor: (r) => r.at,
      cell: (r) => <span className="whitespace-nowrap text-ink2">{r.stage === 'scheduled' ? `For ${formatDateTime(r.at, TODAY_ISO)}` : formatDateTime(r.at, TODAY_ISO)}</span>,
    },
    { id: 'delivered', header: 'Delivered', align: 'right', width: '120px', sortable: true, accessor: (r) => r.delivered, cell: (r) => (r.stage === 'scheduled' ? <span className="text-ink3">—</span> : <CountCell id={r.id} value={r.delivered} of={r.recipients} />) },
    { id: 'read', header: 'Read', align: 'right', width: '120px', sortable: true, accessor: (r) => r.read, cell: (r) => (r.stage === 'scheduled' ? <span className="text-ink3">—</span> : <CountCell id={r.id} value={r.read} of={r.recipients} />) },
    { id: 'status', header: 'Status', width: '120px', sortable: true, accessor: (r) => r.stage, cell: (r) => <SendStatus row={r} /> },
  ]

  return (
    <>
      <DataTable
        label="Sent circulars"
        data={visible}
        columns={columns}
        getRowId={(r) => r.id}
        onRowClick={(r) => setOpen(r.id)}
        rowClassName={(r) => (isFresh(r.id) ? 'bg-com-tint/60' : undefined)}
        pageSize={25}
        toolbar={<FilterBar filters={filterDefs} values={filters} onChange={setFilters} />}
        emptyState={<EmptyState compact module="com" title={q ? `No circulars match "${String(filters.q).trim()}"` : 'No circulars match these filters'} description="Clear the filters, or send a circular from Compose." action={{ label: 'Clear filters', onClick: () => setFilters({}) }} />}
      />
      {open && <CircularPanel key={open.id} row={open} open onOpenChange={(o) => !o && setOpen(null)} onSentNow={(id) => setOpen(id)} />}
    </>
  )
}

function CountCell({ id, value, of }: { id: string; value: number; of: number }) {
  const n = useCountUp(value, isFresh(id))
  return (
    <span className="whitespace-nowrap tabular-nums">
      <span className="font-semibold text-ink">{formatNumber(n)}</span>
      <span className="text-ink3">/{formatNumber(of)}</span>
    </span>
  )
}

function SendStatus({ row }: { row: Row }) {
  const fresh = isFresh(row.id)
  const [sending, setSending] = useState(fresh)
  useEffect(() => {
    if (!fresh) return
    const t = window.setTimeout(() => setSending(false), 3000)
    return () => window.clearTimeout(t)
  }, [fresh])
  if (row.stage === 'scheduled') return <StatusPill size="sm">Scheduled</StatusPill>
  if (sending || row.stage === 'sending') return <StatusPill size="sm" variant="warn">Sending</StatusPill>
  if (row.stage === 'failed') return <StatusPill size="sm" variant="warn">{`${formatNumber(row.failed)} failed`}</StatusPill>
  return (
    <StatusPill size="sm" variant="good">
      Delivered
    </StatusPill>
  )
}

/** A circular's delivery: figures, the message, per-recipient statuses and "Resend to failed". Scheduled ones can be sent now or cancelled. */
function CircularPanel({ row, open, onOpenChange, onSentNow }: { row: Row; open: boolean; onOpenChange: (open: boolean) => void; onSentNow: (id: string) => void }) {
  const { resendToFailed: resend, sendScheduledNow: sendNow, cancelScheduled: cancel } = useCommsActions()
  const [status, setStatus] = useState<'all' | CircularRecipient['status']>('all')
  const [saving, setSaving] = useState(false)
  const unit = unitOf(row.audience)
  // Prompt 22: who it went to, from the API (the figures show while the list loads).
  useRecipientsLoader(row.announcement?.id)

  /** Runs one of the panel's actions: the button waits, and a failure keeps the panel open with the reason. */
  async function run(action: () => Promise<void>) {
    setSaving(true)
    try {
      await action()
    } catch (error) {
      toast.error("Couldn't do that", { description: actionErrorMessage(error) })
    } finally {
      setSaving(false)
    }
  }

  if (row.scheduled) {
    const c = row.scheduled
    return (
      <SidePanel
        open={open}
        onOpenChange={onOpenChange}
        size="wide"
        title={c.title}
        description={`Scheduled for ${formatDateTime(c.scheduledFor, TODAY_ISO)} · ${c.audience}`}
        footer={
          <>
            <Button
              variant="outline"
              disabled={saving}
              onClick={() =>
                run(async () => {
                  await cancel(c.id)
                  onOpenChange(false)
                  toast.info('Schedule cancelled', { description: c.title })
                })
              }
            >
              Cancel schedule
            </Button>
            <Button
              disabled={saving}
              onClick={() =>
                run(async () => {
                  const a = await sendNow(c.id)
                  if (!a) return
                  markFresh(a.id)
                  toast.success('Circular sent', { description: `${c.audience} · ${formatNumber(getCircularStats(a.id)?.recipients ?? c.reach.recipients)} ${unit}` })
                  onSentNow(a.id)
                })
              }
            >
              <Send />
              Send now
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-4">
          <div className="flex items-start gap-3 rounded-card bg-paper2 px-4 py-3 text-sm text-ink2">
            <CalendarClock className="mt-0.5 size-4 shrink-0 text-ink3" aria-hidden />
            Goes to {formatNumber(c.reach.recipients)} {unit} at {formatDateTime(c.scheduledFor, TODAY_ISO)}. Send it now if it can't wait.
          </div>
          <Message title={c.title} body={c.body} attachment={c.attachmentName} channels={c.channels} />
        </div>
      </SidePanel>
    )
  }

  const a = row.announcement!
  const st = getCircularStats(a.id)
  const people = getCircularRecipients(a.id)
  const counts = { read: 0, delivered: 0, failed: 0, resent: 0, unreachable: 0 }
  for (const p of people) counts[p.status] += 1
  const shown = status === 'all' ? people : people.filter((p) => p.status === status)

  const columns: Column<CircularRecipient>[] = [
    {
      id: 'name',
      header: 'Recipient',
      cell: (p) => (
        <span className="flex items-center gap-2.5 py-1">
          <Avatar name={p.name} size="sm" />
          <span className="leading-tight">
            <span className="block font-semibold text-ink">{p.name}</span>
            <span className="block text-xs text-ink3">{p.detail}</span>
          </span>
        </span>
      ),
    },
    { id: 'channel', header: 'Channel', width: '100px', cell: (p) => <span className="text-ink2">{p.channel}</span> },
    {
      id: 'status',
      header: 'Status',
      width: '150px',
      cell: (p) => (
        <StatusPill size="sm" variant={RECIPIENT_STATUS[p.status].variant}>
          {RECIPIENT_STATUS[p.status].label}
        </StatusPill>
      ),
    },
  ]

  function resendFailed() {
    if (!st?.failed) return
    const stats = { recipients: st.recipients, whatsapp: st.whatsapp, sms: st.sms, failed: st.failed }
    void run(async () => {
      const resent = await resend(a.id, stats)
      toast.success(`Resent to ${formatNumber(resent)} ${unit} by SMS`, { description: a.title })
    })
  }

  return (
    <SidePanel
      open={open}
      onOpenChange={onOpenChange}
      size="wide"
      title={a.title}
      description={`${a.audience} · sent ${formatDateTime(a.sentAt, TODAY_ISO)} by ${a.sentBy}`}
      footer={
        <>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Close
          </Button>
          <Button onClick={resendFailed} disabled={!st?.failed || saving || st?.settling}>
            <RotateCcw />
            Resend to failed{st?.failed ? ` (${formatNumber(st.failed)})` : ''}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-5">
        {st && (
          <dl className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <Figure label="Recipients" value={formatNumber(st.recipients)} />
            <Figure label="Delivered" value={formatNumber(st.delivered)} />
            <Figure label="Read" value={formatNumber(st.read)} />
            <Figure label="Failed" value={formatNumber(st.failed)} tone={st.failed ? 'text-bad' : undefined} />
          </dl>
        )}
        {st && (
          <p className="text-sm text-ink2">
            {st.whatsapp ? `${formatNumber(st.whatsapp)} on WhatsApp` : 'No WhatsApp'} · {st.sms ? `${formatNumber(st.sms)} by SMS` : 'no SMS'} · everyone in the app
            {st.cost != null ? ` · cost ${st.cost < 10 ? formatINRPaise(st.cost) : formatINR(Math.round(st.cost))}` : ''}
            {st.resent ? ' · failed ones resent by SMS' : ''}
            {st.unreachable ? ` · ${formatNumber(st.unreachable)} not reachable (no app; WhatsApp/SMS off)` : ''}
          </p>
        )}
        <Message title={a.title} body={a.body} attachment={a.attachmentName} channels={a.channels} />

        <section aria-label="Recipients" className="flex flex-col gap-3">
          <div className="flex flex-wrap items-center gap-2" role="radiogroup" aria-label="Show recipients">
            {(['all', 'read', 'delivered', 'failed', 'resent', 'unreachable'] as const)
              .filter((s) => s === 'all' || counts[s] > 0 || s === 'failed')
              .map((s) => (
                <button
                  key={s}
                  type="button"
                  role="radio"
                  aria-checked={status === s}
                  onClick={() => setStatus(s)}
                  className={cn('h-8 rounded-full px-3 text-sm font-semibold ring-1 ring-inset', status === s ? 'bg-role-tint text-role ring-role/40' : 'bg-paper text-ink2 ring-line hover:bg-paper2')}
                >
                  {s === 'all' ? 'All' : RECIPIENT_STATUS[s].label} <span className="tabular-nums">{s === 'all' ? people.length : counts[s]}</span>
                </button>
              ))}
          </div>
          {people.length ? (
            <DataTable label={`Recipients of ${a.title}`} data={shown} columns={columns} getRowId={(p) => p.id} pageSize={10} controls={false} defaultDensity="dense" />
          ) : (
            <EmptyState
              compact
              module="com"
              title={/^Custom list/.test(a.audience) ? "Custom lists aren't kept after sending" : 'No recipients to list'}
              description="The figures above count everyone it went to."
            />
          )}
          {st && people.length > 0 && people.length < st.recipients && (
            <p className="text-xs text-ink3">
              Listing the {formatNumber(people.length)} {unit} in the classes on School OS. The figures count all {formatNumber(st.recipients)}.
            </p>
          )}
        </section>
      </div>
    </SidePanel>
  )
}

function Message({ title, body, attachment, channels }: { title: string; body: string; attachment?: string; channels: Channel[] }) {
  return (
    <article className="rounded-card bg-paper2 p-4">
      <div className="flex items-center justify-between gap-3">
        <p className="font-bold text-ink">{title}</p>
        <ChannelIcons channels={channels} />
      </div>
      <p className="mt-1.5 text-sm whitespace-pre-line text-ink2">{body}</p>
      {attachment && (
        <p className="mt-2.5 inline-flex items-center gap-1.5 rounded-control bg-paper px-2.5 py-1.5 text-xs font-semibold text-ink2">
          <Paperclip className="size-3.5" aria-hidden />
          {attachment}
        </p>
      )}
    </article>
  )
}
