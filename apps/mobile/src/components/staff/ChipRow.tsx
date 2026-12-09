// A row of filter chips (a filter or a class picker) that scrolls sideways; the picked one is filled in the role accent.
import { Pressable, ScrollView, StyleSheet } from 'react-native'
import { colors, sizes } from '../../theme'
import { Text, useRoleAccent } from '../../ui'

export interface Chip<K extends string> {
  key: K
  label: string
  /** The accessible name when it differs from the label (a count in the label, for one). */
  name?: string
}

export function ChipRow<K extends string>({
  label,
  chips,
  active,
  onChange,
}: {
  label: string
  chips: ReadonlyArray<Chip<K>>
  active: K
  onChange: (key: K) => void
}) {
  const accent = useRoleAccent()
  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      accessibilityLabel={label}
      contentContainerStyle={styles.row}
    >
      {chips.map((chip) => {
        const selected = chip.key === active
        return (
          <Pressable
            key={chip.key}
            accessibilityRole="button"
            accessibilityLabel={chip.name ?? chip.label}
            accessibilityState={{ selected }}
            onPress={() => onChange(chip.key)}
            style={[styles.chip, selected && { backgroundColor: accent, borderColor: accent }]}
          >
            <Text variant="label" style={{ color: selected ? colors.paper : colors.ink }}>
              {chip.label}
            </Text>
          </Pressable>
        )
      })}
    </ScrollView>
  )
}

const styles = StyleSheet.create({
  row: { gap: 8 },
  chip: {
    minHeight: sizes.control,
    justifyContent: 'center',
    paddingHorizontal: 16,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: colors.line,
    backgroundColor: colors.paper,
  },
})
