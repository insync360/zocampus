// Messages with the child's teachers (the web's MessagesTab): the list of threads, then one conversation with the
// composer. Messaging hours are the server's (GET /v1/threads canMessageNow, by the school's clock); outside them the
// composer gives way to the web's note. Drawn in the parent redesign's look (the inbox export's glass cards).
import { useEffect, useRef } from 'react'
import { StyleSheet, View } from 'react-native'
import { formatDateTime, formatTime } from '@shared/format'
import { MESSAGING_HOURS, type ApiThread } from '@shared/threads'
import { istLocal } from '../../data/inbox'
import { threadKey, useMarkThreadRead, useSendMessage } from '../../data/inboxThreads'
import { useT } from '../../i18n'
import { pColors, pRadii, pSpace } from '../../parentTheme'
import { useToast } from '../../ui'
import { Avatar, GlassCard, PText } from '../../ui/parent'
import { InboxBack, InboxEmpty, InboxHoursNote } from '../parent/inboxBits'
import { InboxChatThread, InboxComposer } from '../parent/inboxChat'
import { InboxChatScreen } from '../parent/inboxChatScreen'
import { useWriteError } from './bits'

export function ThreadList({
  threads,
  today,
  onOpen,
}: {
  threads: ApiThread[]
  today: string
  onOpen: (key: string) => void
}) {
  const t = useT('parentInbox')
  if (threads.length === 0) {
    return <InboxEmpty title={t('messages.empty.title')} description={t('messages.empty.description')} />
  }
  return (
    <View style={styles.list}>
      <InboxHoursNote />
      {threads.map((th) => {
        const last = th.messages.at(-1)
        const meta = t('messages.threadMeta', { child: th.student.firstName, class: th.student.sectionLabel ?? '' })
        return (
          <GlassCard
            key={threadKey(th)}
            accessibilityLabel={th.unread ? `${th.staff.name}, ${meta}, ${th.unread}` : `${th.staff.name}, ${meta}`}
            onPress={() => onOpen(threadKey(th))}
            style={styles.card}
          >
            <Avatar name={th.staff.name} size={44} />
            <View style={styles.flex}>
              <View style={styles.titleRow}>
                <PText variant="title" style={styles.flex}>
                  {th.staff.name}
                </PText>
                {last ? (
                  <PText variant="labelSm" tone="variant">
                    {formatDateTime(istLocal(last.sentAt), today).split(', ')[0]}
                  </PText>
                ) : null}
              </View>
              <PText variant="labelSm" tone="variant">
                {meta}
              </PText>
              {last ? (
                <PText variant="bodySm" tone={th.unread ? 'onSurface' : 'variant'} numberOfLines={2}>
                  {last.from === 'parent' ? t('messages.lastYou', { text: last.text }) : last.text}
                </PText>
              ) : null}
            </View>
            {th.unread ? (
              <View style={styles.count}>
                <PText variant="labelSm" tone="onPrimary" tabular>
                  {String(th.unread)}
                </PText>
              </View>
            ) : null}
          </GlassCard>
        )
      })}
    </View>
  )
}

export function ThreadView({
  thread,
  canMessageNow,
  today,
  onBack,
}: {
  thread: ApiThread
  canMessageNow: boolean
  today: string
  onBack: () => void
}) {
  const t = useT('parentInbox')
  const toast = useToast()
  const errorText = useWriteError()
  const send = useSendMessage()
  const markRead = useMarkThreadRead()

  // Opening a thread reads it, once per opening (a refused read is not sent again until the thread is opened again).
  const tried = useRef<string | null>(null)
  useEffect(() => {
    if (!thread.id || !thread.unread || tried.current === thread.id) return
    tried.current = thread.id
    markRead(thread)
  }, [thread, markRead])

  const teacher = thread.staff.name
  return (
    <InboxChatScreen
      head={(compact) => (
        <>
          <InboxBack onBack={onBack} />
          <View style={styles.person}>
            <Avatar name={teacher} size={40} />
            <View style={styles.flex}>
              <PText variant="title" accessibilityRole="header">
                {teacher}
              </PText>
              {/* With the keyboard up the bar keeps Back and the name only, to leave room for the box. */}
              {compact ? null : (
                <PText variant="bodySm" tone="variant">
                  {t('messages.headerMeta', {
                    class: thread.student.sectionLabel ?? '',
                    child: thread.student.firstName,
                  })}
                </PText>
              )}
            </View>
          </View>
          {compact ? null : <InboxHoursNote />}
        </>
      )}
      composer={
        <InboxComposer
          placeholder={teacher ? t('messages.placeholder', { name: teacher }) : t('messages.placeholderFallback')}
          disabled={!canMessageNow}
          disabledReason={t('messages.closed', { time: formatTime(MESSAGING_HOURS.start) })}
          onSend={async (text, draft) => {
            try {
              await send(thread, text, draft)
              toast.show(`${t('messages.sent')}\n${t('messages.sentTo', { name: teacher })}`)
              return true
            } catch (error) {
              toast.show(`${t('messages.notSent')}\n${errorText(error)}`, 'error')
              return false
            }
          }}
        />
      }
    >
      <InboxChatThread
        today={today}
        items={thread.messages.map((m) => ({
          id: m.id,
          mine: m.from === 'parent',
          author: m.authorName || t('messages.teacher'),
          text: m.text,
          at: istLocal(m.sentAt),
        }))}
      />
    </InboxChatScreen>
  )
}

const styles = StyleSheet.create({
  list: { gap: pSpace.md },
  flex: { flex: 1, flexShrink: 1 },
  card: { flexDirection: 'row', alignItems: 'flex-start', gap: pSpace.md },
  titleRow: { flexDirection: 'row', alignItems: 'flex-start', gap: pSpace.sm },
  person: { flexDirection: 'row', alignItems: 'center', gap: pSpace.md },
  count: {
    minWidth: 24,
    minHeight: 24,
    paddingHorizontal: 6,
    borderRadius: pRadii.full,
    backgroundColor: pColors.primary,
    alignItems: 'center',
    justifyContent: 'center',
    alignSelf: 'center',
  },
})
