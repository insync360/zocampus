// The bottom tab bar's look, shared by the parent and staff layouts. Each tab is a 48 dp target, and its label follows
// the phone's font size up to 130%: six labels share a phone's width, so past that a word like "Attendance" would break
// mid-word. The bar grows with the label instead of clipping it. Each tab keeps its full name for TalkBack.
import type { BottomTabBarButtonProps, BottomTabNavigationOptions } from 'expo-router/tabs'
// The one deep import into expo-router: SDK 58 vendors React Navigation's elements inside expo-router, and
// @react-navigation/elements is not installed, so PlatformPressable (the navigator's own tab button, ripple included)
// has no public entry. The path is allowed by expo-router's "./build/*" export; recheck it on an SDK upgrade.
import { PlatformPressable } from 'expo-router/build/react-navigation/elements/index'
import type { ColorValue } from 'react-native'
import { colors, sizes, type Script } from '../theme'
import { Text } from './Text'

/** How far tab labels follow the system font size. */
export const TAB_LABEL_MAX_SCALE = 1.3
const LABEL_SIZE = 11
const LABEL_LINE = 14
/** The navigator's own bar height (UIKit tab bar) at the default font size. */
const BAR_HEIGHT = 49

/** The navigator's own button (ripple and all), with a declared 48 dp minimum. */
function TabButton({ style, ...props }: BottomTabBarButtonProps) {
  return <PlatformPressable {...props} style={[style, { minHeight: sizes.control }]} />
}

function TabLabel({ color, children, script }: { color: ColorValue; children: string; script: Script }) {
  return (
    <Text
      variant="caption"
      weight="semibold"
      script={script}
      maxFontSizeMultiplier={TAB_LABEL_MAX_SCALE}
      style={{ color, fontSize: LABEL_SIZE, lineHeight: LABEL_LINE, textAlign: 'center' }}
    >
      {children}
    </Text>
  )
}

/**
 * screenOptions for a role's Tabs. At the default font size the bar is the navigator's own; with a larger font it is
 * taller by the label's extra line height (the safe-area inset is added back, as the navigator would).
 */
export function tabBarOptions(opts: {
  accent: string
  script: Script
  fontScale: number
  bottomInset: number
}): BottomTabNavigationOptions {
  const scale = Math.min(Math.max(opts.fontScale, 1), TAB_LABEL_MAX_SCALE)
  const extra = Math.ceil(LABEL_LINE * (scale - 1))
  return {
    headerShown: false,
    tabBarActiveTintColor: opts.accent,
    tabBarInactiveTintColor: colors.ink3,
    tabBarStyle: {
      backgroundColor: colors.paper,
      borderTopColor: colors.line,
      ...(extra > 0 ? { height: BAR_HEIGHT + extra + opts.bottomInset } : null),
    },
    tabBarLabel: ({ color, children }) => (
      <TabLabel color={color} script={opts.script}>
        {children}
      </TabLabel>
    ),
    tabBarButton: TabButton,
    sceneStyle: { backgroundColor: colors.paper2 },
  }
}
