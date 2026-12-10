// Small pieces the Inbox screens share: a back row, a text link, a status pill, and a write's error in words.
import { useFocusEffect } from 'expo-router'
import { ChevronLeft } from 'lucide-react-native'
import { useCallback } from 'react'
import { BackHandler, Pressable, StyleSheet, View } from 'react-native'
import { writeErrorKind } from '../../data/inbox'
import { useT } from '../../i18n'
import { colors, radii, sizes, status as statusColors } from '../../theme'
import { Text, useRoleAccent } from '../../ui'

/**
 * "Back" above a detail view; Android's back button does the same while it is shown and the Inbox tab is the one in
 * front (tabs stay mounted, so a listener left on would swallow the back button on every other tab).
 */
export function BackRow({ onBack }: { onBack: () => void }) {
  const common = useT('common')
  const accent = useRoleAccent()
  useFocusEffect(
    useCallback(() => {
      const sub = BackHandler.addEventListener('hardwareBackPress', () => {
        onBack()
        return true
      })
      return () => sub.remove()
    }, [onBack]),
  )
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={common('back')}
      onPress={onBack}
      hitSlop={sizes.hitSlop}
      style={styles.back}
    >
      <ChevronLeft color={accent} size={20} />
      <Text variant="label" tone="accent" accent={accent}>
        {common('back')}
      </Text>
    </Pressable>
  )
}

/** A text link in the role accent, as the web's link-style buttons. */
export function LinkButton({
  label,
  onPress,
  selected,
  lang,
}: {
  label: string
  onPress: () => void
  selected?: boolean
  lang?: 'hi' | 'kn' | 'te'
}) {
  const accent = useRoleAccent()
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={selected === undefined ? undefined : { selected }}
      onPress={onPress}
      hitSlop={sizes.hitSlop}
      style={styles.link}
    >
      <Text
        variant="label"
        tone="accent"
        accent={accent}
        script={lang === 'hi' ? 'devanagari' : lang === 'kn' ? 'kannada' : lang === 'te' ? 'telugu' : undefined}
        style={selected ? styles.underline : undefined}
      >
        {label}
      </Text>
    </Pressable>
  )
}

export type PillTone = 'good' | 'warn' | 'bad' | 'neutral'

export function Pill({ tone, label, fg, bg }: { tone?: PillTone; label: string; fg?: string; bg?: string }) {
  const c = tone && tone !== 'neutral' ? statusColors[tone] : { color: colors.ink2, tint: colors.paper2 }
  return (
    <View style={[styles.pill, { backgroundColor: bg ?? c.tint }]}>
      <Text variant="caption" weight="semibold" style={{ color: fg ?? c.color }}>
        {label}
      </Text>
    </View>
  )
}

/** A failed write in words: offline in the app's language, else what the server said (as on the web). */
export function useWriteError(): (error: unknown) => string {
  const auth = useT('auth')
  return useCallback(
    (error: unknown) => {
      const kind = writeErrorKind(error)
      if (kind === 'network') return auth('error.network')
      if (kind === 'message' && error instanceof Error) return error.message
      return auth('error.generic')
    },
    [auth],
  )
}

const styles = StyleSheet.create({
  back: { flexDirection: 'row', alignItems: 'center', gap: 2, minHeight: sizes.control, alignSelf: 'flex-start' },
  link: { minHeight: 32, justifyContent: 'center' },
  underline: { textDecorationLine: 'underline' },
  pill: { alignSelf: 'flex-start', borderRadius: radii.control, paddingHorizontal: 8, paddingVertical: 2 },
})
