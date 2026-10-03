import { useEffect, useRef, useState, type KeyboardEvent } from 'react'
import { Send } from 'lucide-react'
import { useT } from '@/i18n'
import { cn } from '@/lib/utils'
import { formatDate, formatTime, parseISODate, relativeDay } from '@/lib/format'
import { TODAY_ISO } from '@/mock'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'

export interface ChatItem {
  id: string
  /** Sent by the signed-in parent (right-aligned). */
  mine: boolean
  author: string
  text: string
  /** ISO date-time */
  at: string
}

/** Chat bubbles with a date separator for each day. Scrolls to the newest message. */
export function ChatThread({ items }: { items: ChatItem[] }) {
  const t = useT('parentInbox')
  const c = useT('common')
  const endRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    endRef.current?.scrollIntoView({ block: 'end' })
  }, [items.length])

  // relativeDay is language-free; the label is translated.
  const dayLabel = (iso: string) => {
    const rel = relativeDay(iso, TODAY_ISO)
    return rel === 'today' ? c('today') : rel === 'yesterday' ? c('yesterday') : formatDate(parseISODate(iso))
  }

  let lastDay = ''
  return (
    <ol className="flex flex-col gap-2" aria-label={t('chat.conversation')}>
      {items.map((m) => {
        const day = m.at.slice(0, 10)
        const separator = day !== lastDay
        lastDay = day
        const time = formatTime(m.at.slice(11, 16))
        return (
          <li key={m.id} className="flex flex-col">
            {separator && (
              <span className="my-2 self-center rounded-full bg-paper2 px-3 py-0.5 text-[11px] font-semibold text-ink3">{dayLabel(day)}</span>
            )}
            <div className={cn('flex max-w-[78%] flex-col', m.mine ? 'items-end self-end' : 'items-start self-start')}>
              {!m.mine && <span className="mb-0.5 px-1 text-[11px] font-semibold text-ink3">{m.author}</span>}
              <p
                className={cn(
                  'rounded-card px-3.5 py-2 text-sm leading-relaxed break-words whitespace-pre-line',
                  m.mine ? 'rounded-br-sm bg-role text-white' : 'rounded-bl-sm bg-paper2 text-ink',
                )}
              >
                {m.text}
              </p>
              <span className="mt-0.5 px-1 text-[11px] text-ink3">{m.mine ? t('chat.youAt', { time }) : time}</span>
            </div>
          </li>
        )
      })}
      <div ref={endRef} />
    </ol>
  )
}

interface ComposerProps {
  /** May be async: the text stays (and the button waits) until it resolves, and stays if it resolves false. */
  onSend: (text: string) => void | boolean | Promise<void | boolean>
  /** Defaults to "Write a message" in the active language. */
  placeholder?: string
  /** Label on the send button, e.g. "Send" or "Send reply". Defaults to "Send" in the active language. */
  sendLabel?: string
  disabled?: boolean
  disabledReason?: string
}

/** Message box: Enter sends, Shift+Enter adds a line. */
export function Composer({ onSend, placeholder, sendLabel, disabled, disabledReason }: ComposerProps) {
  const t = useT('parentInbox')
  const c = useT('common')
  const [text, setText] = useState('')
  const [sending, setSending] = useState(false)
  const canSend = !disabled && !sending && text.trim().length > 0
  const hint = placeholder ?? t('chat.placeholder')

  async function send() {
    if (!canSend) return
    setSending(true)
    try {
      if ((await onSend(text)) !== false) setText('')
    } finally {
      setSending(false)
    }
  }

  function onKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      void send()
    }
  }

  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-end gap-2">
        <Textarea
          aria-label={hint}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={onKeyDown}
          placeholder={disabled ? disabledReason : hint}
          disabled={disabled}
          rows={2}
          className="min-h-11 min-w-0 flex-1 resize-none bg-paper"
        />
        <Button onClick={() => void send()} disabled={!canSend}>
          <Send />
          {sendLabel ?? c('send')}
        </Button>
      </div>
      {!disabled && <p className="text-[11px] text-ink3">{t('chat.hint')}</p>}
    </div>
  )
}
