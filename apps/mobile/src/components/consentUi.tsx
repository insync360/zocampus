// Small pieces the consent gate and the Privacy screen share: a yes/no pair that says its answer in words, and the
// plain sentence about whether a use is on for a child.
import { Pressable, StyleSheet, View } from 'react-native'
import type { ChildConsentView, ConsentState } from '@shared/privacy'
import { useT, type TFunction } from '../i18n'
import { colors, radii, sizes } from '../theme'
import { Text, useRoleAccent } from '../ui'

export type Choice = 'yes' | 'no'

/** One question: the wording from the notice and a yes / no pair. The chosen answer is marked in text, not colour alone. */
export function Question({
  label,
  body,
  value,
  onChange,
  missing,
}: {
  label: string
  body: string
  value: Choice | undefined
  onChange: (next: Choice) => void
  missing: boolean
}) {
  const t = useT('privacy')
  const accent = useRoleAccent()
  return (
    <View style={styles.question} accessibilityLabel={label}>
      <Text variant="label">{label}</Text>
      <Text variant="body" tone="ink2">
        {body}
      </Text>
      <View accessibilityRole="radiogroup" accessibilityLabel={label} style={styles.choices}>
        {(['yes', 'no'] as const).map((choice) => {
          const selected = value === choice
          const name = choice === 'yes' ? t('gate.yes') : t('gate.no')
          return (
            <Pressable
              key={choice}
              accessibilityRole="radio"
              accessibilityState={{ checked: selected, selected }}
              accessibilityLabel={name}
              onPress={() => onChange(choice)}
              style={[styles.choice, selected && { borderColor: accent }]}
            >
              <Text variant="label" tone={selected ? 'accent' : 'ink2'} accent={accent}>
                {selected ? `✓ ${name}` : name}
              </Text>
            </Pressable>
          )
        })}
      </View>
      {missing ? (
        <Text variant="caption" tone="bad" accessibilityRole="alert">
          {t('gate.choose')}
        </Text>
      ) : null}
    </View>
  )
}

/** What a parent is told about an optional use for a child: on or off, and why (the web's consentEffectLines). */
export function consentEffectLines(
  t: TFunction,
  view: ChildConsentView | undefined,
  own: ConsentState | undefined,
): string[] {
  if (!view) return []
  if (view.allowed) return [t('effect.on')]
  const lines: string[] = []
  const ownNo = own?.decision === 'declined' || own?.decision === 'withdrawn'
  if (ownNo) lines.push(t('effect.youNo'))
  if (view.othersRefused.length) lines.push(t('effect.otherNo', { names: view.othersRefused.join(', ') }))
  if (!lines.length) {
    lines.push(t('effect.nobody'))
    if (view.othersNotAnswered.length) lines.push(t('effect.waiting', { names: view.othersNotAnswered.join(', ') }))
  }
  return lines
}

const styles = StyleSheet.create({
  question: { gap: 8, borderWidth: 1, borderColor: colors.line, borderRadius: radii.card, padding: 12 },
  choices: { flexDirection: 'row', gap: 8, flexWrap: 'wrap' },
  choice: {
    minHeight: sizes.control,
    paddingHorizontal: 16,
    justifyContent: 'center',
    borderRadius: radii.control,
    borderWidth: 1,
    borderColor: colors.line,
  },
})
