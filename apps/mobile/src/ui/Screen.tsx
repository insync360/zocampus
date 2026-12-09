import type { ReactNode } from 'react'
import { FlatList, ScrollView, StyleSheet, View, type FlatListProps } from 'react-native'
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
        <ScrollView
          contentContainerStyle={styles.content}
          keyboardShouldPersistTaps="handled"
          automaticallyAdjustKeyboardInsets
        >
          {children}
        </ScrollView>
      ) : (
        <View style={styles.content}>{children}</View>
      )}
    </SafeAreaView>
  )
}

export interface ListScreenProps<T> extends Omit<
  FlatListProps<T>,
  'ListHeaderComponent' | 'ListFooterComponent' | 'contentContainerStyle' | 'style'
> {
  /** Everything above the rows (title, tabs, filters). It scrolls with them, as it would in a Screen. */
  top: ReactNode
  /** Everything below the rows. */
  bottom?: ReactNode
  /** Space between rows (the gap the list had in its Screen). */
  rowGap?: number
  /** Sheets and other overlays the screen keeps mounted beside its list. */
  children?: ReactNode
}

/**
 * A Screen whose content ends in a list that can pass 50 rows: the same look as a scrolling Screen, but the rows are a
 * virtualised FlatList (only what is near the screen is mounted). `top` and `bottom` are elements, not components, so
 * a search field in them keeps its focus while the list filters. Give it stable keys and memoised rows.
 */
export function ListScreen<T>({ top, bottom, rowGap = 12, children, ...list }: ListScreenProps<T>) {
  return (
    <SafeAreaView style={styles.root} edges={['top', 'left', 'right']}>
      <FlatList
        {...list}
        ListHeaderComponent={<View style={styles.top}>{top}</View>}
        ListFooterComponent={bottom ? <View style={styles.bottom}>{bottom}</View> : undefined}
        contentContainerStyle={[styles.listContent, { gap: rowGap }]}
        keyboardShouldPersistTaps="handled"
        automaticallyAdjustKeyboardInsets
      />
      {children}
    </SafeAreaView>
  )
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.paper2 },
  content: { padding: 16, gap: 16, flexGrow: 1 },
  listContent: { padding: 16, flexGrow: 1 },
  top: { gap: 12 },
  bottom: { gap: 12 },
})
