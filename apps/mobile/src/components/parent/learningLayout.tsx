// The parent Learning tab's frame and shared pieces (learning / marks / timetable exports): the ambient page, the tab
// body's scroller style, the fetch time a tab reports to the title line, and the empty state in the new look.
import { useEffect, type ReactNode } from 'react'
import { StyleSheet, View, type ViewStyle } from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import { pSpace, type PTone } from '../../parentTheme'
import { AmbientBackground, GlassCard, PText, useBottomSpace } from '../../ui/parent'

/** A tab reports when its data was fetched (a query's `dataUpdatedAt`, 0 before the first answer) for the title line. */
export type LearningUpdatedAt = (updatedAt: number) => void

/** Calls `onUpdatedAt` whenever the tab's fetch time changes. */
export function useReportUpdatedAt(onUpdatedAt: LearningUpdatedAt | undefined, at: number) {
  useEffect(() => {
    onUpdatedAt?.(at)
  }, [onUpdatedAt, at])
}

/** The ambient page and the top and side safe areas; the top sits above the tab body, which clears the floating bar. */
export function LearningFrame({ children }: { children: ReactNode }) {
  return (
    <View style={styles.root}>
      <AmbientBackground />
      <SafeAreaView style={styles.safe} edges={['top', 'left', 'right']}>
        {children}
      </SafeAreaView>
    </View>
  )
}

/** A Learning scroller's content style: the page margin, the export's 20 dp column gap, room for the tab bar. */
export function useLearningContent(gap: number = pSpace.xl): ViewStyle {
  const bottom = useBottomSpace()
  return { paddingHorizontal: pSpace.page, paddingTop: pSpace.xs, paddingBottom: bottom, gap, flexGrow: 1 }
}

/** An empty or not-yet state in a glass card: a title spoken as a header and a line under it. */
export function LearningEmpty({ title, description }: { title: string; description?: string }) {
  return (
    <GlassCard style={styles.empty}>
      <PText variant="titleLg" accessibilityRole="header">
        {title}
      </PText>
      {description ? (
        <PText variant="body" tone="variant">
          {description}
        </PText>
      ) : null}
    </GlassCard>
  )
}

const SUBJECT_TONES: readonly PTone[] = ['warn', 'info', 'good']

/**
 * The colour of a subject's pill in the homework list (the export gives subjects different pills). Stable for a subject
 * id; the subject's name is the meaning, the colour only tells rows apart.
 */
export function subjectTone(subjectId: string): PTone {
  let h = 0
  for (let i = 0; i < subjectId.length; i += 1) h = (h * 31 + subjectId.charCodeAt(i)) >>> 0
  return SUBJECT_TONES[h % SUBJECT_TONES.length] ?? 'info'
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  safe: { flex: 1, backgroundColor: 'transparent' },
  empty: { gap: pSpace.sm },
})
