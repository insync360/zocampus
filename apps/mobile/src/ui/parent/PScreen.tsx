import { createContext, useContext, type ReactNode } from 'react'
import {
  FlatList,
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  StyleSheet,
  View,
  type FlatListProps,
  type ScrollViewInstance,
} from 'react-native'
import { SafeAreaInsetsContext, SafeAreaView } from 'react-native-safe-area-context'
import { pSpace } from '../../parentTheme'
import { AmbientBackground } from './Ambient'
import { useScrollTopOnBlur } from './useScrollTopOnBlur'

/**
 * How much of the bottom edge the floating tab bar covers (its height, its margin and the safe-area inset), set by the
 * parent tab layout for the focused route. 0 outside the layout (sign-in) and on its routes that hide the bar (Profile,
 * Privacy): a screen then keeps only the safe-area inset free.
 */
export const TabBarSpaceContext = createContext(0)

/** The bottom padding a parent screen's content needs so its last item can scroll clear of the tab bar. */
export function useBottomSpace(): number {
  const bar = useContext(TabBarSpaceContext)
  const insets = useInsetsOrZero()
  return (bar > 0 ? bar : insets.bottom) + pSpace.section
}

/** The safe-area insets, or none outside a SafeAreaProvider (a screen rendered on its own in a test). */
export function useInsetsOrZero() {
  return useContext(SafeAreaInsetsContext) ?? { top: 0, bottom: 0, left: 0, right: 0 }
}

export interface PScreenProps {
  children: ReactNode
  /** Above the content and scrolling with it: a tab screen's ParentHeader, or a sub-screen's PBackHeader. */
  header?: ReactNode
  /** Scroll the content (default). Set false for a screen that owns its own list or scroller. */
  scroll?: boolean
  /** Space between top-level blocks: gutter-xl (20) by default, as the export's main column. */
  gap?: number
  /**
   * The screen has fields (sign-in, the code): on Android its scroller is padded up by the keyboard. Off by default, as
   * the padding listens to the keyboard wherever the screen is mounted, a background tab included.
   */
  keyboardAware?: boolean
}

/**
 * A parent screen: the ambient background, the top and side safe areas, the 20 dp page margin, and bottom padding that
 * clears the floating tab bar. Same shape as the kit's Screen, so a screen can swap one for the other.
 */
export function PScreen({ children, header, scroll = true, gap = pSpace.xl, keyboardAware = false }: PScreenProps) {
  const bottom = useBottomSpace()
  // Back at the top whenever the screen is left; its own tab tapped again scrolls it up.
  const scrollRef = useScrollTopOnBlur<ScrollViewInstance>()
  const scroller = (
    <ScrollView
      ref={scrollRef}
      testID="parent-screen-scroll"
      contentContainerStyle={[styles.content, { gap, paddingBottom: bottom }]}
      keyboardShouldPersistTaps="handled"
      automaticallyAdjustKeyboardInsets
    >
      {header}
      {children}
    </ScrollView>
  )
  return (
    <View style={styles.root}>
      <AmbientBackground />
      <SafeAreaView style={styles.safe} edges={['top', 'left', 'right']}>
        {scroll && keyboardAware ? (
          // Android draws the app edge to edge, so the window no longer shrinks for the keyboard (and iOS's
          // automaticallyAdjustKeyboardInsets does nothing there): the scroller is padded up by the keyboard instead, so
          // a field near the bottom (the phone number, the code) stays above it. iOS keeps its own inset adjustment.
          <KeyboardAvoidingView
            testID="parent-screen-keyboard"
            behavior={Platform.OS === 'android' ? 'padding' : undefined}
            style={styles.fixed}
          >
            {scroller}
          </KeyboardAvoidingView>
        ) : scroll ? (
          scroller
        ) : (
          <View style={[styles.content, styles.fixed, { gap, paddingBottom: bottom }]}>
            {header}
            {children}
          </View>
        )}
      </SafeAreaView>
    </View>
  )
}

export interface PListScreenProps<T> extends Omit<
  FlatListProps<T>,
  'ListHeaderComponent' | 'ListFooterComponent' | 'contentContainerStyle' | 'style'
> {
  /** Everything above the rows (title, tabs, filters). It scrolls with them. */
  top: ReactNode
  /** Above `top`: the screen's ParentHeader. */
  header?: ReactNode
  bottom?: ReactNode
  rowGap?: number
  /** Sheets and other overlays kept mounted beside the list. */
  children?: ReactNode
}

/** The kit's ListScreen (a virtualised list under a header) on the ambient background, clear of the tab bar. */
export function PListScreen<T>({ top, header, bottom, rowGap = 12, children, ...list }: PListScreenProps<T>) {
  const space = useBottomSpace()
  const listRef = useScrollTopOnBlur<FlatList<T>>()
  return (
    <View style={styles.root}>
      <AmbientBackground />
      <SafeAreaView style={styles.safe} edges={['top', 'left', 'right']}>
        <FlatList
          {...list}
          ref={listRef}
          ListHeaderComponent={
            <View style={styles.top}>
              {header}
              {top}
            </View>
          }
          ListFooterComponent={bottom ? <View style={styles.bottom}>{bottom}</View> : undefined}
          contentContainerStyle={[styles.listContent, { gap: rowGap, paddingBottom: space }]}
          keyboardShouldPersistTaps="handled"
          automaticallyAdjustKeyboardInsets
        />
        {children}
      </SafeAreaView>
    </View>
  )
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  safe: { flex: 1, backgroundColor: 'transparent' },
  content: { paddingHorizontal: pSpace.page, paddingTop: pSpace.sm, flexGrow: 1 },
  fixed: { flex: 1 },
  listContent: { paddingHorizontal: pSpace.page, paddingTop: pSpace.sm, flexGrow: 1 },
  top: { gap: pSpace.lg },
  bottom: { gap: pSpace.md },
})
