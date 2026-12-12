import { StyleSheet, View } from 'react-native'
import type { Lang } from '@shared/locales'
import { LANGUAGE_NAMES, SCRIPT_OF, useT } from '../../i18n'
import { usePrefs } from '../../store/prefs'
import { pSpace } from '../../parentTheme'
import { Chip } from './Chips'

const LANGS: Lang[] = ['en', 'hi', 'kn', 'te']

/**
 * The language pills of the sign-in and profile exports: English / हिन्दी / ಕನ್ನಡ / తెలుగు, each in its own script,
 * the chosen one filled primary. A radio group, as the kit's LanguageSwitch (same setting, same spoken names). Wraps
 * onto a second line at a large font.
 */
export function LanguagePills() {
  const t = useT('auth')
  const language = usePrefs((s) => s.language)
  const setLanguage = usePrefs((s) => s.setLanguage)
  return (
    <View accessibilityRole="radiogroup" accessibilityLabel={t('app.language')} style={styles.row}>
      {LANGS.map((lang) => (
        <Chip
          key={lang}
          role="radio"
          label={LANGUAGE_NAMES[lang]}
          script={SCRIPT_OF[lang]}
          selected={lang === language}
          onPress={() => setLanguage(lang)}
        />
      ))}
    </View>
  )
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: pSpace.sm },
})
