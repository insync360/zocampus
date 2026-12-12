import type { ReactNode } from 'react'
import { Pressable, StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native'
import { pColors, pRadii, pShadow, pSpace } from '../../parentTheme'

export interface GlassCardProps {
  children: ReactNode
  style?: StyleProp<ViewStyle>
  /** `xl` is the export's p-gutter-xl (20); `md` is 12, for dense rows. */
  padding?: 'md' | 'lg' | 'xl'
  /** Makes the whole card one button (card-interactive). Needs `accessibilityLabel`. */
  onPress?: () => void
  accessibilityLabel?: string
  accessibilityHint?: string
  testID?: string
}

const PAD = { md: pSpace.md, lg: pSpace.lg, xl: pSpace.xl } as const

/**
 * `.glass-card`: near-opaque white (0.86) with the soft violet shadow, 24 dp corners. No blur: it would cost too much
 * on Android and add a dependency. Pressable cards keep a 48 dp minimum and dim slightly when pressed.
 */
export function GlassCard({
  children,
  style,
  padding = 'xl',
  onPress,
  accessibilityLabel,
  accessibilityHint,
  testID,
}: GlassCardProps) {
  const base = [styles.card, { padding: PAD[padding] }, style]
  if (!onPress) {
    return (
      <View accessible={false} style={base} testID={testID}>
        {children}
      </View>
    )
  }
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityHint={accessibilityHint}
      onPress={onPress}
      testID={testID}
      style={({ pressed }) => [...base, styles.pressable, pressed && styles.pressed]}
    >
      {children}
    </Pressable>
  )
}

const styles = StyleSheet.create({
  card: { backgroundColor: pColors.glass, borderRadius: pRadii.xxl, ...pShadow.glass },
  pressable: { minHeight: 48 },
  pressed: { backgroundColor: pColors.surfaceContainerLowest, opacity: 0.92 },
})
