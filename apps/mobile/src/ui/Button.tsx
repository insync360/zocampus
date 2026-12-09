import { ActivityIndicator, Pressable, StyleSheet, View } from 'react-native'
import { colors, radii, sizes } from '../theme'
import { useT } from '../i18n'
import { useRoleAccent } from './role'
import { Text } from './Text'

export type ButtonTone = 'primary' | 'secondary' | 'destructive'

export interface ButtonProps {
  label: string
  onPress: () => void
  tone?: ButtonTone
  loading?: boolean
  disabled?: boolean
  accessibilityHint?: string
}

export function Button({
  label,
  onPress,
  tone = 'primary',
  loading = false,
  disabled = false,
  accessibilityHint,
}: ButtonProps) {
  const accent = useRoleAccent()
  const ui = useT('ui')
  const inactive = disabled || loading
  const palette =
    tone === 'primary'
      ? { bg: accent, fg: colors.paper, border: accent }
      : tone === 'destructive'
        ? { bg: colors.bad, fg: colors.paper, border: colors.bad }
        : { bg: colors.paper, fg: accent, border: colors.line }
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint={accessibilityHint}
      accessibilityState={{ disabled: inactive, busy: loading }}
      disabled={inactive}
      onPress={onPress}
      testID="button"
      style={({ pressed }) => [
        styles.base,
        { backgroundColor: palette.bg, borderColor: palette.border },
        pressed && styles.pressed,
        inactive && styles.inactive,
      ]}
    >
      <View style={styles.row}>
        {loading ? (
          <ActivityIndicator testID="button-spinner" color={palette.fg} accessibilityLabel={ui('loading')} />
        ) : null}
        <Text variant="label" weight="semibold" style={{ color: palette.fg }}>
          {label}
        </Text>
      </View>
    </Pressable>
  )
}

const styles = StyleSheet.create({
  base: {
    minHeight: sizes.control,
    borderRadius: radii.control,
    borderWidth: 1,
    paddingHorizontal: 16,
    justifyContent: 'center',
    alignItems: 'center',
  },
  row: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  pressed: { opacity: 0.85 },
  inactive: { opacity: 0.55 },
})
