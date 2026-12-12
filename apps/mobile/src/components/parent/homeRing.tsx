import { StyleSheet, View } from 'react-native'
import Svg, { Circle, Defs, LinearGradient, Stop } from 'react-native-svg'
import { pColors } from '../../parentTheme'
import { PText } from '../../ui/parent'

const R = 42
const STROKE = 9
const CIRCUMFERENCE = 2 * Math.PI * R

export type RingTone = 'good' | 'warn' | 'bad' | 'none'

/** The arc's gradient (start → end) and its soft halo, per attendance band: colour means the band, as the pill does. */
const RING: Record<RingTone, { from: string; to: string; halo: string; track: string }> = {
  good: { from: '#8BC34A', to: pColors.secondary, halo: '#F1F9E4', track: '#E2F0CC' },
  warn: { from: '#F0A04B', to: pColors.tertiary, halo: '#FFF4EC', track: '#FBE3D4' },
  bad: { from: '#F0645A', to: pColors.error, halo: '#FFF1EF', track: '#FADAD6' },
  none: {
    from: pColors.primaryContainer,
    to: pColors.primary,
    halo: pColors.surfaceContainerLow,
    track: pColors.primaryTrack,
  },
}

/** How much of the ring's circumference stays undrawn for a percentage (0–100; none drawn without one). */
export function ringOffset(pct: number | null): number {
  const p = pct == null ? 0 : Math.min(Math.max(pct, 0), 100)
  return CIRCUMFERENCE * (1 - p / 100)
}

/** Where the arc ends, in the (unrotated) 100×100 box: the end marker sits there. */
export function ringEnd(pct: number): { x: number; y: number } {
  const a = (Math.min(Math.max(pct, 0), 100) / 100) * 2 * Math.PI
  return { x: 50 + R * Math.cos(a), y: 50 + R * Math.sin(a) }
}

/**
 * The attendance ring: a gradient arc in the band's colour from 12 o'clock on a soft track, a halo disc behind the
 * figure, a white end marker, and the percentage (display) with a caption in the middle. Spoken once, as
 * `accessibilityLabel`.
 */
export function AttendanceRing({
  pct,
  caption,
  accessibilityLabel,
  tone = 'none',
  size = 176,
}: {
  pct: number | null
  caption: string
  accessibilityLabel: string
  tone?: RingTone
  size?: number
}) {
  const c = RING[tone]
  const drawn = pct != null && pct > 0
  const end = drawn ? ringEnd(pct) : null
  const gradientId = `ring-${tone}`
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
        <Defs>
          <LinearGradient id={gradientId} x1="0" y1="0" x2="1" y2="1">
            <Stop offset="0" stopColor={c.from} />
            <Stop offset="1" stopColor={c.to} />
          </LinearGradient>
        </Defs>
        <Circle cx={50} cy={50} r={R - STROKE / 2 - 3} fill={c.halo} />
        <Circle cx={50} cy={50} r={R} fill="none" stroke={c.track} strokeWidth={STROKE} />
        {drawn ? (
          <Circle
            cx={50}
            cy={50}
            r={R}
            fill="none"
            stroke={`url(#${gradientId})`}
            strokeWidth={STROKE}
            strokeLinecap="round"
            strokeDasharray={`${CIRCUMFERENCE} ${CIRCUMFERENCE}`}
            strokeDashoffset={ringOffset(pct)}
          />
        ) : null}
        {end && pct! < 100 ? (
          <Circle cx={end.x} cy={end.y} r={STROKE / 2 - 1.5} fill="#FFFFFF" stroke={c.to} strokeWidth={1.5} />
        ) : null}
      </Svg>
      <View style={styles.centre} importantForAccessibility="no-hide-descendants">
        <PText variant="displayLg" tabular maxFontSizeMultiplier={1.2}>
          {pct == null ? '—' : `${pct}%`}
        </PText>
        <PText variant="label" tone="variant" maxFontSizeMultiplier={1.3} style={styles.caption}>
          {caption}
        </PText>
      </View>
    </View>
  )
}

const styles = StyleSheet.create({
  wrap: { alignItems: 'center', justifyContent: 'center', alignSelf: 'center' },
  // -rotate-90: the arc starts at the top.
  svg: { position: 'absolute', transform: [{ rotate: '-90deg' }] },
  centre: { alignItems: 'center', justifyContent: 'center', paddingHorizontal: 22 },
  caption: { textAlign: 'center' },
})
