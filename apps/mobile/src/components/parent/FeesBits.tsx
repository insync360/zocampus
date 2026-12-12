// Small pieces the Fees tab, the pay sheet and the payment card share, in the parent redesign's look (fees design):
// the status pill, the info tile, the empty state and the due pill's words.
import type { ReactNode } from 'react'
import { StyleSheet, View } from 'react-native'
import type { DuePill } from '../../data/fees'
import type { TFunction } from '../../i18n'
import { pColors, pRadii, pSizes, pSpace } from '../../parentTheme'
import { GlassCard, iconFor, PText, StatusPill } from '../../ui/parent'

/** A status pill: good, warn or bad, never a section background. `pill-<tone>` lets tests find its tone. */
export function FeesPill({ tone, label }: { tone: 'good' | 'warn' | 'bad'; label: string }) {
  return (
    <View testID={`pill-${tone}`}>
      <StatusPill tone={tone} label={label} />
    </View>
  )
}

/** The due pill's words: overdue, due today, due in N days. */
export function pillLabel(pill: DuePill, t: TFunction, c: TFunction): string {
  if (pill.kind === 'overdue') return c('fee.overdue')
  if (pill.kind === 'today') return t('fees.dueToday')
  return t('fees.dueIn', { count: pill.days })
}

/** The design's info tile: surface-container-low, an info glyph in primary, body-sm text. */
export function FeesNote({ children, testID }: { children: ReactNode; testID?: string }) {
  const Info = iconFor('info')
  return (
    <View style={styles.note} testID={testID}>
      <View style={styles.noteIcon}>
        <Info color={pColors.primary} size={pSizes.iconSm} strokeWidth={2} />
      </View>
      <View style={styles.noteText}>{children}</View>
    </View>
  )
}

/** "No payments yet" and "not available": a quiet glass card, title over body. */
export function FeesEmpty({ title, description }: { title: string; description: string }) {
  return (
    <GlassCard style={styles.empty}>
      <PText variant="title" accessibilityRole="header">
        {title}
      </PText>
      <PText variant="bodySm" tone="variant">
        {description}
      </PText>
    </GlassCard>
  )
}

const styles = StyleSheet.create({
  note: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: pSpace.sm,
    padding: pSpace.md,
    borderRadius: pRadii.md,
    backgroundColor: pColors.surfaceContainerLow,
  },
  noteIcon: { paddingTop: 1 },
  noteText: { flex: 1, gap: pSpace.xs },
  empty: { gap: pSpace.xs },
})
