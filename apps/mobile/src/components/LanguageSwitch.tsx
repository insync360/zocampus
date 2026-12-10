import { Pressable, StyleSheet, View } from 'react-native'
import type { Lang } from '@shared/locales'
import { LANGUAGE_NAMES, SCRIPT_OF, useT } from '../i18n'
import { usePrefs } from '../store/prefs'
import { colors, radii, sizes } from '../theme'
import { Text, useRoleAccent } from '../ui'

const LANGS: Lang[] = ['en', 'hi', 'kn', 'te']

/** English / हिन्दी / ಕನ್ನಡ, each name in its own script. */
export function LanguageSwitch() {
  const t = useT('auth')
  const language = usePrefs((s) => s.language)
  const setLanguage = usePrefs((s) => s.setLanguage)
  const accent = useRoleAccent()
  return (
    <View accessibilityRole="radiogroup" accessibilityLabel={t('app.language')} style={styles.row}>
      {LANGS.map((lang) => {
        const selected = lang === language
        return (
          <Pressable
            key={lang}
            accessibilityRole="radio"
            accessibilityState={{ selected }}
            accessibilityLabel={LANGUAGE_NAMES[lang]}
            onPress={() => setLanguage(lang)}
            style={[styles.chip, selected && { borderColor: accent, backgroundColor: colors.paper }]}
          >
            <Text variant="label" script={SCRIPT_OF[lang]} tone={selected ? 'accent' : 'ink2'} accent={accent}>
              {LANGUAGE_NAMES[lang]}
            </Text>
          </Pressable>
        )
      })}
    </View>
  )
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', gap: 8, flexWrap: 'wrap' },
  chip: {
    minHeight: sizes.control,
    paddingHorizontal: 12,
    justifyContent: 'center',
    borderRadius: radii.control,
    borderWidth: 1,
    borderColor: colors.line,
  },
})
