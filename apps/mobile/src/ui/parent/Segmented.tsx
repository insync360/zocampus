import { Pressable, StyleSheet, View } from 'react-native'
import { pColors, pRadii, pShadow, pSizes, pSpace } from '../../parentTheme'
import type { TabItem } from '../Tabs'
import { PText } from './PText'

export interface SegmentedTabsProps<K extends string> {
  tabs: ReadonlyArray<TabItem<K>>
  active: K
  onChange: (key: K) => void
  /** Spoken name of the tab list ("Learning sections"). */
  accessibilityLabel?: string
}

/**
 * The segmented pill tabs (Learning's Homework / Marks / Timetable, the Inbox's tabs): a white rounded-full track,
 * the selected tab filled inverse-surface. Same props as the kit's Tabs, so a screen can swap one for the other. Each
 * tab shares the width equally and is a 48 dp target; at a large font a label wraps inside its segment.
 */
export function SegmentedTabs<K extends string>({ tabs, active, onChange, accessibilityLabel }: SegmentedTabsProps<K>) {
  return (
    <View accessibilityRole="tablist" accessibilityLabel={accessibilityLabel} style={[styles.track, pShadow.soft]}>
      {tabs.map((t) => {
        const selected = t.key === active
        const label = t.count ? `${t.label}, ${t.count}` : t.label
        return (
          <Pressable
            key={t.key}
            accessibilityRole="tab"
            accessibilityLabel={label}
            accessibilityState={{ selected }}
            onPress={() => onChange(t.key)}
            style={[styles.tab, selected && styles.selected]}
          >
            <PText
              variant="label"
              style={[styles.label, { color: selected ? pColors.inverseOnSurface : pColors.onSurfaceVariant }]}
            >
              {label}
            </PText>
          </Pressable>
        )
      })}
    </View>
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
  selected: { backgroundColor: pColors.inverseSurface },
  label: { textAlign: 'center' },
})
