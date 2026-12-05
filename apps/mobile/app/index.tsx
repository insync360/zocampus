import { Redirect, type Href } from 'expo-router'
import { useEffect, useState } from 'react'
import { ActivityIndicator, StyleSheet, View } from 'react-native'
import { publicApi } from '../src/api/client'
import { readTokens } from '../src/api/tokens'
import { config } from '../src/config'
import { useT } from '../src/i18n'
import { fetchMinVersion, launchRoute, orphanedTokens } from '../src/launch'
import { discardSession } from '../src/session'
import { prefsReady, usePrefs } from '../src/store/prefs'
import { colors } from '../src/theme'

// The launch gate: the update check, then the school, the session and the role decide the first screen.
export default function Launch() {
  const t = useT('auth')
  const [target, setTarget] = useState<Href | null>(null)
  useEffect(() => {
    let live = true
    void (async () => {
      await prefsReady()
      const [minVersionCode, tokens] = await Promise.all([fetchMinVersion(publicApi), readTokens()])
      const { school, role } = usePrefs.getState()
      const hasTokens = tokens !== null
      // Tokens nobody can be routed with are ended (on the server too), not left lying in the Keystore.
      if (orphanedTokens({ hasTokens, role })) await discardSession()
      const route = launchRoute({
        minVersionCode,
        versionCode: config.versionCode,
        hasSchool: school !== null,
        hasTokens: hasTokens && role !== null,
        role,
      })
      if (live) setTarget(route)
    })()
    return () => {
      live = false
    }
  }, [])

  if (target) return <Redirect href={target} />
  return (
    <View style={styles.center}>
      <ActivityIndicator color={colors.brand} accessibilityLabel={t('loading')} />
    </View>
  )
}

const styles = StyleSheet.create({
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.paper2 },
})
