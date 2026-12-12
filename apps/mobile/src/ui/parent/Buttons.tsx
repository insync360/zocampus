import type { LucideIcon } from 'lucide-react-native'
import { ActivityIndicator, Pressable, StyleSheet, View } from 'react-native'
import { useT } from '../../i18n'
import { pColors, pRadii, pShadow, pSizes, pSpace } from '../../parentTheme'
import { PText } from './PText'

export type PButtonTone = 'primary' | 'secondary' | 'danger' | 'ghost'

const PALETTE: Record<PButtonTone, { bg: string; fg: string }> = {
  // button-primary: bg-light-primary, white label.
  primary: { bg: pColors.primary, fg: pColors.onPrimary },
  // The export's quiet button: surface-container fill, on-surface label.
  secondary: { bg: pColors.surfaceContainer, fg: pColors.onSurface },
  // Sign out: error-container fill.
  danger: { bg: pColors.errorContainer, fg: pColors.onErrorContainer },
  // A text link that is still a 48 dp target ("Not your school? Choose another").
  ghost: { bg: 'transparent', fg: pColors.primary },
}

export interface PButtonProps {
  label: string
  onPress: () => void
  tone?: PButtonTone
  /** A leading icon (decorative: the label names the action). */
  icon?: LucideIcon
  loading?: boolean
  disabled?: boolean
  /** Stretch to the row's width (default true, as the export's w-full buttons; ghost links default to false). */
  block?: boolean
  accessibilityHint?: string
  testID?: string
}

/** A pill button (rounded-full, label-lg), 48 dp high, that grows with a large font rather than clipping. */
export function PButton({
  label,
  onPress,
  tone = 'primary',
  icon: Icon,
  loading = false,
  disabled = false,
  block,
  accessibilityHint,
  testID = 'button',
}: PButtonProps) {
  const ui = useT('ui')
  const inactive = disabled || loading
  const p = PALETTE[tone]
  const stretch = block ?? tone !== 'ghost'
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint={accessibilityHint}
      accessibilityState={{ disabled: inactive, busy: loading }}
      disabled={inactive}
      onPress={onPress}
      testID={testID}
      style={({ pressed }) => [
        styles.base,
        { backgroundColor: p.bg },
        tone === 'primary' && pShadow.soft,
        stretch ? styles.block : styles.inline,
        tone === 'ghost' && styles.ghost,
        pressed && styles.pressed,
        inactive && styles.inactive,
      ]}
    >
      <View style={styles.row}>
        {loading ? <ActivityIndicator testID="button-spinner" color={p.fg} accessibilityLabel={ui('loading')} /> : null}
        {Icon && !loading ? <Icon color={p.fg} size={pSizes.iconSm} strokeWidth={2} /> : null}
        <PText variant={tone === 'ghost' ? 'label' : 'labelLg'} style={[styles.label, { color: p.fg }]}>
          {label}
        </PText>
      </View>
    </Pressable>
  )
}

export type IconButtonTone = 'surface' | 'accent' | 'primaryOnSurface'

const ICON_PALETTE: Record<IconButtonTone, { bg: string; fg: string }> = {
  // button-icon: white circle, on-surface glyph.
  surface: { bg: pColors.surfaceContainerLowest, fg: pColors.onSurface },
  // button-icon-accent: primary-container circle.
  accent: { bg: pColors.primaryContainer, fg: pColors.onPrimaryContainer },
  // The apply-leave sheet's "submit" check: white circle, primary glyph.
  primaryOnSurface: { bg: pColors.surfaceContainerLowest, fg: pColors.primary },
}

export interface IconButtonProps {
  icon: LucideIcon
  /** What TalkBack reads (the button has no visible text). */
  label: string
  onPress: () => void
  tone?: IconButtonTone
  /** A red count badge (99+ above 99); `true` shows the export's plain dot. Spoken through `label`. */
  badge?: number | boolean
  disabled?: boolean
  accessibilityHint?: string
  testID?: string
}

/** A round icon button. The export draws 44 px; here it is 48 dp so the target is the button. */
export function IconButton({
  icon: Icon,
  label,
  onPress,
  tone = 'surface',
  badge,
  disabled = false,
  accessibilityHint,
  testID,
}: IconButtonProps) {
  const p = ICON_PALETTE[tone]
  const count = typeof badge === 'number' && badge > 0 ? (badge > 99 ? '99+' : String(badge)) : null
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint={accessibilityHint}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      testID={testID}
      style={({ pressed }) => [
        styles.icon,
        { backgroundColor: p.bg },
        pShadow.soft,
        pressed && styles.pressed,
        disabled && styles.inactive,
      ]}
    >
      <Icon color={p.fg} size={pSizes.icon} strokeWidth={2} />
      {count ? (
        <View style={styles.badge} accessible={false} importantForAccessibility="no-hide-descendants">
          <PText variant="labelSm" maxFontSizeMultiplier={1.3} style={styles.badgeText} tabular>
            {count}
          </PText>
        </View>
      ) : badge === true ? (
        <View style={styles.dot} />
      ) : null}
    </Pressable>
  )
}

const styles = StyleSheet.create({
  base: {
    minHeight: pSizes.control,
    borderRadius: pRadii.full,
    paddingHorizontal: pSpace.xl,
    paddingVertical: pSpace.md,
    justifyContent: 'center',
    alignItems: 'center',
  },
  block: { alignSelf: 'stretch' },
  inline: { alignSelf: 'flex-start' },
  ghost: { paddingHorizontal: 0, alignItems: 'flex-start' },
  row: { flexDirection: 'row', alignItems: 'center', gap: pSpace.sm, flexShrink: 1 },
  label: { textAlign: 'center', flexShrink: 1 },
  pressed: { opacity: 0.85, transform: [{ scale: 0.97 }] },
  inactive: { opacity: 0.55 },
  icon: {
    width: pSizes.control,
    height: pSizes.control,
    borderRadius: pRadii.full,
    alignItems: 'center',
    justifyContent: 'center',
  },
  badge: {
    position: 'absolute',
    top: 4,
    right: 2,
    minWidth: 18,
    height: 18,
    paddingHorizontal: 4,
    borderRadius: 9,
    backgroundColor: pColors.error,
    alignItems: 'center',
    justifyContent: 'center',
  },
  badgeText: { color: pColors.onError, lineHeight: 14 },
  dot: {
    position: 'absolute',
    top: 12,
    right: 12,
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: pColors.error,
  },
})
