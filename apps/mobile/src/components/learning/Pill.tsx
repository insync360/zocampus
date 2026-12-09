import { StyleSheet, View } from 'react-native'
import type { StatusKey } from '@shared/types/status'
import { colors, radii, status } from '../../theme'
import { Text } from '../../ui'

const TONE: Record<StatusKey, { fg: string; bg: string }> = {
  good: { fg: status.good.color, bg: status.good.tint },
  warn: { fg: status.warn.color, bg: status.warn.tint },
  bad: { fg: status.bad.color, bg: status.bad.tint },
  neutral: { fg: colors.ink2, bg: colors.paper2 },
}

/** A status pill (the web's StatusPill): colour and the word, never colour alone. */
export function Pill({ variant, label }: { variant: StatusKey; label: string }) {
  const tone = TONE[variant]
  return (
    <View style={[styles.pill, { backgroundColor: tone.bg, borderColor: tone.fg }]}>
      <Text variant="caption" weight="bold" style={{ color: tone.fg }}>
        {label}
      </Text>
    </View>
  )
}

const styles = StyleSheet.create({
  pill: {
    alignSelf: 'flex-start',
    borderWidth: 1,
    borderRadius: radii.control,
    paddingHorizontal: 8,
    paddingVertical: 2,
  },
})
