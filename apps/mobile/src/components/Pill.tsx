import { StyleSheet, View } from 'react-native'
import type { StatusKey } from '@shared/types/status'
import { colors, radii, status } from '../theme'
import { Text } from '../ui'

const PALETTE: Record<StatusKey, { fg: string; bg: string }> = {
  good: { fg: status.good.color, bg: status.good.tint },
  warn: { fg: status.warn.color, bg: status.warn.tint },
  bad: { fg: status.bad.color, bg: status.bad.tint },
  neutral: { fg: colors.ink2, bg: colors.paper2 },
}

/** A short status label in the web's four status colours. The word is the signal; the colour only backs it up. */
export function Pill({ tone, children }: { tone: StatusKey; children: string }) {
  const p = PALETTE[tone]
  return (
    <View style={[styles.pill, { backgroundColor: p.bg }]}>
      <Text variant="caption" weight="semibold" style={{ color: p.fg }}>
        {children}
      </Text>
    </View>
  )
}

const styles = StyleSheet.create({
  pill: { alignSelf: 'flex-start', borderRadius: radii.control, paddingHorizontal: 8, paddingVertical: 4 },
})
