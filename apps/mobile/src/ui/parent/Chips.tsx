import type { LucideIcon } from 'lucide-react-native'
import { Pressable, StyleSheet, View } from 'react-native'
import { pColors, pRadii, pShadow, pSizes, pSpace, pTones, type PTone } from '../../parentTheme'
import { PText } from './PText'

export interface StatusPillProps {
  tone: PTone
  label: string
  /** The export's small leading dot. */
  dot?: boolean
  icon?: LucideIcon
}

/**
 * A status pill (rounded-full, label-sm): good = secondary (green), warn = tertiary (clay), bad = error, info =
 * surface-variant with a primary dot, neutral = surface-container, accent = primary-container. The word carries the
 * meaning; the colour backs it up.
 */
export function StatusPill({ tone, label, dot, icon: Icon }: StatusPillProps) {
  const t = pTones[tone]
  return (
    <View style={[styles.pill, { backgroundColor: t.bg }]}>
      {dot ? <View style={[styles.dot, { backgroundColor: t.dot }]} /> : null}
      {Icon ? <Icon color={t.fg} size={12} strokeWidth={2} /> : null}
      <PText variant="labelSm" style={{ color: t.fg }} tabular>
        {label}
      </PText>
    </View>
  )
}

export interface ChipProps {
  label: string
  selected: boolean
  onPress: () => void
  /** Spoken label when it differs from the visible one. */
  accessibilityLabel?: string
  /** Use `script` for a chip that names a language in its own script. */
  script?: 'latin' | 'devanagari' | 'kannada' | 'telugu'
  /** `radio` inside a single-choice group (languages); `button` with selected state otherwise (filters). */
  role?: 'radio' | 'button'
  /** Selected look: `primary` (bg-primary, as the language pills) or `secondary` (lime, as Home's filters). */
  selectedTone?: 'primary' | 'secondary'
}

/** A filter or choice chip: rounded-full, label-md, a white shadow-sm chip when not selected. 48 dp target. */
export function Chip({
  label,
  selected,
  onPress,
  accessibilityLabel,
  script,
  role = 'button',
  selectedTone = 'primary',
}: ChipProps) {
  const on =
    selectedTone === 'primary'
      ? { bg: pColors.primary, fg: pColors.onPrimary }
      : { bg: pColors.secondaryContainer, fg: pColors.onSecondaryContainer }
  return (
    <Pressable
      accessibilityRole={role}
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityState={role === 'radio' ? { checked: selected, selected } : { selected }}
      onPress={onPress}
      style={({ pressed }) => [
        styles.chip,
        selected ? { backgroundColor: on.bg } : [styles.chipOff, pShadow.soft],
        pressed && styles.pressed,
      ]}
    >
      <PText variant="label" script={script} style={{ color: selected ? on.fg : pColors.onSurface }}>
        {label}
      </PText>
    </Pressable>
  )
}

const styles = StyleSheet.create({
  pill: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'flex-start',
    gap: pSpace.xs,
    borderRadius: pRadii.full,
    paddingHorizontal: pSpace.md,
    paddingVertical: pSpace.xs,
  },
  dot: { width: 6, height: 6, borderRadius: 3 },
  chip: {
    minHeight: pSizes.control,
    paddingHorizontal: pSpace.lg,
    borderRadius: pRadii.full,
    justifyContent: 'center',
    alignItems: 'center',
  },
  chipOff: { backgroundColor: pColors.surfaceContainerLowest },
  pressed: { opacity: 0.85 },
})
