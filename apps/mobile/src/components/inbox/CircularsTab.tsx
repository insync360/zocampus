// Circulars for the selected child's parents, newest first (the web's CircularsTab, as a list then a detail).
// Opening one marks it read; a notification's ?id= opens it directly (the Inbox screen passes it in).
import { FileText } from 'lucide-react-native'
import { memo } from 'react'
import { Pressable, StyleSheet, View } from 'react-native'
import { formatDayMonth, parseISODate } from '@shared/format'
import type { ApiInboxCircular } from '@shared/circulars'
import { istLocal } from '../../data/inbox'
import { useT } from '../../i18n'
import { colors, radii, sizes } from '../../theme'
import { Text } from '../../ui'
import { pColors, pRadii, pSpace } from '../../parentTheme'
import { GlassCard, iconFor, PText, StatusPill } from '../../ui/parent'

/** The first sentence of a body, as the web's list shows it. */
const firstLine = (body: string) => body.split(/(?<=[.!?।])\s+/)[0] ?? body

/** "12 circulars · 3 unread", in the label line above the Inbox title. */
export function circularsCountText(t: ReturnType<typeof useT>, items: ApiInboxCircular[]): string {
  const unread = items.filter((c) => c.unread).length
  return unread
    ? t('circulars.countUnread', { count: items.length, unread })
    : t('circulars.count', { count: items.length })
}

/**
 * One circular in the list, as the inbox export's glass card: an "Unread" pill (or nothing) and the date, the title,
 * the first sentence, and the file's name. Memoised: the Inbox shows a year's circulars as a virtualised list.
 */
export const CircularRow = memo(function CircularRow({
  c,
  onOpen,
}: {
  c: ApiInboxCircular
  onOpen: (id: string) => void
}) {
  const t = useT('parentInbox')
  const shell = useT('shell')
  const date = formatDayMonth(parseISODate(istLocal(c.sentAt).slice(0, 10)))
  const label = `${c.unread ? t('circulars.unreadSr') : ''}${c.title}, ${date}`
  const Clip = iconFor('attach_file')
  return (
    <GlassCard accessibilityLabel={label} testID={`circular-${c.id}`} onPress={() => onOpen(c.id)} style={styles.card}>
      <View style={styles.topRow}>
        {c.unread ? (
          <View testID={`unread-dot-${c.id}`}>
            <StatusPill tone="accent" dot label={shell('unreadDot')} />
          </View>
        ) : (
          <View />
        )}
        <PText variant="labelSm" tone="variant" tabular>
          {date}
        </PText>
      </View>
      <PText variant="title" weight={c.unread ? 'bold' : 'semibold'}>
        {c.title}
      </PText>
      {/* A preview only (the whole circular is one tap away), so it may stop at two lines. */}
      <PText variant="bodySm" tone="variant" numberOfLines={2}>
        {firstLine(c.body)}
      </PText>
      {c.attachment ? (
        <View style={styles.file}>
          <Clip size={14} color={pColors.primary} strokeWidth={2} />
          <PText variant="labelSm" tone="primary" style={styles.shrink}>
            {c.attachment.fileName}
          </PText>
        </View>
      ) : null}
    </GlassCard>
  )
})

/** The file of a staff notice (the staff look; the parent's circular uses InboxFile). */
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
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${note}: ${name}`}
      onPress={onPress}
      style={styles.target}
    >
      {content}
    </Pressable>
  )
}

const styles = StyleSheet.create({
  card: { gap: pSpace.sm },
  topRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: pSpace.sm },
  shrink: { flexShrink: 1 },
  file: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'flex-start',
    gap: pSpace.xs,
    marginTop: pSpace.xs,
    paddingHorizontal: pSpace.md,
    paddingVertical: pSpace.xs,
    borderRadius: pRadii.full,
    backgroundColor: pColors.surfaceContainer,
  },
  target: { minHeight: sizes.control, justifyContent: 'center' },
  body: { flex: 1, gap: 2 },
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
  fileIcon: {
    width: 40,
    height: 40,
    borderRadius: radii.control,
    backgroundColor: colors.paper2,
    alignItems: 'center',
    justifyContent: 'center',
  },
})
