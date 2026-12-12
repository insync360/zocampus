import { useCallback, useEffect, useRef, type ReactNode } from 'react'
import {
  Keyboard,
  KeyboardAvoidingView,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  TextInput,
  View,
  type LayoutChangeEvent,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  type ScrollViewInstance,
  type StyleProp,
  type ViewStyle,
} from 'react-native'
import { useT } from '../../i18n'
import { isLocked, useLock } from '../../lock/lockStore'
import { pColors, pRadii, pSizes, pSpace } from '../../parentTheme'
import { IconButton } from './Buttons'
import { iconFor } from './icons'
import { PText } from './PText'
import { useInsetsOrZero } from './PScreen'

export interface PSheetProps {
  visible: boolean
  onClose: () => void
  title: string
  children: ReactNode
}

/**
 * The parent bottom sheet: the kit's Sheet (same lock rule, same scrim and close behaviour) in the new look: surface
 * colour, 28 dp top corners, a title-lg heading and a round close button.
 */
export function PSheet({ visible, onClose, title, children }: PSheetProps) {
  // A sheet is its own Android window. The lock layer is a Modal shown later, so it stacks above a sheet that was
  // already open; a sheet asked for while locked would stack above the lock, so it waits until unlock (as Sheet does).
  const c = useT('common')
  const close = c('close')
  const insets = useInsetsOrZero()
  const locked = useLock(isLocked)
  const presented = useRef(false)
  const show = visible && (!locked || presented.current)
  presented.current = show
  return (
    <Modal visible={show} transparent animationType="slide" onRequestClose={onClose} statusBarTranslucent>
      {/* The app is edge to edge, so the keyboard covers the window instead of shrinking it: the sheet is padded up by
          the keyboard's height (only by what it overlaps, so a window that does shrink is padded by nothing) and its
          content, which scrolls, keeps the field being typed in above the keyboard. */}
      <KeyboardAvoidingView testID="parent-sheet-keyboard" behavior="padding" style={styles.avoid}>
        <Pressable accessibilityRole="button" accessibilityLabel={close} style={styles.scrim} onPress={onClose} />
        <View style={[styles.sheet, { paddingBottom: pSpace.section + insets.bottom }]} accessibilityViewIsModal>
          <View style={styles.handle} />
          <View style={styles.header}>
            <PText variant="titleLg" accessibilityRole="header" style={styles.title}>
              {title}
            </PText>
            <IconButton icon={iconFor('close')} label={close} onPress={onClose} />
          </View>
          {children}
        </View>
      </KeyboardAvoidingView>
    </Modal>
  )
}

/** Room kept between the field being typed in and the sheet's (or the keyboard's) edge. */
const REVEAL_MARGIN = 24

/**
 * The scrolling body of a sheet with fields in it. A second line of defence behind PSheet's KeyboardAvoidingView: a
 * sheet is its own Android window, and whether that window reports the keyboard (or shrinks for it) is up to the
 * device. Whenever this scroller gets shorter, or the keyboard is reported, it scrolls the field being typed in (if
 * it is in here) into view, so the field stays visible whichever way the sheet made room.
 */
export function PSheetScroll({
  children,
  contentContainerStyle,
}: {
  children: ReactNode
  contentContainerStyle?: StyleProp<ViewStyle>
}) {
  const scroll = useRef<ScrollViewInstance>(null)
  const height = useRef(0)
  const offset = useRef(0)

  const reveal = useCallback(() => {
    const input = TextInput.State?.currentlyFocusedInput?.()
    const inner = scroll.current?.getInnerViewRef?.()
    if (!input || !inner || height.current <= 0) return
    input.measureLayout(
      inner,
      (_x, y, _w, h) => {
        const visible = height.current
        if (y + h + REVEAL_MARGIN > offset.current + visible) {
          scroll.current?.scrollTo({ y: y + h + REVEAL_MARGIN - visible, animated: true })
        } else if (y - REVEAL_MARGIN < offset.current) {
          scroll.current?.scrollTo({ y: Math.max(0, y - REVEAL_MARGIN), animated: true })
        }
      },
      () => {},
    )
  }, [])

  useEffect(() => {
    const sub = Keyboard.addListener('keyboardDidShow', () => reveal())
    return () => sub.remove()
  }, [reveal])

  const onLayout = useCallback(
    (e: LayoutChangeEvent) => {
      const h = e.nativeEvent.layout.height
      const shrank = height.current > 0 && h < height.current
      height.current = h
      if (shrank) reveal()
    },
    [reveal],
  )
  const onScroll = useCallback((e: NativeSyntheticEvent<NativeScrollEvent>) => {
    offset.current = e.nativeEvent.contentOffset.y
  }, [])

  return (
    <ScrollView
      ref={scroll}
      testID="parent-sheet-scroll"
      keyboardShouldPersistTaps="handled"
      contentContainerStyle={contentContainerStyle}
      onLayout={onLayout}
      onScroll={onScroll}
      scrollEventThrottle={64}
    >
      {children}
    </ScrollView>
  )
}

const styles = StyleSheet.create({
  avoid: { flex: 1 },
  scrim: { flex: 1, minHeight: pSizes.control, backgroundColor: pColors.scrim },
  sheet: {
    backgroundColor: pColors.surface,
    borderTopLeftRadius: pRadii.xxxl,
    borderTopRightRadius: pRadii.xxxl,
    paddingHorizontal: pSpace.page,
    paddingTop: pSpace.md,
    maxHeight: '92%',
    // With the keyboard up the sheet gives way (its scroller shrinks) rather than running under the keyboard.
    flexShrink: 1,
  },
  handle: {
    alignSelf: 'center',
    width: 36,
    height: 4,
    borderRadius: 2,
    backgroundColor: pColors.outlineVariant,
    marginBottom: pSpace.md,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: pSpace.md,
    marginBottom: pSpace.lg,
  },
  title: { flex: 1 },
})
