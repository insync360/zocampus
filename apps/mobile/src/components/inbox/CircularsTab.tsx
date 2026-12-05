// Circulars for the selected child's parents, newest first (the web's CircularsTab, as a list then a detail).
// Opening one marks it read; a notification's ?id= opens it directly (the Inbox screen passes it in).
import { FileText, Paperclip } from 'lucide-react-native'
import { Pressable, StyleSheet, View } from 'react-native'
import { formatDayMonth, parseISODate } from '@shared/format'
import type { ApiInboxCircular } from '@shared/circulars'
import { istLocal } from '../../data/inbox'
import { useT } from '../../i18n'
import { colors, radii } from '../../theme'
import { EmptyState, Text, useRoleAccent } from '../../ui'

/** The first sentence of a body, as the web's list shows it. */
const firstLine = (body: string) => body.split(/(?<=[.!?।])\s+/)[0] ?? body

export function CircularsList({ items, onOpen }: { items: ApiInboxCircular[]; onOpen: (id: string) => void }) {
  const t = useT('parentInbox')
  const accent = useRoleAccent()
  if (items.length === 0) {
    return <EmptyState title={t('circulars.empty.title')} description={t('circulars.empty.description')} />
  }
  const unread = items.filter((c) => c.unread).length
  return (
    <View style={styles.list}>
      <Text variant="label" tone="ink3">
        {unread ? t('circulars.countUnread', { count: items.length, unread }) : t('circulars.count', { count: items.length })}
      </Text>
      {items.map((c) => {
        const date = formatDayMonth(parseISODate(istLocal(c.sentAt).slice(0, 10)))
        const label = `${c.unread ? t('circulars.unreadSr') : ''}${c.title}, ${date}`
        return (
          <Pressable
            key={c.id}
            accessibilityRole="button"
            accessibilityLabel={label}
            testID={`circular-${c.id}`}
            onPress={() => onOpen(c.id)}
            style={({ pressed }) => [styles.row, pressed && styles.pressed]}
          >
            <View
              testID={c.unread ? `unread-dot-${c.id}` : undefined}
              style={[styles.dot, { backgroundColor: c.unread ? accent : 'transparent' }]}
            />
            <View style={styles.body}>
              <View style={styles.titleRow}>
                <Text variant="body" weight={c.unread ? 'bold' : 'semibold'} tone={c.unread ? 'ink' : 'ink2'} style={styles.title}>
                  {c.title}
                </Text>
                <Text variant="caption" tone="ink3">
                  {date}
                </Text>
              </View>
              {/* A preview only (the whole circular is one tap away), so it may stop at two lines. */}
              <Text variant="caption" tone="ink3" numberOfLines={2}>
                {firstLine(c.body)}
              </Text>
              {c.attachment ? (
                <View style={styles.file}>
                  <Paperclip size={12} color={colors.ink3} />
                  <Text variant="caption" tone="ink3" style={styles.title}>
                    {c.attachment.fileName}
                  </Text>
                </View>
              ) : null}
            </View>
          </Pressable>
        )
      })}
    </View>
  )
}

export function FileCard({ name, onPress, note }: { name: string; onPress?: () => void; note: string }) {
  const content = (
    <View style={styles.fileCard}>
      <View style={styles.fileIcon}>
        <FileText size={20} color={colors.ink2} />
      </View>
      <View style={styles.body}>
        <Text variant="label">{name}</Text>
        <Text variant="caption" tone="ink3">
          {note}
        </Text>
      </View>
    </View>
  )
  if (!onPress) return content
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={`${note}: ${name}`} onPress={onPress}>
      {content}
    </Pressable>
  )
}

const styles = StyleSheet.create({
  list: { gap: 4 },
  row: {
    flexDirection: 'row',
    gap: 10,
    paddingVertical: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.line,
  },
  pressed: { backgroundColor: colors.paper2 },
  dot: { width: 8, height: 8, borderRadius: 4, marginTop: 8 },
  body: { flex: 1, gap: 2 },
  titleRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 8 },
  title: { flex: 1, flexShrink: 1 },
  file: { flexDirection: 'row', alignItems: 'center', gap: 4, marginTop: 2 },
  fileCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    borderWidth: 1,
    borderColor: colors.line,
    borderRadius: radii.card,
    padding: 12,
    backgroundColor: colors.paper,
  },
  fileIcon: { width: 40, height: 40, borderRadius: radii.control, backgroundColor: colors.paper2, alignItems: 'center', justifyContent: 'center' },
})
