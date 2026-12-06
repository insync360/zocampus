import type { ReactNode } from 'react'
import { ScrollView, StyleSheet, View } from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import { colors } from '../theme'

export interface ScreenProps {
  children: ReactNode
  /** Scroll the content (default). Set false for screens that own a list. */
  scroll?: boolean
}

/** Paper2 background, safe-area insets and the web app's 16px phone gutter. */
export function Screen({ children, scroll = true }: ScreenProps) {
  return (
    <SafeAreaView style={styles.root} edges={['top', 'left', 'right']}>
      {scroll ? (
        <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled" automaticallyAdjustKeyboardInsets>
          {children}
        </ScrollView>
      ) : (
        <View style={styles.content}>{children}</View>
      )}
    </SafeAreaView>
  )
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.paper2 },
  content: { padding: 16, gap: 16, flexGrow: 1 },
})
