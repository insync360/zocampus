// The parent's conversation (a teacher's thread, a query) in the redesign's look: the same behaviour as
// src/components/Chat.tsx (which staff messaging keeps unchanged), drawn with the parent kit. Bubbles with a day
// separator; a composer that sends once per tap, blocks over MAX_MESSAGE_LENGTH and keeps the text after a failure.
import { useRef, useState } from 'react'
import { StyleSheet, View } from 'react-native'
import { formatDate, formatTime, parseISODate, relativeDay } from '@shared/format'
import { MAX_MESSAGE_LENGTH } from '@shared/threads'
import { newDraft } from '../../data/inbox'
import { useT } from '../../i18n'
import { pColors, pRadii, pShadow, pSpace } from '../../parentTheme'
import { GlassCard, PButton, PText } from '../../ui/parent'
import type { ChatItem, ComposerProps } from '../Chat'
import { InboxTextArea } from './inboxBits'
import { useChatCompact, useScrollChatToEnd } from './inboxChatScreen'

/** Chat bubbles, oldest first, with a date pill for each day. Long messages wrap; nothing is cut off. */
export function InboxChatThread({ items, today }: { items: ChatItem[]; today: string }) {
  const t = useT('parentInbox')
  const c = useT('common')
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
                <PText variant="labelSm" tone="variant">
                  {dayLabel(day)}
                </PText>
              </View>
            ) : null}
            <View style={[styles.bubbleWrap, m.mine ? styles.mine : styles.theirs]}>
              {!m.mine ? (
                <PText variant="labelSm" tone="variant">
                  {m.author}
                </PText>
              ) : null}
              <View style={[styles.bubble, m.mine ? styles.mineBubble : styles.theirsBubble]}>
                <PText variant="body" tone={m.mine ? 'onPrimary' : 'onSurface'}>
                  {m.text}
                </PText>
              </View>
              <PText variant="labelSm" tone="variant" tabular>
                {m.mine ? t('chat.youAt', { time }) : time}
              </PText>
            </View>
          </View>
        )
      })}
    </View>
  )
}

/** The message box in a glass card (same contract as Chat's Composer), pinned under the chat by InboxChatScreen. */
export function InboxComposer({ onSend, placeholder, sendLabel, disabled, disabledReason }: ComposerProps) {
  const t = useT('parentInbox')
  const c = useT('common')
  const [text, setText] = useState('')
  const [sending, setSending] = useState(false)
  const busy = useRef(false)
  const scrollToEnd = useScrollChatToEnd()
  const compact = useChatCompact()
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
        // The sent message shows right above the box.
        scrollToEnd()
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
        <PText variant="body" tone="variant">
          {disabledReason}
        </PText>
      </View>
    )
  }

  return (
    <GlassCard padding="md" style={styles.composer}>
      <InboxTextArea
        accessibilityLabel={placeholder}
        value={text}
        onChangeText={(value) => {
          setText(value)
          draft.current = newDraft()
        }}
        placeholder={placeholder}
        invalid={tooLong}
        minHeight={48}
        // Pinned above the keyboard: a long message scrolls inside the box rather than pushing the chat away.
        maxHeight={compact ? MAX_BOX_HEIGHT_KEYBOARD : MAX_BOX_HEIGHT}
      />
      <View style={styles.footer}>
        <PText variant="labelSm" tone={tooLong ? 'error' : 'variant'} tabular style={styles.count}>
          {t('native.inbox.counter', { count: text.length, max: MAX_MESSAGE_LENGTH })}
        </PText>
        <PButton
          label={sendLabel ?? c('send')}
          onPress={() => void send()}
          disabled={!canSend}
          loading={sending}
          block={false}
        />
      </View>
      {tooLong ? (
        <PText variant="bodySm" tone="error" accessibilityRole="alert" accessibilityLiveRegion="polite">
          {t('native.inbox.tooLong', { max: MAX_MESSAGE_LENGTH })}
        </PText>
      ) : null}
    </GlassCard>
  )
}

/** The composer's box grows with the text to about five lines, then scrolls. */
const MAX_BOX_HEIGHT = 144
/** With the keyboard up, about three lines, so a small phone keeps the box above the keyboard. */
const MAX_BOX_HEIGHT_KEYBOARD = 96

const styles = StyleSheet.create({
  thread: { gap: pSpace.sm },
  item: { gap: pSpace.xs },
  separator: {
    alignSelf: 'center',
    backgroundColor: pColors.surfaceContainer,
    borderRadius: pRadii.full,
    paddingHorizontal: pSpace.md,
    paddingVertical: 2,
    marginVertical: pSpace.sm,
  },
  bubbleWrap: { maxWidth: '84%', gap: 2 },
  mine: { alignSelf: 'flex-end', alignItems: 'flex-end' },
  theirs: { alignSelf: 'flex-start', alignItems: 'flex-start' },
  bubble: { borderRadius: pRadii.xl, paddingHorizontal: pSpace.lg, paddingVertical: pSpace.md },
  mineBubble: { backgroundColor: pColors.primary, borderBottomRightRadius: pRadii.sm },
  theirsBubble: { backgroundColor: pColors.glass, borderBottomLeftRadius: pRadii.sm, ...pShadow.glass },
  composer: { gap: pSpace.sm },
  footer: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: pSpace.md },
  count: { flexShrink: 1 },
  closed: { backgroundColor: pColors.surfaceContainer, borderRadius: pRadii.xl, padding: pSpace.lg },
})
