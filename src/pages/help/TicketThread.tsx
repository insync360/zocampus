import { useCallback, useEffect, useState } from 'react'
import { AlertTriangle, Download, Send, XCircle } from 'lucide-react'
import { TICKET_BODY_MAX, type TicketDto } from '@shared/support'
import { cn } from '@/lib/utils'
import { useT } from '@/i18n'
import { ApiError, newIdempotencyKey } from '@/lib/api'
import { replyToTicket, ticketsApi } from '@/lib/ticketsApi'
import { openFetchedLink } from '@/data/openLink'
import { ConfirmDialog, EmptyState, Skeleton, StatusPill, toast } from '@/components/app'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { AttachmentPicker, helpErrorText, TICKET_STATUS_VARIANT, whenText } from './helpUi'

const POLL_MS = 20_000

/** One ticket's conversation with the School OS team, the reply box, and "Close ticket". */
export function TicketThread({ id, myName, onChanged }: { id: string; myName: string; onChanged: (ticket: TicketDto) => void }) {
  const t = useT('help')
  const [ticket, setTicket] = useState<TicketDto | null>(null)
  const [failed, setFailed] = useState(false)
  const [text, setText] = useState('')
  const [file, setFile] = useState<File | null>(null)
  const [fileError, setFileError] = useState<string>()
  const [key, setKey] = useState(newIdempotencyKey)
  const [saving, setSaving] = useState(false)
  const [confirmClose, setConfirmClose] = useState(false)

  const load = useCallback(
    async (quiet: boolean) => {
      try {
        const fresh = await ticketsApi.get(id)
        setTicket(fresh)
        setFailed(false)
      } catch (error) {
        // A background refresh that fails keeps what is on screen.
        if (!quiet || (error instanceof ApiError && error.status === 404)) setFailed(true)
      }
    },
    [id],
  )

  useEffect(() => {
    void load(false)
    const timer = window.setInterval(() => void load(true), POLL_MS)
    const onFocus = () => void load(true)
    window.addEventListener('focus', onFocus)
    return () => {
      window.clearInterval(timer)
      window.removeEventListener('focus', onFocus)
    }
  }, [load])

  if (failed && !ticket) {
    return <EmptyState compact icon={AlertTriangle} title={t('detail.loadFailed')} description={t('error.generic')} action={{ label: t('retry'), onClick: () => void load(false) }} />
  }
  if (!ticket) {
    return (
      <div className="flex flex-col gap-3 p-5">
        <Skeleton className="h-6 w-2/3" />
        <Skeleton className="h-24 w-full" />
        <Skeleton className="h-24 w-full" />
      </div>
    )
  }

  const closed = ticket.status === 'closed'

  async function send() {
    if (!ticket || !text.trim() || saving) return
    setSaving(true)
    try {
      const fresh = await replyToTicket(ticket.id, { body: text.trim(), file }, key)
      setTicket(fresh)
      onChanged(fresh)
      setText('')
      setFile(null)
      setKey(newIdempotencyKey())
      toast.success(t('detail.sent'), { description: ticket.number })
    } catch (error) {
      toast.error(t('detail.sendFailed'), { description: helpErrorText(t, error) })
    } finally {
      setSaving(false)
    }
  }

  async function close() {
    if (!ticket || saving) return
    setSaving(true)
    try {
      const fresh = await ticketsApi.close(ticket.id)
      setTicket(fresh)
      onChanged(fresh)
      toast.success(t('detail.closed'), { description: ticket.number })
    } catch (error) {
      toast.error(t('detail.closeFailed'), { description: helpErrorText(t, error) })
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col" data-testid="ticket-thread">
      <header className="flex flex-wrap items-start justify-between gap-3 border-b border-line px-5 py-4">
        <div className="min-w-0">
          <p className="text-xs font-semibold text-ink3 tabular-nums">
            {ticket.number} · {t(`category.${ticket.category}`)}
          </p>
          <h2 className="text-base font-bold text-ink">{ticket.subject}</h2>
          <p className="mt-1 flex flex-wrap items-center gap-2 text-xs text-ink3">
            {t('detail.raised', { when: whenText(ticket.createdAt, t.lang), name: ticket.raisedBy.name })}
            <StatusPill size="sm" variant={TICKET_STATUS_VARIANT[ticket.status]}>
              {t(`ticketStatus.${ticket.status}`)}
            </StatusPill>
            {ticket.priority === 'urgent' && (
              <StatusPill size="sm" variant="bad">
                {t('detail.urgent')}
              </StatusPill>
            )}
          </p>
        </div>
        {!closed && (
          <Button variant="outline" size="sm" disabled={saving} onClick={() => setConfirmClose(true)}>
            <XCircle />
            {t('detail.close')}
          </Button>
        )}
      </header>

      <ol aria-label={t('detail.conversation')} className="flex flex-1 flex-col gap-3 overflow-y-auto bg-paper2/60 p-5">
        {ticket.messages.map((m) => {
          const mine = m.author.type === 'school'
          const who = m.author.type === 'platform' ? t('detail.team') : m.author.name === myName ? t('detail.you') : m.author.name
          return (
            <li key={m.id} className={cn('flex max-w-[85%] flex-col', mine ? 'items-end self-end' : 'items-start')}>
              <span className="mb-0.5 px-1 text-[11px] font-semibold text-ink3">
                {who} · {whenText(m.createdAt, t.lang)}
              </span>
              <span className={cn('rounded-card px-3.5 py-2.5 text-sm break-words whitespace-pre-line text-ink', mine ? 'bg-role-tint' : 'bg-paper ring-1 ring-line ring-inset')}>
                {m.body}
              </span>
              {m.attachment && (
                <Button
                  variant="outline"
                  size="sm"
                  className="mt-1.5 max-w-full"
                  onClick={() =>
                    openFetchedLink(
                      async () => (await ticketsApi.attachmentLink(ticket.id, m.id)).url,
                      () => toast.error(t('detail.downloadFailed')),
                    )
                  }
                >
                  <Download />
                  <span className="truncate">{t('detail.download', { file: m.attachment.fileName })}</span>
                </Button>
              )}
            </li>
          )
        })}
      </ol>

      <footer className="border-t border-line p-4">
        {closed ? (
          <p className="text-sm text-ink2">{t('detail.closedNote')}</p>
        ) : (
          <div className="flex flex-col gap-3">
            <label htmlFor="ticket-reply" className="text-sm font-medium text-ink">
              {t('detail.replyLabel')}
            </label>
            <Textarea
              id="ticket-reply"
              rows={3}
              value={text}
              maxLength={TICKET_BODY_MAX}
              disabled={saving}
              onChange={(e) => setText(e.target.value)}
              placeholder={t('detail.replyPlaceholder')}
            />
            {ticket.status === 'resolved' && <p className="text-xs text-ink3">{t('detail.replyHint.resolved')}</p>}
            <div className="flex flex-wrap items-start justify-between gap-3">
              <AttachmentPicker
                t={t}
                file={file}
                error={fileError}
                disabled={saving}
                onPick={(picked, problem) => {
                  setFile(picked)
                  setFileError(problem === 'type' ? t('attach.err.type') : problem === 'size' ? t('attach.err.size') : undefined)
                }}
              />
              <Button onClick={() => void send()} disabled={!text.trim() || saving}>
                <Send />
                {t('detail.send')}
              </Button>
            </div>
          </div>
        )}
      </footer>

      <ConfirmDialog
        open={confirmClose}
        onOpenChange={setConfirmClose}
        title={t('detail.close.title', { number: ticket.number })}
        description={t('detail.close.body')}
        confirmLabel={t('detail.close')}
        onConfirm={() => {
          setConfirmClose(false)
          void close()
        }}
      />
    </div>
  )
}
