import { useState } from 'react'
import { Pressable, StyleSheet } from 'react-native'
import { useChildren, useSelectedChild } from '../data/children'
import { useT } from '../i18n'
import { colors, radii, sizes } from '../theme'
import { ListRow, Sheet, Text, useRoleAccent } from '../ui'

/**
 * The header's child switcher: the selected child's name, which opens a sheet listing every child. Shown only to a
 * parent with more than one child.
 */
export function ChildSwitcher() {
  const t = useT('shell')
  const accent = useRoleAccent()
  const { children } = useChildren()
  const { child, select } = useSelectedChild()
  const [open, setOpen] = useState(false)
  if (children.length < 2 || !child) return null

  return (
    <>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={t('viewingChild', { child: child.name })}
        onPress={() => setOpen(true)}
        hitSlop={sizes.hitSlop}
        style={[styles.chip, { borderColor: accent }]}
      >
        <Text variant="label" tone="accent" accent={accent}>
          {child.name}
        </Text>
        <Text variant="label" tone="accent" accent={accent} accessible={false}>
          {' ▾'}
        </Text>
      </Pressable>
      <Sheet visible={open} onClose={() => setOpen(false)} title={t('yourChildren')}>
        {children.map((c) => {
          const selected = c.id === child.id
          const label = [c.name, c.sectionLabel, selected ? t('selected') : null].filter(Boolean).join(', ')
          return (
            <ListRow
              key={c.id}
              title={c.name}
              subtitle={c.sectionLabel ?? undefined}
              accessibilityLabel={label}
              trailing={
                selected ? (
                  <Text variant="caption" tone="accent" accent={accent}>
                    {t('selected')}
                  </Text>
                ) : undefined
              }
              onPress={() => {
                select(c.id)
                setOpen(false)
              }}
            />
          )
        })}
      </Sheet>
    </>
  )
}

const styles = StyleSheet.create({
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'flex-start',
    flexShrink: 1,
    minHeight: sizes.control,
    paddingHorizontal: 12,
    borderWidth: 1,
    borderRadius: radii.control,
    backgroundColor: colors.paper,
  },
})
