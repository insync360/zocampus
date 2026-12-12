import { useState } from 'react'
import { StyleSheet, useWindowDimensions, View, type LayoutChangeEvent } from 'react-native'
import Svg, { Defs, RadialGradient, Rect, Stop } from 'react-native-svg'
import { pColors } from '../../parentTheme'

/**
 * `.ambient-canvas`: four soft colour washes on the surface colour. Each is a CSS `radial-gradient(at x% y%, colour 0,
 * transparent n%)`, an ellipse sized to the farthest corner: radii √2 × the distance to the farther side, on each axis.
 */
const WASHES = [
  { x: 0.12, y: 0.06, rgb: '174,158,255', alpha: 0.32, stop: 0.52 },
  { x: 0.92, y: 0.14, rgb: '255,181,152', alpha: 0.36, stop: 0.48 },
  { x: 0.8, y: 0.72, rgb: '230,222,255', alpha: 0.45, stop: 0.55 },
  { x: 0.15, y: 0.88, rgb: '255,219,206', alpha: 0.35, stop: 0.5 },
] as const

/** The washes for a box of this size (exported for tests). */
export function washGeometry(width: number, height: number) {
  return WASHES.map((w) => ({
    ...w,
    cx: w.x * width,
    cy: w.y * height,
    rx: Math.SQRT2 * Math.max(w.x, 1 - w.x) * width,
    ry: Math.SQRT2 * Math.max(w.y, 1 - w.y) * height,
  }))
}

/**
 * The ambient background, filling its parent behind the content (absolute, not touchable, hidden from TalkBack).
 * Drawn with react-native-svg radial gradients; until it is laid out it takes the window's size.
 */
export function AmbientBackground() {
  const win = useWindowDimensions()
  const [size, setSize] = useState<{ width: number; height: number } | null>(null)
  const { width, height } = size ?? win
  const onLayout = (e: LayoutChangeEvent) => {
    const { width: w, height: h } = e.nativeEvent.layout
    if (w > 0 && h > 0 && (w !== size?.width || h !== size?.height)) setSize({ width: w, height: h })
  }
  return (
    <View
      pointerEvents="none"
      accessible={false}
      importantForAccessibility="no-hide-descendants"
      accessibilityElementsHidden
      style={[StyleSheet.absoluteFill, { backgroundColor: pColors.surface }]}
      onLayout={onLayout}
      testID="ambient-background"
    >
      <Svg width={width} height={height}>
        <Defs>
          {washGeometry(width, height).map((w, i) => (
            <RadialGradient
              key={i}
              id={`wash${i}`}
              gradientUnits="userSpaceOnUse"
              cx={w.cx}
              cy={w.cy}
              fx={w.cx}
              fy={w.cy}
              rx={w.rx}
              ry={w.ry}
            >
              <Stop offset={0} stopColor={`rgb(${w.rgb})`} stopOpacity={w.alpha} />
              <Stop offset={w.stop} stopColor={`rgb(${w.rgb})`} stopOpacity={0} />
            </RadialGradient>
          ))}
        </Defs>
        {WASHES.map((_, i) => (
          <Rect key={i} x={0} y={0} width={width} height={height} fill={`url(#wash${i})`} />
        ))}
      </Svg>
    </View>
  )
}
