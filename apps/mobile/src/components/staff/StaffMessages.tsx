// The teacher's parent threads (the web's WaitingMessagesPanel, as a tab): the list with waiting ones first, then one
// conversation with a reply box. Opening a thread reads it. Messaging hours are the server's (GET /v1/threads).
import { useEffect, useRef } from 'react'
import { Pressable, StyleSheet, View } from 'react-native'
import { formatTime } from '@shared/format'
import { MESSAGING_HOURS, type ApiThread } from '@shared/threads'
import { istLocal } from '../../data/inbox'
import { threadKey, useMarkThreadRead, useSendMessage } from '../../data/inboxThreads'
import { teacherThreads } from '../../data/staff/students'
import { useT } from '../../i18n'
import { colors, sizes } from '../../theme'
import { EmptyState, Text, useRoleAccent, useToast } from '../../ui'
import { ChatThread, Composer } from '../Chat'
import { BackRow, Pill, useWriteError } from '../inbox/bits'

const parentName = (t: ApiThread, fallback: string) =>
  t.guardian?.name ?? [...t.messages].reverse().find((m) => m.from === 'parent')?.authorName ?? fallback

export function StaffThreadList({ threads, onOpen }: { threads: ApiThread[]; onOpen: (key: string) => void }) {
  const t = useT('students')
  const teacher = useT('teacher')
  const accent = useRoleAccent()
  const list = teacherThreads({ threads, canMessageNow: true })
  if (list.length === 0) {
    return (
      <EmptyState
        title={t('native.staff.students.noMessages.title')}
        description={t('native.staff.students.noMessages.desc')}
      />
    )
  }
  return (
    <View>
      {list.map((th) => {
        const name = parentName(th, teacher('today.messages.parent'))
        const about = teacher('today.messages.about', {
          child: th.student.firstName,
          class: th.student.sectionLabel ?? '',
        })
        const last = th.messages.at(-1)
        return (
          <Pressable
            key={threadKey(th)}
            accessibilityRole="button"
            accessibilityLabel={`${t('native.staff.students.threadLabel', { name, child: th.student.firstName, class: th.student.sectionLabel ?? '' })}${th.waiting ? `, ${t('native.staff.students.waitingReply')}` : ''}`}
            onPress={() => onOpen(threadKey(th))}
            style={({ pressed }) => [styles.row, pressed && styles.pressed]}
          >
            <View style={styles.flex}>
              <Text variant="body" weight="semibold">
                {name}
              </Text>
              <Text variant="caption" tone="ink3">
                {about}
              </Text>
              {last ? (
                <Text variant="caption" tone="ink2">
                  {last.from === 'staff' ? t('native.staff.students.youLast', { text: last.text }) : last.text}
                </Text>
              ) : null}
            </View>
            {th.unread ? (
              <Pill label={String(th.unread)} fg={colors.paper} bg={accent} />
            ) : th.waiting ? (
              <Pill tone="warn" label={t('native.staff.students.waitingReply')} />
            ) : null}
          </Pressable>
        )
      })}
    </View>
  )
}

export function StaffThreadView({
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
  const t = useT('teacher')
  const toast = useToast()
  const errorText = useWriteError()
  const send = useSendMessage()
  const markRead = useMarkThreadRead()

  // Opening a thread reads it, once per opening (a refused read is not sent again until it is opened again).
  const tried = useRef<string | null>(null)
  useEffect(() => {
    if (!thread.id || !thread.unread || tried.current === thread.id) return
    tried.current = thread.id
    markRead(thread)
  }, [thread, markRead])

  const name = parentName(thread, t('today.messages.parent'))
  return (
    <View style={styles.wrap}>
      <BackRow onBack={onBack} />
      <View>
        <Text variant="heading" accessibilityRole="header">
          {name}
        </Text>
        <Text variant="caption" tone="ink3">
          {t('today.messages.about', { child: thread.student.firstName, class: thread.student.sectionLabel ?? '' })}
        </Text>
      </View>
      <ChatThread
        today={today}
        items={thread.messages.map((m) => ({
          id: m.id,
          mine: m.from === 'staff',
          author: m.authorName || name,
          text: m.text,
          at: istLocal(m.sentAt),
        }))}
      />
      <Composer
        placeholder={t('today.messages.placeholder', { name })}
        sendLabel={t('today.messages.reply')}
        disabled={!canMessageNow}
        disabledReason={t('today.messages.closed', { time: formatTime(MESSAGING_HOURS.start) })}
        onSend={async (text, draft) => {
          try {
            await send(thread, text, draft)
            toast.show(`${t('today.messages.sent')}\n${t('today.messages.sentTo', { name })}`)
            return true
          } catch (error) {
            toast.show(`${t('today.messages.failed')}\n${errorText(error)}`, 'error')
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
})
