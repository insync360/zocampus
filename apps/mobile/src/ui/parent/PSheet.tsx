import { useRef, type ReactNode } from 'react'
import { Modal, Pressable, StyleSheet, View } from 'react-native'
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
    </Modal>
  )
}

const styles = StyleSheet.create({
  scrim: { flex: 1, minHeight: pSizes.control, backgroundColor: pColors.scrim },
  sheet: {
    backgroundColor: pColors.surface,
    borderTopLeftRadius: pRadii.xxxl,
    borderTopRightRadius: pRadii.xxxl,
    paddingHorizontal: pSpace.page,
    paddingTop: pSpace.md,
    maxHeight: '92%',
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
