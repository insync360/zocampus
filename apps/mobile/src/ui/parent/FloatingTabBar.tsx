import type { LucideIcon } from 'lucide-react-native'
import type { BottomTabBarProps } from 'expo-router/tabs'
import { useEffect, useState } from 'react'
import { Keyboard, Pressable, StyleSheet, useWindowDimensions, View, type LayoutChangeEvent } from 'react-native'
import { pColors, pRadii, pShadow, pSizes, pSpace } from '../../parentTheme'
import { TAB_LABEL_MAX_SCALE } from '../tabBar'
import { PText } from './PText'

export interface FloatingTab {
  /** The route name in the Tabs layout ("index", "fees/index"). */
  name: string
  label: string
  icon: LucideIcon
  /** A red count on the icon (99+ above 99). */
  badge?: number
  /** Spoken label; defaults to `label`. Carry the badge in it ("Inbox, 3 unread"). */
  accessibilityLabel?: string
}

/** Whether the on-screen keyboard is up (the bar steps aside, as the navigator's tabBarHideOnKeyboard). */
function useKeyboardShown(): boolean {
  const [shown, setShown] = useState(false)
  useEffect(() => {
    const show = Keyboard.addListener('keyboardDidShow', () => setShown(true))
    const hide = Keyboard.addListener('keyboardDidHide', () => setShown(false))
    return () => {
      show.remove()
      hide.remove()
    }
  }, [])
  return shown
}

/** How far a tab label may shrink to fit its tab: a little only, so it stays readable. */
export const TAB_LABEL_MIN_SCALE = 0.85
/** Above this font scale a label that still doesn't fit may take a second line (it wraps; it never ends in "…"). */
export const TAB_LABEL_WRAP_FROM = 1.15

/** Lines a tab label may use at a font scale: one normally, two once the font is enlarged. */
export function tabLabelLines(fontScale: number): 1 | 2 {
  return fontScale > TAB_LABEL_WRAP_FROM ? 2 : 1
}

/** Gap between the bar and the bottom safe area (the export's bottom-4). */
export const BAR_MARGIN = pSpace.lg

export interface FloatingTabBarProps extends BottomTabBarProps {
  tabs: ReadonlyArray<FloatingTab>
  /** A route that is not in the bar but lights one of its tabs (Attendance lights Home). Others hide the bar. */
  lightsTab?: Readonly<Record<string, string>>
  /** The bar's own height once laid out, so screens can keep their last item clear of it. */
  onHeight?: (height: number) => void
}

/**
 * The floating rounded tab bar (`.glass-nav`): near-opaque white, the soft shadow, 16 dp from the sides and from the
 * bottom safe area, the active tab filled primary-container. Only `tabs` are drawn; a route outside them that isn't in
 * `lightsTab` (Profile, Privacy) hides the bar, and so does the keyboard. Each tab is a 48 dp button whose label
 * follows the font size up to 130%, then the bar grows rather than clips.
 */
export function FloatingTabBar({
  state,
  descriptors,
  emitter,
  navigateToTab,
  insets,
  tabs,
  lightsTab,
  onHeight,
}: FloatingTabBarProps) {
  const keyboard = useKeyboardShown()
  const labelLines = tabLabelLines(useWindowDimensions().fontScale)
  const focused = state.routes[state.index]
  const focusedName = focused ? (lightsTab?.[focused.name] ?? focused.name) : ''
  // Floating over the screen, it would ride up with the keyboard and cover a composer or a field: it steps aside.
  if (keyboard || !tabs.some((t) => t.name === focusedName)) return null
  const onLayout = (e: LayoutChangeEvent) => onHeight?.(Math.ceil(e.nativeEvent.layout.height))
  return (
    <View
      style={[styles.wrap, { bottom: insets.bottom + BAR_MARGIN }]}
      pointerEvents="box-none"
      onLayout={onLayout}
      testID="floating-tab-bar"
    >
      <View style={[styles.bar, pShadow.nav]}>
        {tabs.map((tab) => {
          const route = state.routes.find((r) => r.name === tab.name)
          if (!route) return null
          const selected = tab.name === focusedName
          const color = selected ? pColors.onPrimaryContainer : pColors.onSurfaceVariant
          const Icon = tab.icon
          const count = tab.badge && tab.badge > 0 ? (tab.badge > 99 ? '99+' : String(tab.badge)) : null
          const onPress = () => {
            // As the navigator's own bar: a tabPress listener may stop it; the focused tab does nothing.
            const event = emitter.emit({ type: 'tabPress', target: route.key, canPreventDefault: true })
            if (route.key !== focused?.key && !event.defaultPrevented) navigateToTab(route.key)
          }
          return (
            <Pressable
              key={route.key}
              accessibilityRole="button"
              accessibilityLabel={tab.accessibilityLabel ?? tab.label}
              accessibilityState={{ selected }}
              onPress={onPress}
              onLongPress={() => emitter.emit({ type: 'tabLongPress', target: route.key })}
              testID={descriptors[route.key]?.options.tabBarButtonTestID ?? `tab-${tab.name}`}
              style={({ pressed }) => [styles.tab, selected && styles.active, pressed && styles.pressed]}
            >
              <View>
                <Icon color={color} size={pSizes.icon} strokeWidth={selected ? 2.4 : 2} />
                {count ? (
                  <View style={styles.badge} accessible={false} importantForAccessibility="no-hide-descendants">
                    <PText variant="labelSm" maxFontSizeMultiplier={1} style={styles.badgeText} tabular>
                      {count}
                    </PText>
                  </View>
                ) : null}
              </View>
              <PText
                variant="labelSm"
                numberOfLines={labelLines}
                // A long Indic label on a narrow phone (ಇನ್‌ಬಾಕ್ಸ್ is ~72 dp of a 69 dp tab at 360 dp) shrinks a little
                // (to 85%) to fit; at an enlarged font it may also wrap to a second line, rather than end in "…".
                adjustsFontSizeToFit
                minimumFontScale={TAB_LABEL_MIN_SCALE}
                maxFontSizeMultiplier={TAB_LABEL_MAX_SCALE}
                style={[styles.label, { color }]}
              >
                {tab.label}
              </PText>
            </Pressable>
          )
        })}
      </View>
    </View>
  )
}

const styles = StyleSheet.create({
  wrap: { position: 'absolute', left: pSpace.lg, right: pSpace.lg, alignItems: 'center' },
  bar: {
    flexDirection: 'row',
    width: '100%',
    maxWidth: 384,
    gap: pSpace.xs,
    padding: pSpace.xs,
    borderRadius: pRadii.full,
    backgroundColor: pColors.glassNav,
  },
  tab: {
    flex: 1,
    minHeight: pSizes.control + 8,
    paddingVertical: pSpace.sm,
    paddingHorizontal: pSpace.xs,
    borderRadius: pRadii.full,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 2,
  },
  active: { backgroundColor: pColors.primaryContainer },
  pressed: { opacity: 0.85 },
  label: { textAlign: 'center' },
  badge: {
    position: 'absolute',
    top: -6,
    right: -12,
    minWidth: 16,
    height: 16,
    paddingHorizontal: 4,
    borderRadius: 8,
    backgroundColor: pColors.error,
    alignItems: 'center',
    justifyContent: 'center',
  },
  badgeText: { color: pColors.onError, fontSize: 10, lineHeight: 12 },
})
