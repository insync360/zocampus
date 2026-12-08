import { useRef, type ReactNode } from 'react'
import { Modal, Pressable, StyleSheet, View } from 'react-native'
import { useT } from '../i18n'
import { isLocked, useLock } from '../lock/lockStore'
import { colors, radii, sizes } from '../theme'
import { Text } from './Text'

export interface SheetProps {
  visible: boolean
  onClose: () => void
  title: string
  children: ReactNode
}

/** Bottom sheet: the phone version of the web app's SidePanel. */
export function Sheet({ visible, onClose, title, children }: SheetProps) {
  // A sheet is its own Android window. The lock layer is a Modal shown later, so it stacks above a sheet that was
  // already open; a sheet asked for while locked would stack above the lock, so it waits until unlock.
  const c = useT('common')
  const close = c('close')
  const locked = useLock(isLocked)
  const presented = useRef(false)
  const show = visible && (!locked || presented.current)
  presented.current = show
  return (
    <Modal visible={show} transparent animationType="slide" onRequestClose={onClose} statusBarTranslucent>
      <Pressable accessibilityRole="button" accessibilityLabel={close} style={styles.scrim} onPress={onClose} />
      <View style={styles.sheet} accessibilityViewIsModal>
        <View style={styles.handle} />
        <View style={styles.header}>
          <Text variant="heading" accessibilityRole="header" style={styles.title}>
            {title}
          </Text>
          <Pressable accessibilityRole="button" accessibilityLabel={close} onPress={onClose} style={styles.close}>
            <Text variant="label" tone="ink3">
              {close}
            </Text>
          </Pressable>
        </View>
        {children}
      </View>
    </Modal>
  )
}

const styles = StyleSheet.create({
  scrim: { flex: 1, minHeight: sizes.control, backgroundColor: 'rgba(20,33,61,0.45)' },
  sheet: {
    backgroundColor: colors.paper,
    borderTopLeftRadius: radii.panel,
    borderTopRightRadius: radii.panel,
    padding: 16,
    paddingBottom: 32,
    maxHeight: '92%',
  },
  handle: {
    alignSelf: 'center',
    width: 36,
    height: 4,
    borderRadius: 2,
    backgroundColor: colors.line,
    marginBottom: 12,
  },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 12 },
  title: { flex: 1 },
  // A 48 dp target of its own (it used to rely on a 12 dp hitSlop around a 20 dp label).
  close: { minHeight: sizes.control, minWidth: sizes.control, alignItems: 'flex-end', justifyContent: 'center' },
})
