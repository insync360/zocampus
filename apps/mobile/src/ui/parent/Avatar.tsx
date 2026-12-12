import { StyleSheet, View } from 'react-native'
import { pColors, pRadii } from '../../parentTheme'
import { PText } from './PText'

/** "Rahul Sharma" → "RS"; one word → its first letter; nothing → "?". Letters, in any script, not marks. */
export function initialsOf(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean)
  const first = (w: string) => Array.from(w)[0] ?? ''
  if (words.length === 0) return '?'
  if (words.length === 1) return first(words[0]!).toUpperCase()
  return (first(words[0]!) + first(words[words.length - 1]!)).toUpperCase()
}

export interface AvatarProps {
  name: string
  /** 44 in the header, 40 in lists, 64 on the profile card. */
  size?: number
}

/**
 * A round avatar. The API has no student or parent photo, so it is always the initials on primary-container (the
 * export's own fallback), with the white ring the export draws round photos. Decorative: the name is spoken nearby.
 */
export function Avatar({ name, size = 44 }: AvatarProps) {
  return (
    <View
      accessible={false}
      importantForAccessibility="no-hide-descendants"
      accessibilityElementsHidden
      style={[styles.circle, { width: size, height: size, borderRadius: pRadii.full }]}
    >
      <PText
        variant={size >= 56 ? 'headline' : 'title'}
        maxFontSizeMultiplier={1}
        style={{ color: pColors.onPrimaryContainer }}
      >
        {initialsOf(name)}
      </PText>
    </View>
  )
}

const styles = StyleSheet.create({
  circle: {
    backgroundColor: pColors.primaryContainer,
    borderWidth: 2,
    borderColor: pColors.surfaceContainerLowest,
    alignItems: 'center',
    justifyContent: 'center',
  },
})
