import type { ReactNode } from 'react'
import { Pressable, StyleSheet, View } from 'react-native'
import { colors, sizes } from '../theme'
import { Text } from './Text'

export interface ListRowProps {
  title: string
  subtitle?: string
  /** Right-hand slot: a value, a status pill, a chevron. */
  trailing?: ReactNode
  leading?: ReactNode
  onPress?: () => void
  /** Spoken label; defaults to title and subtitle. */
  accessibilityLabel?: string
}

export function ListRow({ title, subtitle, trailing, leading, onPress, accessibilityLabel }: ListRowProps) {
  const label = accessibilityLabel ?? (subtitle ? `${title}, ${subtitle}` : title)
  const body = (
    <View style={styles.row}>
      {leading}
      <View style={styles.text}>
        <Text variant="body" weight="semibold">
          {title}
        </Text>
        {subtitle ? (
          <Text variant="caption" tone="ink3">
            {subtitle}
          </Text>
        ) : null}
      </View>
      {trailing}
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
      onPress={onPress}
      style={({ pressed }) => pressed && styles.pressed}
    >
      {body}
    </Pressable>
  )
}

const styles = StyleSheet.create({
  row: {
    minHeight: sizes.control + 8,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingVertical: 8,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.line,
  },
  text: { flex: 1, gap: 2 },
  pressed: { backgroundColor: colors.paper2 },
})
