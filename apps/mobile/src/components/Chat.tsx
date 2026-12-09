// The phone version of the web's Chat (src/pages/parent/inbox/Chat.tsx): bubbles with a separator for each day, and a
// composer. Used by messages with a teacher and by a query's conversation.
import { useContext, useRef, useState } from 'react'
import { StyleSheet, TextInput, View } from 'react-native'
import { formatDate, formatTime, parseISODate, relativeDay } from '@shared/format'
import { MAX_MESSAGE_LENGTH } from '@shared/threads'
import { newDraft } from '../data/inbox'
import { useT } from '../i18n'
import { colors, fontFamily, radii } from '../theme'
import { Button, ScriptContext, Text, useRoleAccent } from '../ui'

export interface ChatItem {
  id: string
  /** Sent by the signed-in parent (right-aligned). */
  mine: boolean
  author: string
  text: string
  /** India's wall clock, "2026-09-09T17:30" (istLocal). */
  at: string
}

/** Chat bubbles, oldest first, with a date separator for each day. Long messages wrap; nothing is cut off. */
export function ChatThread({ items, today }: { items: ChatItem[]; today: string }) {
  const t = useT('parentInbox')
  const c = useT('common')
  const accent = useRoleAccent()
  const dayLabel = (iso: string) => {
    const rel = relativeDay(iso, today)
    return rel === 'today' ? c('today') : rel === 'yesterday' ? c('yesterday') : formatDate(parseISODate(iso))
  }
  let lastDay = ''
  return (
    <View accessibilityLabel={t('chat.conversation')} style={styles.thread}>
      {items.map((m) => {
        const day = m.at.slice(0, 10)
        const separator = day !== lastDay
        lastDay = day
        const time = formatTime(m.at.slice(11, 16))
        return (
          <View key={m.id} style={styles.item}>
            {separator ? (
              <View style={styles.separator}>
                <Text variant="caption" tone="ink3">
                  {dayLabel(day)}
                </Text>
              </View>
            ) : null}
            <View style={[styles.bubbleWrap, m.mine ? styles.mine : styles.theirs]}>
              {!m.mine ? (
                <Text variant="caption" tone="ink3">
                  {m.author}
                </Text>
              ) : null}
              <View style={[styles.bubble, m.mine ? { backgroundColor: accent } : styles.theirsBubble]}>
                <Text variant="body" tone={m.mine ? 'onAccent' : 'ink'}>
                  {m.text}
                </Text>
              </View>
              <Text variant="caption" tone="ink3">
                {m.mine ? t('chat.youAt', { time }) : time}
              </Text>
            </View>
          </View>
        )
      })}
    </View>
  )
}

export interface ComposerProps {
  /**
   * Resolves true when sent (the box empties); false or a throw keeps the text for another try. `draft` names this
   * box's current text: unchanged on a retry (same Idempotency-Key), new once the text changes or after a send.
   */
  onSend: (text: string, draft: string) => Promise<boolean>
  placeholder: string
  sendLabel?: string
  disabled?: boolean
  /** Shown instead of the box while it is disabled (messaging hours, a resolved query). */
  disabledReason?: string
}

/**
 * The message box. Sending is blocked over MAX_MESSAGE_LENGTH (2000) characters, with the count shown, and while a
 * send is on its way: a second tap does nothing, so one tap sends one request.
 */
export function Composer({ onSend, placeholder, sendLabel, disabled, disabledReason }: ComposerProps) {
  const t = useT('parentInbox')
  const c = useT('common')
  const script = useContext(ScriptContext)
  const [text, setText] = useState('')
  const [sending, setSending] = useState(false)
  const busy = useRef(false)
  const draft = useRef(newDraft())
  const tooLong = text.length > MAX_MESSAGE_LENGTH
  const canSend = !disabled && !sending && !tooLong && text.trim().length > 0

  async function send() {
    if (!canSend || busy.current) return
    busy.current = true
    setSending(true)
    try {
      if (await onSend(text, draft.current)) {
        setText('')
        draft.current = newDraft()
      }
    } catch {
      // The caller says what went wrong; the text stays for another try.
    } finally {
      busy.current = false
      setSending(false)
    }
  }

  if (disabled) {
    return (
      <View style={styles.closed} accessibilityRole="text">
        <Text variant="body" tone="ink2">
          {disabledReason}
        </Text>
      </View>
    )
  }

  return (
    <View style={styles.composer}>
      <TextInput
        accessibilityLabel={placeholder}
        value={text}
        onChangeText={(value) => {
          setText(value)
          draft.current = newDraft()
        }}
        placeholder={placeholder}
        placeholderTextColor={colors.ink3}
        multiline
        textAlignVertical="top"
        style={[
          styles.input,
          { fontFamily: fontFamily[script].regular, borderColor: tooLong ? colors.bad : colors.line },
        ]}
      />
      <View style={styles.footer}>
        <Text variant="caption" tone={tooLong ? 'bad' : 'ink3'} style={styles.count}>
          {t('native.inbox.counter', { count: text.length, max: MAX_MESSAGE_LENGTH })}
        </Text>
        <View style={styles.sendButton}>
          <Button label={sendLabel ?? c('send')} onPress={() => void send()} disabled={!canSend} loading={sending} />
        </View>
      </View>
      {tooLong ? (
        <Text variant="caption" tone="bad" accessibilityRole="alert" accessibilityLiveRegion="polite">
          {t('native.inbox.tooLong', { max: MAX_MESSAGE_LENGTH })}
        </Text>
      ) : null}
    </View>
  )
}

const styles = StyleSheet.create({
  thread: { gap: 8 },
  item: { gap: 4 },
  separator: {
    alignSelf: 'center',
    backgroundColor: colors.paper2,
    borderRadius: 999,
    paddingHorizontal: 12,
    paddingVertical: 2,
    marginVertical: 6,
  },
  bubbleWrap: { maxWidth: '82%', gap: 2 },
  mine: { alignSelf: 'flex-end', alignItems: 'flex-end' },
  theirs: { alignSelf: 'flex-start', alignItems: 'flex-start' },
  bubble: { borderRadius: radii.card, paddingHorizontal: 14, paddingVertical: 8 },
  theirsBubble: { backgroundColor: colors.paper2 },
  composer: { gap: 8 },
  input: {
    minHeight: 72,
    maxHeight: 180,
    borderWidth: 1,
    borderRadius: radii.control,
    backgroundColor: colors.paper,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 16,
    color: colors.ink,
  },
  footer: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 },
  count: { flexShrink: 1 },
  sendButton: { minWidth: 120 },
  closed: { backgroundColor: colors.paper2, borderRadius: radii.control, padding: 12 },
})
