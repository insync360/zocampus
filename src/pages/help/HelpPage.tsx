import { useCallback, useEffect, useRef, useState } from 'react'
import { useLocation, useSearchParams } from 'react-router-dom'
import { Activity, AlertTriangle, ExternalLink, LifeBuoy, MessageCircleReply, Plus } from 'lucide-react'
import type { TicketDto, TicketSummaryDto } from '@shared/support'
import { useT } from '@/i18n'
import { ticketsApi } from '@/lib/ticketsApi'
import { useSession } from '@/store'
import { EmptyState, MasterDetail, MasterListItem, PageHeader, Skeleton, StatusPill } from '@/components/app'
import { GrievanceContact } from '@/components/app/GrievanceContact'
import { Button } from '@/components/ui/button'
import { TICKET_STATUS_VARIANT, whenText } from './helpUi'
import { RaiseTicketPanel } from './RaiseTicketPanel'
import { TicketThread } from './TicketThread'

const LIST_POLL_MS = 60_000

/**
 * Help & support (Prompt 33, BILL-6), at /admin/help and /staff/help: staff raise tickets with the School OS team and
 * follow the answers. A person sees the tickets they raised; the admin and the principal see the whole school's.
 * `?ticket=<id>` opens one (the bell's "Support replied" links here).
 */
export default function HelpPage() {
  const t = useT('help')
  const source = useSession((s) => s.source)
  const support = useSession((s) => s.support)
  const serverRole = useSession((s) => s.serverRole)
  const myName = useSession((s) => s.currentUser?.name ?? '')
  const location = useLocation()
  const [params, setParams] = useSearchParams()
  const selected = params.get('ticket')
  // Where the person was before they opened Help (the user menu passes it), kept for the whole visit.
  const from = useRef<string>((location.state as { from?: string } | null)?.from ?? location.pathname)

  const live = source === 'server' && !support
  const [tickets, setTickets] = useState<TicketSummaryDto[] | null>(null)
  const [failed, setFailed] = useState(false)
  const [raising, setRaising] = useState(false)
  const [formKey, setFormKey] = useState(0)

  const load = useCallback(async (quiet: boolean) => {
    try {
      const list = await ticketsApi.list()
      setTickets(list.tickets)
      setFailed(false)
    } catch {
      if (!quiet) setFailed(true)
    }
  }, [])

  useEffect(() => {
    if (!live) return
    void load(false)
    const timer = window.setInterval(() => void load(true), LIST_POLL_MS)
    const onFocus = () => void load(true)
    window.addEventListener('focus', onFocus)
    return () => {
      window.clearInterval(timer)
      window.removeEventListener('focus', onFocus)
    }
  }, [live, load])

  const select = (id: string | null) =>
    setParams(
      (current) => {
        const next = new URLSearchParams(current)
        if (id) next.set('ticket', id)
        else next.delete('ticket')
        return next
      },
      { replace: true },
    )

  /** A ticket changed here (raised, replied, closed): show it in the list without waiting for the next poll. */
  const merge = (ticket: TicketDto) => {
    const { messages: _messages, ...summary } = ticket
    setTickets((current) => [summary, ...(current ?? []).filter((x) => x.id !== ticket.id)])
  }

  const header = (
    <PageHeader
      title={t('title')}
      subtitle={t('subtitle')}
      actions={
        live ? (
          <Button
            onClick={() => {
              setFormKey((k) => k + 1)
              setRaising(true)
            }}
          >
            <Plus />
            {t('raise')}
          </Button>
        ) : undefined
      }
    />
  )

  if (!live) {
    return (
      <>
        {header}
        <EmptyState
          icon={LifeBuoy}
          title={support ? t('supportView.title') : t('demo.title')}
          description={support ? t('supportView.body') : t('demo.body')}
        />
      </>
    )
  }

  const seesAll = serverRole === 'admin' || serverRole === 'principal'

  return (
    <>
      {header}
      <a
        href="/status"
        target="_blank"
        rel="noreferrer"
        className="mb-4 flex items-center gap-3 rounded-card border border-line bg-paper p-4 hover:bg-paper2"
        data-testid="help-status-link"
      >
        <span className="flex size-9 shrink-0 items-center justify-center rounded-control bg-paper2 text-ink2">
          <Activity className="size-4" aria-hidden />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block text-sm font-bold text-ink">{t('status.card')}</span>
          <span className="block text-xs text-ink3">{t('status.cardHint')}</span>
        </span>
        <span className="flex shrink-0 items-center gap-1.5 text-sm font-semibold text-role">
          <span className="hidden sm:inline">{t('status.open')}</span>
          <ExternalLink className="size-4" aria-hidden />
        </span>
      </a>

      {/* Prompt 35: who to reach at the school about personal information. */}
      <GrievanceContact className="mb-4" />

      {failed && !tickets ? (
        <EmptyState icon={AlertTriangle} title={t('loadFailed')} description={t('error.generic')} action={{ label: t('retry'), onClick: () => void load(false) }} />
      ) : !tickets ? (
        <Skeleton className="h-96 w-full" />
      ) : tickets.length === 0 && !selected ? (
        <EmptyState
          icon={LifeBuoy}
          title={t('list.empty.title')}
          description={t('list.empty.body')}
          action={{
            label: t('raise'),
            icon: Plus,
            onClick: () => {
              setFormKey((k) => k + 1)
              setRaising(true)
            },
          }}
        />
      ) : (
        <MasterDetail
          className="h-[min(720px,calc(100dvh-300px))] min-h-[480px]"
          listTitle={seesAll ? t('list.school') : t('list.mine')}
          list={
            <ul aria-label={seesAll ? t('list.school') : t('list.mine')}>
              {tickets.map((ticket) => (
                <li key={ticket.id}>
                  <MasterListItem selected={ticket.id === selected} onClick={() => select(ticket.id)} className="items-start">
                    <span className="min-w-0 flex-1">
                      <span className="flex items-center justify-between gap-2">
                        <span className="text-xs font-semibold text-ink3 tabular-nums">{ticket.number}</span>
                        <StatusPill size="sm" variant={TICKET_STATUS_VARIANT[ticket.status]}>
                          {t(`ticketStatus.${ticket.status}`)}
                        </StatusPill>
                      </span>
                      <span className="mt-0.5 line-clamp-2 block text-sm font-semibold text-ink">{ticket.subject}</span>
                      <span className="mt-0.5 block text-xs text-ink3">
                        {seesAll && <>{t('list.raisedBy', { name: ticket.raisedBy.name })} · </>}
                        {t('list.updated', { when: whenText(ticket.lastMessageAt, t.lang) })}
                      </span>
                      {ticket.awaitingMe && ticket.status !== 'closed' && (
                        <span className="mt-1 inline-flex items-center gap-1 text-xs font-bold text-role">
                          <MessageCircleReply className="size-3.5" aria-hidden />
                          {t('list.waiting')}
                        </span>
                      )}
                    </span>
                  </MasterListItem>
                </li>
              ))}
            </ul>
          }
          detail={
            selected ? (
              <TicketThread key={selected} id={selected} myName={myName} onChanged={merge} />
            ) : (
              <EmptyState compact icon={LifeBuoy} title={t('detail.pick.title')} description={t('detail.pick.body')} className="m-auto" />
            )
          }
        />
      )}

      <RaiseTicketPanel
        key={formKey}
        open={raising}
        onOpenChange={setRaising}
        page={from.current}
        onRaised={(ticket) => {
          merge(ticket)
          select(ticket.id)
        }}
      />
    </>
  )
}
