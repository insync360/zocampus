import { useEffect, useRef, useState, type KeyboardEvent } from 'react'
import { Send } from 'lucide-react'
import { cn } from '@/lib/utils'
import { formatDate, formatRelativeDay, formatTime, parseISODate } from '@/lib/format'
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

const dayLabel = (iso: string) => {
  const rel = formatRelativeDay(iso, TODAY_ISO)
  return rel === 'today' ? 'Today' : rel === 'yesterday' ? 'Yesterday' : formatDate(parseISODate(iso))
}

/** Chat bubbles with a date separator for each day. Scrolls to the newest message. */
export function ChatThread({ items }: { items: ChatItem[] }) {
  const endRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    endRef.current?.scrollIntoView({ block: 'end' })
  }, [items.length])

  let lastDay = ''
  return (
    <ol className="flex flex-col gap-2" aria-label="Conversation">
      {items.map((m) => {
        const day = m.at.slice(0, 10)
        const separator = day !== lastDay
        lastDay = day
        return (
          <li key={m.id} className="flex flex-col">
            {separator && (
              <span className="my-2 self-center rounded-full bg-paper2 px-3 py-0.5 text-[11px] font-semibold text-ink3">{dayLabel(day)}</span>
            )}
            <div className={cn('flex max-w-[78%] flex-col', m.mine ? 'items-end self-end' : 'items-start self-start')}>
              {!m.mine && <span className="mb-0.5 px-1 text-[11px] font-semibold text-ink3">{m.author}</span>}
              <p
                className={cn(
                  'rounded-card px-3.5 py-2 text-sm leading-relaxed whitespace-pre-line',
                  m.mine ? 'rounded-br-sm bg-role text-white' : 'rounded-bl-sm bg-paper2 text-ink',
                )}
              >
                {m.text}
              </p>
              <span className="mt-0.5 px-1 text-[11px] text-ink3">
                {m.mine ? 'You · ' : ''}
                {formatTime(m.at.slice(11, 16))}
              </span>
            </div>
          </li>
        )
      })}
      <div ref={endRef} />
    </ol>
  )
}

interface ComposerProps {
  onSend: (text: string) => void
  placeholder?: string
  /** Label on the send button, e.g. "Send" or "Send reply". */
  sendLabel?: string
  disabled?: boolean
  disabledReason?: string
}

/** Message box: Enter sends, Shift+Enter adds a line. */
export function Composer({ onSend, placeholder = 'Write a message', sendLabel = 'Send', disabled, disabledReason }: ComposerProps) {
  const [text, setText] = useState('')
  const canSend = !disabled && text.trim().length > 0

  function send() {
    if (!canSend) return
    onSend(text)
    setText('')
  }

  function onKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      send()
    }
  }

  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-end gap-2">
        <Textarea
          aria-label={placeholder}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={onKeyDown}
          placeholder={disabled ? disabledReason : placeholder}
          disabled={disabled}
          rows={2}
          className="min-h-11 flex-1 resize-none bg-paper"
        />
        <Button onClick={send} disabled={!canSend}>
          <Send />
          {sendLabel}
        </Button>
      </div>
      {!disabled && <p className="text-[11px] text-ink3">Press Enter to send, Shift + Enter for a new line.</p>}
    </div>
  )
}
