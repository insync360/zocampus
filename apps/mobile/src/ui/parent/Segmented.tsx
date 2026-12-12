import { Pressable, ScrollView, StyleSheet, View } from 'react-native'
import { pColors, pRadii, pShadow, pSizes, pSpace } from '../../parentTheme'
import type { TabItem } from '../Tabs'
import { PText } from './PText'

export interface SegmentedTabsProps<K extends string> {
  tabs: ReadonlyArray<TabItem<K>>
  active: K
  onChange: (key: K) => void
  /** Spoken name of the tab list ("Learning sections"). */
  accessibilityLabel?: string
  /**
   * Optional: the same pill strip in a sideways ScrollView, each segment as wide as its label (never broken
   * mid-word). For strips with many or long labels (the Inbox's four tabs in Kannada or Telugu with counts). Off by
   * default: the segments share the width equally.
   */
  scrollable?: boolean
}

/**
 * The segmented pill tabs (Learning's Homework / Marks / Timetable, the Inbox's tabs): a white rounded-full track,
 * the selected tab filled inverse-surface. Same props as the kit's Tabs, so a screen can swap one for the other. Each
 * tab shares the width equally and is a 48 dp target; at a large font a label wraps inside its segment (or, with
 * `scrollable`, the strip scrolls sideways and no label wraps).
 */
export function SegmentedTabs<K extends string>({
  tabs,
  active,
  onChange,
  accessibilityLabel,
  scrollable = false,
}: SegmentedTabsProps<K>) {
  const items = tabs.map((t) => {
    const selected = t.key === active
    const label = t.count ? `${t.label}, ${t.count}` : t.label
    return (
      <Pressable
        key={t.key}
        accessibilityRole="tab"
        accessibilityLabel={label}
        accessibilityState={{ selected }}
        onPress={() => onChange(t.key)}
        style={[styles.tab, scrollable && styles.tabFit, selected && styles.selected]}
      >
        <PText
          variant="label"
          style={[styles.label, { color: selected ? pColors.inverseOnSurface : pColors.onSurfaceVariant }]}
        >
          {label}
        </PText>
      </Pressable>
    )
  })
  const track = (
    <View
      accessibilityRole="tablist"
      accessibilityLabel={accessibilityLabel}
      style={[styles.track, pShadow.soft, scrollable && styles.trackFit]}
    >
      {items}
    </View>
  )
  if (!scrollable) return track
  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      testID="segmented-scroll"
      // Room for the track's soft shadow, which a ScrollView would otherwise clip.
      contentContainerStyle={styles.scroll}
    >
      {track}
    </ScrollView>
  )
}

const styles = StyleSheet.create({
  track: {
    flexDirection: 'row',
    gap: pSpace.xs,
    padding: pSpace.xs,
    borderRadius: pRadii.full,
    backgroundColor: 'rgba(255,255,255,0.8)',
  },
  tab: {
    flex: 1,
    minHeight: pSizes.control,
    paddingHorizontal: pSpace.sm,
    borderRadius: pRadii.full,
    alignItems: 'center',
    justifyContent: 'center',
  },
  // Scrollable: each segment as wide as its label, the track as wide as its segments.
  tabFit: { flex: 0, paddingHorizontal: pSpace.lg },
  trackFit: { alignSelf: 'flex-start' },
  scroll: { paddingVertical: 2 },
  selected: { backgroundColor: pColors.inverseSurface },
  label: { textAlign: 'center' },
})
