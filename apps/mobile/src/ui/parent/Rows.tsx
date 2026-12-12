import type { ReactNode } from 'react'
import { Pressable, StyleSheet, View } from 'react-native'
import { pColors, pRadii, pSizes, pSpace } from '../../parentTheme'
import { iconFor } from './icons'
import { PText } from './PText'

export interface SectionTitleProps {
  title: string
  /** The export's "View all" link on the right: a 48 dp text button. */
  action?: { label: string; onPress: () => void }
}

/** A section heading (title-lg) with an optional link on the right. Spoken as a header. */
export function SectionTitle({ title, action }: SectionTitleProps) {
  return (
    <View style={styles.section}>
      <PText variant="titleLg" accessibilityRole="header" style={styles.sectionTitle}>
        {title}
      </PText>
      {action ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={action.label}
          onPress={action.onPress}
          style={styles.link}
        >
          <PText variant="label" tone="primary">
            {action.label}
          </PText>
        </Pressable>
      ) : null}
    </View>
  )
}

export interface PListRowProps {
  title: string
  subtitle?: string
  leading?: ReactNode
  /** Right-hand slot: a value, a StatusPill. A pressable row with no trailing gets a chevron. */
  trailing?: ReactNode
  onPress?: () => void
  /** `tile`: the profile's child rows (surface-container-low, rounded-lg); `plain`: a link row in a card. */
  look?: 'plain' | 'tile'
  /** Spoken label; defaults to title and subtitle. */
  accessibilityLabel?: string
  accessibilityHint?: string
}

/** A list row in the new look: title-md over body-sm, 56 dp minimum, the whole row one target when pressable. */
export function PListRow({
  title,
  subtitle,
  leading,
  trailing,
  onPress,
  look = 'plain',
  accessibilityLabel,
  accessibilityHint,
}: PListRowProps) {
  const label = accessibilityLabel ?? (subtitle ? `${title}, ${subtitle}` : title)
  const Chevron = iconFor('chevron_right')
  const body = (
    <View style={[styles.row, look === 'tile' && styles.tile]}>
      {leading}
      <View style={styles.text}>
        <PText variant="title">{title}</PText>
        {subtitle ? (
          <PText variant="bodySm" tone="variant">
            {subtitle}
          </PText>
        ) : null}
      </View>
      {trailing ?? (onPress ? <Chevron color={pColors.onSurfaceVariant} size={20} strokeWidth={2} /> : null)}
    </View>
  )
  if (!onPress) {
    return (
      <View accessible accessibilityRole="text" accessibilityLabel={label}>
        {body}
      </View>
    )
  }
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint={accessibilityHint}
      onPress={onPress}
      style={({ pressed }) => pressed && styles.pressed}
    >
      {body}
    </Pressable>
  )
}

const styles = StyleSheet.create({
  section: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: pSpace.md },
  sectionTitle: { flexShrink: 1 },
  link: { minHeight: pSizes.control, minWidth: pSizes.control, justifyContent: 'center', alignItems: 'flex-end' },
  row: {
    minHeight: pSizes.control + 8,
    flexDirection: 'row',
    alignItems: 'center',
    gap: pSpace.md,
    paddingVertical: pSpace.xs,
  },
  tile: {
    backgroundColor: pColors.surfaceContainerLow,
    borderRadius: pRadii.xl,
    padding: pSpace.md,
  },
  text: { flex: 1, gap: 2 },
  pressed: { opacity: 0.7 },
})
