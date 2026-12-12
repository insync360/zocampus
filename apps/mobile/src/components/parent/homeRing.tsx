import { StyleSheet, View } from 'react-native'
import Svg, { Circle } from 'react-native-svg'
import { pColors } from '../../parentTheme'
import { PText } from '../../ui/parent'

const R = 40
const CIRCUMFERENCE = 2 * Math.PI * R

/** How much of the ring's circumference stays undrawn for a percentage (0–100; none drawn without one). */
export function ringOffset(pct: number | null): number {
  const p = pct == null ? 0 : Math.min(Math.max(pct, 0), 100)
  return CIRCUMFERENCE * (1 - p / 100)
}

/**
 * home_dashboard's attendance ring: an 11-wide primary-container arc on the primary track, from 12 o'clock, with the
 * percentage (headline) and a caption in the middle. Spoken once, as `accessibilityLabel`.
 */
export function AttendanceRing({
  pct,
  caption,
  accessibilityLabel,
  size = 112,
}: {
  pct: number | null
  caption: string
  accessibilityLabel: string
  size?: number
}) {
  return (
    <View
      style={[styles.wrap, { width: size, height: size }]}
      accessible
      accessibilityRole="progressbar"
      accessibilityLabel={accessibilityLabel}
      accessibilityValue={pct == null ? undefined : { min: 0, max: 100, now: pct }}
      testID="attendance-ring"
    >
      <Svg width={size} height={size} viewBox="0 0 100 100" style={styles.svg}>
        <Circle cx={50} cy={50} r={R} fill="none" stroke={pColors.primaryTrack} strokeWidth={11} />
        {pct != null && pct > 0 ? (
          <Circle
            cx={50}
            cy={50}
            r={R}
            fill="none"
            stroke={pColors.primaryContainer}
            strokeWidth={11}
            strokeLinecap="round"
            strokeDasharray={`${CIRCUMFERENCE} ${CIRCUMFERENCE}`}
            strokeDashoffset={ringOffset(pct)}
          />
        ) : null}
      </Svg>
      <View style={styles.centre} importantForAccessibility="no-hide-descendants">
        <PText variant="headline" tabular maxFontSizeMultiplier={1.3}>
          {pct == null ? '—' : `${pct}%`}
        </PText>
        <PText variant="labelSm" tone="variant" maxFontSizeMultiplier={1.3} style={styles.caption}>
          {caption}
        </PText>
      </View>
    </View>
  )
}

const styles = StyleSheet.create({
  wrap: { alignItems: 'center', justifyContent: 'center' },
  // -rotate-90: the arc starts at the top.
  svg: { position: 'absolute', transform: [{ rotate: '-90deg' }] },
  centre: { alignItems: 'center', justifyContent: 'center', paddingHorizontal: 14 },
  caption: { textAlign: 'center' },
})
