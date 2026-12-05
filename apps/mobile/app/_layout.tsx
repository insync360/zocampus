import { PersistQueryClientProvider } from '@tanstack/react-query-persist-client'
import { useFonts } from 'expo-font'
import { router, Stack } from 'expo-router'
import * as SplashScreen from 'expo-splash-screen'
import { StatusBar } from 'expo-status-bar'
import { useEffect } from 'react'
import { SafeAreaProvider } from 'react-native-safe-area-context'
import { appApi } from '../src/api/client'
import { clearQueryCache, persistOptions, queryClient } from '../src/api/queryClient'
import { config } from '../src/config'
import { fontAssets } from '../src/fonts'
import { useScript } from '../src/i18n'
import { useNotificationTaps, usePendingLink } from '../src/notificationTaps'
import { watchPushToken } from '../src/push'
import { usePrefs } from '../src/store/prefs'
import { colors } from '../src/theme'
import { ScriptContext, ToastProvider } from '../src/ui'

void SplashScreen.preventAutoHideAsync()

export default function RootLayout() {
  // A font that fails to load must not leave the app on the splash screen: fall back to the system font.
  const [loaded, error] = useFonts(fontAssets)
  const script = useScript()
  useEffect(() => {
    if (loaded || error) void SplashScreen.hideAsync()
  }, [loaded, error])

  // However the session ends (signed out here, or a refresh the server refused), nothing of it stays on the phone,
  // and the app goes back to sign-in at the same school.
  useEffect(
    () =>
      appApi.onSignedOut(() => {
        void clearQueryCache()
        usePendingLink.getState().set(null)
        router.replace('/sign-in')
      }),
    [],
  )

  // A tapped notification opens its screen once the session is ready (src/notificationTaps.ts), and a replaced FCM
  // token is registered again while someone is signed in.
  useNotificationTaps()
  useEffect(() => watchPushToken({ api: appApi.api, prefs: usePrefs, variant: config.variant }), [])

  if (!loaded && !error) return null

  return (
    <SafeAreaProvider>
      <PersistQueryClientProvider client={queryClient} persistOptions={persistOptions}>
        <ScriptContext.Provider value={script}>
          <ToastProvider>
            <StatusBar style="dark" />
            <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: colors.paper2 } }} />
          </ToastProvider>
        </ScriptContext.Provider>
      </PersistQueryClientProvider>
    </SafeAreaProvider>
  )
}
