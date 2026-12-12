import { useState } from 'react'
import { Pressable, StyleSheet } from 'react-native'
import { useChildren, useSelectedChild } from '../data/children'
import { useT } from '../i18n'
import { colors, radii, sizes } from '../theme'
import { Text, useRoleAccent } from '../ui'
import { Avatar, PListRow, PSheet, StatusPill } from '../ui/parent'

/**
 * The sheet listing every child, the selected one marked; choosing one selects it and closes. Opened by the parent
 * header's "Name · Class ▾" (src/ui/parent/ParentHeader.tsx) and by ChildSwitcher.
 */
export function ChildPickerSheet({ visible, onClose }: { visible: boolean; onClose: () => void }) {
  const t = useT('shell')
  const { children } = useChildren()
  const { child, select } = useSelectedChild()
  return (
    <PSheet visible={visible} onClose={onClose} title={t('yourChildren')}>
      {children.map((c) => {
        const selected = c.id === child?.id
        const label = [c.name, c.sectionLabel, selected ? t('selected') : null].filter(Boolean).join(', ')
        return (
          <PListRow
            key={c.id}
            title={c.name}
            subtitle={c.sectionLabel ?? undefined}
            accessibilityLabel={label}
            leading={<Avatar name={c.name} size={40} />}
            trailing={selected ? <StatusPill tone="good" label={t('selected')} /> : undefined}
            onPress={() => {
              select(c.id)
              onClose()
            }}
          />
        )
      })}
    </PSheet>
  )
}

/**
 * The child switcher as a chip: the selected child's name, which opens the picker sheet. Shown only to a parent with
 * more than one child. Parent tab screens now carry it in their header; this chip stays for screens without one.
 */
export function ChildSwitcher() {
  const t = useT('shell')
  const accent = useRoleAccent()
  const { children } = useChildren()
  const { child } = useSelectedChild()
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
      <ChildPickerSheet visible={open} onClose={() => setOpen(false)} />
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
