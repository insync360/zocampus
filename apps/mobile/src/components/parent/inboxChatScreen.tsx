// The parent's conversation screen (a teacher's thread, a query), laid out like a chat app: a fixed bar at the top
// (Back, the teacher or the query, the messaging-hours note), the bubbles scrolling under it, and the composer pinned
// to the bottom of the screen. Neither bar is inside the scroller, so Back and the box are always on screen.
//
// Android draws the app edge to edge, so the window does not shrink for the keyboard: a KeyboardAvoidingView pads the
// screen by the keyboard's height instead (it measures the overlap, so where the window does shrink it pads nothing)
// and the composer rides up on the keyboard. With the keyboard up the bar collapses to Back and the name and the box
// grows less, so a small phone still has the box above the keyboard.
//
// The latest message stays just above the composer: the scroller goes to its end when it gets shorter (the keyboard's
// padding has landed), after a send, and when the conversation grows while the reader is at (or near) the end. A
// reader who scrolled up to an older message is left there.
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import {
  Keyboard,
  KeyboardAvoidingView,
  ScrollView,
  StyleSheet,
  View,
  type LayoutChangeEvent,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  type ScrollViewInstance,
} from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import { pSpace } from '../../parentTheme'
import { AmbientBackground, TabBarSpaceContext } from '../../ui/parent'
import { useInsetsOrZero } from '../../ui/parent/PScreen'

/** How close to the end (dp) still counts as reading the latest messages. */
export const NEAR_END = 80

/** Scrolls the open conversation to its latest message (a no-op outside a chat screen). */
const ChatScrollContext = createContext<() => void>(() => {})
/** Whether the keyboard is up in the open conversation (the bar and the box are compact then). */
const ChatCompactContext = createContext(false)

/** What the composer calls once a message is sent, so the conversation shows it above the box. */
export function useScrollChatToEnd(): () => void {
  return useContext(ChatScrollContext)
}

/** Whether the conversation is compact (keyboard up): the composer caps its box lower. */
export function useChatCompact(): boolean {
  return useContext(ChatCompactContext)
}

/** Whether the on-screen keyboard is up. */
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

export function InboxChatScreen({
  head,
  children,
  composer,
}: {
  /** The fixed bar above the conversation: Back and who or what it is with; `compact` while the keyboard is up. */
  head: (compact: boolean) => ReactNode
  /** The bubbles. */
  children: ReactNode
  composer: ReactNode
}) {
  const scroll = useRef<ScrollViewInstance>(null)
  // At the end until the reader scrolls away from it (a conversation opens on its latest message).
  const nearEnd = useRef(true)
  // Set by a send, so the reply that grows the conversation is shown even if the reader had scrolled up.
  const justSent = useRef(false)
  const height = useRef(0)
  const keyboard = useKeyboardShown()
  const bar = useContext(TabBarSpaceContext)
  const insets = useInsetsOrZero()

  const toEnd = useCallback((animated = true) => {
    nearEnd.current = true
    scroll.current?.scrollToEnd({ animated })
  }, [])
  const afterSend = useCallback(() => {
    justSent.current = true
    toEnd()
  }, [toEnd])

  const onScroll = useCallback((e: NativeSyntheticEvent<NativeScrollEvent>) => {
    const { contentOffset, contentSize, layoutMeasurement } = e.nativeEvent
    nearEnd.current = contentSize.height - (contentOffset.y + layoutMeasurement.height) <= NEAR_END
  }, [])
  // The scroller got shorter: the keyboard's padding has been applied (it lands after keyboardDidShow), so the end is
  // now measured above the keyboard.
  const onLayout = useCallback(
    (e: LayoutChangeEvent) => {
      const h = e.nativeEvent.layout.height
      const shrank = height.current > 0 && h < height.current
      height.current = h
      if (shrank) toEnd()
    },
    [toEnd],
  )
  const onContentSizeChange = useCallback(() => {
    if (!nearEnd.current && !justSent.current) return
    justSent.current = false
    toEnd(false)
  }, [toEnd])

  // With the keyboard down the floating tab bar covers the bottom edge, so the composer keeps above it; the keyboard
  // hides the bar (FloatingTabBar), and the composer then sits right on the keyboard.
  const bottom = keyboard ? pSpace.sm : (bar > 0 ? bar : insets.bottom) + pSpace.sm
  return (
    <View style={styles.root}>
      <AmbientBackground />
      <SafeAreaView style={styles.safe} edges={['top', 'left', 'right']}>
        <KeyboardAvoidingView testID="inbox-chat-keyboard" behavior="padding" style={styles.flex}>
          <View testID="inbox-chat-head" style={styles.head}>
            {head(keyboard)}
          </View>
          <ScrollView
            ref={scroll}
            testID="inbox-chat-scroll"
            style={styles.flex}
            contentContainerStyle={styles.content}
            keyboardShouldPersistTaps="handled"
            onScroll={onScroll}
            scrollEventThrottle={64}
            onLayout={onLayout}
            onContentSizeChange={onContentSizeChange}
          >
            {children}
          </ScrollView>
          <View testID="inbox-chat-composer" style={[styles.composer, { paddingBottom: bottom }]}>
            <ChatCompactContext.Provider value={keyboard}>
              <ChatScrollContext.Provider value={afterSend}>{composer}</ChatScrollContext.Provider>
            </ChatCompactContext.Provider>
          </View>
        </KeyboardAvoidingView>
      </SafeAreaView>
    </View>
  )
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  safe: { flex: 1, backgroundColor: 'transparent' },
  flex: { flex: 1 },
  head: { paddingHorizontal: pSpace.page, paddingTop: pSpace.sm, paddingBottom: pSpace.sm, gap: pSpace.sm },
  content: { paddingHorizontal: pSpace.page, paddingTop: pSpace.xs, paddingBottom: pSpace.lg },
  composer: { paddingHorizontal: pSpace.page, paddingTop: pSpace.sm },
})
