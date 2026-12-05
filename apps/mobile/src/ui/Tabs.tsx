import { Pressable, ScrollView, StyleSheet, View } from 'react-native'
import { colors, sizes } from '../theme'
import { useRoleAccent } from './role'
import { Text } from './Text'

export interface TabItem<K extends string> {
  key: K
  label: string
  /** Shown after the label, e.g. an unread count. */
  count?: number
}

export interface TabsProps<K extends string> {
  tabs: ReadonlyArray<TabItem<K>>
  active: K
  onChange: (key: K) => void
}

/** Underline tabs in the role accent; scrolls sideways when they do not fit (as on the web, below lg). */
export function Tabs<K extends string>({ tabs, active, onChange }: TabsProps<K>) {
  const accent = useRoleAccent()
  return (
    <View style={styles.wrap}>
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        accessibilityRole="tablist"
        contentContainerStyle={styles.list}
      >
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
              style={[styles.tab, selected && { borderBottomColor: accent }]}
            >
              <Text variant="label" tone={selected ? 'accent' : 'ink3'} accent={accent}>
                {label}
              </Text>
            </Pressable>
          )
        })}
      </ScrollView>
    </View>
  )
}

const styles = StyleSheet.create({
  wrap: { borderBottomWidth: 1, borderBottomColor: colors.line },
  list: { gap: 20, paddingHorizontal: 16 },
  tab: { minHeight: sizes.control, justifyContent: 'center', borderBottomWidth: 3, borderBottomColor: 'transparent' },
})
