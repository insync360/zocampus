// A school web link for another school than the signed-in one (src/webLinks.ts). It never shows that school's data:
// it says whose link it is and offers it in the browser. The address is checked again here, because any link can name
// this screen: only a school link of this build's variant is ever shown or opened.
import { Redirect, router, useLocalSearchParams } from 'expo-router'
import * as WebBrowser from 'expo-web-browser'
import { StyleSheet, View } from 'react-native'
import { config } from '../src/config'
import { useT } from '../src/i18n'
import { homeFor, schoolWebAddress } from '../src/session'
import { usePrefs } from '../src/store/prefs'
import { Button, EmptyState, Screen } from '../src/ui'
import { parseSchoolUrl } from '../src/webLinks'

export default function LinkOtherSchool() {
  const t = useT('shell')
  const { url } = useLocalSearchParams<{ url?: string }>()
  const school = usePrefs((s) => s.school)
  const role = usePrefs((s) => s.role)
  const parsed = typeof url === 'string' ? parseSchoolUrl(url, config.variant) : null
  if (!parsed || !url) return <Redirect href="/" />
  const linkHost = schoolWebAddress(parsed.school).replace(/^https:\/\//, '')
  return (
    <Screen>
      <EmptyState
        title={t('native.links.otherSchool.title')}
        description={t('native.links.otherSchool.body', {
          school: linkHost,
          current: school?.name ?? school?.subdomain ?? '',
        })}
        action={{
          label: t('native.links.otherSchool.open'),
          onPress: () => void WebBrowser.openBrowserAsync(url).catch(() => undefined),
        }}
      />
      <View style={styles.secondary}>
        <Button
          tone="secondary"
          label={t('native.links.otherSchool.back')}
          onPress={() => (router.canGoBack() ? router.back() : router.replace(role ? homeFor(role) : '/'))}
        />
      </View>
    </Screen>
  )
}

const styles = StyleSheet.create({
  secondary: { paddingHorizontal: 32 },
})
