// Messages with the child's teachers (the web's MessagesTab): the list of threads, then one conversation with the
// composer. Messaging hours are the server's (GET /v1/threads canMessageNow, by the school's clock); outside them the
// composer gives way to the web's note.
import { Clock } from 'lucide-react-native'
import { useEffect, useRef } from 'react'
import { Pressable, StyleSheet, View } from 'react-native'
import { formatDateTime, formatTime } from '@shared/format'
import { MESSAGING_HOURS, type ApiThread } from '@shared/threads'
import { istLocal } from '../../data/inbox'
import { threadKey, useMarkThreadRead, useSendMessage } from '../../data/inboxThreads'
import { useT } from '../../i18n'
import { colors, radii, sizes } from '../../theme'
import { EmptyState, Text, useRoleAccent, useToast } from '../../ui'
import { ChatThread, Composer } from '../Chat'
import { BackRow, Pill, useWriteError } from './bits'

const hour = (t: string) => formatTime(t).replace(':00', '')

export function HoursNote() {
  const t = useT('parentInbox')
  return (
    <View style={styles.hours}>
      <Clock size={14} color={colors.ink2} />
      <Text variant="caption" tone="ink2" style={styles.flex}>
        {t('messages.hours', { start: hour(MESSAGING_HOURS.start), end: hour(MESSAGING_HOURS.end) })}
      </Text>
    </View>
  )
}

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
  const accent = useRoleAccent()
  if (threads.length === 0) {
    return <EmptyState title={t('messages.empty.title')} description={t('messages.empty.description')} />
  }
  return (
    <View>
      <HoursNote />
      {threads.map((th) => {
        const last = th.messages.at(-1)
        const meta = t('messages.threadMeta', { child: th.student.firstName, class: th.student.sectionLabel ?? '' })
        return (
          <Pressable
            key={threadKey(th)}
            accessibilityRole="button"
            accessibilityLabel={th.unread ? `${th.staff.name}, ${meta}, ${th.unread}` : `${th.staff.name}, ${meta}`}
            onPress={() => onOpen(threadKey(th))}
            style={({ pressed }) => [styles.row, pressed && styles.pressed]}
          >
            <View style={styles.flex}>
              <View style={styles.titleRow}>
                <Text variant="body" weight="semibold" style={styles.flex}>
                  {th.staff.name}
                </Text>
                {last ? (
                  <Text variant="caption" tone="ink3">
                    {formatDateTime(istLocal(last.sentAt), today).split(', ')[0]}
                  </Text>
                ) : null}
              </View>
              <Text variant="caption" tone="ink3">
                {meta}
              </Text>
              {last ? (
                <Text variant="caption" tone="ink2" numberOfLines={2}>
                  {last.from === 'parent' ? t('messages.lastYou', { text: last.text }) : last.text}
                </Text>
              ) : null}
            </View>
            {th.unread ? <Pill label={String(th.unread)} fg={colors.paper} bg={accent} /> : null}
          </Pressable>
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
    <View style={styles.wrap}>
      <BackRow onBack={onBack} />
      <View>
        <Text variant="heading" accessibilityRole="header">
          {teacher}
        </Text>
        <Text variant="caption" tone="ink3">
          {t('messages.headerMeta', { class: thread.student.sectionLabel ?? '', child: thread.student.firstName })}
        </Text>
      </View>
      <HoursNote />
      <ChatThread
        today={today}
        items={thread.messages.map((m) => ({
          id: m.id,
          mine: m.from === 'parent',
          author: m.authorName || t('messages.teacher'),
          text: m.text,
          at: istLocal(m.sentAt),
        }))}
      />
      <Composer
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
    </View>
  )
}

const styles = StyleSheet.create({
  wrap: { gap: 12 },
  flex: { flex: 1, flexShrink: 1 },
  hours: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: colors.paper2,
    borderRadius: radii.control,
    paddingHorizontal: 12,
    paddingVertical: 8,
    marginBottom: 4,
  },
  row: {
    minHeight: sizes.control,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingVertical: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.line,
  },
  pressed: { backgroundColor: colors.paper2 },
  titleRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 8 },
})
